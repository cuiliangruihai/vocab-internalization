"""Deterministic parsing helpers for CET-4/CET-6 paper PDFs.

The public paper PDFs are a mixture of text-layer and OCR-friendly scans.  A
generic Markdown parser cannot reliably distinguish a CET word bank, paragraph
matching pool, and the four-option questions, so this module keeps the exam's
writing, listening, and reading sections explicit.
"""

from __future__ import annotations

import re
from typing import Any
from uuid import uuid4

from tools.pdf_to_markdown import clean_page


_QUESTION_RE = re.compile(r"^\s*(\d{1,2})(?:\s*[.)、．。:：]\s*|\s+)(.*)$")
_OPTION_RE = re.compile(r"(?<![A-Za-z0-9])([A-D])\s*[)）\]］．。.:：]\s*", re.I)
_POOL_OPTION_RE = re.compile(r"(?<![A-Za-z0-9])([A-O])\s*[)）\]］．。.:：]\s*", re.I)
_PART_RE = re.compile(r"^\s*part\s*(ii|iii|2|3|Ⅱ|Ⅲ)\b", re.I)


def _line_pairs(pages: list[str]) -> list[tuple[str, int]]:
    pairs: list[tuple[str, int]] = []
    for page_index, page in enumerate(pages, start=1):
        for raw in clean_page(page or "").splitlines():
            line = re.sub(r"\s+", " ", raw).strip()
            if line:
                pairs.append((line, page_index))
    return pairs


def _part_index(lines: list[tuple[str, int]], part: str, start: int = 0) -> int:
    wanted = {"2", "ii", "Ⅱ"} if part == "2" else {"3", "iii", "Ⅲ"}
    for index in range(start, len(lines)):
        match = _PART_RE.match(lines[index][0])
        if match and match.group(1).lower() in wanted:
            return index
        if part == "2" and re.search(r"part\s+(?:ii|2|Ⅱ).*listening", lines[index][0], re.I):
            return index
        if part == "2" and re.fullmatch(r"part\s+(?:ii|2|Ⅱ|il|ii)\b", lines[index][0], re.I):
            nearby = " ".join(value for value, _page in lines[index : index + 4])
            if re.search(r"listening\s+comprehension", nearby, re.I):
                return index
        if part == "3" and re.search(r"part\s+(?:iii|3|Ⅲ).*reading", lines[index][0], re.I):
            return index
        # A number of older CET PDFs label the reading section as ``Part I``
        # after the listening section (the scan often loses the roman numeral
        # distinction).  The reading wording is the reliable delimiter.
        if part == "3" and re.search(r"^part\s+(?:i|1|Ⅰ)\b.*reading\s+comprehension", lines[index][0], re.I):
            return index
        if part == "3" and re.fullmatch(r"part\s+(?:i|1|Ⅰ)\b", lines[index][0], re.I):
            nearby = " ".join(value for value, _page in lines[index : index + 4])
            if re.search(r"reading\s+comprehension", nearby, re.I):
                return index
    return -1


def _section_index(lines: list[tuple[str, int]], letter: str, start: int, end: int) -> int:
    pattern = re.compile(rf"^section\s*{letter}\b", re.I)
    for index in range(max(0, start), min(len(lines), end)):
        if pattern.match(lines[index][0]):
            return index
    return -1


def _split_options(line: str, pool: bool = False) -> tuple[str, list[dict[str, str]]]:
    marker_re = _POOL_OPTION_RE if pool else _OPTION_RE
    markers = list(marker_re.finditer(line))
    if not markers:
        return line.strip(), []
    prefix = line[: markers[0].start()].strip(" .")
    options: list[dict[str, str]] = []
    for index, marker in enumerate(markers):
        end = markers[index + 1].start() if index + 1 < len(markers) else len(line)
        text = line[marker.end() : end].strip(" .")
        options.append({"key": marker.group(1).upper(), "text": text})
    return prefix, options


