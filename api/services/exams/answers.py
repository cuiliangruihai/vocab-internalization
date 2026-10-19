from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path
from typing import Any
from tools.pdf_to_markdown import (
    extract_text_layer,
    find_mineru,
    format_markdown,
    mineru_export,
    ocr_pages,
    prepare_mineru_text,
    native_document,
)

from .common import _dump, _json

def _grade_question(question, answer: str) -> tuple[int | None, str]:
    if question["question_type"] not in {"single_choice", "shared_choice"} or not question["correct_answer"]:
        return None, "主观题已保存，暂不自动评分" if question["question_type"] not in {"single_choice", "shared_choice"} else "暂无参考答案"
    expected = str(question["correct_answer"]).strip().upper()
    actual = str(answer or "").strip().upper()
    return int(actual == expected), "回答正确" if actual == expected else f"正确答案：{expected}"


def _extract_answer_text(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in {".txt", ".md"}:
        return path.read_text(encoding="utf-8", errors="ignore")
    if suffix == ".pdf":
        pages = extract_text_layer(path)
        return "\n".join(pages) if pages else "\n".join(ocr_pages(path, 240, 6))
    native = native_document("ocr-image", path)
    if native is not None:
        return native
    if shutil.which("tesseract"):
        return subprocess.run(["tesseract", str(path), "stdout", "-l", "eng", "--psm", "6"], check=True, capture_output=True, text=True).stdout
    raise RuntimeError("找不到 Tesseract，无法识别图片答案")


def parse_answer_key(text: str) -> dict[str, Any]:
    answers: dict[int, str] = {}
    for match in re.finditer(r"(?<!\d)(\d{1,3})\s*[\.)：:]?\s*([A-G])\b", text or "", flags=re.I):
        answers[int(match.group(1))] = match.group(2).upper()
    return {"answers": answers, "raw_text": text or ""}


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
