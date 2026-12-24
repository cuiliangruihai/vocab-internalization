from __future__ import annotations

import sqlite3
import json
import threading
from typing import Any

from api import config
from api.schemas import ItemCreate, SKILLS
from api.services import agent as agent_service
from api.services.learning_item_intake import SQLiteIntakePersistence, intake_learning_item
from api.utils import normalize_term

CET_WORD_BOOK_ID = config.CET_WORD_BOOK_ID

_enrichment_lock = threading.Lock()
_enrichment_pause_event = threading.Event()
_enrichment_state: dict[str, Any] = {
    "status": "idle",
    "book_id": CET_WORD_BOOK_ID,
    "total": 0,
    "completed": 0,
    "failed": 0,
    "started_at": None,
    "finished_at": None,
    "last_error": None,
}


def _enrichment_totals(book_id: str = CET_WORD_BOOK_ID) -> dict[str, int]:
    """Read durable enrichment progress so a service restart cannot reset it."""
    from api import deps

    with deps.connect() as conn:
        rows = conn.execute(
            """
            SELECT COALESCE(enrichment_status, 'pending') AS status, COUNT(*) AS count
            FROM word_book_entries
            WHERE book_id = ?
            GROUP BY COALESCE(enrichment_status, 'pending')
            """,
            (book_id,),
        ).fetchall()
    counts = {row["status"]: row["count"] for row in rows}
    return {
        "total": sum(counts.values()),
        "completed_total": counts.get("completed", 0),
        "pending_total": counts.get("pending", 0),
        "failed_total": counts.get("failed", 0),
    }


def enrichment_status(book_id: str | None = None) -> dict[str, Any]:
    with _enrichment_lock:
        state = dict(_enrichment_state)
    selected_book_id = book_id or state.get("book_id") or CET_WORD_BOOK_ID
    return {**state, "book_id": selected_book_id, **_enrichment_totals(selected_book_id)}


def _enrich_worker(batch_size: int, load_env, book_id: str) -> None:
    # The worker owns its SQLite connection because request connections stay on
    # the request thread.
    from api import deps
    from datetime import datetime

    try:
        with deps.connect() as conn:
            total = conn.execute(
                "SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id = ?",
                (book_id,),
            ).fetchone()["count"]
            with _enrichment_lock:
                _enrichment_state["total"] = total
            conn.execute(
                "UPDATE word_book_entries SET enrichment_status = 'pending' WHERE book_id = ? AND enrichment_status = 'failed'",
                (book_id,),
            )
            # Release the write lock before making network calls. Keeping one
            # transaction open while waiting for the model blocks the home
            # page and practice endpoints from creating tasks.
            conn.commit()
            while not _enrichment_pause_event.is_set():
                rows = conn.execute(
                    """
                    SELECT id, text FROM word_book_entries
                    WHERE book_id = ? AND COALESCE(enrichment_status, 'pending') = 'pending'
                    ORDER BY position ASC LIMIT ?
                    """,
                    (book_id, batch_size),
                ).fetchall()
                if not rows:
                    break
                for row in rows:
                    if _enrichment_pause_event.is_set():
                        break
                    try:
                        lookup = None
                        if load_env:
                            lookup, _provider = agent_service.sensenova_lookup(row["text"], load_env)
                        if not lookup:
                            lookup = agent_service.normalize_lookup_result(row["text"], {"text": row["text"]})
                        if lookup["meaning_zh"] == "待补充释义":
                            raise ValueError("AI 未返回有效释义")
                        conn.execute(
                            """
                            UPDATE word_book_entries SET
                              meaning_zh = ?, phonetic = ?, phonetic_parts = ?,
                              example_sentence = ?, example_translation = ?,
                              enrichment_status = 'completed', enrichment_error = NULL,
                              enriched_at = CURRENT_TIMESTAMP
                            WHERE id = ?
                            """,
                            (
                                lookup.get("meaning_zh"),
                                lookup.get("phonetic"),
                                json.dumps(lookup.get("phonetic_parts"), ensure_ascii=False) if lookup.get("phonetic_parts") else None,
                                lookup.get("example_sentence"),
                                lookup.get("example_translation"),
                                row["id"],
                            ),
                        )
                        conn.commit()
                        with _enrichment_lock:
                            _enrichment_state["completed"] += 1
                    except Exception as exc:
                        conn.execute(
                            "UPDATE word_book_entries SET enrichment_status = 'failed', enrichment_error = ? WHERE id = ?",
                            (str(exc)[:500], row["id"]),
                        )
                        conn.commit()
                        with _enrichment_lock:
                            _enrichment_state["failed"] += 1
                conn.commit()
        with _enrichment_lock:
            _enrichment_state["status"] = "paused" if _enrichment_pause_event.is_set() else "completed"
            _enrichment_state["finished_at"] = datetime.now().isoformat()
    except Exception as exc:
        with _enrichment_lock:
            _enrichment_state["status"] = "failed"
            _enrichment_state["last_error"] = str(exc)[:500]
            _enrichment_state["finished_at"] = datetime.now().isoformat()


