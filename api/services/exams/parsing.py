from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any
from uuid import uuid4
from tools.pdf_to_markdown import (
    extract_text_layer,
    find_mineru,
    format_markdown,
    mineru_export,
    ocr_pages,
    prepare_mineru_text,
    native_document,
)

from .common import _clean_line, _json

def _table_text(body: str) -> str:
    rows: list[str] = []
    for raw_row in re.findall(r"<tr>(.*?)</tr>", body or "", flags=re.I | re.S):
        cells = [re.sub(r"<[^>]+>", "", cell).strip() for cell in re.findall(r"<td>(.*?)</td>", raw_row, flags=re.I | re.S)]
        if cells:
            rows.append(" ".join(cells))
    return "\n".join(rows)


def _new_section(title: str, position: int, page: int) -> dict[str, Any]:
    return {"id": str(uuid4()), "title": title, "instructions": "", "position": position, "source_page": page}


def _page_for_text(text: str, pages: list[str], fallback: int = 0) -> int:
    normalized = re.sub(r"\s+", " ", text or "").strip()
    if len(normalized) >= 18:
        probe = normalized[:40]
        for index, page in enumerate(pages):
            if probe[:24] in re.sub(r"\s+", " ", page):
                return index + 1
    return max(1, min(fallback or 1, len(pages))) if pages else 1


def _page_for_number(number: int, pages: list[str]) -> int:
    pattern = re.compile(rf"(?<!\d){number}\s*[.)]", re.I)
    for index, page in enumerate(pages):
        if pattern.search(page or "") or f"({number})" in (page or ""):
            return index + 1
    return 1


def _render_pages(source: Path, pages_dir: Path) -> int:
    native = native_document("render-all", source, pages_dir)
    if native is not None:
        return int(native.strip())
    if not shutil.which("pdftoppm"):
        return 0
    pages_dir.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        ["pdftoppm", "-png", "-r", "120", str(source), str(pages_dir / "page")],
        check=True,
        capture_output=True,
    )
    del result
    return len(list(pages_dir.glob("page-*.png")))


def _content_entries_from_bundle(bundle_dir: Path, source: Path) -> tuple[list[dict[str, Any]], list[str], str, str]:
    content_files = list(bundle_dir.rglob("*_content_list.json"))
    markdown_files = list(bundle_dir.rglob("*.md"))
    if content_files:
        raw = json.loads(max(content_files, key=lambda p: p.stat().st_size).read_text(encoding="utf-8"))
        entries = raw if isinstance(raw, list) else []
        pages: dict[int, list[str]] = {}
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            page = int(entry.get("page_idx") or 0)
            text = entry.get("text") or ""
            if entry.get("type") == "table":
                text = _table_text(str(entry.get("table_body") or ""))
            if text:
                pages.setdefault(page, []).append(str(text))
        page_texts = ["\n".join(pages.get(index, [])) for index in range(max(pages.keys(), default=-1) + 1)]
        raw_markdown = max(markdown_files, key=lambda p: p.stat().st_size).read_text(encoding="utf-8") if markdown_files else "\n".join(page_texts)
        markdown = format_markdown([prepare_mineru_text(raw_markdown)], source.stem)
        return entries, page_texts, markdown, "MinerU pipeline OCR"

    text_pages = extract_text_layer(source)
    mode = "text-layer"
    if not text_pages:
        text_pages = ocr_pages(source, 300, 6)
        mode = "OCR 300dpi psm6"
    entries = [
        {"type": "text", "text": page, "page_idx": index, "bbox": None}
        for index, page in enumerate(text_pages)
    ]
    return entries, text_pages, format_markdown(text_pages, source.stem), mode


