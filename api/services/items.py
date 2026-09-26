from __future__ import annotations

import json

import sqlite3
from typing import Any, Literal
from uuid import uuid4

from api import config
from api.services import memory as memory_service
from api.utils import now_iso, row_to_dict, parse_item_phonetic_parts

SKILLS = config.SKILLS
RECOGNIZE_SKILLS = config.RECOGNIZE_SKILLS


def get_skill_scores(conn: sqlite3.Connection, item_id: str) -> dict[str, int]:
    rows = conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item_id,)).fetchall()
    return {row["skill"]: row["score"] for row in rows}


def get_skill_stabilities(conn: sqlite3.Connection, item_id: str) -> dict[str, int]:
    rows = conn.execute("SELECT skill, stability_level FROM item_skill_states WHERE item_id = ?", (item_id,)).fetchall()
    return {row["skill"]: row["stability_level"] for row in rows}


def item_status(scores: dict[str, int], stabilities: dict[str, int], priority: str = "core") -> str:
    return memory_service.item_status(scores, stabilities, priority)


def refresh_item_status(conn: sqlite3.Connection, item_id: str) -> str:
    row = conn.execute("SELECT priority FROM learning_items WHERE id = ?", (item_id,)).fetchone()
    priority = row["priority"] if row else "core"
    status = item_status(get_skill_scores(conn, item_id), get_skill_stabilities(conn, item_id), priority)
    conn.execute("UPDATE learning_items SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (status, item_id))
    return status


def create_skill_states(conn: sqlite3.Connection, item_id: str, priority: str, user_id: str | None = None) -> None:
    if priority == "skip":
        return
    skills = RECOGNIZE_SKILLS if priority == "recognize" else SKILLS
    for skill in skills:
        conn.execute(
            """
            INSERT OR IGNORE INTO item_skill_states
              (id, user_id, item_id, skill, score, stability_level, ease_level, review_count, retrieval_count, mistake_count, lapse_count, consecutive_successes, next_review_at)
            VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?)
            """,
            (str(uuid4()), user_id, item_id, skill, now_iso()),
        )


def create_learning_item(
    conn: sqlite3.Connection,
    payload,
    user_id: str | None = None,
    source_type: str = "manual",
) -> dict[str, Any]:
    item_id = str(uuid4())
    phonetic_parts_json = json.dumps(payload.phonetic_parts) if payload.phonetic_parts else None
    conn.execute(
        """
        INSERT INTO learning_items
          (id, user_id, text, item_type, meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation, priority, source_type, status, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
        """,
        (
            item_id,
            user_id,
            payload.text.strip(),
            payload.item_type,
            payload.meaning_zh.strip(),
            payload.phonetic,
            phonetic_parts_json,
            payload.example_sentence,
            payload.example_translation,
            payload.priority,
            source_type,
            payload.note,
        ),
    )
    create_skill_states(conn, item_id, payload.priority, user_id)
    status = refresh_item_status(conn, item_id)
    item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone())
    assert item is not None
    item["status"] = status
    parse_item_phonetic_parts(item)
    return item
