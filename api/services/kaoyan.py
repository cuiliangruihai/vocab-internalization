"""Parser helpers for the national postgraduate English I/II papers.

The paper layout is intentionally kept close to the source: questions 1--40
are four-option questions, 41--45 share a seven/eight-option pool, 46--50 are
translation prompts, and 51--52 are writing prompts.  This is more reliable
for the native PDF layout than asking the generic Markdown parser to infer the
paragraph-matching answer boxes.
"""

from __future__ import annotations

import re
from typing import Any
from uuid import uuid4

from tools.pdf_to_markdown import clean_page


_QUESTION_RE = re.compile(r"^\s*(\d{1,2})\s*[.)、．。:：]\s*(.*)$")
_SHORT_RE = re.compile(r"\((4[6-9]|50)\)")
_OPTION_RE = re.compile(
    r"(?:\[\s*([A-D])\s*\]|(?<![A-Za-z0-9])([A-D])\s*[)）\].．。:：])\s*",
    re.I,
)
_POOL_RE = re.compile(r"^\s*\[\s*([A-H])\s*\]\s*(.*)$", re.I)
_ALT_POOL_RE = re.compile(r"^\s*([A-H])\s*[)）]\s+(.*)$", re.I)


def _line_pairs(pages: list[str]) -> list[tuple[str, int]]:
    pairs: list[tuple[str, int]] = []
    for page_index, page in enumerate(pages, start=1):
        for raw in clean_page(page or "").splitlines():
            line = re.sub(r"\s+", " ", raw).strip()
            if line:
                pairs.append((line, page_index))
    return pairs


def _find(lines: list[tuple[str, int]], pattern: str, start: int = 0) -> int:
    compiled = re.compile(pattern, re.I)
    return next((index for index in range(start, len(lines)) if compiled.search(lines[index][0])), -1)


def _section(title: str, position: int, page: int) -> dict[str, Any]:
    return {
        "id": str(uuid4()),
        "title": title,
        "instructions": "",
        "position": position,
        "source_page": page,
    }


def _block(section_id: str, block_type: str, content: str, position: int, page: int) -> dict[str, Any]:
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


def _question_marker(line: str, allowed: set[int]) -> tuple[int, str] | None:
    match = _QUESTION_RE.match(line)
    if not match:
        return None
    number = int(match.group(1))
    return (number, match.group(2).strip()) if number in allowed else None


def _split_options(line: str) -> tuple[str, list[dict[str, str]]]:
    markers = list(_OPTION_RE.finditer(line))
    if not markers:
        return line.strip(), []
    prefix = line[: markers[0].start()].strip(" .")
    options: list[dict[str, str]] = []
    for index, marker in enumerate(markers):
        end = markers[index + 1].start() if index + 1 < len(markers) else len(line)
        text = line[marker.end() : end].strip(" .")
        options.append({"key": (marker.group(1) or marker.group(2)).upper(), "text": text})
    return prefix, options


def _new_question(
    number: int,
    question_type: str,
    prompt: str,
    section_id: str,
    block_id: str | None,
    page: int | None,
    options: list[dict[str, str]] | None = None,
    option_group_id: str | None = None,
    answers: dict[int, str] | None = None,
) -> dict[str, Any]:
    answer = (answers or {}).get(number)
    option_values = [dict(option) for option in (options or [])]
    objective = question_type in {"single_choice", "shared_choice"}
    issues: list[str] = []
    if objective and len(option_values) < 4:
        issues.append("missing_options")
    if not prompt.strip() and not objective:
        issues.append("missing_prompt")
    return {
        "id": str(uuid4()),
        "number": number,
        "question_type": question_type,
        "prompt": re.sub(r"\s+", " ", prompt).strip(),
        "options": option_values,
        "section_id": section_id,
        "content_block_id": block_id,
        "option_group_id": option_group_id,
        "source_page": page,
        "source_bbox": None,
        "correct_answer": answer,
        "answer_source": "uploaded" if answer else "none",
        "confidence": 0.97 if not issues else 0.72,
        "issue_codes": issues,
        "position": 0,
    }


