from __future__ import annotations

import html
import json
import mimetypes
import re
import shutil
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from api import config, deps
from api.services.cet import parse_cet_answer_key, parse_cet_document
from api.services import exam_audio
from api.services.kaoyan import parse_kaoyan_document
from api.services.reading import STOPWORDS, lemma_candidates
from api.utils import normalize_term, now_iso, row_to_dict
from tools.pdf_to_markdown import (
    extract_text_layer,
    find_mineru,
    format_markdown,
    mineru_export,
    ocr_pages,
    prepare_mineru_text,
)


PARSER_VERSION = "exam-v1"
MAX_PAPER_BYTES = 50 * 1024 * 1024
MAX_ANSWER_BYTES = 20 * 1024 * 1024
_active_jobs: set[str] = set()
_jobs_lock = threading.Lock()
_EXAM_VOCAB_TARGETS = {
    "cet4": (config.CET4_WORD_BOOK_ID, "CET4"),
    "cet6": (config.CET6_WORD_BOOK_ID, "CET6"),
    "kaoyan": (config.KAOYAN_WORD_BOOK_ID, "考研"),
    "ielts": (config.IELTS_WORD_BOOK_ID, "雅思"),
}


def paper_dir(paper_id: str, user_id: str | None = None) -> Path:
    owner = re.sub(r"[^A-Za-z0-9_.-]", "_", user_id or "local")
    return deps.EXAM_DIR / owner / paper_id


def _json(value: Any, fallback: Any) -> Any:
    if value in (None, ""):
        return fallback
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return fallback


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _parse_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _clean_line(value: str) -> str:
    value = re.sub(r"\s+", " ", html.unescape(value or "")).strip()
    value = re.sub(r"^[-*]\s+", "", value)
    return value


_ENGLISH_WORD_PATTERN = re.compile(r"[A-Za-z]+(?:['’-][A-Za-z]+)*")


def _vocab_progress_context(conn, user_id: str | None = None) -> tuple[dict[str, set[tuple[str, str, int, int]]], dict[str, set[str]]]:
    """Load the user/book lookup tables once for a group of papers."""
    item_statuses: dict[str, set[tuple[str, str, int, int]]] = {}
    for row in conn.execute(
        """
        SELECT learning_items.text, learning_items.status, learning_items.priority,
               COALESCE(MAX(CASE WHEN item_skill_states.skill = 'reading' THEN item_skill_states.score ELSE 0 END), 0) AS reading_score,
               COALESCE(MAX(CASE WHEN item_skill_states.skill = 'reading' THEN item_skill_states.stability_level ELSE 0 END), 0) AS reading_stability
        FROM learning_items
        LEFT JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
        WHERE learning_items.user_id IS ? AND learning_items.item_type = 'word'
        GROUP BY learning_items.id
        """,
        (user_id,),
    ):
        term = normalize_term(row["text"])
        if term:
            item_statuses.setdefault(term, set()).add(
                (
                    row["status"] or "learning",
                    row["priority"] or "core",
                    int(row["reading_score"] or 0),
                    int(row["reading_stability"] or 0),
                )
            )

    book_terms: dict[str, set[str]] = {}
    for row in conn.execute("SELECT book_id,text FROM word_book_entries"):
        term = normalize_term(row["text"])
        if term:
            book_terms.setdefault(row["book_id"], set()).add(term)
    return item_statuses, book_terms


def _vocab_progress_for_texts(
    texts: list[str],
    item_statuses: dict[str, set[tuple[str, str, int, int]]],
    book_terms: dict[str, set[str]],
    exam_category: str | None = None,
) -> dict[str, Any]:
    """Calculate how much of one paper's unique vocabulary is in study."""

    vocabulary: dict[str, set[tuple[str, str, int, int]] | None] = {}
    for text in texts:
        for match in _ENGLISH_WORD_PATTERN.finditer(text):
            surface = match.group(0).lower().replace("’", "'")
            if surface in STOPWORDS:
                continue
            matched_term = surface if surface in item_statuses else next(
                (candidate for candidate in lemma_candidates(surface) if candidate in item_statuses),
                None,
            )
            vocabulary.setdefault(matched_term or surface, item_statuses.get(matched_term) if matched_term else None)

    total_words = len(vocabulary)
    learned_words = sum(
        1
        for statuses in vocabulary.values()
        if statuses and any(status != "archived" and priority != "skip" for status, priority, _score, _stability in statuses)
    )
    fully_mastered_words = sum(
        1
        for statuses in vocabulary.values()
        if statuses and any(status in {"internalized", "mastered"} for status, _priority, _score, _stability in statuses)
    )
    reading_mastered_words = sum(
        1
        for statuses in vocabulary.values()
        if statuses
        and any(
            status not in {"archived", "internalized", "mastered"}
            and priority != "skip"
            and reading_score >= 85
            and reading_stability >= 3
            for status, priority, reading_score, reading_stability in statuses
        )
    )
    kaoyan_terms = book_terms.get(config.KAOYAN_WORD_BOOK_ID, set())
    kaoyan_words = sum(
        1
        for term in vocabulary
        if term in kaoyan_terms or any(candidate in kaoyan_terms for candidate in lemma_candidates(term))
    )
    target_book_id, target_label = _EXAM_VOCAB_TARGETS.get(
        exam_category or "",
        (config.KAOYAN_WORD_BOOK_ID, "考研"),
    )
    target_terms = book_terms.get(target_book_id, set())
    target_words = sum(
        1
        for term in vocabulary
        if term in target_terms or any(candidate in target_terms for candidate in lemma_candidates(term))
    )
    return {
        "total_words": total_words,
        "learned_words": learned_words,
        "mastered_words": fully_mastered_words,
        "reading_mastered_words": reading_mastered_words,
        "fully_mastered_words": fully_mastered_words,
        "kaoyan_words": kaoyan_words,
        "learned_percent": round(learned_words * 100 / total_words, 1) if total_words else 0,
        "mastered_percent": round(fully_mastered_words * 100 / total_words, 1) if total_words else 0,
        "reading_mastered_percent": round(reading_mastered_words * 100 / total_words, 1) if total_words else 0,
        "fully_mastered_percent": round(fully_mastered_words * 100 / total_words, 1) if total_words else 0,
        "kaoyan_percent": round(kaoyan_words * 100 / total_words, 1) if total_words else 0,
        "coverage_book_id": target_book_id,
        "coverage_label": target_label,
        "coverage_words": target_words,
        "coverage_percent": round(target_words * 100 / total_words, 1) if total_words else 0,
    }


def _paper_vocab_texts(conn, paper_id: str) -> list[str]:
    """Collect all text-bearing fields used by the paper progress summary."""
    texts = [
        row["content"] or ""
        for row in conn.execute(
            "SELECT content FROM exam_content_blocks WHERE paper_id = ? ORDER BY position",
            (paper_id,),
        )
    ]
    question_rows = conn.execute(
        "SELECT prompt, options_json FROM exam_questions WHERE paper_id = ? ORDER BY position",
        (paper_id,),
    ).fetchall()
    for row in question_rows:
        texts.append(row["prompt"] or "")
        texts.extend(option.get("text", "") or "" for option in _json(row["options_json"], []) if isinstance(option, dict))
    for row in conn.execute("SELECT options_json FROM exam_option_groups WHERE paper_id = ?", (paper_id,)):
        texts.extend(option.get("text", "") or "" for option in _json(row["options_json"], []) if isinstance(option, dict))
    return texts