def _question_marker(line: str, allowed: set[int]) -> tuple[int, str] | None:
    match = _QUESTION_RE.match(line)
    if not match:
        return None
    number = int(match.group(1))
    return (number, match.group(2).strip()) if number in allowed else None


def _new_section(title: str, position: int, page: int) -> dict[str, Any]:
    return {
        "id": str(uuid4()),
        "title": title,
        "instructions": "",
        "position": position,
        "source_page": page,
    }


def _new_block(section_id: str, block_type: str, content: str, position: int, page: int) -> dict[str, Any]:
    return {
        "id": str(uuid4()),
        "section_id": section_id,
        "block_type": block_type,
        "title": "",
        "content": content.strip(),
        "image_path": None,
        "source_page": page,
        "source_bbox": None,
        "position": position,
    }


def _new_subjective_question(
    number: int,
    question_type: str,
    prompt: str,
    section_id: str,
    block_id: str,
    page: int,
) -> dict[str, Any]:
    return {
        "id": str(uuid4()),
        "number": number,
        "question_type": question_type,
        "prompt": prompt.strip(),
        "options": [],
        "section_id": section_id,
        "content_block_id": block_id,
        "option_group_id": None,
        "source_page": page,
        "source_bbox": None,
        "correct_answer": None,
        "answer_source": "none",
        "reference_answer": None,
        "points": None,
        "confidence": 1,
        "issue_codes": [],
        "position": 0,
    }


def _parse_choice_range(
    lines: list[tuple[str, int]],
    allowed: set[int],
    section_id: str,
    block_id: str,
    answers: dict[int, str],
) -> list[dict[str, Any]]:
    questions: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None

    def flush() -> None:
        nonlocal current
        if current is None:
            return
        current["prompt"] = re.sub(r"\s+", " ", current.get("prompt", "")).strip()
        if not current["prompt"] and current["number"] <= 25:
            current["prompt"] = "请根据录音选择最佳答案。"
        current["correct_answer"] = answers.get(current["number"])
        current["answer_source"] = "uploaded" if current.get("correct_answer") else "none"
        issues: list[str] = []
        if len(current.get("options") or []) < 4:
            issues.append("missing_options")
        current["issue_codes"] = issues
        current["confidence"] = 0.97 if not issues else 0.72
        questions.append(current)
        current = None

    for line, page in lines:
        marker = _question_marker(line, allowed)
        if marker:
            flush()
            number, rest = marker
            prefix, options = _split_options(rest)
            current = {
                "id": str(uuid4()),
                "number": number,
                "question_type": "single_choice",
                "prompt": prefix,
                "options": options,
                "section_id": section_id,
                "content_block_id": block_id,
                "option_group_id": None,
                "source_page": page,
                "source_bbox": None,
                "position": 0,
            }
            continue
        if current is None:
            continue
        prefix, options = _split_options(line)
        if options:
            if prefix and not current["options"]:
                current["prompt"] = f"{current.get('prompt', '')} {prefix}".strip()
            current["options"].extend(options)
        elif prefix:
            if current["options"]:
                current["options"][-1]["text"] = f"{current['options'][-1]['text']} {prefix}".strip()
            else:
                current["prompt"] = f"{current.get('prompt', '')} {prefix}".strip()
    flush()
    return questions