def start_enrichment(batch_size: int, load_env, book_id: str = CET_WORD_BOOK_ID) -> dict[str, Any]:
    from datetime import datetime

    with _enrichment_lock:
        if _enrichment_state["status"] in {"running", "pausing"}:
            return dict(_enrichment_state)
        _enrichment_pause_event.clear()
        _enrichment_state.update({
            "status": "running", "book_id": book_id, "total": 0, "completed": 0, "failed": 0,
            "started_at": datetime.now().isoformat(), "finished_at": None, "last_error": None,
        })
    threading.Thread(target=_enrich_worker, args=(batch_size, load_env, book_id), daemon=True).start()
    return enrichment_status(book_id)


def pause_enrichment(book_id: str | None = None) -> dict[str, Any]:
    with _enrichment_lock:
        if _enrichment_state["status"] != "running":
            state = dict(_enrichment_state)
        else:
            _enrichment_state["status"] = "pausing"
            _enrichment_pause_event.set()
            state = dict(_enrichment_state)
    selected_book_id = book_id or state.get("book_id") or CET_WORD_BOOK_ID
    return {**state, "book_id": selected_book_id, **_enrichment_totals(selected_book_id)}


def word_book_match(conn: sqlite3.Connection, text: str | None) -> dict[str, Any] | None:
    term = normalize_term(text)
    if not term:
        return None
    row = conn.execute(
        """
        SELECT word_books.id, word_books.name, word_book_progress.is_active
        FROM word_book_entries
        JOIN word_books ON word_books.id = word_book_entries.book_id
        LEFT JOIN word_book_progress ON word_book_progress.book_id = word_books.id
        WHERE word_book_entries.text = ?
        LIMIT 1
        """,
        (term,),
    ).fetchone()
    if not row:
        return None
    return {"id": row["id"], "name": row["name"], "is_active": bool(row["is_active"])}


def word_book_matches(conn: sqlite3.Connection, texts: list[str | None]) -> dict[str, dict[str, Any]]:
    """Resolve several normalized terms with one lookup.

    The single-term helper above remains the compatibility path for callers
    that only need one result. Practice sessions use this version so the same
    word-book tables are not queried once per task.
    """
    terms = list(dict.fromkeys(normalize_term(text) for text in texts if normalize_term(text)))
    if not terms:
        return {}
    placeholders = ",".join("?" for _ in terms)
    rows = conn.execute(
        f"""
        SELECT word_book_entries.text, word_books.id, word_books.name, word_book_progress.is_active
        FROM word_book_entries
        JOIN word_books ON word_books.id = word_book_entries.book_id
        LEFT JOIN word_book_progress ON word_book_progress.book_id = word_books.id
        WHERE word_book_entries.text IN ({placeholders})
        """,
        terms,
    ).fetchall()
    matches: dict[str, dict[str, Any]] = {}
    for row in rows:
        matches.setdefault(
            row["text"],
            {"id": row["id"], "name": row["name"], "is_active": bool(row["is_active"])},
        )
    return matches


