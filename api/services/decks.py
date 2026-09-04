from __future__ import annotations

import json
import hashlib
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from typing import Any
from uuid import uuid4

from api.schemas import DeckCreate, ItemCreate
from api.services import agent as agent_service
from api.services import items as items_service
from api.services.progression import is_skill_unlocked
from api.utils import normalize_term, now_iso, row_to_dict


_TREE_ENRICH_LOCK = threading.RLock()
_TREE_ENRICH_PAUSE_EVENT = threading.Event()
_TREE_ENRICH_STATE: dict[str, Any] = {
    "status": "idle",
    "tree_key": None,
    "batch_size": 20,
    "started_at": None,
    "finished_at": None,
    "last_error": None,
}


def _selected_terms_cte(deck_ids: list[str], mode: str) -> tuple[str, list[Any]]:
    placeholders = ",".join("?" for _ in deck_ids)
    if mode == "intersection":
        return (
            f"""
            SELECT normalized_text FROM deck_entries
            WHERE deck_id IN ({placeholders})
            GROUP BY normalized_text
            HAVING COUNT(DISTINCT deck_id) = ?
            """,
            [*deck_ids, len(deck_ids)],
        )
    return f"SELECT DISTINCT normalized_text FROM deck_entries WHERE deck_id IN ({placeholders})", list(deck_ids)


def _path_terms_cte(deck_ids: list[str], operators: list[str]) -> tuple[str, list[Any]]:
    sql = "SELECT normalized_text FROM deck_entries WHERE deck_id = ?"
    params: list[Any] = [deck_ids[0]]
    for deck_id, operator in zip(deck_ids[1:], operators):
        joiner = "UNION" if operator == "union" else "INTERSECT"
        sql = f"SELECT normalized_text FROM ({sql}) {joiner} SELECT normalized_text FROM deck_entries WHERE deck_id = ?"
        params.append(deck_id)
    return sql, params


def _tree_terms_cte(tree: dict[str, Any]) -> tuple[str, list[Any], list[str]]:
    if tree.get("kind") == "deck":
        deck_id = str(tree.get("deck_id") or "")
        if not deck_id:
            raise ValueError("卡组节点缺少 deck_id")
        return "SELECT normalized_text FROM deck_entries WHERE deck_id = ?", [deck_id], [deck_id]

    children = tree.get("children") or []
    operator = tree.get("operator")
    if tree.get("kind") != "group" or operator not in {"union", "intersection"} or len(children) < 2:
        raise ValueError("组合节点需要至少两个子卡组")

    child_queries = [_tree_terms_cte(child) for child in children]
    sql, params, deck_ids = child_queries[0]
    joiner = "UNION" if operator == "union" else "INTERSECT"
    for child_sql, child_params, child_ids in child_queries[1:]:
        sql = f"SELECT normalized_text FROM ({sql}) {joiner} SELECT normalized_text FROM ({child_sql})"
        params.extend(child_params)
        deck_ids.extend(child_ids)
    if len(deck_ids) != len(set(deck_ids)):
        raise ValueError("同一卡组不能在一个组合中重复出现")
    return sql, params, deck_ids


