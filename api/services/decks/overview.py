from __future__ import annotations

import sqlite3
from typing import Any
from uuid import uuid4

from api.schemas import DeckCreate
from api.utils import normalize_term
from .common import _path_terms_cte, _selected_terms_cte, _tree_terms_cte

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
        WHERE learning_items.status = 'reading_mastered'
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
        WHERE learning_items.status = 'reading_mastered'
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