def word_book_overview(
    conn: sqlite3.Connection,
    user_id: str | None = None,
    book_id: str = CET_WORD_BOOK_ID,
) -> dict[str, Any]:
    book_row = conn.execute("SELECT * FROM word_books WHERE id = ?", (book_id,)).fetchone()
    progress = conn.execute(
        "SELECT is_active, daily_new_goal, started_at FROM user_word_book_progress WHERE book_id = ? AND user_id IS ?"
        if user_id is not None else
        "SELECT is_active, daily_new_goal, started_at FROM word_book_progress WHERE book_id = ?",
        (book_id, user_id) if user_id is not None else (book_id,),
    ).fetchone()
    book = {**dict(book_row), **(dict(progress) if progress else {"is_active": 0, "daily_new_goal": 10, "started_at": None})} if book_row else None
    if not book:
        return {
            "id": book_id,
            "name": "CET4/6 词汇表" if book_id == CET_WORD_BOOK_ID else "考研英语词汇表",
            "total_words": 0,
            "is_active": False,
            "daily_new_goal": 10,
            "matched_items": 0,
            "mastered_items": 0,
            "skill_mastery": {"counts": {skill: 0 for skill in SKILLS}, "threshold": 80},
            "reading_mastered_items": 0,
            "fully_mastered_items": 0,
            "today_new_items": 0,
            "remaining_words": 0,
            "estimated_days": 0,
            "coverage_percent": 0,
            "mastery_percent": 0,
            "reading_mastery_percent": 0,
            "fully_mastery_percent": 0,
            "sample_words": [],
            "next_words": [],
        }
    skill_columns = ",\n               ".join(
        f"COALESCE(MAX(CASE WHEN item_skill_states.skill = '{skill}' THEN item_skill_states.score END), 0) AS {skill}_score"
        for skill in SKILLS
    )
    user_scope = f"user:{user_id}" if user_id else "anonymous"
    has_form_aliases = bool(
        conn.execute(
            """SELECT 1 FROM item_form_decisions
               WHERE user_scope = ?
                 AND status IN ('reviewed', 'model', 'confirmed')
                 AND (status = 'reviewed' OR sentence = '')
               LIMIT 1""",
            (user_scope,),
        ).fetchone()
    )
    if has_form_aliases:
        progress_rows = conn.execute(
            f"""
            SELECT learning_items.id, learning_items.status, learning_items.priority,
                   {skill_columns}
            FROM learning_items
            JOIN learning_item_terms AS terms ON terms.item_id = learning_items.id
            JOIN word_book_entries ON word_book_entries.text = terms.normalized_text
            LEFT JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
            WHERE word_book_entries.book_id = ?
              AND learning_items.user_id IS ?
            GROUP BY learning_items.id, word_book_entries.text
            """,
            (book_id, user_id),
        ).fetchall()
    else:
        progress_rows = conn.execute(
            f"""
            SELECT learning_items.id, learning_items.status, learning_items.priority,
                   {skill_columns}
            FROM word_book_entries
            JOIN learning_items
              ON learning_items.normalized_text = word_book_entries.text
             AND learning_items.user_id IS ?
            LEFT JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
            WHERE word_book_entries.book_id = ?
            GROUP BY learning_items.id, word_book_entries.text
            """,
            (user_id, book_id),
        ).fetchall()
    matched_items = len(progress_rows)
    skill_counts = {
        skill: sum(
            1 for row in progress_rows
            if row["status"] != "archived" and row["priority"] != "skip" and int(row[f"{skill}_score"] or 0) >= 80
        )
        for skill in SKILLS
    }
    reading_mastered_items = skill_counts["reading"]
    fully_mastered_items = reading_mastered_items
    if has_form_aliases:
        today_new_items = conn.execute(
            """
            SELECT COUNT(DISTINCT learning_items.id) AS count
            FROM learning_items
            JOIN learning_item_terms AS terms ON terms.item_id = learning_items.id
            JOIN word_book_entries ON word_book_entries.text = terms.normalized_text
            WHERE word_book_entries.book_id = ?
              AND date(learning_items.created_at, '+4 hours') = date('now', '+4 hours')
              AND learning_items.user_id IS ?
            """,
            (book_id, user_id),
        ).fetchone()["count"]
    else:
        today_new_items = conn.execute(
            """
            SELECT COUNT(DISTINCT learning_items.id) AS count
            FROM word_book_entries
            JOIN learning_items
              ON learning_items.normalized_text = word_book_entries.text
             AND learning_items.user_id IS ?
            WHERE word_book_entries.book_id = ?
              AND date(learning_items.created_at, '+4 hours') = date('now', '+4 hours')
            """,
            (user_id, book_id),
        ).fetchone()["count"]
    sample_words = [
        row["text"]
        for row in conn.execute(
            """
            SELECT text FROM word_book_entries
            WHERE book_id = ?
            ORDER BY position ASC
            LIMIT 12
            """,
            (book_id,),
        )
    ]
    daily_new_goal = book["daily_new_goal"] or 10
    if has_form_aliases:
        next_words = [
            row["text"]
            for row in conn.execute(
                """
                SELECT word_book_entries.text
                FROM word_book_entries
                WHERE word_book_entries.book_id = ?
                  AND NOT EXISTS (
                    SELECT 1 FROM learning_items AS direct
                    WHERE direct.user_id IS ?
                      AND direct.normalized_text = word_book_entries.text
                  )
                  AND NOT EXISTS (
                    SELECT 1
                    FROM item_form_decisions AS forms
                    JOIN learning_items AS items
                      ON items.id = forms.item_id
                     AND items.normalized_text = forms.base_text
                    WHERE forms.user_scope = ?
                      AND forms.form = word_book_entries.text
                      AND forms.status IN ('reviewed', 'model', 'confirmed')
                      AND (forms.status = 'reviewed' OR forms.sentence = '')
                    GROUP BY items.user_id, forms.form
                    HAVING COUNT(DISTINCT items.id) = 1
                  )
                ORDER BY word_book_entries.position ASC
                LIMIT ?
                """,
                (book_id, user_id, user_scope, daily_new_goal),
            )
        ]
    else:
        next_words = [
            row["text"]
            for row in conn.execute(
                """
                SELECT word_book_entries.text
                FROM word_book_entries
                WHERE word_book_entries.book_id = ?
                  AND NOT EXISTS (
                    SELECT 1 FROM learning_items AS direct
                    WHERE direct.user_id IS ?
                      AND direct.normalized_text = word_book_entries.text
                  )
                ORDER BY word_book_entries.position ASC
                LIMIT ?
                """,
                (book_id, user_id, daily_new_goal),
            )
        ]
    total_words = book["total_words"] or 0
    remaining_words = max(total_words - (matched_items or 0), 0)
    return {
        "id": book["id"],
        "name": book["name"],
        "source_path": book["source_path"],
        "total_words": total_words,
        "is_active": bool(book["is_active"]),
        "daily_new_goal": daily_new_goal,
        "started_at": book["started_at"],
        "matched_items": matched_items or 0,
        "mastered_items": fully_mastered_items,
        "skill_mastery": {"counts": skill_counts, "threshold": 80},
        "reading_mastered_items": reading_mastered_items,
        "fully_mastered_items": fully_mastered_items,
        "today_new_items": today_new_items or 0,
        "remaining_words": remaining_words,
        "estimated_days": (remaining_words + daily_new_goal - 1) // daily_new_goal if daily_new_goal else 0,
        "coverage_percent": round((matched_items or 0) * 100 / total_words, 1) if total_words else 0,
        "mastery_percent": round(fully_mastered_items * 100 / total_words, 1) if total_words else 0,
        "reading_mastery_percent": round(reading_mastered_items * 100 / total_words, 1) if total_words else 0,
        "fully_mastery_percent": round(fully_mastered_items * 100 / total_words, 1) if total_words else 0,
        "sample_words": sample_words,
        "next_words": next_words,
    }