def _parse_choice_questions(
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
        issues: list[str] = []
        if len(current.get("options") or []) < 4:
            issues.append("missing_options")
        current["issue_codes"] = issues
        current["confidence"] = 0.97 if not issues else 0.72
        answer = answers.get(current["number"])
        current["correct_answer"] = answer
        current["answer_source"] = "uploaded" if answer else "none"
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
            elif prefix and current["options"]:
                current["options"][-1]["text"] = f"{current['options'][-1]['text']} {prefix}".strip()
            current["options"].extend(options)
        elif line:
            if current["options"]:
                current["options"][-1]["text"] = f"{current['options'][-1]['text']} {line}".strip()
            else:
                current["prompt"] = f"{current.get('prompt', '')} {line}".strip()
    flush()
    return questions


def _labelled_pool(lines: list[tuple[str, int]], max_key: str = "H") -> list[dict[str, str]]:
    """Extract the first A..H labelled paragraphs/options in Part B."""

    allowed = {chr(code) for code in range(ord("A"), ord(max_key) + 1)}
    pool: dict[str, dict[str, str]] = {}
    active: dict[str, str] | None = None
    for line, _page in lines:
        match = _POOL_RE.match(line) or _ALT_POOL_RE.match(line)
        if match and match.group(1).upper() in allowed:
            key = match.group(1).upper()
            if key in pool:
                active = pool[key]
                continue
            active = {"key": key, "text": match.group(2).strip()}
            pool[key] = active
        elif active and line and not re.match(r"^(?:F|H|C)\s*→|^\d{1,2}\.", line):
            active["text"] = f"{active['text']} {line}".strip()
    return [pool[key] for key in sorted(pool)]


def _issues(questions: list[dict[str, Any]], expected: list[int]) -> list[dict[str, Any]]:
    numbers = [int(question["number"]) for question in questions]
    issues: list[dict[str, Any]] = []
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


def _deduplicate_questions(questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Prefer the real option-bearing marker when a cloze blank looks like ``16 .``.

    PDF text extraction places the blank number and its period on the same line
    as the surrounding passage.  That resembles a question marker, while the
    real question and its four options appear later in the same PDF.
    """

    selected: dict[int, dict[str, Any]] = {}
    for question in questions:
        number = int(question["number"])
        existing = selected.get(number)
        if existing is None:
            selected[number] = question
            continue
        candidate_score = (len(question.get("options") or []) >= 4, len(question.get("options") or []), bool(question.get("prompt")))
        existing_score = (len(existing.get("options") or []) >= 4, len(existing.get("options") or []), bool(existing.get("prompt")))
        if candidate_score > existing_score:
            selected[number] = question
    return list(selected.values())


def parse_kaoyan_document(
    pages: list[str],
    source_name: str = "Kaoyan English paper",
    answers: dict[int, str] | None = None,
    entries: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Parse a 52-question postgraduate English I/II paper."""

    del entries  # reserved for future MinerU image/bbox enrichment
    lines = _line_pairs(pages)
    answers = answers or {}
    section1_index = _find(lines, r"^Section\s+I\b.*Use\s+of\s+English")
    section2_index = _find(lines, r"^Section\s+II\b.*Reading\s+Comprehension")
    is_english_two = bool(re.search(r"english[_ -]?two|英语二", source_name, re.I))
    writing_index = _find(lines, r"^Section\s+(?:III|IV)\b.*Writing", max(section2_index + 1, 0))
    part_b_index = _find(lines, r"^Part\s+B\b", max(section2_index + 1, 0))
    part_c_index = _find(lines, r"^Part\s+C\b", max(part_b_index + 1, 0))
    if is_english_two:
        part_c_index = _find(lines, r"^Section\s+III\b.*Translation", max(part_b_index + 1, 0))
    if section1_index < 0:
        section1_index = 0
    if section2_index < 0:
        section2_index = len(lines)
    if part_b_index < 0:
        part_b_index = section2_index
    if part_c_index < 0:
        part_c_index = writing_index if writing_index >= 0 else len(lines)
    if writing_index < 0:
        writing_index = len(lines)

    sections: list[dict[str, Any]] = []
    blocks: list[dict[str, Any]] = []
    questions: list[dict[str, Any]] = []
    section1 = _section("Section I - Use of English", 0, lines[section1_index][1] if lines else 1)
    section2 = _section("Section II - Reading Comprehension", 1, lines[section2_index][1] if section2_index < len(lines) else 1)
    section_b = _section("Section II · Part B", 2, lines[part_b_index][1] if part_b_index < len(lines) else 1)
    section_c = _section("Section III - Translation" if is_english_two else "Section II · Part C 翻译", 3, lines[part_c_index][1] if part_c_index < len(lines) else 1)
    section_writing = _section("Section IV - Writing" if is_english_two else "Section III - Writing", 4, lines[writing_index][1] if writing_index < len(lines) else 1)
    sections.extend([section1, section2, section_b, section_c, section_writing])

    q1_index = next((index for index in range(section1_index, section2_index) if _question_marker(lines[index][0], set(range(1, 21)))), section2_index)
    first_block = _block(section1["id"], "passage", "\n".join(line for line, _page in lines[section1_index:q1_index]), len(blocks), section1["source_page"])
    if first_block["content"]:
        blocks.append(first_block)
    else:
        first_block = _block(section1["id"], "instruction", "Use of English", len(blocks), section1["source_page"])
        blocks.append(first_block)
    questions.extend(_parse_choice_questions(lines[section1_index:section2_index], set(range(1, 21)), section1["id"], first_block["id"], answers))

    reading_block = _block(section2["id"], "reading_passage", "\n".join(line for line, _page in lines[section2_index:part_b_index]), len(blocks), section2["source_page"])
    blocks.append(reading_block)
    questions.extend(_parse_choice_questions(lines[section2_index:part_b_index], set(range(21, 41)), section2["id"], reading_block["id"], answers))

    part_b_lines = lines[part_b_index:part_c_index]
    b_block = _block(section_b["id"], "passage", "\n".join(line for line, _page in part_b_lines), len(blocks), section_b["source_page"])
    blocks.append(b_block)
    pool = _labelled_pool(part_b_lines, "H")
    group = {"id": str(uuid4()), "label": "Part B 共用选项池", "options": pool, "source_page": section_b["source_page"]}
    questions.extend(
        _new_question(
            number,
            "shared_choice",
            f"请选择 Part B 第 {number} 题对应的选项。",
            section_b["id"],
            b_block["id"],
            section_b["source_page"],
            pool,
            group["id"],
            answers,
        )
        for number in range(41, 46)
    )

    part_c_lines = lines[part_c_index:writing_index]
    c_block = _block(section_c["id"], "passage", "\n".join(line for line, _page in part_c_lines), len(blocks), section_c["source_page"])
    blocks.append(c_block)
    if is_english_two:
        translation_marker = next(
            ((number, page, rest) for line, page in part_c_lines if (marker := _question_marker(line, {46})) for number, rest in [marker]),
            None,
        )
        if translation_marker:
            number, page, prompt = translation_marker
            marker_line_index = next(index for index, (line, _page) in enumerate(part_c_lines) if _question_marker(line, {46}))
            following = " ".join(line for line, _page in part_c_lines[marker_line_index + 1 :])
            questions.append(_new_question(number, "short_text", f"{prompt} {following}", section_c["id"], c_block["id"], page, answers=answers))
    else:
        current_short: tuple[int, int, str] | None = None
        for line, page in part_c_lines:
            markers = list(_SHORT_RE.finditer(line))
            if markers:
                prefix = line[: markers[0].start()].strip()
                if current_short and prefix:
                    current_short = (current_short[0], current_short[1], f"{current_short[2]} {prefix}".strip())
                for marker_index, marker in enumerate(markers):
                    if current_short:
                        number, first_page, prompt = current_short
                        questions.append(_new_question(number, "short_text", prompt, section_c["id"], c_block["id"], first_page, answers=answers))
                    end = markers[marker_index + 1].start() if marker_index + 1 < len(markers) else len(line)
                    current_short = (int(marker.group(1)), page, line[marker.end() : end].strip())
            elif current_short:
                current_short = (current_short[0], current_short[1], f"{current_short[2]} {line}".strip())
        if current_short:
            number, first_page, prompt = current_short
            questions.append(_new_question(number, "short_text", prompt, section_c["id"], c_block["id"], first_page, answers=answers))

    writing_lines = lines[writing_index:]
    current_writing: tuple[int, int, str] | None = None
    for line, page in writing_lines:
        marker = _question_marker(line, {51, 52} if not is_english_two else {47, 48})
        if marker:
            if current_writing:
                number, first_page, prompt = current_writing
                questions.append(_new_question(number, "long_text", prompt, section_writing["id"], None, first_page, answers=answers))
            current_writing = (marker[0], page, marker[1])
        elif current_writing:
            current_writing = (current_writing[0], current_writing[1], f"{current_writing[2]} {line}".strip())
    if current_writing:
        number, first_page, prompt = current_writing
        questions.append(_new_question(number, "long_text", prompt, section_writing["id"], None, first_page, answers=answers))

    questions = _deduplicate_questions(questions)
    questions.sort(key=lambda question: question["number"])
    for position, question in enumerate(questions):
        question["position"] = position
    expected = list(range(1, 49 if is_english_two else 53))
    return {
        "sections": sections,
        "blocks": blocks,
        "option_groups": [group],
        "questions": questions,
        "issues": _issues(questions, expected),
        "source_name": source_name,
    }


def parse_kaoyan_analysis_answers(text: str) -> dict[int, str]:
    """Extract objective answer letters from a Lazynote analysis PDF."""

    raw = text or ""
    matches = re.findall(r"【答案】\s*(?:\[\s*)?([A-G])\b", raw, re.I)
    answers = {number: letter.upper() for number, letter in zip(range(1, 41), matches[:40])}
    if len(matches) >= 45:
        answers.update({number: letter.upper() for number, letter in zip(range(41, 46), matches[40:45])})
        return answers

    for line in raw.splitlines():
        if "正确顺序" not in line:
            continue
        for match in re.finditer(r"(?:正确顺序\s+|→\s*)(4[1-5])\s*\.?\s*([A-H])\b", line, re.I):
            answers[int(match.group(1))] = match.group(2).upper()
    return answers
