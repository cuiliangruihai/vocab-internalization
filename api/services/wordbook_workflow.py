from __future__ import annotations

import sqlite3
from typing import Any
from uuid import uuid4

from api import deps
from api.schemas import ItemCreate
from api.services import items as items_service
from api.services import learning_progress as learning_progress_service
from api.services.learning_item_intake import SQLiteIntakePersistence, intake_learning_item
from api.services.progression import is_skill_unlocked
from api.utils import normalize_term, parse_phonetic_parts

QUICK_REVIEW_TARGET_SCORE = learning_progress_service.READING_MASTERED_THRESHOLD


class InvalidWordBookQueue(ValueError):
    """Raised when a requested word-book queue is not supported."""


class EmptyWordBookRecognition(ValueError):
    """Raised when a bulk recognition request contains no usable terms."""


def _prepare_mastered_item_for_new_learning(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
    operation_time,
) -> None:
    row = conn.execute(
        "SELECT * FROM learning_items WHERE id = ? AND user_id IS ?",
        (item_id, user_id),
    ).fetchone()
    if not row or row["started_at"] or row["primary_skill"] != "reading":
        return

    item = dict(row)
    selected = items_service.selected_practice_skills(item)
    scores = items_service.get_skill_scores(conn, item_id)
    enabled = set(deps.mixed_practice_skills())
    progressive = deps.progressive_practice_settings()
    next_skill = next(
        (
            skill for skill in selected
            if skill != "reading"
            and skill in enabled
            and is_skill_unlocked(skill, scores, progressive)
        ),
        None,
    )
    if next_skill:
        conn.execute(
            "UPDATE learning_items SET primary_skill = ?, updated_at = ? WHERE id = ?",
            (next_skill, operation_time.isoformat(), item_id),
        )
        return

    conn.execute(
        """UPDATE learning_items
           SET started_at = COALESCE(started_at, ?), status = 'reading_mastered', updated_at = ?
           WHERE id = ?""",
        (operation_time.isoformat(), operation_time.isoformat(), item_id),
    )


def validate_word_book_queue(queue: str) -> None:
    if queue not in {"todo", "reviewed", "all"}:
        raise InvalidWordBookQueue(queue)


def normalize_recognition_texts(
    entry_texts: list[str],
    not_known_texts: list[str] | None = None,
) -> tuple[list[str], list[str]]:
    normalized_entries = list(dict.fromkeys(normalize_term(text) for text in entry_texts if normalize_term(text)))
    normalized_not_known = list(
        dict.fromkeys(normalize_term(text) for text in (not_known_texts or []) if normalize_term(text))
    )
    if not normalized_entries and not normalized_not_known:
        raise EmptyWordBookRecognition()
    return normalized_entries, normalized_not_known


def quick_review_user_scope(user_id: str | None) -> str:
    """Map the optional local user to a stable scope for quick-review state."""
    return user_id or "__local__"


def mark_quick_review_not_known(
    conn: sqlite3.Connection,
    book_id: str,
    texts: list[str],
    user_id: str | None = None,
) -> int:
    scope = quick_review_user_scope(user_id)
    normalized = list(dict.fromkeys(normalize_term(text) for text in texts if normalize_term(text)))
    for text in normalized:
        conn.execute(
            """
            INSERT INTO word_book_quick_review_states
              (id, user_scope, book_id, normalized_text, state, updated_at)
            VALUES (?, ?, ?, ?, 'not_known', CURRENT_TIMESTAMP)
            ON CONFLICT(user_scope, book_id, normalized_text)
            DO UPDATE SET state = 'not_known', updated_at = CURRENT_TIMESTAMP
            """,
            (str(uuid4()), scope, book_id, text),
        )
    return len(normalized)


def clear_quick_review_state(
    conn: sqlite3.Connection,
    book_id: str,
    texts: list[str],
    user_id: str | None = None,
) -> int:
    scope = quick_review_user_scope(user_id)
    normalized = list(dict.fromkeys(normalize_term(text) for text in texts if normalize_term(text)))
    if not normalized:
        return 0
    placeholders = ", ".join("?" for _ in normalized)
    cursor = conn.execute(
        f"""
        DELETE FROM word_book_quick_review_states
        WHERE user_scope = ? AND book_id = ? AND normalized_text IN ({placeholders})
        """,
        [scope, book_id, *normalized],
    )
    return cursor.rowcount