def list_word_books(conn: sqlite3.Connection, user_id: str | None = None) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT id FROM word_books ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, name",
        (CET_WORD_BOOK_ID,),
    ).fetchall()
    return [word_book_overview(conn, user_id, row["id"]) for row in rows]


def add_random_words(
    conn: sqlite3.Connection,
    count: int,
    load_env=None,
    user_id: str | None = None,
    book_id: str = CET_WORD_BOOK_ID,
) -> dict[str, Any]:
    rows = conn.execute(
        """
        SELECT word_book_entries.text
        FROM word_book_entries
        LEFT JOIN learning_item_terms AS terms ON terms.normalized_text = word_book_entries.text AND terms.user_id IS ?
        LEFT JOIN learning_items ON learning_items.id = terms.item_id
        WHERE word_book_entries.book_id = ?
          AND learning_items.id IS NULL
        ORDER BY RANDOM()
        LIMIT ?
        """,
        (user_id, book_id, count * 4),
    ).fetchall()
    created_items: list[dict[str, str]] = []
    skipped_count = 0
    reused_count = 0
    book_row = conn.execute("SELECT name FROM word_books WHERE id = ?", (book_id,)).fetchone()
    persistence = SQLiteIntakePersistence()
    for row in rows:
        if len(created_items) >= count:
            break
        text = row["text"]
        result = intake_learning_item(
            ItemCreate(
                text=text,
                item_type=agent_service.infer_item_type(text),
                meaning_zh="待补充释义",
                priority="core",
                note=f"由 {book_row['name'] if book_row else '词书'} 随机添加",
            ),
            user_id=user_id,
            source_type="wordbook",
            persistence=persistence,
            load_env=load_env,
            explicit_priority=False,
            explicit_import=False,
            allow_new_sense=False,
        )
        item = result["item"]
        if result["outcome"] in {"skipped", "pending"}:
            skipped_count += 1
            continue
        created_items.append({"id": item["id"], "text": item["text"], "status": item["status"], "result": result["outcome"]})
        reused_count += result["outcome"] == "reused"
    return {
        "added_count": len(created_items),
        "created_count": len(created_items) - reused_count,
        "reused_count": reused_count,
        "skipped_count": skipped_count,
        "items": created_items,
    }
