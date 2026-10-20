from __future__ import annotations

import sqlite3
from typing import Any

from api.schemas import ItemCreate
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import learning_progress as learning_progress_service
from api.services.learning_item_intake import SQLiteIntakePersistence, intake_learning_item
from api.utils import normalize_term, parse_phonetic_parts
from .common import _lookup_tree_source, _tree_terms_cte

def add_random_tree_words(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    count: int,
    load_env=None,
    user_id: str | None = None,
) -> dict[str, Any]:
    selected_sql, params, deck_ids = _tree_terms_cte(tree)
    rows = conn.execute(
        f"""
        SELECT selected.normalized_text AS text
        FROM ({selected_sql}) selected
        LEFT JOIN learning_items
          ON lower(trim(learning_items.text)) = selected.normalized_text
         AND learning_items.user_id IS ?
        WHERE learning_items.id IS NULL
        ORDER BY RANDOM()
        LIMIT ?
        """,
        [*params, user_id, count * 4],
    ).fetchall()
    created_items: list[dict[str, str]] = []
    skipped_count = 0
    reused_count = 0
    persistence = SQLiteIntakePersistence()
    for row in rows:
        if len(created_items) >= count:
            break
        text = row["text"]
        lookup = _lookup_tree_source(conn, text)
        result = intake_learning_item(
            ItemCreate(
                text=text,
                item_type=lookup["item_type"] if lookup else agent_service.infer_item_type(text),
                meaning_zh=lookup["meaning_zh"] if lookup else "待补充释义",
                phonetic=lookup.get("phonetic") if lookup else None,
                phonetic_parts=lookup.get("phonetic_parts") if lookup else None,
                example_sentence=lookup.get("example_sentence") if lookup else None,
                example_translation=lookup.get("example_translation") if lookup else None,
                priority="core",
                note="由共同词表批量纳入学习",
            ),
            user_id=user_id,
            source_type="deck",
            persistence=persistence,
            load_env=load_env,
            explicit_priority=False,
            explicit_import=True,
            allow_new_sense=False,
        )
        if result["outcome"] in {"skipped", "pending"}:
            skipped_count += 1
            continue
        item = result["item"]
        created_items.append({"id": item["id"], "text": item["text"], "result": result["outcome"]})
        reused_count += result["outcome"] == "reused"
    return {
        "deck_ids": deck_ids,
        "added_count": len(created_items),
        "created_count": len(created_items) - reused_count,
        "reused_count": reused_count,
        "skipped_count": skipped_count,
        "items": created_items,
    }


