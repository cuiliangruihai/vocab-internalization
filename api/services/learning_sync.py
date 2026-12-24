"""Capture and merge learning progress without copying learning materials."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timedelta
from typing import Any
from uuid import NAMESPACE_URL, uuid4, uuid5

from api.services import learning_progress
from api.utils import clamp_score, normalize_term, parse_iso

LOCAL_COURSE_SCOPE = "anonymous"
SYNC_TASK_PROMPT = "跨设备学习记录"
SKILLS = {"reading", "listening", "spelling", "speaking", "usage"}
COURSE_INTERVALS = (1, 3, 7, 14, 30)

STATE_FIELDS = (
    "score", "stability_level", "ease_level", "review_count", "retrieval_count",
    "mistake_count", "lapse_count", "consecutive_successes", "last_result",
    "last_interval_days", "last_success_at", "last_mistake_type", "next_practice_focus",
    "last_reviewed_at", "linked_review_count", "next_review_at", "updated_at",
)


class SyncAccountMismatch(ValueError):
    """A local learning database is already linked to another cloud account."""


def local_state(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM learning_sync_local_state WHERE singleton_id = 1").fetchone()
    if row is None:
        device_id = str(uuid4())
        conn.execute(
            """INSERT INTO learning_sync_local_state(singleton_id, device_id) VALUES (1, ?)
               ON CONFLICT(singleton_id) DO NOTHING""",
            (device_id,),
        )
        row = conn.execute("SELECT * FROM learning_sync_local_state WHERE singleton_id = 1").fetchone()
    return dict(row)


def _practice_history_event_id(result_id: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"learn-english-practice-history-v1:{result_id}"))


def prepare_copied_profile(conn: sqlite3.Connection) -> str:
    """Preserve copied progress while assigning future events to this device.

    Copied results already exist locally. Their eventual cloud echoes must not
    become a second practice result, regardless of which device syncs first.
    Pending events and historical uploads retain their original provenance.
    """
    previous = local_state(conn)
    conn.execute(
        """INSERT INTO learning_sync_inbox
           (event_id, device_id, event_type, payload, happened_at, applied_at)
           SELECT event_id, device_id, event_type, payload, happened_at, CURRENT_TIMESTAMP
           FROM learning_sync_outbox WHERE 1
           ON CONFLICT(event_id) DO UPDATE SET applied_at = CURRENT_TIMESTAMP"""
    )
    history = conn.execute(
        """SELECT r.id, r.created_at FROM practice_results r
           JOIN practice_tasks t ON t.id = r.task_id
           WHERE r.user_id IS NULL AND t.prompt != ?""", (SYNC_TASK_PROMPT,),
    ).fetchall()
    conn.executemany(
        """INSERT INTO learning_sync_inbox
           (event_id, device_id, event_type, payload, happened_at, applied_at)
           VALUES (?, ?, 'practice.history.v1', '{}', ?, CURRENT_TIMESTAMP)
           ON CONFLICT(event_id) DO UPDATE SET applied_at = CURRENT_TIMESTAMP""",
        ((_practice_history_event_id(row["id"]), previous["device_id"], row["created_at"]) for row in history),
    )
    device_id = str(uuid4())
    conn.execute(
        "UPDATE learning_sync_local_state SET device_id = ?, updated_at = CURRENT_TIMESTAMP WHERE singleton_id = 1",
        (device_id,),
    )
    return device_id


def _content_reference(book_id: str, normalized_text: str) -> str:
    identity = f"learn-english-content-v1\0{book_id}\0{normalized_text}".encode("utf-8")
    return hashlib.sha256(identity).hexdigest()


def _catalog_reference_index(conn: sqlite3.Connection) -> dict[str, str]:
    index: dict[str, str] = {}
    for row in conn.execute("SELECT book_id, text FROM word_book_entries ORDER BY book_id, position"):
        normalized = normalize_term(row["text"])
        if normalized:
            index.setdefault(normalized, str(row["book_id"]))
    return index


def catalog_reference_for_item(
    conn: sqlite3.Connection,
    item_id: str,
    catalog_index: dict[str, str] | None = None,
) -> tuple[str, str] | None:
    row = conn.execute("SELECT text, normalized_text FROM learning_items WHERE id = ? AND user_id IS NULL", (item_id,)).fetchone()
    if row is None:
        return None
    normalized = normalize_term(row["normalized_text"] or row["text"])
    if not normalized:
        return None
    if catalog_index is not None:
        book_id = catalog_index.get(normalized)
        if book_id is None:
            return None
    else:
        conn.create_function("normalize_term", 1, normalize_term, deterministic=True)
        match = conn.execute(
            """SELECT book_id FROM word_book_entries
               WHERE normalize_term(text) = ? ORDER BY book_id LIMIT 1""",
            (normalized,),
        ).fetchone()
        if match is None:
            return None
        book_id = str(match["book_id"])
    return book_id, _content_reference(book_id, normalized)


def enqueue_event(
    conn: sqlite3.Connection,
    event_id: str,
    event_type: str,
    payload: dict[str, Any],
    happened_at: str,
    *,
    origin_device_id: str | None = None,
) -> None:
    state = local_state(conn)
    conn.execute(
        """INSERT OR IGNORE INTO learning_sync_outbox
           (event_id, device_id, event_type, payload, happened_at)
           VALUES (?, ?, ?, ?, ?)""",
        (event_id, origin_device_id or state["device_id"], event_type, json.dumps(payload, ensure_ascii=False), happened_at),
    )


def _state_progress_patch(before: dict[str, Any], after: dict[str, Any], score_delta: int) -> dict[str, Any]:
    patch: dict[str, Any] = {"skill": after["skill"], "score_delta": int(score_delta)}
    for key in (
        "review_count", "retrieval_count", "mistake_count", "lapse_count", "linked_review_count",
    ):
        patch[f"{key}_delta"] = int(after.get(key) or 0) - int(before.get(key) or 0)
    for key in (
        "consecutive_successes", "last_result", "last_interval_days", "last_success_at",
        "last_mistake_type", "next_practice_focus", "last_reviewed_at", "next_review_at",
    ):
        patch[key] = after.get(key)
    patch["updated_at"] = after.get("updated_at")
    return patch


def record_practice_result(
    conn: sqlite3.Connection,
    *,
    result_id: str,
    task: dict[str, Any],
    item: dict[str, Any],
    before_state: dict[str, Any],
    before_linked_state: dict[str, Any] | None,
    score_delta: int,
    linked_skill: str | None,
    linked_score_delta: int,
    is_correct: bool,
    self_rating: str | None,
    interval_qualified: bool,
    happened_at: str,
) -> None:
    reference = catalog_reference_for_item(conn, item["id"])
    if reference is None:
        return
    book_id, content_ref = reference
    after_state_row = conn.execute(
        "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
        (item["id"], task["skill"]),
    ).fetchone()
    if after_state_row is None:
        return
    state_changes = [_state_progress_patch(before_state, dict(after_state_row), score_delta)]

    if linked_skill and before_linked_state is not None:
        linked_after = conn.execute(
            "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
            (item["id"], linked_skill),
        ).fetchone()
        if linked_after is not None:
            state_changes.append(
                _state_progress_patch(before_linked_state, dict(linked_after), linked_score_delta)
            )

    before_item = item
    after_item_row = conn.execute("SELECT * FROM learning_items WHERE id = ?", (item["id"],)).fetchone()
    after_item = dict(after_item_row) if after_item_row else before_item
    memory_delta = int(after_item.get("memory_review_count") or 0) - int(before_item.get("memory_review_count") or 0)
    payload = {
        "catalog_id": book_id,
        "item_ref": content_ref,
        "skill": task["skill"],
        "task_type": task["task_type"],
        "is_correct": bool(is_correct),
        "self_rating": self_rating,
        "interval_qualified": bool(interval_qualified),
        "states": state_changes,
        "item_summary": {
            "memory_review_count_delta": memory_delta,
            "memory_interval_step": after_item.get("memory_interval_step"),
            "memory_next_review_at": after_item.get("memory_next_review_at"),
            "memory_last_result": after_item.get("memory_last_result"),
            "memory_last_reviewed_at": after_item.get("memory_last_reviewed_at"),
            "started_at": after_item.get("started_at"),
            "updated_at": after_item.get("updated_at"),
        },
    }
    enqueue_event(conn, result_id, "practice.result.v1", payload, happened_at)


def record_progress_delta(
    conn: sqlite3.Connection,
    *,
    item_id: str,
    skill: str,
    before_state: dict[str, Any],
    before_item: dict[str, Any],
    happened_at: str,
) -> None:
    """Capture score and schedule changes made outside a submitted practice task."""
    reference = catalog_reference_for_item(conn, item_id)
    if reference is None:
        return
    after_state_row = conn.execute(
        "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
        (item_id, skill),
    ).fetchone()
    after_item_row = conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone()
    if after_state_row is None or after_item_row is None:
        return
    after_state = dict(after_state_row)
    after_item = dict(after_item_row)
    state_fields = (
        "score", "review_count", "retrieval_count", "mistake_count", "lapse_count",
        "linked_review_count", "consecutive_successes", "last_result", "last_interval_days",
        "last_success_at", "last_mistake_type", "next_practice_focus", "last_reviewed_at",
        "next_review_at",
    )
    if not any(before_state.get(field) != after_state.get(field) for field in state_fields):
        return

    book_id, item_ref = reference
    payload = {
        "catalog_id": book_id,
        "item_ref": item_ref,
        "skill": skill,
        "states": [_state_progress_patch(
            before_state,
            after_state,
            int(after_state.get("score") or 0) - int(before_state.get("score") or 0),
        )],
        "item_summary": {
            "memory_review_count_delta": int(after_item.get("memory_review_count") or 0)
            - int(before_item.get("memory_review_count") or 0),
            "memory_interval_step": after_item.get("memory_interval_step"),
            "memory_next_review_at": after_item.get("memory_next_review_at"),
            "memory_last_result": after_item.get("memory_last_result"),
            "memory_last_reviewed_at": after_item.get("memory_last_reviewed_at"),
            "started_at": after_item.get("started_at"),
            "updated_at": after_item.get("updated_at"),
        },
    }
    enqueue_event(conn, str(uuid4()), "progress.delta.v1", payload, happened_at)


def record_course_result(conn: sqlite3.Connection, task_id: str, card_id: str, happened_at: str) -> None:
    event_id = str(uuid5(NAMESPACE_URL, f"learn-english-course-result-v1:{task_id}"))
    enqueue_event(
        conn,
        event_id,
        "course.result.v1",
        {"card_id": card_id},
        happened_at,
    )


def preview(conn: sqlite3.Connection) -> dict[str, int]:
    catalog_index = _catalog_reference_index(conn)
    progress_items = conn.execute(
        """SELECT DISTINCT i.id, i.text FROM learning_items i
           JOIN item_skill_states s ON s.item_id = i.id AND s.user_id IS NULL
           WHERE i.user_id IS NULL
             AND (s.score <> 0 OR s.review_count > 0 OR s.linked_review_count > 0)"""
    ).fetchall()
    local_items = len(progress_items)
    public_items = sum(1 for item in progress_items if normalize_term(item["text"]) in catalog_index)
    course_cards = conn.execute(
        "SELECT COUNT(*) FROM course_card_progress WHERE user_scope IN ('anonymous', '__local__')"
    ).fetchone()[0]
    results = conn.execute(
        """SELECT COUNT(*) FROM practice_results r JOIN learning_items i ON i.id = r.item_id
           WHERE r.user_id IS NULL AND i.user_id IS NULL"""
    ).fetchone()[0]
    outbox = conn.execute("SELECT COUNT(*) FROM learning_sync_outbox WHERE synced_at IS NULL").fetchone()[0]
    return {
        "public_items": public_items,
        "local_items": local_items,
        "local_only_items": max(0, local_items - public_items),
        "course_cards": int(course_cards),
        "practice_results": int(results),
        "pending_events": int(outbox),
    }


def _snapshot_payload(conn: sqlite3.Connection, item: dict[str, Any], book_id: str, item_ref: str) -> dict[str, Any]:
    states = conn.execute(
        "SELECT * FROM item_skill_states WHERE item_id = ? AND user_id IS NULL ORDER BY skill",
        (item["id"],),
    ).fetchall()
    return {
        "catalog_id": book_id,
        "item_ref": item_ref,
        "updated_at": item.get("updated_at"),
        "item_summary": {
            "memory_interval_step": item.get("memory_interval_step"),
            "memory_next_review_at": item.get("memory_next_review_at"),
            "memory_last_result": item.get("memory_last_result"),
            "memory_last_reviewed_at": item.get("memory_last_reviewed_at"),
            "memory_review_count": item.get("memory_review_count"),
            "started_at": item.get("started_at"),
            "updated_at": item.get("updated_at"),
        },
        "states": [
            {"skill": row["skill"], **{key: row[key] for key in STATE_FIELDS if key in row.keys()}}
            for row in states if row["skill"] in SKILLS
        ],
    }


def bootstrap_local_progress(conn: sqlite3.Connection) -> int:
    """Replace pre-login queued events with snapshots that already include them."""
    catalog_index = _catalog_reference_index(conn)
    local_state(conn)
    conn.execute("DELETE FROM learning_sync_outbox WHERE synced_at IS NULL")
    created = 0
    items = conn.execute(
        """SELECT DISTINCT i.* FROM learning_items i
           JOIN item_skill_states s ON s.item_id = i.id AND s.user_id IS NULL
           WHERE i.user_id IS NULL
             AND (s.score <> 0 OR s.review_count > 0 OR s.linked_review_count > 0)
           ORDER BY i.id"""
    ).fetchall()
    for row in items:
        item = dict(row)
        reference = catalog_reference_for_item(conn, item["id"], catalog_index)
        if reference is None:
            continue
        book_id, item_ref = reference
        event_id = str(uuid4())
        enqueue_event(
            conn, event_id, "progress.snapshot.v1",
            _snapshot_payload(conn, item, book_id, item_ref),
            item.get("updated_at") or datetime.now().astimezone().isoformat(),
        )
        created += 1

    results = conn.execute(
        """SELECT r.*, t.prompt FROM practice_results r
           JOIN learning_items i ON i.id = r.item_id
           JOIN practice_tasks t ON t.id = r.task_id
           WHERE r.user_id IS NULL AND i.user_id IS NULL AND t.prompt != ?
           ORDER BY r.created_at, r.id""",
        (SYNC_TASK_PROMPT,),
    ).fetchall()
    for row in results:
        reference = catalog_reference_for_item(conn, row["item_id"], catalog_index)
        if reference is None:
            continue
        book_id, item_ref = reference
        event_id = _practice_history_event_id(row["id"])
        original = conn.execute(
            "SELECT device_id, event_type, payload, happened_at FROM learning_sync_inbox WHERE event_id = ? AND applied_at IS NOT NULL", (event_id,),
        ).fetchone()
        payload = {
            "catalog_id": book_id,
            "item_ref": item_ref,
            "skill": row["skill"],
            "task_type": row["task_type"],
            "is_correct": bool(row["is_correct"]),
            "self_rating": row["self_rating"],
            "interval_qualified": bool(row["interval_qualified"]),
        }
        happened_at = row["created_at"] or datetime.now().astimezone().isoformat()
        if original and original["event_type"] == "practice.history.v1":
            stored_payload = json.loads(original["payload"])
            if isinstance(stored_payload, dict) and stored_payload.keys() == payload.keys():
                # The term/catalog may have changed since this result was made.
                # Retry its immutable original envelope under the same event ID.
                payload = stored_payload
                happened_at = original["happened_at"]
        enqueue_event(
            conn,
            event_id,
            "practice.history.v1",
            payload,
            happened_at,
            origin_device_id=original["device_id"] if original else None,
        )
        created += 1

    for row in conn.execute(
        """SELECT card_id, correct_count, review_date FROM course_card_progress
           WHERE user_scope IN ('anonymous', '__local__') ORDER BY card_id"""
    ).fetchall():
        event_id = str(uuid4())
        enqueue_event(
            conn,
            event_id,
            "course.snapshot.v1",
            {"card_id": row["card_id"], "correct_count": int(row["correct_count"]), "review_date": row["review_date"]},
            row["review_date"] or datetime.now().astimezone().isoformat(),
        )
        created += 1

    conn.execute(
        "UPDATE learning_sync_local_state SET bootstrapped = 1, updated_at = CURRENT_TIMESTAMP WHERE singleton_id = 1"
    )
    return created


def _catalog_lookup(conn: sqlite3.Connection, cache: dict[tuple[str, str], str], book_id: str, item_ref: str) -> str | None:
    key = (book_id, item_ref)
    if key in cache:
        return cache[key]
    rows = conn.execute("SELECT text FROM word_book_entries WHERE book_id = ?", (book_id,)).fetchall()
    for row in rows:
        normalized = normalize_term(row["text"])
        if _content_reference(book_id, normalized) == item_ref:
            cache[key] = normalized
            return normalized
    cache[key] = ""
    return None


def _find_local_item(conn: sqlite3.Connection, payload: dict[str, Any], cache: dict[tuple[str, str], str]):
    book_id = payload.get("catalog_id")
    item_ref = payload.get("item_ref")
    if not isinstance(book_id, str) or not isinstance(item_ref, str):
        return None
    normalized = _catalog_lookup(conn, cache, book_id, item_ref)
    if not normalized:
        return None
    conn.create_function("normalize_term", 1, normalize_term, deterministic=True)
    item = conn.execute(
        """SELECT * FROM learning_items WHERE user_id IS NULL AND normalize_term(text) = ?
           ORDER BY created_at, id LIMIT 1""",
        (normalized,),
    ).fetchone()
    if item is not None:
        return item
    decisions = conn.execute(
        "SELECT item_id,base_text,status FROM item_form_decisions WHERE user_scope=? AND form=?",
        (LOCAL_COURSE_SCOPE, normalized),
    ).fetchall()
    if not decisions or any(row["status"] not in {"reviewed", "model", "confirmed"} for row in decisions):
        return None
    targets = {(row["item_id"], row["base_text"]) for row in decisions}
    if len(targets) != 1:
        return None
    item_id, base_text = next(iter(targets))
    return conn.execute(
        """SELECT items.* FROM learning_items AS items
           JOIN learning_item_terms AS terms ON terms.item_id=items.id
           WHERE items.id=? AND items.user_id IS NULL AND items.normalized_text=?
             AND terms.user_id IS NULL AND terms.normalized_text=?""",
        (item_id, base_text, normalized),
    ).fetchone()


def _ensure_skill_state(conn: sqlite3.Connection, item: sqlite3.Row, skill: str) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
        (item["id"], skill),
    ).fetchone()
    if row is not None:
        return row
    conn.execute(
        """INSERT INTO item_skill_states (id, user_id, item_id, skill)
           VALUES (?, ?, ?, ?)""",
        (str(uuid4()), item["user_id"], item["id"], skill),
    )
    return conn.execute(
        "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
        (item["id"], skill),
    ).fetchone()


def _item_has_progress(conn: sqlite3.Connection, item: sqlite3.Row) -> bool:
    if item["started_at"] or int(item["memory_review_count"] or 0) > 0:
        return True
    row = conn.execute(
        """SELECT 1 FROM item_skill_states WHERE item_id = ?
           AND (score <> 0 OR review_count > 0 OR linked_review_count > 0) LIMIT 1""",
        (item["id"],),
    ).fetchone()
    return row is not None


def _apply_snapshot(conn: sqlite3.Connection, payload: dict[str, Any], cache: dict[tuple[str, str], str]) -> bool:
    item = _find_local_item(conn, payload, cache)
    if item is None:
        return False
    local_had_progress = _item_has_progress(conn, item)
    snapshot_time = payload.get("updated_at") or ""
    for incoming in payload.get("states", []):
        if not isinstance(incoming, dict) or incoming.get("skill") not in SKILLS:
            continue
        current = _ensure_skill_state(conn, item, incoming["skill"])
        current_dict = dict(current)
        current_time = current_dict.get("updated_at") or ""
        incoming_time = parse_iso(snapshot_time)
        current_updated = parse_iso(current_time)
        incoming_is_newer = bool(incoming_time and (not current_updated or incoming_time >= current_updated))
        values: dict[str, Any] = {}
        for field in ("review_count", "retrieval_count", "mistake_count", "lapse_count", "linked_review_count"):
            values[field] = max(int(current_dict.get(field) or 0), int(incoming.get(field) or 0))
        if incoming_is_newer:
            for field in STATE_FIELDS:
                if field in incoming and field not in values and field not in {"skill", "updated_at"}:
                    values[field] = incoming[field]
            values["updated_at"] = snapshot_time or incoming.get("updated_at") or current_time
        if current_dict.get("review_count", 0) == 0 and current_dict.get("linked_review_count", 0) == 0 and current_dict.get("score", 0) == 0:
            for field in STATE_FIELDS:
                if field in incoming:
                    values[field] = incoming[field]
        assignments = ", ".join(f"{key} = ?" for key in values)
        conn.execute(
            f"UPDATE item_skill_states SET {assignments} WHERE id = ?",
            (*values.values(), current_dict["id"]),
        )

    summary = payload.get("item_summary", {})
    if isinstance(summary, dict):
        latest = parse_iso(summary.get("updated_at"))
        local_updated = parse_iso(item["updated_at"])
        values = {
            "memory_review_count": max(int(item["memory_review_count"] or 0), int(summary.get("memory_review_count") or 0)),
        }
        if not local_had_progress or (latest and (not local_updated or latest >= local_updated)):
            for field in ("memory_interval_step", "memory_next_review_at", "memory_last_result", "memory_last_reviewed_at"):
                if field in summary:
                    values[field] = summary[field]
            values["updated_at"] = summary.get("updated_at")
        started = [value for value in (item["started_at"], summary.get("started_at")) if value]
        if started:
            values["started_at"] = min(started)
        assignments = ", ".join(f"{key} = ?" for key in values)
        conn.execute(f"UPDATE learning_items SET {assignments} WHERE id = ?", (*values.values(), item["id"]))
    from api.services import learning_progress as learning_progress_service

    learning_progress_service.refresh_item_status(conn, item["id"])
    return True


def _insert_remote_practice_result(
    conn: sqlite3.Connection,
    event_id: str,
    happened_at: str,
    payload: dict[str, Any],
    item: sqlite3.Row,
    *,
    apply_progress: bool,
) -> None:
    skill = payload.get("skill")
    task_type = payload.get("task_type")
    if skill not in SKILLS or task_type not in {
        "reading_choice", "listening_choice", "spelling_input", "speaking_self_check", "usage_self_check",
    }:
        return
    task_id = str(uuid5(NAMESPACE_URL, f"learn-english-sync-task-v1:{event_id}"))
    conn.execute(
        """INSERT OR IGNORE INTO practice_tasks
           (id, user_id, item_id, skill, task_type, prompt, status, created_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?)""",
        (task_id, item["user_id"], item["id"], skill, task_type, SYNC_TASK_PROMPT, happened_at, happened_at),
    )
    score_delta = 0
    linked_skill = None
    linked_delta = None
    if apply_progress:
        direct = next((state for state in payload.get("states", []) if state.get("skill") == skill), {})
        score_delta = int(direct.get("score_delta") or 0)
        linked = next((state for state in payload.get("states", []) if state.get("skill") != skill), None)
        linked_skill = linked.get("skill") if linked else None
        linked_delta = int(linked.get("score_delta") or 0) if linked else None
    conn.execute(
        """INSERT OR IGNORE INTO practice_results
           (id, user_id, task_id, item_id, skill, task_type, is_correct, self_rating,
            score_change, linked_skill, linked_score_change, interval_qualified, feedback, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '来自其他设备', ?)""",
        (
            event_id, item["user_id"], task_id, item["id"], skill, task_type,
            int(bool(payload.get("is_correct"))), payload.get("self_rating"), score_delta,
            linked_skill, linked_delta, int(bool(payload.get("interval_qualified"))), happened_at,
        ),
    )


def _apply_progress_delta(
    conn: sqlite3.Connection,
    happened_at: str,
    payload: dict[str, Any],
    cache: dict[tuple[str, str], str],
) -> sqlite3.Row | None:
    item = _find_local_item(conn, payload, cache)
    if item is None:
        return None
    local_had_progress = _item_has_progress(conn, item)
    for patch in payload.get("states", []):
        if not isinstance(patch, dict) or patch.get("skill") not in SKILLS:
            continue
        current = _ensure_skill_state(conn, item, patch["skill"])
        row = dict(current)
        updates: dict[str, Any] = {
            "score": clamp_score(int(row.get("score") or 0) + int(patch.get("score_delta") or 0)),
        }
        for field in ("review_count", "retrieval_count", "mistake_count", "lapse_count", "linked_review_count"):
            updates[field] = max(0, int(row.get(field) or 0) + int(patch.get(f"{field}_delta") or 0))
        event_time = parse_iso(happened_at)
        current_time = parse_iso(row.get("updated_at"))
        skill_has_progress = any(int(row.get(field) or 0) for field in ("score", "review_count", "linked_review_count"))
        if not skill_has_progress or not current_time or (event_time and event_time >= current_time):
            for field in (
                "consecutive_successes", "last_result", "last_interval_days", "last_success_at",
                "last_mistake_type", "next_practice_focus", "last_reviewed_at", "next_review_at",
            ):
                if field in patch:
                    updates[field] = patch[field]
            updates["updated_at"] = patch.get("updated_at") or happened_at
        assignments = ", ".join(f"{field} = ?" for field in updates)
        conn.execute(f"UPDATE item_skill_states SET {assignments} WHERE id = ?", (*updates.values(), row["id"]))

    summary = payload.get("item_summary", {})
    if isinstance(summary, dict):
        event_time = parse_iso(happened_at)
        local_time = parse_iso(item["updated_at"])
        updates = {
            "memory_review_count": max(
                0,
                int(item["memory_review_count"] or 0) + int(summary.get("memory_review_count_delta") or 0),
            ),
        }
        if not local_had_progress or not local_time or (event_time and event_time >= local_time):
            for field in (
                "memory_interval_step", "memory_next_review_at", "memory_last_result", "memory_last_reviewed_at",
            ):
                if field in summary:
                    updates[field] = summary[field]
            updates["updated_at"] = summary.get("updated_at") or happened_at
        if summary.get("started_at"):
            current_started = item["started_at"]
            updates["started_at"] = min(value for value in (current_started, summary["started_at"]) if value)
        assignments = ", ".join(f"{field} = ?" for field in updates)
        conn.execute(f"UPDATE learning_items SET {assignments} WHERE id = ?", (*updates.values(), item["id"]))

    from api.services import learning_progress as learning_progress_service

    learning_progress_service.refresh_item_status(conn, item["id"])
    return item


def _apply_practice_result(conn: sqlite3.Connection, event_id: str, happened_at: str, payload: dict[str, Any], cache: dict[tuple[str, str], str]) -> bool:
    item = _apply_progress_delta(conn, happened_at, payload, cache)
    if item is None:
        return False
    _insert_remote_practice_result(conn, event_id, happened_at, payload, item, apply_progress=True)
    return True


def _valid_course_card_ids() -> set[str]:
    from api.services import course_tasks

    return {
        card["id"]
        for course in course_tasks.catalog()
        for lesson in course["lessons"]
        for card in lesson["cards"]
    }


def _apply_course_snapshot(conn: sqlite3.Connection, payload: dict[str, Any]) -> bool:
    card_id = payload.get("card_id")
    if not isinstance(card_id, str) or card_id not in _valid_course_card_ids():
        return True
    incoming_count = max(0, int(payload.get("correct_count") or 0))
    current = conn.execute(
        "SELECT correct_count, review_date FROM course_card_progress WHERE user_scope = ? AND card_id = ?",
        (LOCAL_COURSE_SCOPE, card_id),
    ).fetchone()
    if current is None or incoming_count > int(current["correct_count"] or 0):
        conn.execute(
            """INSERT INTO course_card_progress(user_scope, card_id, correct_count, review_date)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(user_scope, card_id) DO UPDATE SET
                 correct_count = excluded.correct_count, review_date = excluded.review_date""",
            (LOCAL_COURSE_SCOPE, card_id, incoming_count, payload.get("review_date")),
        )
    return True


def _apply_course_result(conn: sqlite3.Connection, payload: dict[str, Any], happened_at: str) -> bool:
    card_id = payload.get("card_id")
    if not isinstance(card_id, str) or card_id not in _valid_course_card_ids():
        return True
    current = conn.execute(
        "SELECT correct_count FROM course_card_progress WHERE user_scope = ? AND card_id = ?",
        (LOCAL_COURSE_SCOPE, card_id),
    ).fetchone()
    count = (int(current["correct_count"] or 0) if current else 0) + 1
    event_time = parse_iso(happened_at) or learning_progress.current_time()
    interval = COURSE_INTERVALS[min(count - 1, len(COURSE_INTERVALS) - 1)]
    review_date = (learning_progress.study_day(event_time) + timedelta(days=interval)).isoformat()
    conn.execute(
        """INSERT INTO course_card_progress(user_scope, card_id, correct_count, review_date)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(user_scope, card_id) DO UPDATE SET
             correct_count = excluded.correct_count, review_date = excluded.review_date""",
        (LOCAL_COURSE_SCOPE, card_id, count, review_date),
    )
    return True


def _apply_event(conn: sqlite3.Connection, event: dict[str, Any], cache: dict[tuple[str, str], str]) -> bool:
    event_id = str(event.get("event_id") or "")
    event_type = event.get("event_type")
    payload = event.get("payload")
    happened_at = str(event.get("happened_at") or "")
    if not isinstance(payload, dict):
        return True
    if event_type == "progress.snapshot.v1":
        return _apply_snapshot(conn, payload, cache)
    if event_type == "practice.history.v1":
        item = _find_local_item(conn, payload, cache)
        if item is None:
            return False
        _insert_remote_practice_result(conn, event_id, happened_at, payload, item, apply_progress=False)
        return True
    if event_type == "practice.result.v1":
        return _apply_practice_result(conn, event_id, happened_at, payload, cache)
    if event_type == "progress.delta.v1":
        return _apply_progress_delta(conn, happened_at, payload, cache) is not None
    if event_type == "course.snapshot.v1":
        return _apply_course_snapshot(conn, payload)
    if event_type == "course.result.v1":
        return _apply_course_result(conn, payload, happened_at)
    # Unknown protocol events are retained by the cloud but do not block this client.
    return True


def _receive_page(conn: sqlite3.Connection, page: dict[str, Any], own_device_id: str) -> tuple[int, int]:
    cache: dict[tuple[str, str], str] = {}
    received = 0
    applied = 0
    for event in page.get("events", []):
        event_id = str(event["event_id"])
        inserted = conn.execute(
            """INSERT OR IGNORE INTO learning_sync_inbox
               (event_id, device_id, event_type, payload, happened_at)
               VALUES (?, ?, ?, ?, ?)""",
            (
                event_id,
                str(event.get("device_id") or ""),
                str(event.get("event_type") or ""),
                json.dumps(event.get("payload") or {}, ensure_ascii=False),
                str(event.get("happened_at") or ""),
            ),
        )
        if inserted.rowcount == 0:
            if event.get("event_type") == "practice.history.v1":
                # Copied profiles have already-applied placeholders. Retain
                # the cloud envelope without inserting the practice twice.
                conn.execute(
                    """UPDATE learning_sync_inbox SET device_id=?, payload=?, happened_at=?
                       WHERE event_id=? AND event_type='practice.history.v1'""",
                    (str(event["device_id"]), json.dumps(event["payload"], ensure_ascii=False),
                     str(event["happened_at"]), event_id),
                )
            existing = conn.execute(
                "SELECT applied_at FROM learning_sync_inbox WHERE event_id = ?",
                (event_id,),
            ).fetchone()
            if existing and existing["applied_at"]:
                continue
        else:
            received += 1
        if str(event.get("device_id")) == own_device_id:
            conn.execute("UPDATE learning_sync_inbox SET applied_at = CURRENT_TIMESTAMP WHERE event_id = ?", (event_id,))
            continue
        try:
            did_apply = _apply_event(conn, event, cache)
        except (KeyError, TypeError, ValueError, OverflowError):
            did_apply = True
        if did_apply:
            conn.execute("UPDATE learning_sync_inbox SET applied_at = CURRENT_TIMESTAMP WHERE event_id = ?", (event_id,))
            applied += 1
    return received, applied


def _apply_pending_inbox(conn: sqlite3.Connection) -> int:
    rows = conn.execute(
        "SELECT * FROM learning_sync_inbox WHERE applied_at IS NULL ORDER BY received_at, event_id"
    ).fetchall()
    cache: dict[tuple[str, str], str] = {}
    applied = 0
    for row in rows:
        event = {
            "event_id": row["event_id"], "device_id": row["device_id"],
            "event_type": row["event_type"], "payload": json.loads(row["payload"]),
            "happened_at": row["happened_at"],
        }
        try:
            did_apply = _apply_event(conn, event, cache)
        except (KeyError, TypeError, ValueError, OverflowError):
            did_apply = True
        if did_apply:
            conn.execute("UPDATE learning_sync_inbox SET applied_at = CURRENT_TIMESTAMP WHERE event_id = ?", (row["event_id"],))
            applied += 1
    return applied


def pending_events(conn: sqlite3.Connection, limit: int = 100) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT event_id, device_id, event_type, payload, happened_at
           FROM learning_sync_outbox WHERE synced_at IS NULL
           ORDER BY created_at, event_id LIMIT ?""",
        (limit,),
    ).fetchall()
    return [
        {**dict(row), "payload": json.loads(row["payload"])}
        for row in rows
    ]


