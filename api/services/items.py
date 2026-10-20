from __future__ import annotations

import json

import sqlite3
from typing import Any, Literal
from uuid import uuid4

from api import config
from api.services import learning_progress as learning_progress_service
from api.utils import normalize_term, now_iso, parse_iso, row_to_dict, parse_item_phonetic_parts

SKILLS = config.SKILLS
RECOGNIZE_SKILLS = config.RECOGNIZE_SKILLS
MISSING_MEANINGS = {"", "待补充释义", "正在补全释义…", "释义暂时不可用"}


def meaning_is_missing(value: str | None) -> bool:
    return (value or "").strip() in MISSING_MEANINGS


def get_skill_scores(conn: sqlite3.Connection, item_id: str) -> dict[str, int]:
    rows = conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item_id,)).fetchall()
    return {row["skill"]: row["score"] for row in rows}


def decorate_skill_progress_batch(
    conn: sqlite3.Connection,
    items: list[dict[str, Any]],
    *,
    include_states: bool = True,
) -> list[dict[str, Any]]:
    """Read independent ability state once for each bounded batch."""
    states_by_item: dict[str, list[dict[str, Any]]] = {}
    item_ids = list(dict.fromkeys(item["id"] for item in items))
    for start in range(0, len(item_ids), 500):
        batch = item_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        rows = conn.execute(
            f"""SELECT item_id, id, skill, score, review_count, retrieval_count, mistake_count,
                       lapse_count, consecutive_successes, last_result, last_interval_days,
                       next_practice_focus, last_reviewed_at, linked_review_count, next_review_at
                FROM item_skill_states
                WHERE item_id IN ({placeholders}) AND skill IN ({','.join('?' for _ in SKILLS)})""",
            [*batch, *SKILLS],
        )
        for row in rows:
            state = dict(row)
            item_id = state.pop("item_id")
            if not state.get("review_count") and not state.get("linked_review_count"):
                state["next_review_at"] = None
            states_by_item.setdefault(item_id, []).append(state)
    for item in items:
        selected_practice_skills(item)
        states = states_by_item.get(item["id"], [])
        states.sort(key=lambda state: SKILLS.index(state["skill"]))
        scores = {state["skill"]: state["score"] for state in states}
        item["skills"] = {skill: scores.get(skill, 0) for skill in SKILLS}
        if include_states:
            item["skill_states"] = states
        item["next_review_at"] = min((state["next_review_at"] for state in states if state["next_review_at"]), default=None)
        for key in ("mastery_score", "memory_interval_step", "memory_next_review_at",
                    "memory_last_result", "memory_last_reviewed_at", "memory_review_count"):
            item.pop(key, None)
    return items


def decorate_skill_progress(conn: sqlite3.Connection, item: dict[str, Any]) -> dict[str, Any]:
    return decorate_skill_progress_batch(conn, [item])[0]


def get_skill_stabilities(conn: sqlite3.Connection, item_id: str) -> dict[str, int]:
    rows = conn.execute("SELECT skill, stability_level FROM item_skill_states WHERE item_id = ?", (item_id,)).fetchall()
    return {row["skill"]: row["stability_level"] for row in rows}


def selected_practice_skills(item: dict[str, Any]) -> list[str]:
    raw = item.get("practice_skills")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            raw = []
    skills = [skill for skill in (raw or []) if skill in SKILLS]
    if not skills:
        skills = list(RECOGNIZE_SKILLS if item.get("priority") == "recognize" else SKILLS)
    primary = item.get("primary_skill")
    if primary not in skills:
        primary = skills[0]
    item["primary_skill"] = primary
    item["practice_skills"] = skills
    return skills


def item_status(scores: dict[str, int], stabilities: dict[str, int], priority: str = "core") -> str:
    return learning_progress_service.item_status(scores.get("reading", 0), started=True)


def refresh_item_status(conn: sqlite3.Connection, item_id: str) -> str:
    return learning_progress_service.refresh_item_status(conn, item_id)