def paper_vocab_progress(conn, paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    """Calculate a paper's vocabulary progress while keeping the lookup scoped."""
    item_statuses, book_terms = _vocab_progress_context(conn, user_id)
    category = conn.execute("SELECT exam_category FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
    return _vocab_progress_for_texts(
        _paper_vocab_texts(conn, paper_id),
        item_statuses,
        book_terms,
        category["exam_category"] if category else None,
    )


def _table_text(body: str) -> str:
    rows: list[str] = []
    for raw_row in re.findall(r"<tr>(.*?)</tr>", body or "", flags=re.I | re.S):
        cells = [re.sub(r"<[^>]+>", "", cell).strip() for cell in re.findall(r"<td>(.*?)</td>", raw_row, flags=re.I | re.S)]
        if cells:
            rows.append(" ".join(cells))
    return "\n".join(rows)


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


def _render_pages(source: Path, pages_dir: Path) -> int:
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


def page_preview_path(paper_id: str, user_id: str | None, page_number: int) -> Path:
    """Return a cached preview, rendering just one page when needed."""

    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id)
    pages_dir = directory / "pages"
    candidates = list(pages_dir.glob(f"page-{page_number}.*")) + list(pages_dir.glob(f"page-{page_number:03d}.*"))
    if candidates:
        return candidates[0]
    if paper["total_pages"] and page_number > int(paper["total_pages"]):
        raise LookupError(page_number)
    if not shutil.which("pdftoppm"):
        raise LookupError(page_number)
    source = Path(paper["original_path"])
    if not source.exists():
        raise LookupError(page_number)
    pages_dir.mkdir(parents=True, exist_ok=True)
    target = pages_dir / f"page-{page_number}.png"
    subprocess.run(
        ["pdftoppm", "-f", str(page_number), "-l", str(page_number), "-png", "-r", "120", "-singlefile", str(source), str(target.with_suffix(""))],
        check=True,
        capture_output=True,
    )
    if not target.exists():
        raise LookupError(page_number)
    return target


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


def _new_section(title: str, position: int, page: int) -> dict[str, Any]:
    return {"id": str(uuid4()), "title": title, "instructions": "", "position": position, "source_page": page}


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


def _persist_parsed(conn, paper_id: str, parsed: dict[str, Any]) -> None:
    for table in ("exam_answers", "exam_questions", "exam_content_blocks", "exam_option_groups", "exam_sections"):
        if table == "exam_answers":
            continue
        conn.execute(f"DELETE FROM {table} WHERE paper_id = ?", (paper_id,))
    section_map = {section["id"]: str(uuid4()) for section in parsed["sections"]}
    group_map = {group["id"]: str(uuid4()) for group in parsed["option_groups"]}
    block_map = {block["id"]: str(uuid4()) for block in parsed["blocks"]}
    for section in parsed["sections"]:
        conn.execute(
            "INSERT INTO exam_sections (id,paper_id,title,instructions,position,source_page) VALUES (?,?,?,?,?,?)",
            (section_map[section["id"]], paper_id, section["title"], section.get("instructions"), section["position"], section.get("source_page")),
        )
    for group in parsed["option_groups"]:
        conn.execute(
            "INSERT INTO exam_option_groups (id,paper_id,label,options_json,source_page) VALUES (?,?,?,?,?)",
            (group_map[group["id"]], paper_id, group.get("label"), _dump(group.get("options", [])), group.get("source_page")),
        )
    for block in parsed["blocks"]:
        conn.execute(
            "INSERT INTO exam_content_blocks (id,paper_id,section_id,block_type,title,content,image_path,source_page,source_bbox,position) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (block_map[block["id"]], paper_id, section_map.get(block.get("section_id")), block["block_type"], block.get("title"), block["content"], block.get("image_path"), block.get("source_page"), _dump(block.get("source_bbox")) if block.get("source_bbox") else None, block["position"]),
        )
    for question in parsed["questions"]:
        issues = question.get("issue_codes", [])
        conn.execute(
            "INSERT INTO exam_questions (id,paper_id,section_id,content_block_id,option_group_id,number,question_type,prompt,options_json,correct_answer,answer_source,reference_answer,points,source_page,source_bbox,confidence,issue_codes,position) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (question["id"], paper_id, section_map.get(question.get("section_id")), block_map.get(question.get("content_block_id")), group_map.get(question.get("option_group_id")), question["number"], question["question_type"], question.get("prompt", ""), _dump(question.get("options", [])), question.get("correct_answer"), question.get("answer_source", "none"), question.get("reference_answer"), question.get("points"), question.get("source_page"), _dump(question.get("source_bbox")) if question.get("source_bbox") else None, question.get("confidence", 1), _dump(issues), question["position"]),
        )
    issue_count = len(parsed.get("issues", []))
    conn.execute(
        "UPDATE exam_papers SET status=?,parser_version=?,total_questions=?,last_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        ("needs_review" if issue_count else "ready", PARSER_VERSION, len(parsed["questions"]), _dump(parsed.get("issues", [])) if issue_count else None, paper_id),
    )
    exam_audio.refresh_audio_status(conn, paper_id)


def _job_row(conn, job_id: str):
    return conn.execute("SELECT * FROM exam_jobs WHERE id=?", (job_id,)).fetchone()


def _update_job(job_id: str, **values: Any) -> None:
    allowed = {"status", "stage", "progress", "error", "started_at", "finished_at"}
    values = {key: value for key, value in values.items() if key in allowed}
    if not values:
        return
    assignments = ", ".join(f"{key}=?" for key in values)
    with deps.connect() as conn:
        conn.execute(f"UPDATE exam_jobs SET {assignments},updated_at=CURRENT_TIMESTAMP WHERE id=?", (*values.values(), job_id))


def _update_paper_status(paper_id: str, status: str, last_error: Any = None, *, set_error: bool = False) -> None:
    """Keep the paper-level state useful to polling clients, not just the job row."""
    with deps.connect() as conn:
        if set_error:
            conn.execute(
                "UPDATE exam_papers SET status=?,last_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (status, _dump(last_error) if isinstance(last_error, (list, dict)) else last_error, paper_id),
            )
        else:
            conn.execute("UPDATE exam_papers SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (status, paper_id))


def _launch(job_id: str) -> None:
    with _jobs_lock:
        if job_id in _active_jobs:
            return
        _active_jobs.add(job_id)
    threading.Thread(target=_run_job, args=(job_id,), daemon=True).start()


def create_paper(user_id: str | None, title: str, original_name: str, payload: bytes) -> dict[str, Any]:
    paper_id = str(uuid4())
    directory = paper_dir(paper_id, user_id)
    directory.mkdir(parents=True, exist_ok=True)
    original_path = directory / "original.pdf"
    original_path.write_bytes(payload)
    job_id = str(uuid4())
    with deps.connect() as conn:
        conn.execute(
            "INSERT INTO exam_papers (id,user_id,title,original_name,original_path,status) VALUES (?,?,?,?,?,'queued')",
            (paper_id, user_id, title or Path(original_name).stem or "未命名试卷", original_name, str(original_path)),
        )
        conn.execute("INSERT INTO exam_jobs (id,paper_id,kind,status,stage,progress) VALUES (?,?,?,'queued','等待处理',0)", (job_id, paper_id, "paper_parse"))
    _launch(job_id)
    return paper_summary(paper_id, user_id)


def import_local_parsed_paper(
    source: Path,
    title: str,
    category: str,
    year: int | None,
    variant: str | None,
    pages: list[str],
    parsed: dict[str, Any],
    answers: dict[int, str] | None = None,
    paper_id: str | None = None,
) -> dict[str, Any]:
    """Persist a trusted local batch import without starting a background job."""

    source = source.resolve()
    with deps.connect() as conn:
        existing = None
        if paper_id:
            existing = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS NULL", (paper_id,)).fetchone()
        if not existing:
            existing = conn.execute(
                "SELECT id FROM exam_papers WHERE user_id IS NULL AND title=? ORDER BY created_at DESC LIMIT 1",
                (title,),
            ).fetchone()
        resolved_id = existing["id"] if existing else str(uuid4())
    directory = paper_dir(resolved_id)
    directory.mkdir(parents=True, exist_ok=True)
    original_path = directory / "original.pdf"
    if source != original_path.resolve():
        shutil.copyfile(source, original_path)
    entries = [{"type": "text", "text": page, "page_idx": index, "bbox": None} for index, page in enumerate(pages)]
    (directory / "converted.md").write_text(format_markdown(pages, source.stem), encoding="utf-8")
    (directory / "content_list.json").write_text(_dump(entries), encoding="utf-8")
    job_id = str(uuid4())
    with deps.connect() as conn:
        if existing:
            conn.execute(
                "UPDATE exam_papers SET title=?,original_name=?,original_path=?,status='queued',parser_version=NULL,total_questions=0,total_pages=?,answer_key_status='missing',last_error=NULL,exam_category=?,exam_year=?,exam_variant=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (title, source.name, str(original_path), len(pages), category, year, variant, resolved_id),
            )
        else:
            conn.execute(
                "INSERT INTO exam_papers (id,user_id,title,original_name,original_path,status,total_pages,answer_key_status,exam_category,exam_year,exam_variant) VALUES (?,NULL,?,?,?,'queued',?,'missing',?,?,?)",
                (resolved_id, title, source.name, str(original_path), len(pages), category, year, variant),
            )
        conn.execute(
            "INSERT INTO exam_jobs (id,paper_id,kind,status,stage,progress,started_at,finished_at) VALUES (?,?,?,'completed','批量导入完成',100,?,?)",
            (job_id, resolved_id, "paper_parse", now_iso(), now_iso()),
        )
        _persist_parsed(conn, resolved_id, parsed)
        conn.execute(
            "UPDATE exam_papers SET total_pages=?,exam_category=?,exam_year=?,exam_variant=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (len(pages), category, year, variant, resolved_id),
        )
        if answers:
            _apply_answer_key(conn, resolved_id, {"answers": answers, "raw_text": "批量导入附带答案"})
    return paper_summary(resolved_id)


def _run_paper_job(job_id: str, paper_id: str, source: Path) -> None:
    _update_job(job_id, status="running", stage="转换 PDF", progress=8, started_at=now_iso(), error=None)
    directory = source.parent
    bundle_dir = directory / "mineru"
    try:
        _update_paper_status(paper_id, "converting")
        mineru_bin = find_mineru()
        if mineru_bin:
            md_path = mineru_export(source, mineru_bin, bundle_dir)
            del md_path
        _update_job(job_id, stage="提取题目结构", progress=45)
        _update_paper_status(paper_id, "extracting")
        entries, pages, markdown, mode = _content_entries_from_bundle(bundle_dir, source)
        (directory / "converted.md").write_text(markdown, encoding="utf-8")
        (directory / "content_list.json").write_text(_dump(entries), encoding="utf-8")
        _update_job(job_id, stage="生成原页预览", progress=62)
        page_count = _render_pages(source, directory / "pages")
        _update_job(job_id, stage=f"后台校验（{mode}）", progress=78)
        _update_paper_status(paper_id, "validating")
        with deps.connect() as conn:
            paper = conn.execute("SELECT title,original_name FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
        paper_haystack = f"{paper['title'] if paper else ''} {paper['original_name'] if paper else ''}"
        if re.search(r"\bCET\s*[46]\b|[四六]级", paper_haystack, re.I):
            parsed = parse_cet_document(pages, paper_haystack)
            answer_key = {"answers": parse_cet_answer_key("\n".join(pages)), "raw_text": "\n".join(pages)}
        elif re.search(r"考研|kaoyan|english[_ -]?(?:one|two)|英语[（(]?[一二][）)]?", paper_haystack, re.I):
            parsed = parse_kaoyan_document(pages, paper_haystack, entries=entries)
            answer_key = None
        else:
            parsed = parse_exam_document(markdown, pages, entries)
            answer_key = None
        with deps.connect() as conn:
            _persist_parsed(conn, paper_id, parsed)
            conn.execute("UPDATE exam_papers SET total_pages=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (page_count or len(pages), paper_id))
            if answer_key and answer_key["answers"]:
                _apply_answer_key(conn, paper_id, answer_key)
        _update_job(job_id, status="completed", stage="处理完成", progress=100, finished_at=now_iso())
    except Exception as exc:
        with deps.connect() as conn:
            conn.execute("UPDATE exam_papers SET status='failed',last_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (str(exc), paper_id))
        _update_job(job_id, status="failed", stage="处理失败", progress=100, error=str(exc), finished_at=now_iso())


def _run_audio_job(job_id: str, paper_id: str) -> None:
    _update_job(job_id, status="running", stage="匹配真题听力音频", progress=8, started_at=now_iso(), error=None)
    try:
        with deps.connect() as conn:
            paper = conn.execute("SELECT user_id FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
            if not paper:
                raise LookupError(paper_id)
            exam_audio.mark_audio_syncing(conn, paper_id)
        _update_job(job_id, stage="下载并校验真实音频", progress=35)
        exam_audio.sync_paper_audio(paper_id, paper["user_id"] if paper else None)
        _update_job(job_id, status="completed", stage="听力音频已就绪", progress=100, finished_at=now_iso())
    except Exception as exc:
        with deps.connect() as conn:
            row = conn.execute("SELECT status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
            if row and row["status"] in {"ready", "needs_audio"}:
                conn.execute("UPDATE exam_papers SET status='needs_audio',last_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (str(exc), paper_id))
        _update_job(job_id, status="failed", stage="音频同步失败", progress=100, error=str(exc), finished_at=now_iso())


def _extract_answer_text(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in {".txt", ".md"}:
        return path.read_text(encoding="utf-8", errors="ignore")
    if suffix == ".pdf":
        pages = extract_text_layer(path)
        return "\n".join(pages) if pages else "\n".join(ocr_pages(path, 240, 6))
    if shutil.which("tesseract"):
        return subprocess.run(["tesseract", str(path), "stdout", "-l", "eng", "--psm", "6"], check=True, capture_output=True, text=True).stdout
    raise RuntimeError("找不到 Tesseract，无法识别图片答案")


def parse_answer_key(text: str) -> dict[str, Any]:
    answers: dict[int, str] = {}
    for match in re.finditer(r"(?<!\d)(\d{1,3})\s*[\.)：:]?\s*([A-G])\b", text or "", flags=re.I):
        answers[int(match.group(1))] = match.group(2).upper()
    return {"answers": answers, "raw_text": text or ""}


def _apply_answer_key(conn, paper_id: str, parsed: dict[str, Any]) -> None:
    answers = parsed.get("answers", {})
    rows = conn.execute("SELECT id,number,question_type,answer_source FROM exam_questions WHERE paper_id=?", (paper_id,)).fetchall()
    numbers = {row["number"] for row in rows}
    for row in rows:
        if row["number"] in answers and row["question_type"] in {"single_choice", "shared_choice"} and row["answer_source"] != "manual":
            conn.execute("UPDATE exam_questions SET correct_answer=?,answer_source='uploaded' WHERE id=?", (answers[row["number"]], row["id"]))
    unknown = sorted(number for number in answers if number not in numbers)
    objective_rows = conn.execute(
        "SELECT number,correct_answer FROM exam_questions WHERE paper_id=? AND question_type IN ('single_choice','shared_choice')",
        (paper_id,),
    ).fetchall()
    missing = sorted(row["number"] for row in objective_rows if not row["correct_answer"])
    if not answers:
        answer_status = "invalid"
    elif missing:
        answer_status = "partial"
    else:
        answer_status = "ready"
    answer_issues: dict[str, Any] = {}
    if unknown:
        answer_issues["answer_key_unknown_numbers"] = unknown
    if missing:
        answer_issues["answer_key_missing_numbers"] = missing
    paper = conn.execute("SELECT status,last_error FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
    existing_issues = _json(paper["last_error"], []) if paper and paper["status"] == "needs_review" else []
    if isinstance(existing_issues, list) and answer_issues:
        existing_issues.append({"code": "answer_key_mismatch", "message": answer_issues})
        paper_error: Any = existing_issues
    elif paper and paper["status"] == "needs_review":
        paper_error = existing_issues
    else:
        paper_error = answer_issues or None
    conn.execute("UPDATE exam_papers SET answer_key_status=?,last_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (answer_status, _dump(paper_error) if isinstance(paper_error, (list, dict)) else paper_error, paper_id))
    _refresh_attempt_grades(conn, paper_id)


def _refresh_attempt_grades(conn, paper_id: str) -> None:
    """Apply a newly uploaded/manual key to already submitted answers."""
    rows = conn.execute(
        """
        SELECT a.id AS answer_id,a.answer_json,a.submitted_at,q.question_type,q.correct_answer,t.id AS attempt_id,t.status AS attempt_status
        FROM exam_answers a
        JOIN exam_attempts t ON t.id=a.attempt_id
        JOIN exam_questions q ON q.id=a.question_id
        WHERE t.paper_id=? AND a.submitted_at IS NOT NULL
        """,
        (paper_id,),
    ).fetchall()
    for row in rows:
        if row["question_type"] not in {"single_choice", "shared_choice"} or not row["correct_answer"]:
            continue
        answer = _json(row["answer_json"], {}).get("value", "")
        is_correct, feedback = _grade_question(row, answer)
        conn.execute("UPDATE exam_answers SET is_correct=?,feedback=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (is_correct, feedback, row["answer_id"]))
    for attempt in conn.execute("SELECT id FROM exam_attempts WHERE paper_id=? AND status='submitted'", (paper_id,)).fetchall():
        result_rows = conn.execute("SELECT is_correct FROM exam_answers WHERE attempt_id=? AND is_correct IS NOT NULL", (attempt["id"],)).fetchall()
        graded = len(result_rows)
        correct = sum(int(result["is_correct"] or 0) for result in result_rows)
        unanswered = conn.execute("SELECT COUNT(*) FROM exam_answers WHERE attempt_id=? AND submitted_at IS NOT NULL AND answer_json=?", (attempt["id"], _dump({"value": ""}))).fetchone()[0]
        conn.execute("UPDATE exam_attempts SET correct_count=?,graded_count=?,unanswered_count=?,score=? WHERE id=?", (correct, graded, unanswered, (correct / graded * 100) if graded else None, attempt["id"]))


def create_answer_source(paper_id: str, user_id: str | None, original_name: str, payload: bytes | None, raw_text: str | None) -> dict[str, Any]:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id)
    source_path: Path | None = None
    if payload is not None:
        source_path = directory / f"answer-source-{uuid4().hex}{Path(original_name).suffix.lower()}"
        source_path.write_bytes(payload)
    source_id = str(uuid4())
    job_id = str(uuid4())
    with deps.connect() as conn:
        conn.execute("INSERT INTO exam_answer_sources (id,paper_id,source_type,original_name,file_path,raw_text) VALUES (?,?,?,?,?,?)", (source_id, paper_id, "text" if raw_text is not None else "file", original_name, str(source_path) if source_path else None, raw_text))
        conn.execute("INSERT INTO exam_jobs (id,paper_id,kind,status,stage,progress) VALUES (?,?,?,'queued','等待解析答案',0)", (job_id, paper_id, "answer_key"))
        conn.execute("UPDATE exam_papers SET answer_key_status='processing',updated_at=CURRENT_TIMESTAMP WHERE id=?", (paper_id,))
    if raw_text is not None:
        _launch(job_id)
    else:
        _launch(job_id)
    return paper_summary(paper_id, user_id)


def _run_answer_job(job_id: str, paper_id: str, source_row: dict[str, Any]) -> None:
    _update_job(job_id, status="running", stage="读取答案", progress=25, started_at=now_iso(), error=None)
    try:
        text = source_row.get("raw_text")
        if text is None:
            text = _extract_answer_text(Path(source_row["file_path"]))
        parsed = parse_answer_key(text)
        _update_job(job_id, stage="匹配题号", progress=75)
        with deps.connect() as conn:
            _apply_answer_key(conn, paper_id, parsed)
            conn.execute("UPDATE exam_answer_sources SET raw_text=? WHERE id=?", (text, source_row["id"]))
        _update_job(job_id, status="completed", stage="答案已就绪", progress=100, finished_at=now_iso())
    except Exception as exc:
        with deps.connect() as conn:
            conn.execute("UPDATE exam_papers SET answer_key_status='failed',last_error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (str(exc), paper_id))
        _update_job(job_id, status="failed", stage="答案解析失败", progress=100, error=str(exc), finished_at=now_iso())


def _run_job(job_id: str) -> None:
    try:
        with deps.connect() as conn:
            job = _job_row(conn, job_id)
            if not job:
                return
            paper = conn.execute("SELECT * FROM exam_papers WHERE id=?", (job["paper_id"],)).fetchone()
            source = conn.execute("SELECT * FROM exam_answer_sources WHERE paper_id=? ORDER BY created_at DESC LIMIT 1", (job["paper_id"],)).fetchone()
        if job["kind"] == "answer_key" and source:
            _run_answer_job(job_id, job["paper_id"], dict(source))
        elif job["kind"] == "audio_sync":
            _run_audio_job(job_id, job["paper_id"])
        elif paper:
            _run_paper_job(job_id, job["paper_id"], Path(paper["original_path"]))
    finally:
        with _jobs_lock:
            _active_jobs.discard(job_id)


def resume_jobs() -> None:
    with deps.connect() as conn:
        rows = conn.execute("SELECT id FROM exam_jobs WHERE status IN ('queued','running') ORDER BY created_at").fetchall()
        for row in rows:
            conn.execute("UPDATE exam_jobs SET status='queued',stage='等待恢复',updated_at=CURRENT_TIMESTAMP WHERE id=?", (row["id"],))
    for row in rows:
        _launch(row["id"])


def get_paper_row(paper_id: str, user_id: str | None = None):
    with deps.connect() as conn:
        return conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()


def _serialize_question(row) -> dict[str, Any]:
    return {
        "id": row["id"], "number": row["number"], "question_type": row["question_type"], "prompt": row["prompt"],
        "options": _json(row["options_json"], []), "correct_answer": row["correct_answer"], "answer_source": row["answer_source"], "reference_answer": row["reference_answer"],
        "points": row["points"], "source_page": row["source_page"], "source_bbox": _json(row["source_bbox"], None),
        "confidence": row["confidence"], "issue_codes": _json(row["issue_codes"], []), "section_id": row["section_id"],
        "content_block_id": row["content_block_id"], "option_group_id": row["option_group_id"],
    }


def _audio_fields(conn, paper_id: str, *, include_assets: bool = False) -> dict[str, Any]:
    status = exam_audio.refresh_audio_status(conn, paper_id)
    summary = exam_audio.audio_summary(conn, paper_id)
    current_status = conn.execute("SELECT status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()["status"]
    fields: dict[str, Any] = {
        "status": current_status,
        "audio_status": status,
        "audio_required": summary["required"],
        "audio_required_count": summary["required_count"],
        "audio_ready_count": summary["ready_count"],
    }
    if include_assets:
        fields["audio_assets"] = summary["assets"]
    return fields


def serialize_paper(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        audio_fields = _audio_fields(conn, paper_id, include_assets=True)
        vocab_progress = paper_vocab_progress(conn, paper_id, user_id)
        sections = [dict(row) for row in conn.execute("SELECT * FROM exam_sections WHERE paper_id=? ORDER BY position", (paper_id,))]
        blocks = [dict(row) for row in conn.execute("SELECT * FROM exam_content_blocks WHERE paper_id=? ORDER BY position", (paper_id,))]
        for block in blocks:
            block["source_bbox"] = _json(block.get("source_bbox"), None)
            if block.get("image_path"):
                block["image_url"] = f"/api/exams/{paper_id}/assets/{Path(block['image_path']).name}"
        groups = [dict(row) for row in conn.execute("SELECT * FROM exam_option_groups WHERE paper_id=?", (paper_id,))]
        for group in groups:
            group["options"] = _json(group.pop("options_json"), [])
        questions = [_serialize_question(row) for row in conn.execute("SELECT * FROM exam_questions WHERE paper_id=? ORDER BY position", (paper_id,))]
        persisted_assets = {Path(block["image_path"]).name for block in blocks if block.get("image_path")}
        manifest_path = Path(paper["original_path"]).parent / "content_list.json" if paper["original_path"] else None
        if manifest_path and manifest_path.exists():
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                manifest = []
            for entry in (manifest if isinstance(manifest, list) else []):
                image_path = entry.get("img_path") if isinstance(entry, dict) and entry.get("type") == "image" else None
                if not image_path or Path(image_path).name in persisted_assets:
                    continue
                image_page = int(entry.get("page_idx") or 0) + 1
                writing_questions = [question for question in questions if question["question_type"] == "long_text"]
                writing_question = next(
                    (question for question in reversed(writing_questions) if question.get("source_page") in {image_page, image_page - 1}),
                    writing_questions[-1] if writing_questions else None,
                )
                blocks.append({
                    "id": f"manifest-image-{Path(image_path).name}",
                    "paper_id": paper_id,
                    "section_id": writing_question.get("section_id") if writing_question else None,
                    "block_type": "image",
                    "title": "写作题配图",
                    "content": "",
                    "image_path": image_path,
                    "image_url": f"/api/exams/{paper_id}/assets/{Path(image_path).name}",
                    "source_page": image_page,
                    "source_bbox": entry.get("bbox") if isinstance(entry.get("bbox"), list) else None,
                    "position": len(blocks),
                    "created_at": None,
                })
        supplemental_writing_images = sorted(
            path for path in (manifest_path.parent.glob("writing-chart-*") if manifest_path else [])
            if path.is_file() and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
        )
        if supplemental_writing_images:
            writing_questions = [question for question in questions if question["question_type"] == "long_text"]
            if writing_questions:
                writing_question = writing_questions[-1]
                for image_path in supplemental_writing_images:
                    if image_path.name in persisted_assets or any(block.get("image_path") == image_path.name for block in blocks):
                        continue
                    blocks.append({
                        "id": f"supplemental-image-{image_path.name}",
                        "paper_id": paper_id,
                        "section_id": writing_question.get("section_id"),
                        "block_type": "image",
                        "title": "写作题配图",
                        "content": "",
                        "image_path": image_path.name,
                        "image_url": f"/api/exams/{paper_id}/assets/{image_path.name}",
                        "source_page": writing_question.get("source_page"),
                        "source_bbox": None,
                        "position": len(blocks),
                        "created_at": None,
                    })
        jobs = [dict(row) for row in conn.execute("SELECT * FROM exam_jobs WHERE paper_id=? ORDER BY created_at DESC, rowid DESC LIMIT 5", (paper_id,))]
        latest_attempt = conn.execute("SELECT id,mode,status,started_at,submitted_at,score,correct_count,graded_count FROM exam_attempts WHERE paper_id=? AND user_id IS ? ORDER BY created_at DESC LIMIT 1", (paper_id, user_id)).fetchone()
        issues = _json(paper["last_error"], []) if paper["status"] == "needs_review" else []
        return {
            **dict(paper), "is_learning": bool(paper["is_learning"]), **audio_fields, "original_path": None, "original_url": f"/api/exams/{paper_id}/source", "sections": sections,
            "blocks": blocks, "option_groups": groups, "questions": questions, "jobs": jobs, "issues": issues,
            "latest_job": jobs[0] if jobs else None, "latest_attempt": dict(latest_attempt) if latest_attempt else None,
            "vocab_progress": vocab_progress,
        }


def paper_summary(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        audio_fields = _audio_fields(conn, paper_id)
        vocab_progress = paper_vocab_progress(conn, paper_id, user_id)
        latest_job = conn.execute("SELECT * FROM exam_jobs WHERE paper_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (paper_id,)).fetchone()
        latest_attempt = conn.execute("SELECT id,mode,status,started_at,submitted_at,score,correct_count,graded_count FROM exam_attempts WHERE paper_id=? AND user_id IS ? ORDER BY created_at DESC LIMIT 1", (paper_id, user_id)).fetchone()
        return {**dict(paper), "is_learning": bool(paper["is_learning"]), **audio_fields, "original_path": None, "question_count": paper["total_questions"], "latest_job": dict(latest_job) if latest_job else None, "latest_attempt": dict(latest_attempt) if latest_attempt else None, "vocab_progress": vocab_progress}


def set_completion(paper_id: str, user_id: str | None, completed: bool) -> dict[str, Any]:
    """Set the user's explicit completion marker for a paper."""

    if not get_paper_row(paper_id, user_id):
        raise LookupError(paper_id)
    status = "completed" if completed else "not_started"
    with deps.connect() as conn:
        conn.execute(
            "UPDATE exam_papers SET completion_status=?,completed_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id IS ?",
            (status, now_iso() if completed else None, paper_id, user_id),
        )
    return paper_summary(paper_id, user_id)


def set_learning(paper_id: str, user_id: str | None, started: bool) -> dict[str, Any]:
    """Set the user's explicit learning-scope marker for a paper."""

    if not get_paper_row(paper_id, user_id):
        raise LookupError(paper_id)
    with deps.connect() as conn:
        conn.execute(
            "UPDATE exam_papers SET is_learning=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id IS ?",
            (1 if started else 0, paper_id, user_id),
        )
    return paper_summary(paper_id, user_id)


def _batch_paper_vocab_progress(
    conn,
    paper_ids: list[str],
    user_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Calculate progress for multiple papers with one shared lookup context."""
    if not paper_ids:
        return {}
    placeholders = ",".join("?" for _ in paper_ids)
    vocab_texts = {paper_id: [] for paper_id in paper_ids}
    for row in conn.execute(
        f"SELECT paper_id,content FROM exam_content_blocks WHERE paper_id IN ({placeholders}) ORDER BY paper_id,position",
        paper_ids,
    ):
        vocab_texts[row["paper_id"]].append(row["content"] or "")
    for row in conn.execute(
        f"SELECT paper_id,prompt,options_json FROM exam_questions WHERE paper_id IN ({placeholders}) ORDER BY paper_id,position",
        paper_ids,
    ):
        vocab_texts[row["paper_id"]].append(row["prompt"] or "")
        vocab_texts[row["paper_id"]].extend(
            option.get("text", "") or ""
            for option in _json(row["options_json"], [])
            if isinstance(option, dict)
        )
    for row in conn.execute(
        f"SELECT paper_id,options_json FROM exam_option_groups WHERE paper_id IN ({placeholders})",
        paper_ids,
    ):
        vocab_texts[row["paper_id"]].extend(
            option.get("text", "") or ""
            for option in _json(row["options_json"], [])
            if isinstance(option, dict)
        )
    item_statuses, book_terms = _vocab_progress_context(conn, user_id)
    categories = {
        row["id"]: row["exam_category"]
        for row in conn.execute(
            f"SELECT id,exam_category FROM exam_papers WHERE id IN ({placeholders})",
            paper_ids,
        )
    }
    return {
        paper_id: _vocab_progress_for_texts(vocab_texts[paper_id], item_statuses, book_terms, categories.get(paper_id))
        for paper_id in paper_ids
    }


def list_papers(user_id: str | None = None, include_vocab_progress: bool = True) -> list[dict[str, Any]]:
    with deps.connect() as conn:
        papers = conn.execute(
            "SELECT * FROM exam_papers WHERE user_id IS ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        if not papers:
            return []

        paper_ids = [paper["id"] for paper in papers]
        for paper_id in paper_ids:
            exam_audio.refresh_audio_status(conn, paper_id)
        audio_by_paper = exam_audio.required_audio_statuses(conn, paper_ids)
        placeholders = ",".join("?" for _ in paper_ids)
        progress_by_paper = _batch_paper_vocab_progress(conn, paper_ids, user_id) if include_vocab_progress else {}
        latest_jobs: dict[str, dict[str, Any]] = {}
        for row in conn.execute(
            f"SELECT * FROM exam_jobs WHERE paper_id IN ({placeholders}) ORDER BY created_at DESC,rowid DESC",
            paper_ids,
        ):
            latest_jobs.setdefault(row["paper_id"], dict(row))
        latest_attempts: dict[str, dict[str, Any]] = {}
        for row in conn.execute(
            f"""SELECT id,paper_id,mode,status,started_at,submitted_at,score,correct_count,graded_count
                FROM exam_attempts
                WHERE paper_id IN ({placeholders}) AND user_id IS ?
                ORDER BY created_at DESC,rowid DESC""",
            [*paper_ids, user_id],
        ):
            latest_attempts.setdefault(row["paper_id"], dict(row))

        summaries: list[dict[str, Any]] = []
        for paper in papers:
            paper_id = paper["id"]
            summary = {
                **dict(paper),
                "is_learning": bool(paper["is_learning"]),
                "status": conn.execute("SELECT status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()["status"],
                "audio_status": audio_by_paper[paper_id]["status"],
                "audio_required": bool(audio_by_paper[paper_id]["required_count"]),
                "audio_required_count": audio_by_paper[paper_id]["required_count"],
                "audio_ready_count": audio_by_paper[paper_id]["ready_count"],
                "original_path": None,
                "question_count": paper["total_questions"],
                "latest_job": latest_jobs.get(paper_id),
                "latest_attempt": latest_attempts.get(paper_id),
            }
            if include_vocab_progress:
                summary["vocab_progress"] = progress_by_paper[paper_id]
            summaries.append(summary)
        return summaries


def list_paper_vocab_progress(user_id: str | None = None) -> dict[str, dict[str, Any]]:
    with deps.connect() as conn:
        paper_ids = [
            row["id"]
            for row in conn.execute(
                "SELECT id FROM exam_papers WHERE user_id IS ? ORDER BY created_at DESC",
                (user_id,),
            )
        ]
        return _batch_paper_vocab_progress(conn, paper_ids, user_id)


def _annotation_row(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "user_id": row["user_id"],
        "section_id": row["section_id"],
        "content_block_id": row["content_block_id"],
        "question_id": row["question_id"],
        "start_offset": row["start_offset"],
        "end_offset": row["end_offset"],
        "selected_text": row["selected_text"],
        "color": row["color"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_annotations(paper_id: str, user_id: str | None = None) -> list[dict[str, Any]]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        rows = conn.execute(
            "SELECT * FROM exam_annotations WHERE paper_id=? AND user_id IS ? ORDER BY created_at, rowid",
            (paper_id, user_id),
        ).fetchall()
        return [_annotation_row(row) for row in rows]


def create_annotation(paper_id: str, user_id: str | None, values: dict[str, Any]) -> dict[str, Any]:
    if values["end_offset"] <= values["start_offset"]:
        raise ValueError("批注范围无效")
    selected_text = values["selected_text"].strip()
    if not selected_text:
        raise ValueError("批注内容不能为空")
    question_id = values.get("question_id") or None
    with deps.connect() as conn:
        paper = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        block = conn.execute(
            "SELECT id,section_id FROM exam_content_blocks WHERE id=? AND paper_id=?",
            (values["content_block_id"], paper_id),
        ).fetchone()
        if not paper or not block:
            raise LookupError(paper_id)
        if question_id:
            question = conn.execute("SELECT id FROM exam_questions WHERE id=? AND paper_id=?", (question_id, paper_id)).fetchone()
            if not question:
                raise LookupError(question_id)
        annotation_id = str(uuid4())
        conn.execute(
            """
            INSERT INTO exam_annotations
              (id,paper_id,user_id,section_id,content_block_id,question_id,start_offset,end_offset,selected_text,color)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            """,
            (
                annotation_id,
                paper_id,
                user_id,
                values.get("section_id") or block["section_id"],
                values["content_block_id"],
                question_id,
                values["start_offset"],
                values["end_offset"],
                selected_text,
                values.get("color") or "yellow",
            ),
        )
        return _annotation_row(conn.execute("SELECT * FROM exam_annotations WHERE id=?", (annotation_id,)).fetchone())


def update_annotation(paper_id: str, annotation_id: str, user_id: str | None, values: dict[str, Any]) -> dict[str, Any]:
    values = {**values}
    if "question_id" in values:
        values["question_id"] = values["question_id"] or None
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT * FROM exam_annotations WHERE id=? AND paper_id=? AND user_id IS ?",
            (annotation_id, paper_id, user_id),
        ).fetchone()
        if not row:
            raise LookupError(annotation_id)
        if "question_id" in values and values["question_id"]:
            question = conn.execute("SELECT id FROM exam_questions WHERE id=? AND paper_id=?", (values["question_id"], paper_id)).fetchone()
            if not question:
                raise LookupError(values["question_id"])
        if not values:
            return _annotation_row(row)
        assignments = ",".join(f"{key}=?" for key in values)
        conn.execute(
            f"UPDATE exam_annotations SET {assignments},updated_at=CURRENT_TIMESTAMP WHERE id=? AND paper_id=? AND user_id IS ?",
            (*values.values(), annotation_id, paper_id, user_id),
        )
        return _annotation_row(conn.execute("SELECT * FROM exam_annotations WHERE id=?", (annotation_id,)).fetchone())


def delete_annotation(paper_id: str, annotation_id: str, user_id: str | None = None) -> None:
    with deps.connect() as conn:
        result = conn.execute(
            "DELETE FROM exam_annotations WHERE id=? AND paper_id=? AND user_id IS ?",
            (annotation_id, paper_id, user_id),
        )
        if result.rowcount == 0:
            raise LookupError(annotation_id)


def retry_paper(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    job_id = str(uuid4())
    with deps.connect() as conn:
        conn.execute("UPDATE exam_papers SET status='queued',last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?", (paper_id,))
        conn.execute("INSERT INTO exam_jobs (id,paper_id,kind,status,stage,progress) VALUES (?,?,?,'queued','等待重试',0)", (job_id, paper_id, "paper_parse"))
    _launch(job_id)
    return paper_summary(paper_id, user_id)


def sync_audio(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    if paper["exam_category"] not in exam_audio.CET_CATEGORIES:
        raise ValueError("只有 CET4/CET6 试卷需要同步听力音频")
    already_running = False
    with deps.connect() as conn:
        existing = conn.execute(
            "SELECT id FROM exam_jobs WHERE paper_id=? AND kind='audio_sync' AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1",
            (paper_id,),
        ).fetchone()
        if existing:
            already_running = True
        else:
            job_id = str(uuid4())
            exam_audio.mark_audio_syncing(conn, paper_id)
            conn.execute(
                "INSERT INTO exam_jobs (id,paper_id,kind,status,stage,progress) VALUES (?,?,?,'queued','等待同步听力',0)",
                (job_id, paper_id, "audio_sync"),
            )
    if already_running:
        return paper_summary(paper_id, user_id)
    _launch(job_id)
    return paper_summary(paper_id, user_id)


def get_audio(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        status = exam_audio.refresh_audio_status(conn, paper_id)
        summary = exam_audio.audio_summary(conn, paper_id)
        summary["paper_id"] = paper_id
        summary["status"] = status
        return summary


def latest_job(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    get_paper_row(paper_id, user_id)
    with deps.connect() as conn:
        row = conn.execute("SELECT * FROM exam_jobs WHERE paper_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (paper_id,)).fetchone()
        if not row:
            return {"paper_id": paper_id, "status": "idle", "progress": 100, "stage": "无任务"}
        return dict(row) | {"paper_id": paper_id}


def update_question(paper_id: str, question_id: str, user_id: str | None, patch: dict[str, Any]) -> dict[str, Any]:
    get_paper_row(paper_id, user_id)
    allowed = {"prompt", "question_type", "options_json", "correct_answer", "reference_answer", "points", "issue_codes"}
    values = {key: value for key, value in patch.items() if key in allowed}
    if "options" in patch:
        values["options_json"] = _dump(patch["options"])
    if "correct_answer" in patch:
        values["answer_source"] = "manual" if patch["correct_answer"] else "none"
    if "issue_codes" in patch:
        values["issue_codes"] = _dump(patch["issue_codes"])
    if not values:
        raise ValueError("没有可更新的题目字段")
    with deps.connect() as conn:
        result = conn.execute("UPDATE exam_questions SET " + ",".join(f"{key}=?" for key in values) + " WHERE id=? AND paper_id=?", (*values.values(), question_id, paper_id))
        if result.rowcount != 1:
            raise LookupError(question_id)
        remaining = conn.execute("SELECT COUNT(*) FROM exam_questions WHERE paper_id=? AND issue_codes NOT IN ('[]','')", (paper_id,)).fetchone()[0]
        if remaining == 0:
            conn.execute("UPDATE exam_papers SET status='ready',last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?", (paper_id,))
        exam_audio.refresh_audio_status(conn, paper_id)
    return serialize_paper(paper_id, user_id)


def _attempt_expired(attempt) -> bool:
    if not attempt or attempt["mode"] != "mock" or not attempt["duration_seconds"] or attempt["status"] != "in_progress":
        return False
    started = attempt["started_at"]
    try:
        value = datetime.fromisoformat(started.replace("Z", "+00:00"))
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - value).total_seconds() >= int(attempt["duration_seconds"])
    except (TypeError, ValueError):
        return False


def start_attempt(paper_id: str, user_id: str | None, mode: str, duration_seconds: int | None, fresh: bool = False) -> dict[str, Any]:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    if paper["exam_category"] in exam_audio.CET_CATEGORIES and paper["audio_status"] != exam_audio.AUDIO_READY:
        raise ValueError("听力真题音频尚未准备完成，音频就绪后才能开始答题")
    if paper["status"] != "ready":
        raise ValueError("试卷仍有题目需要校对，完成校对后才能开始")
    with deps.connect() as conn:
        if not fresh:
            existing = conn.execute("SELECT id FROM exam_attempts WHERE paper_id=? AND user_id IS ? AND mode=? AND status='in_progress' ORDER BY created_at DESC LIMIT 1", (paper_id, user_id, mode)).fetchone()
            if existing:
                return get_attempt(existing["id"], user_id)
        attempt_id = str(uuid4())
        conn.execute("INSERT INTO exam_attempts (id,paper_id,user_id,mode,duration_seconds) VALUES (?,?,?,?,?)", (attempt_id, paper_id, user_id, mode, duration_seconds if mode == "mock" else None))
        conn.execute(
            "UPDATE exam_papers SET completion_status='in_progress',updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id IS ? AND completion_status != 'completed'",
            (paper_id, user_id),
        )
    return get_attempt(attempt_id, user_id)


def get_attempt(attempt_id: str, user_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=? AND user_id IS ?", (attempt_id, user_id)).fetchone()
        if not attempt:
            raise LookupError(attempt_id)
        if _attempt_expired(attempt):
            _submit_locked(conn, attempt_id)
            attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=?", (attempt_id,)).fetchone()
        answers = [dict(row) for row in conn.execute("SELECT * FROM exam_answers WHERE attempt_id=?", (attempt_id,))]
        for answer in answers:
            answer["answer"] = _json(answer.pop("answer_json"), {"value": ""}).get("value", "")
        audio_plays = [
            {"audio_asset_id": row["audio_asset_id"], "scope_key": row["scope_key"], "played_at": row["played_at"]}
            for row in conn.execute("SELECT audio_asset_id,scope_key,played_at FROM exam_attempt_audio_plays WHERE attempt_id=? ORDER BY played_at,rowid", (attempt_id,))
        ]
        return {**dict(attempt), "answers": answers, "audio_plays": audio_plays}


def save_answer(attempt_id: str, question_id: str, user_id: str | None, answer: str) -> dict[str, Any]:
    with deps.connect() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=? AND user_id IS ?", (attempt_id, user_id)).fetchone()
        question = conn.execute("SELECT id FROM exam_questions WHERE id=? AND paper_id=?", (question_id, attempt["paper_id"] if attempt else "" )).fetchone() if attempt else None
        if not attempt or not question:
            raise LookupError(attempt_id)
        if attempt["status"] != "in_progress":
            raise ValueError("答卷已经提交")
        existing = conn.execute("SELECT submitted_at FROM exam_answers WHERE attempt_id=? AND question_id=?", (attempt_id, question_id)).fetchone()
        if existing and existing["submitted_at"]:
            raise ValueError("该小节已经提交")
        conn.execute(
            "INSERT INTO exam_answers (id,attempt_id,question_id,answer_json) VALUES (?,?,?,?) ON CONFLICT(attempt_id,question_id) DO UPDATE SET answer_json=excluded.answer_json,updated_at=CURRENT_TIMESTAMP",
            (str(uuid4()), attempt_id, question_id, _dump({"value": answer or ""})),
        )
    return {"saved": True, "attempt_id": attempt_id, "question_id": question_id}


def record_audio_play(attempt_id: str, asset_id: str, user_id: str | None, scope_key: str) -> dict[str, Any]:
    if not re.fullmatch(r"section-[ABC]", scope_key or ""):
        raise ValueError("听力播放分节无效")
    with deps.connect() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=? AND user_id IS ?", (attempt_id, user_id)).fetchone()
        asset = conn.execute("SELECT id,paper_id,status FROM exam_audio_assets WHERE id=?", (asset_id,)).fetchone()
        if not attempt or not asset or asset["paper_id"] != attempt["paper_id"]:
            raise LookupError(attempt_id)
        if attempt["mode"] != "mock":
            raise ValueError("只有模考模式需要记录听力播放次数")
        if attempt["status"] != "in_progress":
            raise ValueError("答卷已经提交")
        if asset["status"] != exam_audio.AUDIO_READY:
            raise ValueError("听力音频尚未就绪")
        result = conn.execute(
            "INSERT OR IGNORE INTO exam_attempt_audio_plays (id,attempt_id,audio_asset_id,scope_key) VALUES (?,?,?,?)",
            (str(uuid4()), attempt_id, asset_id, scope_key),
        )
        return {"allowed": result.rowcount == 1, "attempt_id": attempt_id, "audio_asset_id": asset_id, "scope_key": scope_key}


def _grade_question(question, answer: str) -> tuple[int | None, str]:
    if question["question_type"] not in {"single_choice", "shared_choice"} or not question["correct_answer"]:
        return None, "主观题已保存，暂不自动评分" if question["question_type"] not in {"single_choice", "shared_choice"} else "暂无参考答案"
    expected = str(question["correct_answer"]).strip().upper()
    actual = str(answer or "").strip().upper()
    return int(actual == expected), "回答正确" if actual == expected else f"正确答案：{expected}"


def _submit_locked(conn, attempt_id: str, section_id: str | None = None) -> dict[str, Any]:
    attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=?", (attempt_id,)).fetchone()
    if not attempt:
        raise LookupError(attempt_id)
    query = "SELECT q.*,a.id AS answer_id,a.answer_json FROM exam_questions q LEFT JOIN exam_answers a ON a.question_id=q.id AND a.attempt_id=? WHERE q.paper_id=?"
    params: list[Any] = [attempt_id, attempt["paper_id"]]
    if section_id:
        query += " AND q.section_id=?"
        params.append(section_id)
    rows = conn.execute(query + " ORDER BY q.position", params).fetchall()
    for row in rows:
        answer = _json(row["answer_json"], {}).get("value", "") if row["answer_json"] else ""
        is_correct, feedback = _grade_question(row, answer)
        if row["answer_id"]:
            conn.execute("UPDATE exam_answers SET is_correct=?,feedback=?,submitted_at=COALESCE(submitted_at,?),updated_at=CURRENT_TIMESTAMP WHERE id=?", (is_correct, feedback, now_iso(), row["answer_id"]))
        else:
            conn.execute("INSERT INTO exam_answers (id,attempt_id,question_id,answer_json,is_correct,feedback,submitted_at) VALUES (?,?,?,?,?,?,?)", (str(uuid4()), attempt_id, row["id"], _dump({"value": ""}), is_correct, feedback, now_iso()))
    if section_id:
        return {"attempt_id": attempt_id, "section_id": section_id, "status": "in_progress"}
    results = conn.execute("SELECT is_correct FROM exam_answers WHERE attempt_id=? AND is_correct IS NOT NULL", (attempt_id,)).fetchall()
    graded = len(results)
    correct = sum(int(row["is_correct"] or 0) for row in results)
    unanswered = conn.execute("SELECT COUNT(*) FROM exam_answers WHERE attempt_id=? AND submitted_at IS NOT NULL AND answer_json=?", (attempt_id, _dump({"value": ""}))).fetchone()[0]
    conn.execute("UPDATE exam_attempts SET status='submitted',submitted_at=?,correct_count=?,graded_count=?,unanswered_count=?,score=? WHERE id=?", (now_iso(), correct, graded, unanswered, (correct / graded * 100) if graded else None, attempt_id))
    return {"attempt_id": attempt_id, "status": "submitted", "correct_count": correct, "graded_count": graded, "unanswered_count": unanswered}


def submit_section(attempt_id: str, section_id: str, user_id: str | None) -> dict[str, Any]:
    with deps.connect() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=? AND user_id IS ?", (attempt_id, user_id)).fetchone()
        if not attempt:
            raise LookupError(attempt_id)
        if attempt["status"] != "in_progress":
            raise ValueError("答卷已经提交")
        return _submit_locked(conn, attempt_id, section_id)


def submit_attempt(attempt_id: str, user_id: str | None) -> dict[str, Any]:
    with deps.connect() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=? AND user_id IS ?", (attempt_id, user_id)).fetchone()
        if not attempt:
            raise LookupError(attempt_id)
        return _submit_locked(conn, attempt_id)


def attempt_results(attempt_id: str, user_id: str | None = None) -> dict[str, Any]:
    attempt = get_attempt(attempt_id, user_id)
    paper = serialize_paper(attempt["paper_id"], user_id)
    return {"attempt": attempt, "paper": paper}


def asset_path(paper_id: str, name: str, user_id: str | None = None) -> Path:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id).resolve()
    candidate = (directory / Path(name).name).resolve()
    if candidate.parent != directory or not candidate.exists():
        raise LookupError(name)
    return candidate


def delete_paper(paper_id: str, user_id: str | None = None) -> None:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id)
    with deps.connect() as conn:
        conn.execute("DELETE FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id))
    shutil.rmtree(directory, ignore_errors=True)