def mark_uploaded(conn: sqlite3.Connection, event_ids: list[str]) -> None:
    if not event_ids:
        return
    conn.executemany(
        "UPDATE learning_sync_outbox SET synced_at = CURRENT_TIMESTAMP WHERE event_id = ?",
        [(event_id,) for event_id in event_ids],
    )


def bind_account(conn: sqlite3.Connection, account_id: str) -> dict[str, Any]:
    state = local_state(conn)
    linked_id = state.get("account_id")
    if linked_id and linked_id != account_id:
        raise SyncAccountMismatch("此本机学习资料已绑定其他同步账户")
    conn.execute(
        "UPDATE learning_sync_local_state SET account_id = ?, updated_at = CURRENT_TIMESTAMP WHERE singleton_id = 1",
        (account_id,),
    )
    return local_state(conn)


def _pull_pages(conn: sqlite3.Connection, *, max_pages: int = 20):
    state = local_state(conn)
    cursor = str(state.get("cursor") or "0")
    received_total = 0
    applied_total = 0
    has_more = False
    for _ in range(max_pages):
        page = yield ("pull", cursor)
        if not isinstance(page, dict) or not isinstance(page.get("events"), list) or not isinstance(page.get("cursor"), str):
            raise ValueError("Supabase 同步数据格式无效")
        received, applied = _receive_page(conn, page, state["device_id"])
        received_total += received
        applied_total += applied
        cursor = page["cursor"]
        conn.execute(
            "UPDATE learning_sync_local_state SET cursor = ?, updated_at = CURRENT_TIMESTAMP WHERE singleton_id = 1",
            (cursor,),
        )
        applied_total += _apply_pending_inbox(conn)
        conn.commit()
        has_more = bool(page.get("has_more"))
        if not has_more:
            break
    return received_total, applied_total, has_more