def list_word_book_entries(
    conn: sqlite3.Connection,
    book_id: str,
    search: str | None = None,
    page: int = 1,
    limit: int = 50,
    queue: str = "todo",
    user_id: str | None = None,
) -> dict[str, Any]:
    validate_word_book_queue(queue)

    term = (search or "").strip().lower()
    review_scope = quick_review_user_scope(user_id)
    joins = """
        FROM word_book_entries
        LEFT JOIN learning_item_terms AS terms
          ON terms.normalized_text = lower(trim(word_book_entries.text)) AND terms.user_id IS ?
        LEFT JOIN learning_items ON learning_items.id = terms.item_id
        LEFT JOIN item_skill_states reading
          ON reading.item_id = learning_items.id
         AND reading.user_id IS ?
         AND reading.skill = 'reading'
        LEFT JOIN word_book_quick_review_states quick_review
          ON quick_review.user_scope = ?
         AND quick_review.book_id = word_book_entries.book_id
         AND quick_review.normalized_text = lower(trim(word_book_entries.text))
         AND quick_review.state = 'not_known'
    """
    where_parts = ["word_book_entries.book_id = ?"]
    params: list[Any] = [user_id, user_id, review_scope, book_id]
    if term:
        where_parts.append("word_book_entries.text LIKE ?")
        params.append(f"%{term}%")
    if queue == "todo":
        where_parts.extend(["COALESCE(reading.score, 0) < ?", "quick_review.id IS NULL"])
        params.append(QUICK_REVIEW_TARGET_SCORE)
    elif queue == "reviewed":
        where_parts.extend(["COALESCE(reading.score, 0) < ?", "quick_review.id IS NOT NULL"])
        params.append(QUICK_REVIEW_TARGET_SCORE)
    where = "WHERE " + " AND ".join(where_parts)
    total = conn.execute(f"SELECT COUNT(*) AS count {joins} {where}", params).fetchone()["count"]
    rows = conn.execute(
        f"""
        SELECT word_book_entries.text, word_book_entries.position,
               learning_items.id AS item_id,
               COALESCE(NULLIF(learning_items.meaning_zh, '待补充释义'), word_book_entries.meaning_zh) AS meaning_zh,
               word_book_entries.phonetic, word_book_entries.phonetic_parts,
               word_book_entries.example_sentence, word_book_entries.example_translation,
               COALESCE(word_book_entries.enrichment_status, 'pending') AS enrichment_status,
               COALESCE(reading.score, 0) AS reading_score,
               CASE WHEN quick_review.id IS NULL THEN 0 ELSE 1 END AS quick_reviewed
        {joins}
        {where}
        ORDER BY word_book_entries.position ASC
        LIMIT ? OFFSET ?
        """,
        [*params, limit, (page - 1) * limit],
    ).fetchall()
    entries = []
    for row in rows:
        item_id = row["item_id"]
        entries.append({
            "text": row["text"],
            "position": row["position"],
            "item_id": item_id,
            "meaning_zh": row["meaning_zh"],
            "phonetic": row["phonetic"],
            "phonetic_parts": row["phonetic_parts"],
            "example_sentence": row["example_sentence"],
            "example_translation": row["example_translation"],
            "enrichment_status": row["enrichment_status"],
            "reading_score": int(row["reading_score"] or 0),
            "quick_reviewed": bool(row["quick_reviewed"]),
            "skills": items_service.get_skill_scores(conn, item_id) if item_id else {},
        })
    return {
        "entries": entries,
        "total": total,
        "page": page,
        "limit": limit,
        "queue": queue,
        "pages": (total + limit - 1) // limit,
    }