def create_skill_states(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None = None,
) -> None:
    for skill in SKILLS:
        conn.execute(
            """
            INSERT OR IGNORE INTO item_skill_states
              (id, user_id, item_id, skill, score, stability_level, ease_level, review_count, retrieval_count, mistake_count, lapse_count, consecutive_successes, next_review_at)
            VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?)
            """,
            (str(uuid4()), user_id, item_id, skill, now_iso()),
        )


def ensure_practice_skill(
    conn: sqlite3.Connection,
    item_id: str,
    skill: str,
    user_id: str | None = None,
) -> bool:
    row = conn.execute(
        "SELECT * FROM learning_items WHERE id = ? AND user_id IS ?",
        (item_id, user_id),
    ).fetchone()
    if not row or row["priority"] == "skip":
        return False
    item = dict(row)
    selected = selected_practice_skills(item)
    if skill not in selected:
        selected.append(skill)
        conn.execute(
            "UPDATE learning_items SET practice_skills = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (json.dumps(selected), item_id),
        )
    create_skill_states(conn, item_id, user_id)
    refresh_item_status(conn, item_id)
    return True


def create_learning_item(
    conn: sqlite3.Connection,
    payload,
    user_id: str | None = None,
    source_type: str = "manual",
) -> dict[str, Any]:
    item_id = str(uuid4())
    phonetic_parts_json = json.dumps(payload.phonetic_parts) if payload.phonetic_parts else None
    practice_skills = list(payload.practice_skills or [payload.primary_skill or "reading"])
    primary_skill = payload.primary_skill or practice_skills[0]
    if primary_skill not in practice_skills:
        practice_skills.insert(0, primary_skill)
    conn.execute(
        """
        INSERT INTO learning_items
          (id, user_id, text, normalized_text, item_type, meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation, example_source_type, example_source_id, priority, primary_skill, practice_skills, source_type, status, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
        """,
        (
            item_id,
            user_id,
            payload.text.strip(),
            normalize_term(payload.text),
            payload.item_type,
            payload.meaning_zh.strip(),
            payload.phonetic,
            phonetic_parts_json,
            payload.example_sentence,
            payload.example_translation,
            getattr(payload, "example_source_type", "ai"),
            getattr(payload, "example_source_id", None),
            payload.priority,
            primary_skill,
            json.dumps(practice_skills),
            source_type,
            payload.note,
        ),
    )
    create_skill_states(conn, item_id, user_id)
    status = refresh_item_status(conn, item_id)
    item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone())
    assert item is not None
    item["status"] = status
    item["practice_skills"] = practice_skills
    parse_item_phonetic_parts(item)
    return item


def update_learning_item_fields(
    conn: sqlite3.Connection,
    item_id: str,
    data: dict[str, Any],
    user_id: str | None = None,
) -> bool:
    """Update learner-editable fields and their selected ability states."""
    current = row_to_dict(
        conn.execute(
            "SELECT * FROM learning_items WHERE id = ? AND user_id IS ?",
            (item_id, user_id),
        ).fetchone()
    )
    if not current:
        return False

    requested_skills = data.pop("practice_skills", None)
    requested_primary = data.pop("primary_skill", None)
    if requested_skills is not None or requested_primary is not None:
        selected = list(requested_skills) if requested_skills is not None else selected_practice_skills(current)
        primary = requested_primary or current.get("primary_skill")
        if primary not in selected:
            primary = selected[0]
        data["practice_skills"] = json.dumps(selected)
        data["primary_skill"] = primary
        create_skill_states(conn, item_id, user_id)
    if "phonetic_parts" in data and data["phonetic_parts"] is not None:
        data["phonetic_parts"] = json.dumps(data["phonetic_parts"])
    assignments = ", ".join(f"{key} = ?" for key in data)
    conn.execute(
        f"UPDATE learning_items SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id IS ?",
        [*data.values(), item_id, user_id],
    )
    if "priority" in data:
        create_skill_states(conn, item_id, user_id)
    refresh_item_status(conn, item_id)
    return True