def _push_pending(conn: sqlite3.Connection, *, max_batches: int = 20):
    # Repair envelopes queued by older clients from the canonical history
    # received above. Upload acknowledgement still comes from the cloud.
    for row in conn.execute(
        """SELECT o.event_id, o.payload AS queued_payload, i.device_id, i.payload, i.happened_at
           FROM learning_sync_outbox o JOIN learning_sync_inbox i USING(event_id)
           WHERE o.synced_at IS NULL AND o.event_type='practice.history.v1'
             AND i.event_type='practice.history.v1' AND i.payload <> '{}'"""
    ).fetchall():
        original = json.loads(row["payload"])
        queued = json.loads(row["queued_payload"])
        if isinstance(original, dict) and original.keys() == queued.keys():
            conn.execute(
                "UPDATE learning_sync_outbox SET device_id=?, payload=?, happened_at=? WHERE event_id=?",
                (row["device_id"], row["payload"], row["happened_at"], row["event_id"]),
            )
    conn.commit()
    uploaded = 0
    remaining = False
    for _ in range(max_batches):
        events = pending_events(conn)
        if not events:
            break
        response = yield ("push", events)
        acknowledgements = response.get("acknowledged") if isinstance(response, dict) else None
        if not isinstance(acknowledgements, list):
            raise ValueError("Supabase 同步确认格式无效")
        acknowledged_ids = [str(entry["event_id"]) for entry in acknowledgements if isinstance(entry, dict) and entry.get("event_id")]
        allowed_ids = {event["event_id"] for event in events}
        if not acknowledged_ids or any(event_id not in allowed_ids for event_id in acknowledged_ids):
            raise ValueError("Supabase 同步确认与待上传记录不匹配")
        mark_uploaded(conn, acknowledged_ids)
        conn.commit()
        uploaded += len(set(acknowledged_ids))
        if len(set(acknowledged_ids)) < len(events):
            remaining = True
            break
    else:
        remaining = bool(pending_events(conn, limit=1))
    return uploaded, remaining