def parse_exam_document(markdown: str, pages: list[str], entries: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Turn normalized Markdown into editable exam blocks/questions.

    The parser is intentionally conservative: it keeps uncertain text in the
    question instead of inventing content. Validation flags incomplete shapes
    for the review screen.
    """
    sections: list[dict[str, Any]] = []
    blocks: list[dict[str, Any]] = []
    questions: list[dict[str, Any]] = []
    option_group: dict[str, Any] | None = None
    current_section: dict[str, Any] | None = None
    current_block: dict[str, Any] | None = None
    current_question: dict[str, Any] | None = None
    pending_options: list[dict[str, str]] = []
    current_page = 0

    def source_for_number(number: int, fallback: int = 0) -> tuple[int, list[float] | None]:
        marker = re.compile(rf"(?<!\d){number}\s*[.)]|\({number}\)", re.I)
        for entry in entries or []:
            if not isinstance(entry, dict):
                continue
            searchable = f"{entry.get('text') or ''} {entry.get('table_body') or ''}"
            if marker.search(searchable):
                bbox = entry.get("bbox")
                return int(entry.get("page_idx") or 0) + 1, bbox if isinstance(bbox, list) else None
        return _page_for_number(number, pages) if pages else max(1, fallback or 1), None

    def ensure_section(title: str, page: int) -> dict[str, Any]:
        nonlocal current_section
        section = _new_section(title, len(sections), page)
        sections.append(section)
        current_section = section
        return section

    def flush_question() -> None:
        nonlocal current_question
        if not current_question:
            return
        current_question["prompt"] = re.sub(r"\s+", " ", current_question.get("prompt", "")).strip()
        number = int(current_question["number"])
        if 46 <= number <= 50:
            current_question["question_type"] = "short_text"
        elif 41 <= number <= 45:
            current_question["question_type"] = "shared_choice"
            if not current_question.get("options") and option_group:
                current_question["options"] = option_group["options"]
                current_question["option_group_id"] = option_group["id"]
        elif current_question.get("options"):
            current_question["question_type"] = "single_choice"
        else:
            current_question["question_type"] = "long_text" if number >= 51 else "single_choice"
        issues: list[str] = []
        if current_question["question_type"] in {"single_choice", "shared_choice"} and len(current_question.get("options") or []) < 4:
            issues.append("missing_options")
        if not current_question.get("prompt") and current_question["question_type"] not in {"single_choice", "shared_choice"}:
            issues.append("missing_prompt")
        current_question["issue_codes"] = issues
        current_question["confidence"] = 0.82 if issues else 0.97
        questions.append(current_question)
        current_question = None

    def add_block(text: str, block_type: str = "passage", image_path: str | None = None) -> None:
        nonlocal current_block
        text = _clean_line(text)
        if not text and not image_path:
            return
        block = {
            "id": str(uuid4()),
            "section_id": current_section["id"] if current_section else None,
            "block_type": block_type,
            "title": "",
            "content": text,
            "image_path": image_path,
            "source_page": _page_for_text(text, pages, current_page),
            "source_bbox": None,
            "position": len(blocks),
        }
        blocks.append(block)
        current_block = block

    def add_short_text_markers(line: str) -> bool:
        nonlocal current_page, current_question
        markers = list(re.finditer(r"\((4[6-9]|50)\)", line))
        if not markers:
            return False
        before = line[: markers[0].start()].strip()
        if before:
            add_block(before, "passage")
        for index, marker in enumerate(markers):
            flush_question()
            number = int(marker.group(1))
            end = markers[index + 1].start() if index + 1 < len(markers) else len(line)
            text = line[marker.end() : end].strip()
            current_page, source_bbox = source_for_number(number, current_page)
            current_question = {
                "id": str(uuid4()),
                "number": number,
                "question_type": "short_text",
                "prompt": text,
                "options": [],
                "section_id": current_section["id"] if current_section else None,
                "content_block_id": current_block["id"] if current_block else None,
                "option_group_id": None,
                "source_page": current_page,
                "source_bbox": source_bbox,
                "position": len(questions),
            }
            flush_question()
        return True

    for raw in markdown.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith(">"):
            continue
        current_page = _page_for_text(line, pages, current_page)
        if line.startswith("!["):
            match = re.search(r"\(([^)]+)\)", line)
            add_block("写作题配图", "image", match.group(1) if match else None)
            if current_question:
                current_question["content_block_id"] = current_block["id"] if current_block else None
            continue
        heading = re.match(r"^(#{2,3})\s+(.+)$", line)
        if heading:
            flush_question()
            title = heading.group(2).strip()
            section = ensure_section(title, current_page)
            if title.lower().startswith("directions"):
                section["instructions"] = title
            continue
        question_heading = re.match(r"^####\s*(\d{1,2})\.?\s*(.*)$", line)
        if question_heading:
            flush_question()
            number = int(question_heading.group(1))
            current_page, source_bbox = source_for_number(number, current_page)
            current_question = {
                "id": str(uuid4()),
                "number": number,
                "prompt": question_heading.group(2).strip(),
                "options": [],
                "section_id": current_section["id"] if current_section else None,
                "content_block_id": current_block["id"] if current_block else None,
                "option_group_id": None,
                "source_page": current_page,
                "source_bbox": source_bbox,
                "position": len(questions),
            }
            continue
        option = re.match(r"^-?\s*\[([A-G])\]\s*(.+)$", line, flags=re.I)
        if option:
            value = {"key": option.group(1).upper(), "text": option.group(2).strip()}
            if current_question:
                current_question.setdefault("options", []).append(value)
            else:
                pending_options.append(value)
            if len(pending_options) >= 7 and not option_group:
                option_group = {"id": str(uuid4()), "label": "Part B 选项池", "options": pending_options[:], "source_page": current_page}
                pending_options = []
            continue
        if add_short_text_markers(line):
            continue
        if current_question:
            if current_question["number"] in range(41, 46) and not current_question.get("prompt"):
                current_question["prompt"] = line
            else:
                current_question["prompt"] = f"{current_question.get('prompt', '')} {line}".strip()
        else:
            block_type = "instruction" if line.lower().startswith("directions") else "passage"
            add_block(line, block_type)

    flush_question()
    image_section = next((section for section in reversed(sections) if "Part B" in section["title"] or "Writing" in section["title"]), None)
    for entry in entries or []:
        if entry.get("type") != "image" or not entry.get("img_path"):
            continue
        blocks.append({
            "id": str(uuid4()),
            "section_id": image_section["id"] if image_section else None,
            "block_type": "image",
            "title": "试卷图片",
            "content": "",
            "image_path": entry.get("img_path"),
            "source_page": int(entry.get("page_idx") or 0) + 1,
            "source_bbox": entry.get("bbox"),
            "position": len(blocks),
        })
    if option_group:
        blocks.append({
            "id": str(uuid4()),
            "section_id": next((s["id"] for s in sections if "Part B" in s["title"]), None),
            "block_type": "option_group",
            "title": option_group["label"],
            "content": "\n".join(f"[{o['key']}] {o['text']}" for o in option_group["options"]),
            "image_path": None,
            "source_page": option_group["source_page"],
            "source_bbox": None,
            "position": len(blocks),
        })

    numbers = [int(question["number"]) for question in questions]
    issues: list[dict[str, Any]] = []
    for index, number in enumerate(numbers):
        if index and number <= numbers[index - 1]:
            issues.append({"code": "duplicate_or_out_of_order", "question_number": number, "message": "题号重复或顺序异常"})
        for code in _json(questions[index].get("issue_codes"), []):
            issues.append({"code": code, "question_number": number, "message": "题目结构需要确认"})
    return {"sections": sections, "blocks": blocks, "option_groups": [option_group] if option_group else [], "questions": questions, "issues": issues}