def backfill_learning_memory(conn: sqlite3.Connection) -> None:
    rows = conn.execute(
        "SELECT * FROM learning_items WHERE COALESCE(skill_interval_version, 0) < 1"
    ).fetchall()
    for row in rows:
        item = dict(row)
        raw = item.get("practice_skills")
        try:
            skills = json.loads(raw) if raw else []
        except (json.JSONDecodeError, TypeError):
            skills = []
        if not skills:
            skills = list(RECOGNIZE_SKILLS if item.get("priority") == "recognize" else SKILLS)
        skills = [skill for skill in dict.fromkeys(skills) if skill in SKILLS]
        if not skills:
            skills = list(RECOGNIZE_SKILLS if item.get("priority") == "recognize" else SKILLS)
        primary = item.get("primary_skill") if item.get("primary_skill") in skills else skills[0]
        create_skill_states(conn, row["id"], item.get("user_id"))
        states = get_skill_scores(conn, row["id"])
        skill_states = {
            state["skill"]: dict(state)
            for state in conn.execute(
                """SELECT skill, score, review_count, linked_review_count, last_reviewed_at, next_review_at
                   FROM item_skill_states WHERE item_id = ?""",
                (row["id"],),
            )
        }
        unit_count = conn.execute(
            "SELECT COUNT(DISTINCT date(created_at, '+4 hours')) FROM practice_results WHERE item_id = ?",
            (row["id"],),
        ).fetchone()[0]
        review_count = max(int(item.get("memory_review_count") or 0), int(unit_count or 0))
        last_result = item.get("memory_last_result")
        latest_day = conn.execute(
            "SELECT MAX(date(created_at, '+4 hours')) FROM practice_results WHERE item_id = ?",
            (row["id"],),
        ).fetchone()[0]
        if latest_day:
            recent = [dict(result) for result in conn.execute(
                "SELECT is_correct, self_rating FROM practice_results WHERE item_id = ? AND date(created_at, '+4 hours') = ?",
                (row["id"], latest_day),
            )]
            if any(not result["is_correct"] and result["self_rating"] != "almost" for result in recent):
                last_result = "failed"
            elif any(result["self_rating"] == "almost" for result in recent):
                last_result = "almost"
            else:
                last_result = "success"
        if int(item.get("skill_interval_version") or 0) == 0:
            if item.get("started_at"):
                for skill in skills:
                    state = skill_states.get(skill, {})
                    has_skill_history = (
                        int(state.get("review_count") or 0) > 0
                        or int(state.get("linked_review_count") or 0) > 0
                    )
                    if has_skill_history and state.get("next_review_at"):
                        continue
                    score = int(state.get("score") or states.get(skill, 0))
                    interval_days = (
                        learning_progress_service.review_interval_days(score)
                        if has_skill_history or review_count > 0
                        else 1
                    )
                    last_reviewed_at = parse_iso(state.get("last_reviewed_at")) if has_skill_history else None
                    conn.execute(
                        "UPDATE item_skill_states SET next_review_at = ? WHERE item_id = ? AND skill = ?",
                        (
                            learning_progress_service.next_review_at_with_capacity(
                                conn,
                                row["id"],
                                skill,
                                interval_days,
                                now=last_reviewed_at,
                                user_id=item.get("user_id"),
                            ),
                            row["id"],
                            skill,
                        ),
                    )
        state_dates = [
            state["next_review_at"]
            for state in conn.execute(
                "SELECT next_review_at FROM item_skill_states WHERE item_id = ? AND skill IN (%s)" % ",".join("?" for _ in skills),
                (row["id"], *skills),
            )
            if state["next_review_at"]
        ]
        due = min(state_dates) if state_dates else None
        reading_score = states.get("reading", 0)
        status = "archived" if item.get("status") == "archived" else learning_progress_service.item_status(
            reading_score, bool(item.get("started_at"))
        )
        conn.execute(
            """UPDATE learning_items SET primary_skill=?,practice_skills=?,status=?,skill_interval_version=1,
               memory_next_review_at=COALESCE(memory_next_review_at,?), memory_review_count=?,
               memory_last_result=COALESCE(memory_last_result,?) WHERE id=?""",
            (primary, json.dumps(skills), status, due, review_count, last_result, row["id"]),
        )
