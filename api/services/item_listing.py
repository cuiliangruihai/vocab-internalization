from __future__ import annotations

import sqlite3
from typing import Any

from api.services import items, learning_sets, wordbook
from api.utils import normalize_term, parse_item_phonetic_parts


def list_page(
    conn: sqlite3.Connection,
    user_id: str | None,
    *,
    status: str | None = None,
    priority: str | None = None,
    item_type: str | None = None,
    filter: str | None = None,
    sort: str = "recent",
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    where = ["learning_items.user_id IS ?"]
    params: list[Any] = [user_id]
    for key, value in (("status", status), ("priority", priority), ("item_type", item_type)):
        if value:
            where.append(f"{key} = ?")
            params.append(value)
    if filter == "mistakes":
        where.append("EXISTS (SELECT 1 FROM mistakes WHERE item_id = learning_items.id)")
    order_by = {
        "next_review": "(SELECT MIN(next_review_at) FROM item_skill_states WHERE item_id = learning_items.id AND (review_count > 0 OR linked_review_count > 0) AND skill IN (SELECT value FROM json_each(learning_items.practice_skills))) ASC",
        "lowest_score": "(SELECT score FROM item_skill_states WHERE item_id = learning_items.id AND skill = 'reading') ASC",
        "mistakes": "(SELECT COUNT(*) FROM mistakes WHERE item_id = learning_items.id) DESC",
        "recent": "created_at DESC",
    }.get(sort, "created_at DESC")
    clause = " AND ".join(where)
    total = conn.execute(f"SELECT COUNT(*) FROM learning_items WHERE {clause}", params).fetchone()[0]
    rows = [dict(row) for row in conn.execute(
        f"""SELECT id, user_id, text, item_type, meaning_zh, priority, status,
                   primary_skill, practice_skills, phonetic, phonetic_parts,
                   created_at, started_at, source_type, example_sentence, example_translation
            FROM learning_items WHERE {clause} ORDER BY {order_by}, id DESC LIMIT ? OFFSET ?""",
        [*params, limit, offset],
    )]
    items.decorate_skill_progress_batch(conn, rows, include_states=False)
    learning_sets.decorate_items_video_contexts(conn, rows, user_id)
    matches = wordbook.word_book_matches(conn, [item["text"] for item in rows])
    counts = {}
    if rows:
        placeholders = ",".join("?" for _ in rows)
        counts = {row["item_id"]: row["count"] for row in conn.execute(
            f"SELECT item_id, COUNT(*) AS count FROM mistakes WHERE item_id IN ({placeholders}) GROUP BY item_id",
            [item["id"] for item in rows],
        )}
    for item in rows:
        item["word_book"] = matches.get(normalize_term(item["text"]))
        item["mistake_count"] = counts.get(item["id"], 0)
        parse_item_phonetic_parts(item)
    return {"items": rows, "total": total, "limit": limit, "offset": offset}