def recognize_word_book_entries(
    conn: sqlite3.Connection,
    book_id: str,
    entry_texts: list[str],
    not_known_texts: list[str] | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    normalized_entries, normalized_not_known = normalize_recognition_texts(entry_texts, not_known_texts)

    book = conn.execute("SELECT name FROM word_books WHERE id = ?", (book_id,)).fetchone()
    book_name = book["name"] if book else "词书"
    entry_rows = conn.execute(
        """
        SELECT text, meaning_zh, phonetic, phonetic_parts,
               example_sentence, example_translation,
               COALESCE(enrichment_status, 'pending') AS enrichment_status
        FROM word_book_entries
        WHERE book_id = ?
        """,
        (book_id,),
    ).fetchall()
    entries_by_text = {normalize_term(row["text"]): row for row in entry_rows}
    existing_rows = conn.execute(
        "SELECT id, text, item_type, meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation, priority, note FROM learning_items WHERE user_id IS ?",
        (user_id,),
    ).fetchall()
    existing_by_text = {normalize_term(row["text"]): row for row in existing_rows}

    valid_ids: list[str] = []
    created_count = 0
    already_enrolled_count = 0
    already_at_target_count = 0
    not_found_texts: list[str] = []
    incomplete_texts: list[str] = []
    skipped_texts: list[str] = []
    recognized_texts: list[str] = []
    persistence = SQLiteIntakePersistence(connection=conn)

    for text in normalized_entries:
        existing = existing_by_text.get(text)
        entry = entries_by_text.get(text)
        if not existing and not entry:
            not_found_texts.append(text)
            continue
        meaning = (entry["meaning_zh"] or "").strip() if entry else (existing["meaning_zh"] or "").strip()

        if existing and existing["priority"] != "skip":
            previous_reading = conn.execute(
                "SELECT score FROM item_skill_states WHERE item_id = ? AND user_id IS ? AND skill = 'reading'",
                (existing["id"], user_id),
            ).fetchone()
            if previous_reading and int(previous_reading["score"] or 0) >= QUICK_REVIEW_TARGET_SCORE:
                already_at_target_count += 1
        intake_result = intake_learning_item(
            ItemCreate(
                text=(entry["text"] if entry else existing["text"]),
                item_type=(existing["item_type"] if existing else ("phrase" if " " in entry["text"] else "word")),
                meaning_zh=meaning or "待补充释义",
                phonetic=(entry["phonetic"] if entry else existing["phonetic"]),
                phonetic_parts=(parse_phonetic_parts(entry["phonetic_parts"]) if entry else parse_phonetic_parts(existing["phonetic_parts"])),
                example_sentence=(entry["example_sentence"] if entry else existing["example_sentence"]),
                example_translation=(entry["example_translation"] if entry else existing["example_translation"]),
                priority="recognize" if not existing else existing["priority"],
                note=f"由 {book_name} 快速标记为认识" if not existing else existing["note"],
            ),
            user_id=user_id,
            source_type="wordbook",
            persistence=persistence,
            explicit_priority=False,
            explicit_import=False,
            allow_new_sense=False,
        )
        if intake_result["outcome"] in {"skipped", "pending"}:
            skipped_texts.append(text)
            continue
        item = intake_result["item"]
        if intake_result["needs_definition"]:
            incomplete_texts.append(text)
        existing_by_text[text] = {"id": item["id"], "text": item["text"], "priority": item["priority"]}
        valid_ids.append(item["id"])
        recognized_texts.append(text)
        if intake_result["outcome"] == "created":
            created_count += 1
        else:
            already_enrolled_count += 1

    operation_time = learning_progress_service.current_time()
    if valid_ids:
        for item_id in valid_ids:
            item = conn.execute(
                "SELECT priority FROM learning_items WHERE id = ? AND user_id IS ?",
                (item_id, user_id),
            ).fetchone()
            if item and item["priority"] != "skip":
                items_service.ensure_practice_skill(conn, item_id, "reading", user_id)
                learning_progress_service.record_wordbook_recognition(
                    conn, item_id, user_id, operation_time
                )
                _prepare_mastered_item_for_new_learning(conn, item_id, user_id, operation_time)
            learning_progress_service.refresh_item_status(conn, item_id, operation_time)

    clear_quick_review_state(conn, book_id, recognized_texts, user_id)
    known_set = set(normalized_entries)
    not_known_candidates = [text for text in normalized_not_known if text not in known_set]
    not_known_valid = [text for text in not_known_candidates if text in entries_by_text]
    not_known_not_found = [text for text in not_known_candidates if text not in entries_by_text]
    not_known_count = mark_quick_review_not_known(conn, book_id, not_known_valid, user_id)

    return {
        "recognized_count": len(valid_ids),
        "created_count": created_count,
        "already_enrolled_count": already_enrolled_count,
        "already_at_target_count": already_at_target_count,
        "not_found_texts": not_found_texts,
        "incomplete_texts": incomplete_texts,
        "skipped_texts": skipped_texts,
        "not_known_count": not_known_count,
        "not_known_texts": not_known_not_found,
        "reading_score": QUICK_REVIEW_TARGET_SCORE,
        "items": valid_ids,
    }


def restore_word_book_quick_review(
    conn: sqlite3.Connection,
    book_id: str,
    entry_texts: list[str],
    user_id: str | None = None,
) -> dict[str, Any]:
    normalized = list(dict.fromkeys(normalize_term(text) for text in entry_texts if normalize_term(text)))
    restored_count = clear_quick_review_state(conn, book_id, normalized, user_id)
    return {"restored_count": restored_count, "items": normalized}