def recognize_tree_words(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    entry_texts: list[str],
    user_id: str | None = None,
    target_score: int = 60,
    load_env=None,
) -> dict[str, Any]:
    """Enroll selected terms as recognized, filling missing material through intake."""
    del target_score
    selected_sql, params, deck_ids = _tree_terms_cte(tree)
    selected_terms = {
        row["normalized_text"]
        for row in conn.execute(f"SELECT normalized_text FROM ({selected_sql})", params).fetchall()
    }
    requested = list(dict.fromkeys(normalize_term(text) for text in entry_texts if normalize_term(text)))
    if not requested:
        raise ValueError("请先输入要标记的词")

    existing_rows = conn.execute(
        "SELECT * FROM learning_items WHERE user_id IS ?",
        (user_id,),
    ).fetchall()
    existing_by_text = {normalize_term(row["text"]): row for row in existing_rows}
    valid_ids: list[str] = []
    undo_actions: list[dict[str, Any]] = []
    created_count = 0
    already_enrolled_count = 0
    not_found_texts: list[str] = []
    incomplete_texts: list[str] = []
    skipped_texts: list[str] = []
    persistence = SQLiteIntakePersistence(connection=conn)

    for text in requested:
        if text not in selected_terms:
            not_found_texts.append(text)
            continue
        existing_row = existing_by_text.get(text)
        existing = dict(existing_row) if existing_row else None
        lookup = _lookup_tree_source(conn, text) if not existing else None
        source = existing or lookup or {}
        if existing and existing["priority"] != "skip":
            previous_reading = conn.execute(
                "SELECT score FROM item_skill_states WHERE item_id = ? AND user_id IS ? AND skill = 'reading'",
                (existing["id"], user_id),
            ).fetchone()
        intake_result = intake_learning_item(
            ItemCreate(
                text=source.get("text") or text,
                item_type=source.get("item_type") or agent_service.infer_item_type(text),
                meaning_zh=source.get("meaning_zh") or "待补充释义",
                phonetic=source.get("phonetic"),
                phonetic_parts=(
                    parse_phonetic_parts(source["phonetic_parts"])
                    if existing
                    else source.get("phonetic_parts")
                ),
                example_sentence=source.get("example_sentence"),
                example_translation=source.get("example_translation"),
                priority="recognize" if not existing else existing["priority"],
                note="由共同词表快速标记为认识" if not existing else existing["note"],
            ),
            user_id=user_id,
            source_type="deck",
            persistence=persistence,
            load_env=load_env,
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
        existing_by_text[text] = item
        valid_ids.append(item["id"])
        undo_actions.append({
            "text": text,
            "item_id": item["id"],
            "created": intake_result["outcome"] == "created",
            "previous_priority": existing["priority"] if existing else None,
            "previous_reading_score": int(previous_reading["score"] or 0) if existing and previous_reading else 0,
        })
        created_count += intake_result["outcome"] == "created"
        already_enrolled_count += intake_result["outcome"] == "reused"

    operation_time = learning_progress_service.current_time()
    current_reading_scores: list[int] = []
    reading_score_changes: list[int] = []
    if valid_ids:
        for item_id in valid_ids:
            item = conn.execute("SELECT priority FROM learning_items WHERE id = ?", (item_id,)).fetchone()
            if item and item["priority"] != "skip":
                items_service.ensure_practice_skill(conn, item_id, "reading", user_id)
                result = learning_progress_service.record_self_report(
                    conn, item_id, "reading", user_id, operation_time
                )
                if result:
                    current_reading_scores.append(result["score"])
                    reading_score_changes.append(result["score_change"])
        for item_id in valid_ids:
            learning_progress_service.refresh_item_status(conn, item_id, operation_time)

    return {
        "deck_ids": deck_ids,
        "recognized_count": len(valid_ids),
        "created_count": created_count,
        "already_enrolled_count": already_enrolled_count,
        "not_found_texts": not_found_texts,
        "incomplete_texts": incomplete_texts,
        "skipped_texts": skipped_texts,
        "reading_score": current_reading_scores[-1] if current_reading_scores else 0,
        "score_change": reading_score_changes[-1] if reading_score_changes else 0,
        "items": valid_ids,
        "undo_actions": undo_actions,
    }


def review_tree_words(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    user_id: str | None = None,
    limit: int = 10,
    exclude_texts: list[str] | None = None,
    target_score: int = 60,
) -> dict[str, Any]:
    """Return the next small batch of composition words not known for reading."""
    selected_sql, params, deck_ids = _tree_terms_cte(tree)
    excluded = {normalize_term(text) for text in (exclude_texts or []) if normalize_term(text)}
    del target_score
    rows = conn.execute(
        f"""
        SELECT selected.normalized_text AS text,
               learning_items.id AS item_id,
               learning_items.meaning_zh AS learning_meaning,
               COALESCE(reading.score, 0) AS reading_score
        FROM ({selected_sql}) selected
        LEFT JOIN learning_items
          ON lower(trim(learning_items.text)) = selected.normalized_text
         AND learning_items.user_id IS ?
        LEFT JOIN item_skill_states reading
          ON reading.item_id = learning_items.id
         AND reading.skill = 'reading'
         AND reading.user_id IS ?
        WHERE COALESCE(reading.score, 0) < ?
        ORDER BY text ASC
    """,
        [*params, user_id, user_id, learning_progress_service.RECOGNIZED_SCORE_THRESHOLD],
    ).fetchall()
    candidates = [row for row in rows if row["text"] not in excluded]
    batch_limit = max(1, min(limit, 10))
    batch_candidates = candidates[:batch_limit]
    meanings: dict[str, str] = {}
    if batch_candidates:
        candidate_texts = list(dict.fromkeys(row["text"] for row in batch_candidates))
        placeholders = ",".join("?" for _ in candidate_texts)
        for source in conn.execute(
            f"""
            SELECT lower(trim(text)) AS normalized_text, meaning_zh
            FROM word_book_entries
            WHERE lower(trim(text)) IN ({placeholders})
            ORDER BY position ASC
            """,
            candidate_texts,
        ).fetchall():
            meaning = (source["meaning_zh"] or "").strip()
            if meaning and meaning not in {"待补充释义", "正在补全释义…", "释义暂时不可用"}:
                meanings.setdefault(source["normalized_text"], meaning)
    words = [
        {
            "text": row["text"],
            "item_id": row["item_id"],
            "meaning_zh": (
                row["learning_meaning"]
                if row["learning_meaning"] and row["learning_meaning"] not in {"待补充释义", "正在补全释义…", "释义暂时不可用"}
                else meanings.get(row["text"])
            ),
            "reading_score": int(row["reading_score"] or 0),
        }
        for row in batch_candidates
    ]
    return {
        "deck_ids": deck_ids,
        "words": words,
        "remaining_count": len(candidates),
    }


def undo_tree_word_recognition(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    action: dict[str, Any],
    user_id: str | None = None,
) -> dict[str, Any]:
    """Reverse the most recent quick-recognition action for one composition word."""
    selected_sql, params, _deck_ids = _tree_terms_cte(tree)
    text = normalize_term(action.get("text"))
    if not text:
        raise ValueError("撤销失败：词条无效")
    selected = conn.execute(
        f"SELECT 1 FROM ({selected_sql}) WHERE normalized_text = ? LIMIT 1",
        [*params, text],
    ).fetchone()
    if not selected:
        raise ValueError("撤销失败：词条不在当前共同词表中")

    item = conn.execute(
        "SELECT id, text, priority, note FROM learning_items WHERE id = ? AND user_id IS ? AND lower(trim(text)) = ?",
        (action.get("item_id"), user_id, text),
    ).fetchone()
    if not item:
        raise ValueError("撤销失败：学习项不存在或已被修改")

    if action.get("created"):
        if item["priority"] != "recognize" or item["note"] != "由共同词表快速标记为认识":
            raise ValueError("撤销失败：该学习项已经被修改")
        conn.execute("DELETE FROM learning_items WHERE id = ? AND user_id IS ?", (item["id"], user_id))
        return {"text": text, "deleted": True, "item_id": item["id"]}

    previous_priority = action.get("previous_priority")
    if previous_priority not in {"core", "recognize", "skip"}:
        raise ValueError("撤销失败：缺少原始学习状态")
    conn.execute(
        "UPDATE learning_items SET priority = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id IS ?",
        (previous_priority, item["id"], user_id),
    )
    previous_score = int(action.get("previous_reading_score") or 0)
    state = conn.execute(
        "SELECT id FROM item_skill_states WHERE item_id = ? AND user_id IS ? AND skill = 'reading'",
        (item["id"], user_id),
    ).fetchone()
    if state:
        conn.execute(
            "UPDATE item_skill_states SET score = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (previous_score, state["id"]),
        )
    elif previous_priority != "skip":
        items_service.create_skill_states(conn, item["id"], user_id)
    items_service.refresh_item_status(conn, item["id"])
    return {"text": text, "deleted": False, "item_id": item["id"], "reading_score": previous_score}