def _tree_enrichment_key(tree: dict[str, Any]) -> str:
    payload = json.dumps(tree, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _tree_enrichment_totals(conn: sqlite3.Connection, tree: dict[str, Any]) -> dict[str, int]:
    selected_sql, params, _deck_ids = _tree_terms_cte(tree)
    row = conn.execute(
        f"""
        WITH selected_words AS (
          SELECT lower(trim(word_book_entries.text)) AS normalized_text,
                 COALESCE(word_book_entries.enrichment_status, 'pending') AS status
          FROM word_book_entries
          JOIN ({selected_sql}) selected
            ON selected.normalized_text = lower(trim(word_book_entries.text))
        ), term_status AS (
          SELECT normalized_text,
                 CASE
                   WHEN SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) > 0 THEN 'pending'
                   WHEN SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) > 0 THEN 'failed'
                   ELSE 'completed'
                 END AS status
          FROM selected_words
          GROUP BY normalized_text
        )
        SELECT COUNT(*) AS total_words,
               COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_words,
               COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_words,
               COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_words
        FROM term_status
        """,
        params,
    ).fetchone()
    return {
        "total_words": row["total_words"] or 0,
        "completed_words": row["completed_words"] or 0,
        "pending_words": row["pending_words"] or 0,
        "failed_words": row["failed_words"] or 0,
    }


def _lookup_tree_source(conn: sqlite3.Connection, text: str) -> dict[str, Any] | None:
    source = conn.execute(
        """
        SELECT meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation
        FROM word_book_entries
        WHERE lower(trim(text)) = ?
          AND trim(COALESCE(meaning_zh, '')) != ''
          AND meaning_zh != '待补充释义'
        ORDER BY CASE WHEN enrichment_status = 'completed' THEN 0 ELSE 1 END, position ASC
        LIMIT 1
        """,
        (normalize_term(text),),
    ).fetchone()
    if source:
        data = dict(source)
        if isinstance(data.get("phonetic_parts"), str):
            try:
                data["phonetic_parts"] = json.loads(data["phonetic_parts"])
            except json.JSONDecodeError:
                data["phonetic_parts"] = None
        return agent_service.normalize_lookup_result(text, data)

    return None


def _lookup_tree_term(conn: sqlite3.Connection, text: str, load_env=None) -> dict[str, Any]:
    source = _lookup_tree_source(conn, text)
    if source:
        return source

    lookup = None
    if load_env:
        lookup, _provider = agent_service.sensenova_lookup(text, load_env)
    return lookup or agent_service.normalize_lookup_result(text, {"text": text})


def deck_overview(
    conn: sqlite3.Connection,
    user_id: str | None = None,
    word_book_id: str | None = None,
) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        WITH deck_counts AS (
          SELECT deck_id, COUNT(*) AS entry_count
          FROM deck_entries
          GROUP BY deck_id
        ), learning_counts AS (
          SELECT deck_entries.deck_id, COUNT(DISTINCT learning_items.id) AS learning_item_count
          FROM learning_items
          JOIN deck_entries INDEXED BY idx_deck_entries_normalized
            ON deck_entries.normalized_text = lower(trim(learning_items.text))
          WHERE learning_items.user_id IS ?
          GROUP BY deck_entries.deck_id
        ), word_book_counts AS (
          SELECT deck_entries.deck_id, COUNT(DISTINCT deck_entries.normalized_text) AS word_book_entry_count
          FROM deck_entries
          JOIN word_book_entries
            ON word_book_entries.book_id = ?
           AND word_book_entries.text = deck_entries.normalized_text
          GROUP BY deck_entries.deck_id
        )
        SELECT decks.*,
          COALESCE(deck_counts.entry_count, 0) AS entry_count,
          COALESCE(learning_counts.learning_item_count, 0) AS learning_item_count,
          COALESCE(word_book_counts.word_book_entry_count, 0) AS word_book_entry_count
        FROM decks
        LEFT JOIN deck_counts ON deck_counts.deck_id = decks.id
        LEFT JOIN learning_counts ON learning_counts.deck_id = decks.id
        LEFT JOIN word_book_counts ON word_book_counts.deck_id = decks.id
        WHERE (decks.is_system = 1 OR decks.user_id IS ?)
          AND (? IS NULL OR decks.is_system = 0)
        ORDER BY decks.is_system DESC, decks.created_at ASC
        """,
        (user_id, word_book_id, user_id, word_book_id),
    ).fetchall()
    return [
        {
            **dict(row),
            "is_system": bool(row["is_system"]),
            "entry_count": row["entry_count"] or 0,
            "learning_item_count": row["learning_item_count"] or 0,
            "word_book_entry_count": row["word_book_entry_count"] or 0,
        }
        for row in rows
    ]


def composition_preview(conn: sqlite3.Connection, deck_ids: list[str], mode: str) -> dict[str, Any]:
    if not deck_ids:
        return {"mode": mode, "deck_ids": [], "entry_count": 0, "learning_item_count": 0, "mastered_item_count": 0, "ready_count": 0, "samples": []}
    selected_sql, params = _selected_terms_cte(deck_ids, mode)
    entries = conn.execute(f"SELECT COUNT(*) AS count FROM ({selected_sql})", params).fetchone()["count"]
    learning = conn.execute(
        f"""
        SELECT COUNT(DISTINCT learning_items.id) AS count
        FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE learning_items.user_id IS current_user_id()
        """,
        params,
    ).fetchone()["count"]
    mastered = conn.execute(
        f"""
        SELECT COUNT(DISTINCT learning_items.id) AS count
        FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE learning_items.status IN ('internalized', 'mastered')
          AND learning_items.user_id IS current_user_id()
        """,
        params,
    ).fetchone()["count"]
    ready = conn.execute(
        f"""
        SELECT COUNT(DISTINCT learning_items.id) AS count
        FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE learning_items.status != 'archived'
          AND learning_items.user_id IS current_user_id()
          AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
          AND learning_items.meaning_zh != '待补充释义'
        """,
        params,
    ).fetchone()["count"]
    # Preview vocabulary that already has a real learning item first. This keeps
    # a raw imported deck from exposing parser fragments in the interface.
    samples = [
        row["text"]
        for row in conn.execute(
            f"""
            SELECT learning_items.text
            FROM learning_items
            JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
            WHERE trim(COALESCE(learning_items.meaning_zh, '')) != ''
              AND learning_items.user_id IS current_user_id()
              AND learning_items.meaning_zh != '待补充释义'
            ORDER BY learning_items.text
            LIMIT 12
            """,
            params,
        )
    ]
    return {
        "mode": mode,
        "deck_ids": deck_ids,
        "entry_count": entries or 0,
        "learning_item_count": learning or 0,
        "mastered_item_count": mastered or 0,
        "ready_count": ready or 0,
        "samples": samples,
    }


def path_preview(conn: sqlite3.Connection, deck_ids: list[str], operators: list[str]) -> dict[str, Any]:
    sql, params = _path_terms_cte(deck_ids, operators)
    return _preview_from_terms(conn, sql, params, deck_ids, operators)


def tree_preview(conn: sqlite3.Connection, tree: dict[str, Any]) -> dict[str, Any]:
    sql, params, deck_ids = _tree_terms_cte(tree)
    return _preview_from_terms(conn, sql, params, deck_ids, [])


def _preview_from_terms(conn: sqlite3.Connection, selected_sql: str, params: list[Any], deck_ids: list[str], operators: list[str]) -> dict[str, Any]:
    entries = conn.execute(f"SELECT COUNT(*) AS count FROM ({selected_sql})", params).fetchone()["count"]
    learning = conn.execute(
        f"""SELECT COUNT(DISTINCT learning_items.id) AS count FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE learning_items.user_id IS current_user_id()""", params
    ).fetchone()["count"]
    mastered = conn.execute(
        f"""SELECT COUNT(DISTINCT learning_items.id) AS count FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE learning_items.status IN ('internalized', 'mastered')
          AND learning_items.user_id IS current_user_id()""", params
    ).fetchone()["count"]
    ready = conn.execute(
        f"""SELECT COUNT(DISTINCT learning_items.id) AS count FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE learning_items.status != 'archived' AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
          AND learning_items.user_id IS current_user_id()
          AND learning_items.meaning_zh != '待补充释义'""", params
    ).fetchone()["count"]
    samples = [row["text"] for row in conn.execute(
        f"""SELECT learning_items.text FROM learning_items
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE trim(COALESCE(learning_items.meaning_zh, '')) != '' AND learning_items.meaning_zh != '待补充释义'
          AND learning_items.user_id IS current_user_id()
        ORDER BY learning_items.text LIMIT 12""", params
    )]
    return {"deck_ids": deck_ids, "operators": operators, "entry_count": entries or 0,
            "learning_item_count": learning or 0, "mastered_item_count": mastered or 0,
            "ready_count": ready or 0, "samples": samples}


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
    for row in rows:
        if len(created_items) >= count:
            break
        text = row["text"]
        # Enrolling should be a fast, deterministic action. Material collection
        # belongs to the explicit enrichment actions above; do not wait on an
        # external AI lookup here when a selected term has no local material.
        lookup = _lookup_tree_source(conn, text)
        if not lookup or lookup["meaning_zh"] == "待补充释义":
            skipped_count += 1
            continue
        item = items_service.create_learning_item(
            conn,
            ItemCreate(
                text=lookup["text"],
                item_type=lookup["item_type"],
                meaning_zh=lookup["meaning_zh"],
                phonetic=lookup.get("phonetic"),
                phonetic_parts=lookup.get("phonetic_parts"),
                example_sentence=lookup.get("example_sentence"),
                example_translation=lookup.get("example_translation"),
                priority="core",
                note="由共同词表批量纳入学习",
            ),
            user_id,
        )
        created_items.append({"id": item["id"], "text": item["text"]})
    return {
        "deck_ids": deck_ids,
        "added_count": len(created_items),
        "skipped_count": skipped_count,
        "items": created_items,
    }


def recognize_tree_words(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    entry_texts: list[str],
    user_id: str | None = None,
    target_score: int = 60,
) -> dict[str, Any]:
    """Mark a pasted set of words as known using only local word-book data."""
    selected_sql, params, deck_ids = _tree_terms_cte(tree)
    selected_terms = {
        row["normalized_text"]
        for row in conn.execute(f"SELECT normalized_text FROM ({selected_sql})", params).fetchall()
    }
    requested = list(dict.fromkeys(normalize_term(text) for text in entry_texts if normalize_term(text)))
    if not requested:
        raise ValueError("请先输入要标记的词")

    existing_rows = conn.execute(
        "SELECT id, text, priority FROM learning_items WHERE user_id IS ?",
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

    for text in requested:
        if text not in selected_terms:
            not_found_texts.append(text)
            continue
        existing = existing_by_text.get(text)
        if existing:
            if existing["priority"] == "skip":
                skipped_texts.append(text)
                continue
            previous_reading = conn.execute(
                "SELECT score FROM item_skill_states WHERE item_id = ? AND user_id IS ? AND skill = 'reading'",
                (existing["id"], user_id),
            ).fetchone()
            items_service.create_skill_states(conn, existing["id"], existing["priority"], user_id)
            valid_ids.append(existing["id"])
            undo_actions.append({
                "text": text,
                "item_id": existing["id"],
                "created": False,
                "previous_priority": existing["priority"],
                "previous_reading_score": int(previous_reading["score"] or 0) if previous_reading else 0,
            })
            already_enrolled_count += 1
            continue

        lookup = _lookup_tree_source(conn, text)
        if not lookup or lookup.get("meaning_zh") in {None, "", "待补充释义", "正在补全释义…", "释义暂时不可用"}:
            incomplete_texts.append(text)
            continue
        item = items_service.create_learning_item(
            conn,
            ItemCreate(
                text=lookup["text"],
                item_type=lookup["item_type"],
                meaning_zh=lookup["meaning_zh"],
                phonetic=lookup.get("phonetic"),
                phonetic_parts=lookup.get("phonetic_parts"),
                example_sentence=lookup.get("example_sentence"),
                example_translation=lookup.get("example_translation"),
                priority="recognize",
                note="由共同词表快速标记为认识",
            ),
            user_id,
        )
        existing_by_text[text] = {"id": item["id"], "text": item["text"], "priority": "recognize"}
        valid_ids.append(item["id"])
        undo_actions.append({
            "text": text,
            "item_id": item["id"],
            "created": True,
            "previous_priority": None,
            "previous_reading_score": 0,
        })
        created_count += 1

    if valid_ids:
        placeholders = ", ".join("?" for _ in valid_ids)
        conn.execute(
            f"""
            UPDATE item_skill_states
            SET score = CASE WHEN score < ? THEN ? ELSE score END,
                updated_at = CURRENT_TIMESTAMP
            WHERE item_id IN ({placeholders})
              AND user_id IS ?
              AND skill = 'reading'
            """,
            [target_score, target_score, *valid_ids, user_id],
        )
        for item_id in valid_ids:
            items_service.refresh_item_status(conn, item_id)

    return {
        "deck_ids": deck_ids,
        "recognized_count": len(valid_ids),
        "created_count": created_count,
        "already_enrolled_count": already_enrolled_count,
        "not_found_texts": not_found_texts,
        "incomplete_texts": incomplete_texts,
        "skipped_texts": skipped_texts,
        "reading_score": target_score,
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
        [*params, user_id, user_id, target_score],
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
        items_service.create_skill_states(conn, item["id"], previous_priority, user_id)
    items_service.refresh_item_status(conn, item["id"])
    return {"text": text, "deleted": False, "item_id": item["id"], "reading_score": previous_score}


def enrich_tree_words(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    batch_size: int,
    load_env=None,
    user_id: str | None = None,
    retry_failed: bool = True,
) -> dict[str, Any]:
    selected_sql, params, deck_ids = _tree_terms_cte(tree)
    pending_filter = (
        "COALESCE(word_book_entries.enrichment_status, 'pending') = 'pending'"
        if not retry_failed
        else "COALESCE(word_book_entries.enrichment_status, 'pending') != 'completed'"
    )
    total_row = conn.execute(
        f"""
        SELECT COUNT(DISTINCT lower(trim(word_book_entries.text))) AS count
        FROM word_book_entries
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(word_book_entries.text))
        """,
        params,
    ).fetchone()
    candidates = conn.execute(
        f"""
        SELECT lower(trim(word_book_entries.text)) AS normalized_text,
               MIN(word_book_entries.position) AS first_position
        FROM word_book_entries
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(word_book_entries.text))
        WHERE {pending_filter}
        GROUP BY lower(trim(word_book_entries.text))
        ORDER BY first_position ASC
        LIMIT ?
        """,
        [*params, batch_size],
    ).fetchall()
    local_lookups: list[tuple[str, dict[str, Any]]] = []
    ai_terms: list[str] = []
    for row in candidates:
        normalized_text = row["normalized_text"]
        source = _lookup_tree_source(conn, normalized_text)
        if source:
            local_lookups.append((normalized_text, source))
        else:
            ai_terms.append(normalized_text)

    ai_lookups: list[tuple[str, dict[str, Any]]] = []
    if ai_terms:
        if load_env:
            load_env()
        worker_count = min(len(ai_terms), max(1, agent_service.sensenova_api_key_count()), 4)
        with ThreadPoolExecutor(max_workers=worker_count) as executor:
            future_terms = {
                executor.submit(agent_service.sensenova_lookup, term, lambda: None): term
                for term in ai_terms
            }
            for future in as_completed(future_terms):
                normalized_text = future_terms[future]
                try:
                    lookup, _provider = future.result()
                except Exception:
                    lookup = None
                ai_lookups.append(
                    (
                        normalized_text,
                        lookup or agent_service.normalize_lookup_result(normalized_text, {"text": normalized_text}),
                    )
                )

    updated_words = 0
    failed_words = 0
    for normalized_text, lookup in [*local_lookups, *ai_lookups]:
        if lookup["meaning_zh"] == "待补充释义":
            conn.execute(
                """
                UPDATE word_book_entries
                SET enrichment_status = 'failed', enrichment_error = ?
                WHERE lower(trim(text)) = ?
                """,
                ("AI 未返回有效释义", normalized_text),
            )
            failed_words += 1
            conn.commit()
            continue

        phonetic_parts = json.dumps(lookup.get("phonetic_parts"), ensure_ascii=False) if lookup.get("phonetic_parts") else None
        conn.execute(
            """
            UPDATE word_book_entries SET
              meaning_zh = ?, phonetic = ?, phonetic_parts = ?,
              example_sentence = ?, example_translation = ?,
              enrichment_status = 'completed', enrichment_error = NULL,
              enriched_at = CURRENT_TIMESTAMP
            WHERE lower(trim(text)) = ?
            """,
            (
                lookup.get("meaning_zh"),
                lookup.get("phonetic"),
                phonetic_parts,
                lookup.get("example_sentence"),
                lookup.get("example_translation"),
                normalized_text,
            ),
        )
        if user_id is not None:
            conn.execute(
                """
                UPDATE learning_items SET
                  meaning_zh = CASE WHEN trim(COALESCE(meaning_zh, '')) = '' OR meaning_zh = '待补充释义' THEN ? ELSE meaning_zh END,
                  phonetic = COALESCE(phonetic, ?), phonetic_parts = COALESCE(phonetic_parts, ?),
                  example_sentence = COALESCE(example_sentence, ?), example_translation = COALESCE(example_translation, ?),
                  updated_at = CURRENT_TIMESTAMP
                WHERE lower(trim(text)) = ? AND user_id IS ?
                """,
                (
                    lookup.get("meaning_zh"),
                    lookup.get("phonetic"),
                    phonetic_parts,
                    lookup.get("example_sentence"),
                    lookup.get("example_translation"),
                    normalized_text,
                    user_id,
                ),
            )
        updated_words += 1
        conn.commit()

    remaining_row = conn.execute(
        f"""
        SELECT COUNT(DISTINCT lower(trim(word_book_entries.text))) AS count
        FROM word_book_entries
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(word_book_entries.text))
        WHERE {pending_filter}
        """,
        params,
    ).fetchone()
    return {
        "deck_ids": deck_ids,
        "total_words": total_row["count"] or 0,
        "updated_words": updated_words,
        "failed_words": failed_words,
        "remaining_words": remaining_row["count"] or 0,
    }


def tree_enrichment_status(conn: sqlite3.Connection, tree: dict[str, Any]) -> dict[str, Any]:
    """Return durable progress for a saved deck composition."""
    tree_key = _tree_enrichment_key(tree)
    totals = _tree_enrichment_totals(conn, tree)
    with _TREE_ENRICH_LOCK:
        state = dict(_TREE_ENRICH_STATE)

    if state.get("tree_key") == tree_key:
        status = state.get("status", "idle")
        last_error = state.get("last_error")
    elif totals["total_words"] and totals["pending_words"] == 0:
        status = "completed"
        last_error = None
    else:
        status = "idle"
        last_error = None

    return {
        "status": status,
        "tree_key": tree_key,
        "batch_size": state.get("batch_size", 20) if state.get("tree_key") == tree_key else 20,
        "started_at": state.get("started_at") if state.get("tree_key") == tree_key else None,
        "finished_at": state.get("finished_at") if state.get("tree_key") == tree_key else None,
        "last_error": last_error,
        **totals,
    }


def tree_enrichment_is_active(tree: dict[str, Any]) -> bool:
    tree_key = _tree_enrichment_key(tree)
    with _TREE_ENRICH_LOCK:
        return _TREE_ENRICH_STATE.get("tree_key") == tree_key and _TREE_ENRICH_STATE.get("status") in {"running", "pausing"}


def _tree_enrichment_worker(
    tree: dict[str, Any],
    batch_size: int,
    load_env,
    user_id: str | None,
    tree_key: str,
) -> None:
    from api import deps

    try:
        while not _TREE_ENRICH_PAUSE_EVENT.is_set():
            with deps.connect() as conn:
                result = enrich_tree_words(
                    conn,
                    tree,
                    batch_size,
                    load_env,
                    user_id,
                    retry_failed=False,
                )
            if result["updated_words"] + result["failed_words"] == 0 or result["remaining_words"] == 0:
                break
        with _TREE_ENRICH_LOCK:
            if _TREE_ENRICH_STATE.get("tree_key") == tree_key:
                _TREE_ENRICH_STATE["status"] = "paused" if _TREE_ENRICH_PAUSE_EVENT.is_set() else "completed"
                _TREE_ENRICH_STATE["finished_at"] = datetime.now().isoformat()
    except Exception as exc:
        with _TREE_ENRICH_LOCK:
            if _TREE_ENRICH_STATE.get("tree_key") == tree_key:
                _TREE_ENRICH_STATE["status"] = "failed"
                _TREE_ENRICH_STATE["last_error"] = str(exc)[:500]
                _TREE_ENRICH_STATE["finished_at"] = datetime.now().isoformat()


def start_tree_enrichment(
    conn: sqlite3.Connection,
    tree: dict[str, Any],
    batch_size: int,
    load_env=None,
    user_id: str | None = None,
) -> dict[str, Any]:
    tree_key = _tree_enrichment_key(tree)
    with _TREE_ENRICH_LOCK:
        current_status = _TREE_ENRICH_STATE.get("status")
        current_key = _TREE_ENRICH_STATE.get("tree_key")
        if current_status in {"running", "pausing"}:
            if current_key == tree_key:
                return tree_enrichment_status(conn, tree)
            raise RuntimeError("已有其他词书资料采集任务正在运行")
        _TREE_ENRICH_PAUSE_EVENT.clear()
        _TREE_ENRICH_STATE.update({
            "status": "running",
            "tree_key": tree_key,
            "batch_size": batch_size,
            "started_at": datetime.now().isoformat(),
            "finished_at": None,
            "last_error": None,
        })

    selected_sql, params, _deck_ids = _tree_terms_cte(tree)
    conn.execute(
        f"""
        UPDATE word_book_entries
        SET enrichment_status = 'pending', enrichment_error = NULL
        WHERE enrichment_status = 'failed'
          AND lower(trim(text)) IN ({selected_sql})
        """,
        params,
    )
    conn.commit()
    threading.Thread(
        target=_tree_enrichment_worker,
        args=(tree, batch_size, load_env, user_id, tree_key),
        daemon=True,
        name="tree-enrichment",
    ).start()
    return tree_enrichment_status(conn, tree)


def pause_tree_enrichment(conn: sqlite3.Connection, tree: dict[str, Any]) -> dict[str, Any]:
    tree_key = _tree_enrichment_key(tree)
    with _TREE_ENRICH_LOCK:
        if _TREE_ENRICH_STATE.get("tree_key") == tree_key and _TREE_ENRICH_STATE.get("status") == "running":
            _TREE_ENRICH_STATE["status"] = "pausing"
            _TREE_ENRICH_PAUSE_EVENT.set()
    return tree_enrichment_status(conn, tree)


def create_deck(conn: sqlite3.Connection, payload: DeckCreate, user_id: str | None = None) -> dict[str, Any]:
    deck_id = str(uuid4())
    conn.execute(
        "INSERT INTO decks (id, user_id, name, description, color, source_type) VALUES (?, ?, ?, ?, ?, 'manual')",
        (deck_id, user_id, payload.name.strip(), payload.description.strip() if payload.description else None, payload.color),
    )
    seen: set[str] = set()
    entries = []
    for index, entry in enumerate(payload.entries):
        text = entry.text.strip()
        normalized = normalize_term(text)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        entries.append((str(uuid4()), deck_id, text, normalized, entry.meaning_zh, entry.item_type, index + 1))
    if entries:
        conn.executemany(
            """
            INSERT INTO deck_entries (id, deck_id, text, normalized_text, meaning_zh, item_type, position)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            entries,
        )
    return next(deck for deck in deck_overview(conn, user_id) if deck["id"] == deck_id)


