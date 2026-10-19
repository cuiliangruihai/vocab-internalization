from __future__ import annotations

import math
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

from api.request_diagnostics import measure_request_phase
from api.services.study_calendar import next_study_day_at, result_time_multiplier, study_day, study_day_start
from api.utils import clamp_score, parse_iso

REVIEW_INTERVAL_DAYS = (1, 2, 4, 7, 14, 30, 60, 120, 240, 365)
SCORE_INTERVALS = (
    (39, 1),
    (49, 2),
    (59, 4),
    (69, 7),
    (79, 14),
    (84, 30),
    (89, 60),
    (94, 120),
    (97, 240),
    (100, 365),
)
READING_MASTERED_THRESHOLD = 80
RECOGNIZED_SCORE_THRESHOLD = 8


def current_time(now: datetime | None = None) -> datetime:
    value = now or datetime.now(timezone.utc)
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def review_interval_days(score: int) -> int:
    value = max(0, min(100, int(score or 0)))
    for upper_bound, interval_days in SCORE_INTERVALS:
        if value <= upper_bound:
            return interval_days
    return REVIEW_INTERVAL_DAYS[-1]


def next_review_at_with_capacity(
    conn: sqlite3.Connection,
    item_id: str,
    skill: str,
    interval_days: int,
    now: datetime | None = None,
    user_id: str | None = None,
) -> str:
    """Choose the next study day and expose the time spent checking capacity."""

    with measure_request_phase("review_capacity"):
        return _next_review_at_with_capacity(
            conn,
            item_id,
            skill,
            interval_days,
            now,
            user_id,
        )


def _next_review_at_with_capacity(
    conn: sqlite3.Connection,
    item_id: str,
    skill: str,
    interval_days: int,
    now: datetime | None = None,
    user_id: str | None = None,
) -> str:
    """Keep the review interval, moving a full day to the next available study day."""
    operation_time = current_time(now)
    base_due_at = next_study_day_at(interval_days, operation_time)
    base_due = parse_iso(base_due_at)
    if not base_due:
        return base_due_at

    scope = f"user:{user_id}" if user_id else "anonymous"
    setting = conn.execute(
        "SELECT daily_review_limit FROM user_learning_settings WHERE user_scope = ?",
        (scope,),
    ).fetchone()
    daily_limit = int(setting["daily_review_limit"] or 0) if setting else 200
    if daily_limit <= 0:
        return base_due_at

    from api.services.items import selected_practice_skills

    scheduled_day = study_day(base_due)
    while True:
        # Only the candidate day's capacity matters. Stream its rows so a full
        # day stops at the limit instead of decoding the entire future schedule.
        rows = conn.execute(
            """SELECT learning_items.id, learning_items.practice_skills,
                      learning_items.priority, learning_items.primary_skill,
                      item_skill_states.skill, item_skill_states.next_review_at
               FROM item_skill_states
               JOIN learning_items ON learning_items.id = item_skill_states.item_id
                 AND learning_items.user_id IS item_skill_states.user_id
               WHERE item_skill_states.user_id IS ? AND learning_items.started_at IS NOT NULL
                 AND learning_items.status != 'archived' AND learning_items.priority != 'skip'
                 AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
                 AND learning_items.meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
                 AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0)
                 AND item_skill_states.next_review_at IS NOT NULL
                 AND date(item_skill_states.next_review_at, '+4 hours') = ?
                 AND NOT (item_skill_states.item_id = ? AND item_skill_states.skill = ?)""",
            (user_id, scheduled_day.isoformat(), item_id, skill),
        )
        count = 0
        for row in rows:
            if row["skill"] in selected_practice_skills(dict(row)):
                count += 1
                if count >= daily_limit:
                    break
        rows.close()
        if count < daily_limit:
            return study_day_start(scheduled_day).isoformat()
        scheduled_day += timedelta(days=1)


def item_status(reading_score: int, started: bool = False) -> str:
    """Return the word's reading-based learning state."""
    if int(reading_score or 0) >= READING_MASTERED_THRESHOLD:
        return "reading_mastered"
    return "learning" if started else "new"


def practice_evidence_change(
    task_type: str,
    is_correct: bool,
    self_rating: str | None,
    due_at: str | None,
    now: datetime | None = None,
) -> int:
    if task_type in ("speaking_self_check", "usage_self_check") or self_rating is not None:
        base_delta = 8 if self_rating == "success" else 2 if self_rating == "almost" else -8
    else:
        base_delta = 12 if is_correct else -12
    operation_time = current_time(now)
    return math.floor(base_delta * result_time_multiplier(due_at, operation_time) + 0.5)


def linked_skill_for(source_skill: str) -> str | None:
    return {"listening": "speaking", "spelling": "reading"}.get(source_skill)


def linked_practice_evidence_change(
    source_skill: str,
    is_correct: bool,
    due_at: str | None,
    now: datetime | None = None,
) -> int:
    if linked_skill_for(source_skill) is None:
        return 0
    base_delta = 12 if is_correct else -12
    scaled_delta = base_delta * result_time_multiplier(due_at, current_time(now)) * 0.25
    return math.floor(scaled_delta + 0.5) if scaled_delta >= 0 else math.ceil(scaled_delta - 0.5)


def is_interval_qualified(due_at: str | None, now: datetime | None = None) -> bool:
    due_value = parse_iso(due_at)
    return bool(due_value and current_time(now) >= due_value)


def actual_interval_days(state: dict[str, Any], now: datetime | None = None) -> float:
    last_reviewed = parse_iso(state.get("last_reviewed_at"))
    if not last_reviewed:
        return 0
    delta = current_time(now) - current_time(last_reviewed)
    return max(0, round(delta.total_seconds() / 86400, 3))


