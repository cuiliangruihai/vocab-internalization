from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from typing import Any

from api.services import agent as agent_service
from .common import _lookup_tree_source, _lookup_tree_term, _tree_terms_cte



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