def study_tasks(conn: sqlite3.Connection, deck_ids: list[str], mode: str, skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    if not deck_ids:
        return []
    selected_sql, params = _selected_terms_cte(deck_ids, mode)
    skill_placeholders = ",".join("?" for _ in skills)
    states = conn.execute(
        f"""
        SELECT item_skill_states.*
        FROM item_skill_states
        JOIN learning_items ON learning_items.id = item_skill_states.item_id
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE item_skill_states.next_review_at <= ?
          AND learning_items.user_id IS current_user_id()
          AND item_skill_states.skill IN ({skill_placeholders})
          AND learning_items.status != 'archived'
          AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
          AND learning_items.meaning_zh != '待补充释义'
        ORDER BY item_skill_states.stability_level, item_skill_states.score, item_skill_states.mistake_count DESC
        LIMIT 50
        """,
        [*params, now_iso(), *skills],
    ).fetchall()
    tasks: list[dict[str, Any]] = []
    for state in states:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (state["item_id"],)).fetchone())
        if not item:
            continue
        scores = {row["skill"]: row["score"] for row in conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item["id"],))}
        if not is_skill_unlocked(state["skill"], scores, progressive):
            continue
        tasks.append(create_task(conn, item, state["skill"]))
    return tasks


def study_path_tasks(conn: sqlite3.Connection, deck_ids: list[str], operators: list[str], skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    selected_sql, params = _path_terms_cte(deck_ids, operators)
    return _study_from_terms(conn, selected_sql, params, skills, progressive, create_task)


def study_tree_tasks(conn: sqlite3.Connection, tree: dict[str, Any], skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    selected_sql, params, _ = _tree_terms_cte(tree)
    return _study_from_terms(conn, selected_sql, params, skills, progressive, create_task)


def _study_from_terms(conn: sqlite3.Connection, selected_sql: str, params: list[Any], skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    skill_placeholders = ",".join("?" for _ in skills)
    states = conn.execute(
        f"""SELECT item_skill_states.* FROM item_skill_states
        JOIN learning_items ON learning_items.id = item_skill_states.item_id
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE item_skill_states.next_review_at <= ? AND item_skill_states.skill IN ({skill_placeholders})
          AND learning_items.user_id IS current_user_id()
          AND learning_items.status != 'archived' AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
          AND learning_items.meaning_zh != '待补充释义'
        ORDER BY item_skill_states.stability_level, item_skill_states.score, item_skill_states.mistake_count DESC LIMIT 50""",
        [*params, now_iso(), *skills],
    ).fetchall()
    tasks: list[dict[str, Any]] = []
    for state in states:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (state["item_id"],)).fetchone())
        if not item:
            continue
        scores = {row["skill"]: row["score"] for row in conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item["id"],))}
        if is_skill_unlocked(state["skill"], scores, progressive):
            tasks.append(create_task(conn, item, state["skill"]))
    return tasks