def _pool_options(lines: list[tuple[str, int]], max_key: str) -> list[dict[str, str]]:
    marker_re = re.compile(rf"(?<![A-Za-z0-9])([A-{max_key}])\s*[)）\]］．。.:：]\s*", re.I)
    # Some CET-6 PDFs extract the two-column word bank as ``A appeal I
    # meadow`` instead of preserving the visible ``A) appeal`` markers.  Only
    # accept the whitespace form when a line contains at least two labels so
    # ordinary prose is not mistaken for a word bank.
    column_marker_re = re.compile(rf"(?<![A-Za-z0-9])([A-{max_key}])\s+(?=[A-Za-z])", re.I)
    options: dict[str, dict[str, str]] = {}
    active_key: str | None = None
    for line, _page in lines:
        markers = list(marker_re.finditer(line))
        if not markers:
            column_markers = list(column_marker_re.finditer(line))
            if len(column_markers) >= 2:
                markers = column_markers
        if markers:
            for index, marker in enumerate(markers):
                end = markers[index + 1].start() if index + 1 < len(markers) else len(line)
                key = marker.group(1).upper()
                text = line[marker.end() : end].strip(" .")
                options[key] = {"key": key, "text": text}
                active_key = key
        elif active_key and line and len(options[active_key]["text"]) < 240:
            options[active_key]["text"] = f"{options[active_key]['text']} {line}".strip()
    return list(options.values())


def _paragraph_pool(lines: list[tuple[str, int]], max_key: str = "M") -> list[dict[str, str]]:
    pattern = re.compile(rf"^(?:\[\s*)?([A-{max_key}])(?:\s*\])?\s*[)）\].．。:]\s*(.*)$", re.I)
    options: list[dict[str, str]] = []
    active: dict[str, str] | None = None
    for line, _page in lines:
        match = pattern.match(line)
        if match:
            active = {"key": match.group(1).upper(), "text": match.group(2).strip()}
            options.append(active)
        elif active and line:
            active["text"] = f"{active['text']} {line}".strip()
    return options


def _shared_questions(
    numbers: range,
    section_id: str,
    block_id: str,
    option_group_id: str,
    options: list[dict[str, str]],
    answers: dict[int, str],
    prompts: dict[int, str] | None = None,
) -> list[dict[str, Any]]:
    questions: list[dict[str, Any]] = []
    for number in numbers:
        answer = answers.get(number)
        questions.append(
            {
                "id": str(uuid4()),
                "number": number,
                "question_type": "shared_choice",
                "prompt": (prompts or {}).get(number) or f"请选择第 {number} 题对应的选项。",
                "options": [dict(option) for option in options],
                "section_id": section_id,
                "content_block_id": block_id,
                "option_group_id": option_group_id,
                "source_page": None,
                "source_bbox": None,
                "correct_answer": answer,
                "answer_source": "uploaded" if answer else "none",
                "confidence": 0.97 if len(options) >= 4 else 0.72,
                "issue_codes": [] if len(options) >= 4 else ["missing_shared_options"],
                "position": 0,
            }
        )
    return questions


