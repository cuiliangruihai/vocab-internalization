from __future__ import annotations

import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any
from uuid import uuid4
from api import deps
from api.services.cet import parse_cet_answer_key, parse_cet_document
from api.services import exam_audio
from api.services.kaoyan import parse_kaoyan_document
from api.utils import now_iso
from tools.pdf_to_markdown import (
    find_mineru,
    format_markdown,
    mineru_export,
)

from .common import PARSER_VERSION, _active_jobs, _dump, _job_row, _jobs_lock, get_paper_row, paper_dir
from .parsing import _content_entries_from_bundle, _render_pages, parse_exam_document
from .answers import _apply_answer_key, _extract_answer_text, parse_answer_key
from .serialize import paper_summary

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


def create_mobile_paper(user_id: str | None, title: str, original_name: str, payload: bytes, pages: list[str], *, scanned: bool = False) -> dict[str, Any]:
    """Persist locally extracted text and its original PDF without a background thread."""
    name = title or Path(original_name).stem or "未命名试卷"
    markdown = format_markdown(pages, Path(original_name).stem)
    entries = [{"type": "text", "text": page, "page_idx": index, "bbox": None} for index, page in enumerate(pages)]
    haystack = f"{name} {original_name}"
    if re.search(r"(?<![A-Za-z])CET[\s_-]*4(?!\d)|四级", haystack, re.I):
        category = "cet4"
    elif re.search(r"(?<![A-Za-z])CET[\s_-]*6(?!\d)|六级", haystack, re.I):
        category = "cet6"
    elif re.search(r"考研|kaoyan|english[_ -]?(?:one|two)|英语[（(]?[一二][）)]?", haystack, re.I):
        category = "kaoyan"
    elif re.search(r"IELTS|雅思", haystack, re.I):
        category = "ielts"
    else:
        category = "other"
    year_match = re.search(r"(?<!\d)(19\d{2}|20\d{2})(?!\d)", haystack)
    year = int(year_match.group(1)) if year_match else None
    if category in {"cet4", "cet6"}:
        parsed = parse_cet_document(pages, haystack)
        answers = parse_cet_answer_key("\n".join(pages))
    elif category == "kaoyan":
        parsed = parse_kaoyan_document(pages, haystack, entries=entries)
        answers = {}
    else:
        parsed = parse_exam_document(markdown, pages, entries)
        answers = {}
    if not parsed["questions"]:
        raise ValueError("未能识别试卷题目，请检查 PDF 内容")
    if scanned:
        for question in parsed["questions"]:
            question.setdefault("issue_codes", []).append("scan_review")
            parsed.setdefault("issues", []).append({"code": "scan_review", "question_number": question["number"], "message": "扫描识别结果需要核对原页"})

    paper_id = str(uuid4())
    directory = paper_dir(paper_id, user_id)
    directory.mkdir(parents=True, exist_ok=False)
    original_path = directory / "original.pdf"
    committed = False
    try:
        original_path.write_bytes(payload)
        (directory / "converted.md").write_text(markdown, encoding="utf-8")
        (directory / "content_list.json").write_text(_dump(entries), encoding="utf-8")
        with deps.connect() as conn:
            conn.execute(
                "INSERT INTO exam_papers (id,user_id,title,original_name,original_path,status,total_pages,exam_category,exam_year) VALUES (?,?,?,?,?,'queued',?,?,?)",
                (paper_id, user_id, name, original_name, str(original_path), len(pages), category, year),
            )
            conn.execute(
                "INSERT INTO exam_jobs (id,paper_id,kind,status,stage,progress,started_at,finished_at) VALUES (?,?,?,'completed','本机解析完成',100,?,?)",
                (str(uuid4()), paper_id, "paper_parse", now_iso(), now_iso()),
            )
            _persist_parsed(conn, paper_id, parsed)
            if answers:
                _apply_answer_key(conn, paper_id, {"answers": answers, "raw_text": "\n".join(pages)})
        committed = True
    finally:
        if not committed:
            shutil.rmtree(directory, ignore_errors=True)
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
    if os.environ.get("VOCAB_MOBILE_RUNTIME") == "1":
        _run_job(job_id)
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