def _exchange(conn: sqlite3.Connection, account_id: str):
    """Pull before first snapshot, then exchange durable, idempotent event batches."""
    state = bind_account(conn, account_id)
    conn.commit()
    received, applied, pull_more = (yield from _pull_pages(conn))
    applied += _apply_pending_inbox(conn)
    conn.commit()
    state = local_state(conn)
    if pull_more:
        # A later page can contain the immutable version of a copied result.
        # Finish receiving the account before deriving or uploading history.
        return {
            "uploaded": 0, "received": received, "applied": applied,
            "pending_events": conn.execute("SELECT COUNT(*) FROM learning_sync_outbox WHERE synced_at IS NULL").fetchone()[0],
            "unmatched_events": conn.execute("SELECT COUNT(*) FROM learning_sync_inbox WHERE applied_at IS NULL").fetchone()[0],
            "has_more": True, "cursor": str(state.get("cursor") or "0"),
            "bootstrapped": bool(state.get("bootstrapped")), "bootstrapped_now": False,
        }
    bootstrapped_now = not bool(state.get("bootstrapped"))
    if bootstrapped_now:
        bootstrap_local_progress(conn)
        conn.commit()
    uploaded, push_more = (yield from _push_pending(conn))
    received_after, applied_after, pull_more_after = (yield from _pull_pages(conn))
    applied_after += _apply_pending_inbox(conn)
    conn.commit()
    pending = conn.execute("SELECT COUNT(*) FROM learning_sync_outbox WHERE synced_at IS NULL").fetchone()[0]
    unapplied = conn.execute("SELECT COUNT(*) FROM learning_sync_inbox WHERE applied_at IS NULL").fetchone()[0]
    final_state = local_state(conn)
    return {
        "uploaded": uploaded,
        "received": received + received_after,
        "applied": applied + applied_after,
        "pending_events": int(pending),
        "unmatched_events": int(unapplied),
        "has_more": bool(pull_more or pull_more_after or push_more or pending),
        "cursor": str(final_state.get("cursor") or "0"),
        "bootstrapped": bool(final_state.get("bootstrapped")),
        "bootstrapped_now": bootstrapped_now,
    }


def run_sync(conn: sqlite3.Connection, cloud, access_token: str, account_id: str) -> dict[str, Any]:
    """Drive the shared exchange with a synchronous transport (CLI/tools)."""
    exchange = _exchange(conn, account_id)
    response = None
    try:
        while True:
            try:
                operation, payload = exchange.send(response)
            except StopIteration as done:
                return done.value
            response = getattr(cloud, operation)(payload, access_token)
    finally:
        exchange.close()


async def run_sync_async(conn: sqlite3.Connection, cloud, access_token: str, account_id: str) -> dict[str, Any]:
    """Yield during HTTPS without holding a SQLite write transaction.

    Only exact acknowledged event IDs are marked uploaded. Local answers saved
    while a request is waiting are picked up by the next outbox batch.
    """
    exchange = _exchange(conn, account_id)
    response = None
    try:
        while True:
            try:
                operation, payload = exchange.send(response)
            except StopIteration as done:
                return done.value
            response = await getattr(cloud, operation)(payload, access_token)
    finally:
        exchange.close()
