from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4
from api import deps
from api.services import exam_audio
from api.utils import now_iso

from .common import _dump, _json, get_paper_row
from .answers import _grade_question
from .serialize import serialize_paper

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
    if not re.fullmatch(r"section-[ABC]|full-audio", scope_key or ""):
        raise ValueError("听力播放分节无效")
    with deps.connect() as conn:
        attempt = conn.execute("SELECT * FROM exam_attempts WHERE id=? AND user_id IS ?", (attempt_id, user_id)).fetchone()
        asset = conn.execute("SELECT id,paper_id,status,source_url FROM exam_audio_assets WHERE id=?", (asset_id,)).fetchone()
        if not attempt or not asset or asset["paper_id"] != attempt["paper_id"]:
            raise LookupError(attempt_id)
        if attempt["mode"] != "mock":
            raise ValueError("只有模考模式需要记录听力播放次数")
        if attempt["status"] != "in_progress":
            raise ValueError("答卷已经提交")
        if asset["status"] != exam_audio.AUDIO_READY:
            raise ValueError("听力音频尚未就绪")
        if scope_key == "full-audio" and not asset["source_url"].startswith("local:"):
            raise ValueError("该音频需要按分节播放")
        result = conn.execute(
            "INSERT OR IGNORE INTO exam_attempt_audio_plays (id,attempt_id,audio_asset_id,scope_key) VALUES (?,?,?,?)",
            (str(uuid4()), attempt_id, asset_id, scope_key),
        )
        return {"allowed": result.rowcount == 1, "attempt_id": attempt_id, "audio_asset_id": asset_id, "scope_key": scope_key}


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