def _issue_list(questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    objective_questions = [
        question for question in questions if question["question_type"] in {"single_choice", "shared_choice"}
    ]
    numbers = [int(question["number"]) for question in objective_questions]
    expected = list(range(1, 56))
    if numbers != expected:
        missing = sorted(set(expected) - set(numbers))
        duplicate = sorted(number for number in set(numbers) if numbers.count(number) > 1)
        if missing:
            issues.append({"code": "missing_questions", "message": f"缺少题号：{missing}"})
        if duplicate:
            issues.append({"code": "duplicate_questions", "message": f"重复题号：{duplicate}"})
    for question in questions:
        for code in question.get("issue_codes", []):
            issues.append({"code": code, "question_number": question["number"], "message": "题目结构需要确认"})
    return issues


def parse_cet_document(pages: list[str], source_name: str = "CET paper", answers: dict[int, str] | None = None) -> dict[str, Any]:
    """Parse one complete CET-4/CET-6 paper into the exam storage shape."""

    lines = _line_pairs(pages)
    answers = answers or {}
    part2 = _part_index(lines, "2")
    part3 = _part_index(lines, "3", max(part2 + 1, 0))
    if part2 < 0:
        part2 = 0
    if part3 < 0:
        part3 = len(lines)
    writing_index = next(
        (
            index
            for index, (line, _page) in enumerate(lines[:part2])
            if re.match(r"^part\s*(?:i|1|Ⅰ)\b.*writing", line, re.I)
        ),
        -1,
    )
    if writing_index < 0:
        writing_index = next(
            (
                index
                for index, (line, _page) in enumerate(lines[:part2])
                if re.match(r"^part\s*(?:i|1|Ⅰ)\b", line, re.I)
                and re.search(
                    r"writing|作文|写作",
                    " ".join(value for value, _ in lines[index : min(part2, index + 4)]),
                    re.I,
                )
            ),
            -1,
        )
    # Do not use an unanchored ``translation`` fallback here: reading passages
    # frequently mention translated content before Part IV, which would cut
    # off the final reading set and silently produce a half-paper.
    part4 = next(
        (
            index
            for index, (line, _page) in enumerate(lines[part3:], start=part3)
            if re.match(r"^part\s*(?:iv|4|Ⅳ)\b", line, re.I)
        ),
        len(lines),
    )

    writing_page = lines[writing_index][1] if writing_index >= 0 else (lines[part2][1] if lines and part2 < len(lines) else 1)
    translation_page = lines[part4][1] if lines and part4 < len(lines) else (lines[-1][1] if lines else 1)
    section_writing = _new_section("Part I 写作", 0, writing_page)
    section2 = _new_section("Part II 听力理解", 1, lines[part2][1] if lines and part2 < len(lines) else 1)
    section_a = _new_section("Part III Section A 选词填空", 2, lines[part3][1] if lines and part3 < len(lines) else 1)
    section_b = _new_section("Part III Section B 段落匹配", 3, lines[part3][1] if lines and part3 < len(lines) else 1)
    section_c = _new_section("Part III Section C 阅读理解", 4, lines[part3][1] if lines and part3 < len(lines) else 1)
    section_translation = _new_section("Part IV 翻译", 5, translation_page)
    sections = [section_writing, section2, section_a, section_b, section_c, section_translation]
    blocks: list[dict[str, Any]] = []

    questions: list[dict[str, Any]] = []
    writing_lines = lines[writing_index + 1 : part2] if writing_index >= 0 else []
    writing_text = "\n".join(line for line, _page in writing_lines).strip()
    if writing_text:
        writing_block = _new_block(section_writing["id"], "instruction", writing_text, len(blocks), section_writing["source_page"])
        blocks.append(writing_block)
        questions.append(_new_subjective_question(56, "long_text", writing_text, section_writing["id"], writing_block["id"], section_writing["source_page"]))

    listening_lines = lines[part2:part3]
    first_question = next((i for i, (line, _page) in enumerate(listening_lines) if _question_marker(line, set(range(1, 26)))), len(listening_lines))
    listening_block = _new_block(section2["id"], "instruction", "\n".join(line for line, _page in listening_lines[:first_question]), len(blocks), section2["source_page"])
    blocks.append(listening_block)
    questions.extend(_parse_choice_range(listening_lines, set(range(1, 26)), section2["id"], listening_block["id"], answers))

    section_a_end = _section_index(lines, "B", part3 + 1, part4)
    if section_a_end < 0:
        section_a_end = part4
    a_lines = lines[part3:section_a_end]
    a_pool = _pool_options(a_lines, "O")
    a_text = "\n".join(line for line, _page in a_lines if not re.match(r"^section\s*a\b", line, re.I))
    a_block = _new_block(section_a["id"], "instruction", a_text, len(blocks), section_a["source_page"])
    blocks.append(a_block)
    a_group = {"id": str(uuid4()), "label": "Section A 选项池", "options": a_pool, "source_page": section_a["source_page"]}
    a_questions = _shared_questions(range(26, 36), section_a["id"], a_block["id"], a_group["id"], a_pool, answers)

    section_c_start = _section_index(lines, "C", part3 + 1, part4)
    if section_c_start < 0:
        section_c_start = section_a_end
    b_lines = lines[section_a_end:section_c_start]
    b_first_question = next((i for i, (line, _page) in enumerate(b_lines) if _question_marker(line, set(range(36, 46)))), len(b_lines))
    b_pool = _paragraph_pool(b_lines[:b_first_question], "M")
    b_text = "\n".join(line for line, _page in b_lines)
    b_block = _new_block(section_b["id"], "instruction", b_text, len(blocks), section_b["source_page"])
    blocks.append(b_block)
    b_group = {"id": str(uuid4()), "label": "Section B 段落选项池", "options": b_pool, "source_page": section_b["source_page"]}
    b_questions = _shared_questions(range(36, 46), section_b["id"], b_block["id"], b_group["id"], b_pool, answers)
    b_prompts = _parse_choice_range(b_lines, set(range(36, 46)), section_b["id"], b_block["id"], answers)
    prompt_by_number = {question["number"]: question["prompt"] for question in b_prompts if question.get("prompt")}
    for question in b_questions:
        if prompt_by_number.get(question["number"]):
            question["prompt"] = prompt_by_number[question["number"]]
        question["source_page"] = next((page for line, page in b_lines if _question_marker(line, {question["number"]})), section_b["source_page"])

    c_lines = lines[section_c_start:part4]
    first_c_question = next((i for i, (line, _page) in enumerate(c_lines) if _question_marker(line, set(range(46, 56)))), len(c_lines))
    c_text = "\n".join(line for line, _page in c_lines[:first_c_question])
    c_block = _new_block(section_c["id"], "reading_passage", c_text, len(blocks), section_c["source_page"])
    blocks.append(c_block)
    c_questions = _parse_choice_range(c_lines, set(range(46, 56)), section_c["id"], c_block["id"], answers)
    questions.extend(c_questions)

    translation_lines = lines[part4 + 1 :] if part4 < len(lines) else []
    translation_text = "\n".join(line for line, _page in translation_lines).strip()
    if translation_text:
        translation_block = _new_block(section_translation["id"], "passage", translation_text, len(blocks), section_translation["source_page"])
        blocks.append(translation_block)
        questions.append(_new_subjective_question(57, "short_text", translation_text, section_translation["id"], translation_block["id"], section_translation["source_page"]))
    questions.extend(a_questions)
    questions.extend(b_questions)
    questions.sort(
        key=lambda question: (
            0 if question["question_type"] == "long_text" else 2 if question["question_type"] == "short_text" else 1,
            question["number"],
        )
    )
    for position, question in enumerate(questions):
        question["position"] = position

    return {
        "sections": sections,
        "blocks": blocks,
        "option_groups": [a_group, b_group],
        "questions": questions,
        "issues": _issue_list(questions),
        "source_name": source_name,
    }


def parse_cet_answer_key(text: str) -> dict[int, str]:
    """Read answer tables embedded in some CET paper PDFs."""

    answers: dict[int, str] = {}
    raw = text or ""
    bracket_pattern = re.compile(r"[【\[]\s*(\d{1,2})\s*[-—]\s*(\d{1,2})\s*[】\]]\s*([A-Q](?:\s*[A-Q]){1,20})", re.I)
    for match in bracket_pattern.finditer(raw):
        start, end = int(match.group(1)), int(match.group(2))
        letters = re.findall(r"[A-Q]", match.group(3).upper())
        for number, letter in zip(range(start, end + 1), letters):
            answers[number] = letter

    lines = [re.sub(r"\s+", " ", line).strip() for line in raw.splitlines()]
    for index, line in enumerate(lines[:-1]):
        numbers = [int(value) for value in re.findall(r"(?<!\d)(\d{1,2})(?!\d)", line)]
        letters = re.findall(r"(?<![A-Z])([A-Q])(?![A-Z])", lines[index + 1].upper())
        if len(numbers) >= 5 and len(letters) >= len(numbers):
            for number, letter in zip(numbers, letters):
                if 1 <= number <= 55:
                    answers[number] = letter
    return answers