def mistake_type_for_task(task_type: str) -> str:
    return {
        "reading_choice": "meaning_error",
        "listening_choice": "listening_error",
        "spelling_input": "spelling_error",
        "speaking_self_check": "speaking_failed",
        "usage_self_check": "usage_failed",
    }[task_type]


def focus_for_mistake(mistake_type: str) -> str:
    return {
        "meaning_error": "reading",
        "listening_error": "listening",
        "spelling_error": "spelling",
        "speaking_failed": "speaking",
        "usage_failed": "usage",
    }.get(mistake_type, "reading")


def refresh_item_status(
    conn: sqlite3.Connection,
    item_id: str,
    now: datetime | None = None,
) -> str:
    from api.db import ensure_columns
    from api.services import items as items_service

    ensure_columns(
        conn,
        "learning_items",
        {
            "primary_skill": "TEXT NOT NULL DEFAULT 'reading'",
            "practice_skills": "TEXT NOT NULL DEFAULT '[]'",
            "mastery_score": "INTEGER NOT NULL DEFAULT 0",
            "skill_interval_version": "INTEGER NOT NULL DEFAULT 1",
            "memory_interval_step": "INTEGER NOT NULL DEFAULT 0",
            "memory_next_review_at": "TEXT",
            "memory_last_result": "TEXT",
            "memory_last_reviewed_at": "TEXT",
            "memory_review_count": "INTEGER NOT NULL DEFAULT 0",
        },
    )
    row = conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone()
    if not row:
        return "new"

    item = dict(row)
    updated_at = current_time(now).isoformat() if now is not None else None
    skills = items_service.selected_practice_skills(item)
    score_rows = conn.execute(
        "SELECT skill, score FROM item_skill_states WHERE item_id = ?",
        (item_id,),
    ).fetchall()
    scores = {state["skill"]: int(state["score"] or 0) for state in score_rows}
    status = "archived" if item.get("status") == "archived" else item_status(
        scores.get("reading", 0), bool(item.get("started_at"))
    )
    conn.execute(
        """UPDATE learning_items
           SET practice_skills = ?, primary_skill = ?, status = ?,
               updated_at = COALESCE(?, CURRENT_TIMESTAMP)
           WHERE id = ?""",
        (json.dumps(skills), item["primary_skill"], status, updated_at, item_id),
    )
    return status


def record_self_report(
    conn: sqlite3.Connection,
    item_id: str,
    skill: str,
    user_id: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    """Apply a reading self-report and schedule from its resulting score."""
    operation_time = current_time(now)
    operation_time_text = operation_time.isoformat()
    item = conn.execute(
        """SELECT * FROM learning_items
           WHERE id = ? AND user_id IS ?""",
        (item_id, user_id),
    ).fetchone()
    if not item:
        return None
    state = conn.execute(
        """SELECT * FROM item_skill_states
           WHERE item_id = ? AND user_id IS ? AND skill = ?""",
        (item_id, user_id, skill),
    ).fetchone()
    if not state:
        return None

    before_item = dict(item)
    before_state = dict(state)
    current_score = int(state["score"] or 0)
    delta = math.floor(8 * result_time_multiplier(state["next_review_at"], operation_time) + 0.5)
    next_score = clamp_score(current_score + delta)
    if next_score != current_score:
        conn.execute(
            """UPDATE item_skill_states SET score = ?, next_review_at = ?, updated_at = ?
               WHERE id = ?""",
            (
                next_score,
                next_review_at_with_capacity(
                    conn, item_id, skill, review_interval_days(next_score), operation_time, user_id
                ),
                operation_time_text,
                state["id"],
            ),
        )
    refresh_item_status(conn, item_id, operation_time)
    from api.services import learning_sync

    learning_sync.record_progress_delta(
        conn,
        item_id=item_id,
        skill=skill,
        before_state=before_state,
        before_item=before_item,
        happened_at=operation_time_text,
    )
    return {"score": next_score, "score_change": next_score - current_score}


def record_wordbook_recognition(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    """Mark written-reading recognition as mastered and schedule its next review."""
    operation_time = current_time(now)
    operation_time_text = operation_time.isoformat()
    item = conn.execute(
        "SELECT * FROM learning_items WHERE id = ? AND user_id IS ?",
        (item_id, user_id),
    ).fetchone()
    if not item:
        return None
    state = conn.execute(
        """SELECT * FROM item_skill_states
           WHERE item_id = ? AND user_id IS ? AND skill = 'reading'""",
        (item_id, user_id),
    ).fetchone()
    if not state:
        return None

    before_item = dict(item)
    before_state = dict(state)
    current_score = int(state["score"] or 0)
    next_score = max(current_score, READING_MASTERED_THRESHOLD)
    conn.execute(
        """UPDATE item_skill_states
           SET score = ?, review_count = MAX(review_count, 1), last_reviewed_at = ?,
               next_review_at = ?, updated_at = ?
           WHERE id = ?""",
        (
            next_score,
            operation_time_text,
            next_review_at_with_capacity(
                conn, item_id, "reading", review_interval_days(next_score), operation_time, user_id
            ),
            operation_time_text,
            state["id"],
        ),
    )
    refresh_item_status(conn, item_id, operation_time)
    from api.services import learning_sync

    learning_sync.record_progress_delta(
        conn,
        item_id=item_id,
        skill="reading",
        before_state=before_state,
        before_item=before_item,
        happened_at=operation_time_text,
    )
    return {"score": next_score, "score_change": next_score - current_score}
