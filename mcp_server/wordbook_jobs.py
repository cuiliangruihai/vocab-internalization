"""Resumable word-book material and audio jobs used by the MCP server.

The jobs deliberately work against the local SQLite database instead of going
through the browser API.  This lets a Codex MCP session continue the same
work even when the Vite/FastAPI development server is being restarted.
"""

from __future__ import annotations

import json
import re
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from api import config, deps
from api.services import agent as agent_service
from api.services import tts as tts_service
from api.utils import normalize_term


BOOK_IDS = (
    config.CET_WORD_BOOK_ID,
    config.CET4_WORD_BOOK_ID,
    config.CET6_WORD_BOOK_ID,
    config.KAOYAN_WORD_BOOK_ID,
    config.IELTS_WORD_BOOK_ID,
)

_JOB_LOCK = threading.RLock()
_JOBS: dict[str, dict[str, Any]] = {}
_JOB_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="vocab-mcp")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _placeholders(values: list[str] | tuple[str, ...]) -> str:
    return ",".join("?" for _ in values)


def resolve_book_ids(book_ids: list[str] | None) -> tuple[str, ...]:
    """Validate a requested subset and return the built-in books in stable order."""
    if not book_ids:
        return BOOK_IDS
    requested = set(book_ids)
    unknown = requested - set(BOOK_IDS)
    if unknown:
        raise ValueError(f"未知词书: {', '.join(sorted(unknown))}。可选值: {', '.join(BOOK_IDS)}")
    return tuple(book_id for book_id in BOOK_IDS if book_id in requested)


def _job_snapshot(job_id: str) -> dict[str, Any] | None:
    with _JOB_LOCK:
        job = _JOBS.get(job_id)
        return dict(job) if job else None


def list_jobs() -> list[dict[str, Any]]:
    with _JOB_LOCK:
        jobs = [dict(job) for job in _JOBS.values()]
    jobs.sort(key=lambda job: job.get("created_at", ""), reverse=True)
    return jobs[:20]


def _update_job(job_id: str, **updates: Any) -> None:
    with _JOB_LOCK:
        if job_id in _JOBS:
            _JOBS[job_id].update(updates)


def _record_progress(
    job_id: str,
    *,
    completed: int = 0,
    failed: int = 0,
    skipped: int = 0,
    remaining: int | None = None,
    last_term: str | None = None,
    last_error: str | None = None,
) -> None:
    """Atomically apply one result, including when parallelism is 2."""
    with _JOB_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            return
        job["processed"] = int(job.get("processed", 0)) + 1
        job["completed"] = int(job.get("completed", 0)) + completed
        job["failed"] = int(job.get("failed", 0)) + failed
        job["skipped"] = int(job.get("skipped", 0)) + skipped
        if remaining is not None:
            job["remaining"] = remaining
        if last_term is not None:
            job["last_term"] = last_term
        if last_error is not None:
            job["last_error"] = last_error


def _active_job(kind: str) -> dict[str, Any] | None:
    with _JOB_LOCK:
        for job in _JOBS.values():
            if job.get("kind") == kind and job.get("status") in {"queued", "running"}:
                return dict(job)
    return None


def _create_job(kind: str, payload: dict[str, Any], worker: Callable[[str], None]) -> dict[str, Any]:
    current = _active_job(kind)
    if current:
        return {**current, "already_running": True}

    job_id = str(uuid4())
    job = {
        "job_id": job_id,
        "kind": kind,
        "status": "queued",
        "created_at": _now(),
        "started_at": None,
        "finished_at": None,
        "processed": 0,
        "completed": 0,
        "failed": 0,
        "skipped": 0,
        "remaining": None,
        "error": None,
        **payload,
    }
    with _JOB_LOCK:
        _JOBS[job_id] = job
    _JOB_EXECUTOR.submit(_run_job, job_id, worker)
    return {**job, "already_running": False}


def _run_job(job_id: str, worker: Callable[[str], None]) -> None:
    _update_job(job_id, status="running", started_at=_now())
    try:
        worker(job_id)
        _update_job(job_id, status="completed", finished_at=_now())
    except Exception as exc:  # pragma: no cover - defensive boundary for a background job
        _update_job(job_id, status="failed", error=f"{type(exc).__name__}: {exc}", finished_at=_now())


def job_status(job_id: str | None = None) -> dict[str, Any]:
    if job_id:
        job = _job_snapshot(job_id)
        if not job:
            raise ValueError(f"找不到任务 {job_id}")
        return job
    return {"jobs": list_jobs()}


def _is_complete(row: Any) -> bool:
    return bool(
        row["meaning_zh"]
        and str(row["meaning_zh"]).strip() != "待补充释义"
        and row["phonetic"]
        and str(row["phonetic"]).strip()
        and row["example_sentence"]
        and str(row["example_sentence"]).strip()
        and row["example_translation"]
        and str(row["example_translation"]).strip()
        and row["enrichment_status"] == "completed"
    )


def _incomplete_terms(conn: Any, book_ids: tuple[str, ...], limit: int | None = None) -> list[str]:
    placeholders = _placeholders(book_ids)
    limit_sql = " LIMIT ?" if limit else ""
    params: list[Any] = [*book_ids]
    if limit:
        params.append(limit)
    rows = conn.execute(
        f"""
        SELECT lower(trim(text)) AS normalized_text
        FROM word_book_entries
        WHERE book_id IN ({placeholders})
        GROUP BY lower(trim(text))
        HAVING SUM(CASE WHEN
          COALESCE(enrichment_status, 'pending') != 'completed'
          OR trim(COALESCE(meaning_zh, '')) = ''
          OR meaning_zh = '待补充释义'
          OR trim(COALESCE(phonetic, '')) = ''
          OR trim(COALESCE(example_sentence, '')) = ''
          OR trim(COALESCE(example_translation, '')) = ''
          THEN 1 ELSE 0 END) > 0
        ORDER BY normalized_text{limit_sql}
        """,
        params,
    ).fetchall()
    return [row["normalized_text"] for row in rows if row["normalized_text"]]


def list_incomplete_terms(
    book_ids: list[str] | None = None,
    limit: int = 20,
    offset: int = 0,
) -> dict[str, Any]:
    """List distinct incomplete terms for an external generator such as Doubao."""
    selected = resolve_book_ids(book_ids)
    placeholders = _placeholders(selected)
    with deps.connect() as conn:
        total = conn.execute(
            f"""
            SELECT COUNT(*) AS count FROM (
              SELECT lower(trim(text))
              FROM word_book_entries
              WHERE book_id IN ({placeholders})
              GROUP BY lower(trim(text))
              HAVING SUM(CASE WHEN
                COALESCE(enrichment_status, 'pending') != 'completed'
                OR trim(COALESCE(meaning_zh, '')) = ''
                OR meaning_zh = '待补充释义'
                OR trim(COALESCE(phonetic, '')) = ''
                OR trim(COALESCE(example_sentence, '')) = ''
                OR trim(COALESCE(example_translation, '')) = ''
                THEN 1 ELSE 0 END) > 0
            )
            """,
            selected,
        ).fetchone()["count"]
        rows = conn.execute(
            f"""
            SELECT lower(trim(text)) AS normalized_text, MIN(text) AS text
            FROM word_book_entries
            WHERE book_id IN ({placeholders})
            GROUP BY lower(trim(text))
            HAVING SUM(CASE WHEN
              COALESCE(enrichment_status, 'pending') != 'completed'
              OR trim(COALESCE(meaning_zh, '')) = ''
              OR meaning_zh = '待补充释义'
              OR trim(COALESCE(phonetic, '')) = ''
              OR trim(COALESCE(example_sentence, '')) = ''
              OR trim(COALESCE(example_translation, '')) = ''
              THEN 1 ELSE 0 END) > 0
            ORDER BY normalized_text
            LIMIT ? OFFSET ?
            """,
            [*selected, limit, offset],
        ).fetchall()
    return {
        "book_ids": list(selected),
        "total": total,
        "count": len(rows),
        "offset": offset,
        "limit": limit,
        "has_more": offset + len(rows) < total,
        "terms": [row["text"] for row in rows],
    }


def _save_lookup(conn: Any, term: str, value: dict[str, Any], book_ids: tuple[str, ...]) -> bool:
    meaning = str(value.get("meaning_zh") or "").strip()
    phonetic = str(value.get("phonetic") or "").strip()
    sentence = str(value.get("example_sentence") or "").strip()
    translation = str(value.get("example_translation") or "").strip()
    if not meaning or meaning == "待补充释义" or not phonetic or not sentence or not translation:
        return False
    placeholders = _placeholders(book_ids)
    conn.execute(
        f"""
        UPDATE word_book_entries SET
          meaning_zh = ?, phonetic = ?, phonetic_parts = ?,
          example_sentence = ?, example_translation = ?,
          enrichment_status = 'completed', enrichment_error = NULL,
          enriched_at = CURRENT_TIMESTAMP
        WHERE book_id IN ({placeholders}) AND lower(trim(text)) = ?
        """,
        [
            meaning,
            phonetic,
            json.dumps(value.get("phonetic_parts"), ensure_ascii=False) if value.get("phonetic_parts") else None,
            sentence,
            translation,
            *book_ids,
            normalize_term(term),
        ],
    )
    return True


def _mark_lookup_failed(conn: Any, term: str, book_ids: tuple[str, ...], error: str) -> None:
    placeholders = _placeholders(book_ids)
    conn.execute(
        f"""
        UPDATE word_book_entries SET enrichment_status = 'failed', enrichment_error = ?
        WHERE book_id IN ({placeholders}) AND lower(trim(text)) = ?
        """,
        [error[:500], *book_ids, normalize_term(term)],
    )


def apply_external_materials(items: list[dict[str, Any]], book_ids: list[str] | None = None) -> dict[str, Any]:
    """Apply complete material generated outside the built-in model provider."""
    selected = resolve_book_ids(book_ids)
    placeholders = _placeholders(selected)
    applied: list[dict[str, Any]] = []
    not_found: list[str] = []
    invalid: list[str] = []
    seen: set[str] = set()
    with deps.connect() as conn:
        for item in items:
            term = normalize_term(str(item.get("text") or ""))
            if not term or term in seen:
                continue
            seen.add(term)
            meaning = str(item.get("meaning_zh") or "").strip()
            phonetic = str(item.get("phonetic") or "").strip()
            sentence = str(item.get("example_sentence") or "").strip()
            translation = str(item.get("example_translation") or "").strip()
            if not meaning or meaning == "待补充释义" or not phonetic or not sentence or not translation:
                invalid.append(term)
                continue
            cursor = conn.execute(
                f"""
                UPDATE word_book_entries SET
                  meaning_zh = ?, phonetic = ?, phonetic_parts = ?,
                  example_sentence = ?, example_translation = ?,
                  enrichment_status = 'completed', enrichment_error = NULL,
                  enriched_at = CURRENT_TIMESTAMP
                WHERE book_id IN ({placeholders}) AND lower(trim(text)) = ?
                """,
                [
                    meaning,
                    phonetic,
                    json.dumps(item.get("phonetic_parts"), ensure_ascii=False) if item.get("phonetic_parts") else None,
                    sentence,
                    translation,
                    *selected,
                    term,
                ],
            )
            if cursor.rowcount:
                applied.append({"text": term, "updated_entries": cursor.rowcount})
            else:
                not_found.append(term)
        conn.commit()
    return {
        "book_ids": list(selected),
        "received": len(items),
        "applied_terms": len(applied),
        "updated_entries": sum(item["updated_entries"] for item in applied),
        "applied": applied,
        "not_found": not_found,
        "invalid": invalid,
    }


def backfill_wordbook_materials(book_ids: list[str] | None = None) -> dict[str, Any]:
    """Copy already-complete materials across duplicate built-in word-book entries.

    The combined CET4/6 source contains many of the same terms as the
    individual CET4, CET6, postgraduate, and IELTS books.  Older imports often
    enriched only the first occurrence.  Reusing a complete local row is both
    deterministic and avoids spending model quota on duplicate terms.
    """
    selected = resolve_book_ids(book_ids)
    placeholders = _placeholders(selected)
    source_by_term: dict[str, dict[str, Any]] = {}
    with deps.connect() as conn:
        rows = conn.execute(
            f"""
            SELECT lower(trim(text)) AS normalized_text, meaning_zh, phonetic,
                   phonetic_parts, example_sentence, example_translation
            FROM word_book_entries
            WHERE book_id IN ({placeholders})
              AND {_term_complete_sql()}
            ORDER BY enriched_at ASC, rowid ASC
            """,
            selected,
        ).fetchall()
        for row in rows:
            source_by_term.setdefault(row["normalized_text"], dict(row))

        # A small number of terms have complete learning-item data but no
        # complete word-book row yet.  It is safe to use that local source too.
        item_rows = conn.execute(
            """
            SELECT lower(trim(text)) AS normalized_text, meaning_zh, phonetic,
                   phonetic_parts, example_sentence, example_translation
            FROM learning_items
            WHERE trim(COALESCE(meaning_zh, '')) != ''
              AND meaning_zh != '待补充释义'
              AND trim(COALESCE(phonetic, '')) != ''
              AND trim(COALESCE(example_sentence, '')) != ''
              AND trim(COALESCE(example_translation, '')) != ''
            ORDER BY created_at ASC, rowid ASC
            """
        ).fetchall()
        for row in item_rows:
            source_by_term.setdefault(row["normalized_text"], dict(row))

        targets = conn.execute(
            f"""
            SELECT id, lower(trim(text)) AS normalized_text
            FROM word_book_entries
            WHERE book_id IN ({placeholders})
            """,
            selected,
        ).fetchall()
        updated_entries = 0
        backfilled_terms: set[str] = set()
        for target in targets:
            source = source_by_term.get(target["normalized_text"])
            if not source:
                continue
            current = conn.execute(
                "SELECT meaning_zh, phonetic, example_sentence, example_translation, enrichment_status FROM word_book_entries WHERE id = ?",
                (target["id"],),
            ).fetchone()
            if current and _is_complete(current):
                continue
            cursor = conn.execute(
                """
                UPDATE word_book_entries SET
                  meaning_zh = ?, phonetic = ?, phonetic_parts = ?,
                  example_sentence = ?, example_translation = ?,
                  enrichment_status = 'completed', enrichment_error = NULL,
                  enriched_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (
                    source["meaning_zh"],
                    source["phonetic"],
                    source.get("phonetic_parts"),
                    source["example_sentence"],
                    source["example_translation"],
                    target["id"],
                ),
            )
            if cursor.rowcount:
                updated_entries += cursor.rowcount
                backfilled_terms.add(target["normalized_text"])
        conn.commit()
    return {
        "book_ids": list(selected),
        "source_terms": len(source_by_term),
        "backfilled_terms": len(backfilled_terms),
        "updated_entries": updated_entries,
    }


_CET46_KEEP_PHRASES = frozenset({"according to", "ought to", "owing to"})
_CET46_VARIANT_FRAGMENTS = frozenset(
    {
        "ag",
        "al",
        "bre",
        "ce",
        "cius",
        "e",
        "er",
        "ice",
        "ing",
        "iser",
        "ise",
        "r",
        "re",
        "s",
        "sational",
        "sation",
        "st",
        "sy",
        "tre",
        "u",
        "um",
        "xion",
        "yse",
    }
)
_CET46_OCR_REPAIRS = {
    "justl": "just",
    "maкeup": "makeup",
    "mountl": "mount",
    "novell": "novel",
    "occиpy": "occupy",
    "postl": "post",
    "staplel": "staple",
    "storył": "story",
    "utterl": "utter",
}
_CET46_CHAR_REPAIRS = str.maketrans({"к": "k", "и": "i", "ł": "l", "’": "'"})
_CET46_SUPERSCRIPT_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹"


def _latinize_cet46_text(value: str) -> str:
    value = value.translate(_CET46_CHAR_REPAIRS)
    decomposed = unicodedata.normalize("NFKD", value)
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def _clean_cet46_candidate(value: str) -> str | None:
    value = _latinize_cet46_text(value.lower().strip())
    value = value.replace("²", "").replace("³", "").replace("¹", "")
    value = re.sub(r"\(\d+\)", "", value)
    value = value.strip(".,;:!?\"“”‘’'()[]{}")
    if value in _CET46_OCR_REPAIRS:
        value = _CET46_OCR_REPAIRS[value]
    if not re.fullmatch(r"[a-z]+(?:[-'][a-z]+)*", value):
        return None
    # One-letter fragments are generated by the old variant parser. Keep the
    # actual English words "a" and "i", but never recreate suffix debris.
    if len(value) == 1 and value not in {"a", "i"}:
        return None
    return value


def _expand_cet46_parentheses(value: str) -> list[str]:
    """Expand optional letters such as ``ag(e)ing`` into aging/ageing."""
    variants = {value}
    while True:
        expanded: set[str] = set()
        changed = False
        for variant in variants:
            match = re.search(r"\(([^()]*)\)", variant)
            if not match:
                expanded.add(variant)
                continue
            changed = True
            content = re.sub(r"[^A-Za-z'-]", "", match.group(1))
            start, end = match.span()
            expanded.add(variant[:start] + variant[end:])
            if content:
                expanded.add(variant[:start] + content + variant[end:])
        variants = expanded
        if not changed:
            break
    result: list[str] = []
    for variant in variants:
        cleaned = _clean_cet46_candidate(variant)
        if cleaned and cleaned not in result:
            result.append(cleaned)
    return result


def _cet46_suffix_variant(base: str, suffix: str) -> str | None:
    suffix = suffix.lower().lstrip("-")
    if not suffix:
        return None
    replacements = {
        "ce": (("se", "ce"),),
        "er": (("or", "er"),),
        "ice": (("ise", "ice"),),
        "ise": (("ize", "ise"),),
        "iser": (("izer", "iser"),),
        "re": (("er", "re"),),
        "sational": (("zational", "sational"),),
        "sation": (("zation", "sation"),),
        "sy": (("zy", "sy"),),
        "tre": (("ter", "tre"),),
        "yse": (("yze", "yse"),),
    }
    for old, new in replacements.get(suffix, ()):
        if base.endswith(old):
            return base[: -len(old)] + new
    return None


def _cet46_legacy_candidates(text: str) -> list[str]:
    """Recover real words from a malformed combined/variant CET4/6 row."""
    normalized = _latinize_cet46_text(text.lower())
    candidates: list[str] = []
    for raw in normalized.split():
        # A standalone parenthesized note such as (d'état) is not a separate
        # vocabulary word. Attached parentheses are expanded below.
        if raw.startswith("(") and raw.endswith(")"):
            continue
        parts = raw.split("/")
        previous: list[str] = []
        for part in parts:
            if part.startswith("-"):
                for base in previous:
                    variant = _cet46_suffix_variant(base, part)
                    if variant and variant not in candidates:
                        candidates.append(variant)
                continue
            expanded = _expand_cet46_parentheses(part)
            for candidate in expanded:
                if candidate not in candidates:
                    candidates.append(candidate)
            if expanded:
                previous = expanded
    return candidates


def repair_legacy_cet46_entries() -> dict[str, Any]:
    """Repair only the known malformed CET4/6 import rows.

    The old combined list parser kept source lines such as ``ache achieve``
    and ``authorize/-ise`` as if they were vocabulary entries, then inserted
    their component words separately.  This method backs up every removed row
    in SQLite before deleting it, restores missing clean words, and rebuilds
    only the CET4/6 system deck. Learning items and practice state are keyed by
    their own IDs/text and are intentionally left untouched.
    """
    book_id = config.CET_WORD_BOOK_ID
    with deps.connect() as conn:
        rows = conn.execute(
            """
            SELECT id, book_id, text, position, created_at, meaning_zh, phonetic,
                   phonetic_parts, example_sentence, example_translation,
                   enrichment_status, enrichment_error, enriched_at
            FROM word_book_entries
            WHERE book_id = ?
            ORDER BY position, rowid
            """,
            (book_id,),
        ).fetchall()

        malformed = [
            row
            for row in rows
            if normalize_term(row["text"]) not in _CET46_KEEP_PHRASES
            and not re.fullmatch(r"[a-z]+(?:[-'][a-z]+)*", normalize_term(row["text"]))
        ]
        if not malformed:
            total = conn.execute(
                "SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id = ?", (book_id,)
            ).fetchone()["count"]
            return {
                "book_id": book_id,
                "backup_id": None,
                "deleted_entries": 0,
                "inserted_terms": 0,
                "new_total_entries": total,
                "message": "没有发现需要修复的历史 CET4/6 词条。",
            }

        marker_positions = {
            row["position"]
            for row in malformed
            if "(" in row["text"]
            or ")" in row["text"]
            or any(part.startswith("-") for part in normalize_term(row["text"]).split())
        }
        fragment_rows = [
            row
            for row in rows
            if normalize_term(row["text"]) in _CET46_VARIANT_FRAGMENTS
            and any(0 < row["position"] - position <= 8 for position in marker_positions)
        ]
        deleted_by_id = {row["id"]: row for row in [*malformed, *fragment_rows]}
        deleted_rows = list(deleted_by_id.values())
        backup_id = str(uuid4())
        backed_up_at = _now()
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS word_book_entries_legacy_backup (
              backup_id TEXT NOT NULL,
              backed_up_at TEXT NOT NULL,
              original_id TEXT NOT NULL,
              book_id TEXT NOT NULL,
              text TEXT NOT NULL,
              position INTEGER NOT NULL,
              created_at TEXT,
              meaning_zh TEXT,
              phonetic TEXT,
              phonetic_parts TEXT,
              example_sentence TEXT,
              example_translation TEXT,
              enrichment_status TEXT,
              enrichment_error TEXT,
              enriched_at TEXT,
              PRIMARY KEY (backup_id, original_id)
            )
            """
        )
        conn.executemany(
            """
            INSERT INTO word_book_entries_legacy_backup (
              backup_id, backed_up_at, original_id, book_id, text, position,
              created_at, meaning_zh, phonetic, phonetic_parts, example_sentence,
              example_translation, enrichment_status, enrichment_error, enriched_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    backup_id,
                    backed_up_at,
                    row["id"],
                    row["book_id"],
                    row["text"],
                    row["position"],
                    row["created_at"],
                    row["meaning_zh"],
                    row["phonetic"],
                    row["phonetic_parts"],
                    row["example_sentence"],
                    row["example_translation"],
                    row["enrichment_status"],
                    row["enrichment_error"],
                    row["enriched_at"],
                )
                for row in deleted_rows
            ],
        )

        existing_terms = {
            normalize_term(row["text"])
            for row in rows
            if row["id"] not in deleted_by_id
        }
        inserted_terms: list[str] = []
        for row in malformed:
            for candidate in _cet46_legacy_candidates(row["text"]):
                if candidate in _CET46_KEEP_PHRASES or candidate in existing_terms:
                    continue
                conn.execute(
                    "INSERT INTO word_book_entries (id, book_id, text, position) VALUES (?, ?, ?, ?)",
                    (str(uuid4()), book_id, candidate, row["position"]),
                )
                existing_terms.add(candidate)
                inserted_terms.append(candidate)

        placeholders = _placeholders(list(deleted_by_id))
        conn.execute(f"DELETE FROM word_book_entries WHERE id IN ({placeholders})", list(deleted_by_id))

        # Give inserted alternatives a stable place in the source order.  A
        # temporary offset avoids collisions while assigning final positions.
        conn.execute("UPDATE word_book_entries SET position = position + 100000 WHERE book_id = ?", (book_id,))
        ordered = conn.execute(
            "SELECT id FROM word_book_entries WHERE book_id = ? ORDER BY position, text, id", (book_id,)
        ).fetchall()
        for index, row in enumerate(ordered, start=1):
            conn.execute("UPDATE word_book_entries SET position = ? WHERE id = ?", (index, row["id"]))

        total = len(ordered)
        conn.execute("UPDATE word_books SET total_words = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (total, book_id))
        conn.execute("DELETE FROM deck_entries WHERE deck_id = ?", (book_id,))
        deck_rows = conn.execute(
            "SELECT text, position FROM word_book_entries WHERE book_id = ? ORDER BY position", (book_id,)
        ).fetchall()
        conn.executemany(
            """
            INSERT INTO deck_entries (id, deck_id, text, normalized_text, position)
            VALUES (?, ?, ?, ?, ?)
            """,
            [
                (str(uuid4()), book_id, row["text"], normalize_term(row["text"]), row["position"])
                for row in deck_rows
            ],
        )
        conn.commit()

    return {
        "book_id": book_id,
        "backup_id": backup_id,
        "backup_table": "word_book_entries_legacy_backup",
        "deleted_entries": len(deleted_rows),
        "inserted_terms": len(inserted_terms),
        "inserted_sample": inserted_terms[:30],
        "new_total_entries": total,
        "deleted_sample": [row["text"] for row in deleted_rows[:20]],
    }


def _run_material_worker(job_id: str) -> None:
    job = _job_snapshot(job_id) or {}
    book_ids = tuple(job["book_ids"])
    max_items = int(job["max_items"])
    parallelism = int(job["parallelism"])
    batch_size = int(job.get("batch_size", 5))
    requested_model = str(job.get("model") or "").strip()
    if requested_model:
        # This MCP process owns the job, so the per-job override cannot leak
        # into the web app or the user's persisted default setting.
        import os

        os.environ["SENSENOVA_MODEL"] = requested_model
    backfill = backfill_wordbook_materials(list(book_ids))
    _update_job(job_id, backfilled_terms=backfill["backfilled_terms"], backfilled_entries=backfill["updated_entries"])
    with deps.connect() as conn:
        # Prioritize real word/compound entries.  The legacy CET4/6 import has
        # a tail of malformed fragments and concatenated lines; postponing
        # those prevents a bad source row from blocking thousands of valid
        # terms at the front of a resumable run.
        all_terms = _incomplete_terms(conn, book_ids)
        simple_terms = [term for term in all_terms if re.fullmatch(r"[a-z]+(?:[-'][a-z]+)*", term)]
        simple_set = set(simple_terms)
        complex_terms = [term for term in all_terms if term not in simple_set]
        terms = (simple_terms + complex_terms)[:max_items]
    _update_job(job_id, total=len(terms), remaining=len(terms))
    if not terms:
        return

    def lookup(batch: list[str]) -> tuple[list[str], dict[str, dict[str, Any]], str]:
        def request_chunk(chunk: list[str]) -> tuple[dict[str, dict[str, Any]], str]:
            """Make a bounded request and retry only the smallest unit."""
            values: dict[str, dict[str, Any]] = {}
            provider = "unknown"
            for attempt in range(2 if len(chunk) > 1 else 3):
                returned, provider = agent_service.sensenova_lookup_batch(chunk, deps.load_env_file)
                values.update(returned)
                if len(values) == len(chunk):
                    break
                if attempt < (1 if len(chunk) > 1 else 2):
                    time.sleep(2 ** attempt)
            return values, provider

        values, provider = request_chunk(batch)
        missing = [term for term in batch if normalize_term(term) not in values]
        if missing and len(missing) > 5:
            # A large response can be reset by the provider.  Split only the
            # missing portion so successful terms are never requested again.
            missing_chunks = [missing[index : index + 5] for index in range(0, len(missing), 5)]
            for chunk in missing_chunks:
                returned, provider = request_chunk(chunk)
                values.update(returned)
        elif missing and len(missing) > 1:
            # If a five-term response is partial, finish it one term at a time.
            for term in missing:
                returned, provider = request_chunk([term])
                values.update(returned)
        return batch, values, provider

    with ThreadPoolExecutor(max_workers=parallelism, thread_name_prefix="vocab-lookup") as executor:
        batches = [terms[index : index + batch_size] for index in range(0, len(terms), batch_size)]
        futures = {executor.submit(lookup, batch): batch for batch in batches}
        for future in as_completed(futures):
            batch = futures[future]
            values: dict[str, dict[str, Any]] = {}
            provider = "unknown"
            try:
                batch, values, provider = future.result()
            except Exception as exc:
                error = f"{type(exc).__name__}: {exc}"
            else:
                error = ""

            for term in batch:
                value = values.get(normalize_term(term))
                term_error = error or ("AI 未返回完整资料" if not value else "")
                with deps.connect() as conn:
                    saved = bool(value) and _save_lookup(conn, term, value, book_ids)
                    if not saved:
                        _mark_lookup_failed(conn, term, book_ids, term_error or f"资料不完整 ({provider})")
                    conn.commit()
                    remaining = len(_incomplete_terms(conn, book_ids))
                _record_progress(
                    job_id,
                    completed=int(saved),
                    failed=int(not saved),
                    remaining=remaining,
                    last_term=term,
                    last_error=term_error or None,
                )


def start_material_job(
    book_ids: list[str] | None = None,
    max_items: int = 100,
    parallelism: int = 1,
    batch_size: int = 5,
    model: str | None = None,
) -> dict[str, Any]:
    selected = resolve_book_ids(book_ids)
    if max_items < 1 or max_items > 5000:
        raise ValueError("max_items 必须在 1 到 5000 之间；建议每次 100-500 个，便于限流和续跑")
    if parallelism < 1 or parallelism > 2:
        raise ValueError("parallelism 只能是 1 或 2；供应商限流时请使用 1")
    if batch_size < 1 or batch_size > 20:
        raise ValueError("batch_size 必须在 1 到 20 之间；默认模型建议使用 5，deepseek-v4-pro 可使用 20")
    allowed_models = set(config.SENSENOVA_MODELS)
    if model is not None and model not in allowed_models:
        raise ValueError(f"不支持的模型: {model}")
    return _create_job(
        "materials",
        {
            "book_ids": list(selected),
            "max_items": max_items,
            "parallelism": parallelism,
            "batch_size": batch_size,
            "model": model or deps.setting_value("SENSENOVA_MODEL", config.SENSENOVA_MODEL),
        },
        _run_material_worker,
    )


def _complete_audio_terms(conn: Any, book_ids: tuple[str, ...], limit: int | None = None) -> list[tuple[str, str]]:
    placeholders = _placeholders(book_ids)
    limit_sql = " LIMIT ?" if limit else ""
    params: list[Any] = [*book_ids]
    if limit:
        params.append(limit)
    rows = conn.execute(
        f"""
        SELECT lower(trim(text)) AS normalized_text, MIN(text) AS text
        FROM word_book_entries
        WHERE book_id IN ({placeholders})
        GROUP BY lower(trim(text))
        HAVING SUM(CASE WHEN
          COALESCE(enrichment_status, 'pending') != 'completed'
          OR trim(COALESCE(meaning_zh, '')) = ''
          OR meaning_zh = '待补充释义'
          OR trim(COALESCE(phonetic, '')) = ''
          OR trim(COALESCE(example_sentence, '')) = ''
          OR trim(COALESCE(example_translation, '')) = ''
          THEN 1 ELSE 0 END) = 0
        ORDER BY normalized_text{limit_sql}
        """,
        params,
    ).fetchall()
    return [(row["normalized_text"], row["text"]) for row in rows if row["normalized_text"]]


def _run_audio_worker(job_id: str) -> None:
    job = _job_snapshot(job_id) or {}
    book_ids = tuple(job["book_ids"])
    max_items = int(job["max_items"])
    parallelism = int(job.get("parallelism", 2))
    force = bool(job["force"])
    model = deps.setting_value("MIMO_TTS_MODEL", config.MIMO_TTS_MODEL)
    voice = deps.setting_value("MIMO_TTS_VOICE", config.MIMO_TTS_VOICE)
    with deps.connect() as conn:
        terms = _complete_audio_terms(conn, book_ids, max_items)
    _update_job(job_id, total=len(terms), remaining=len(terms), model=model, voice=voice)
    def prepare(term_pair: tuple[str, str]) -> tuple[str, bool, bool, str]:
        normalized_text, text = term_pair
        saved = False
        skipped = False
        error = ""
        for attempt in range(3):
            try:
                with deps.connect() as conn:
                    cached = tts_service.get_word_book_audio_asset(conn, normalized_text, model, voice, deps.AUDIO_DIR)
                    if cached and not force:
                        skipped = True
                    else:
                        tts_service.ensure_word_book_audio(
                            conn,
                            text,
                            deps.AUDIO_DIR,
                            deps.generate_mimo_tts,
                            force=force,
                        )
                        conn.commit()
                        saved = True
                error = ""
                break
            except Exception as exc:
                error = f"{type(exc).__name__}: {exc}"
                if attempt < 2:
                    time.sleep(2 ** attempt)
        with deps.connect() as conn:
            audio_rows = conn.execute(
                "SELECT file_path FROM word_book_audio_assets WHERE normalized_text = ? AND model = ? AND voice = ? AND format = 'wav'",
                (normalized_text, model, voice),
            ).fetchall()
            exists = any((deps.AUDIO_DIR / Path(row["file_path"]).name).exists() for row in audio_rows)
        return normalized_text, saved, skipped, error if not exists else ""

    with ThreadPoolExecutor(max_workers=parallelism, thread_name_prefix="vocab-tts") as executor:
        futures = [executor.submit(prepare, term_pair) for term_pair in terms]
        for future in as_completed(futures):
            normalized_text, saved, skipped, error = future.result()
            snapshot = _job_snapshot(job_id) or {}
            _record_progress(
                job_id,
                completed=int(saved),
                skipped=int(skipped),
                failed=int(bool(error)),
                remaining=max(0, int(snapshot.get("total", len(terms))) - int(snapshot.get("processed", 0)) - 1),
                last_term=normalized_text,
                last_error=error or None,
            )


def start_audio_job(
    book_ids: list[str] | None = None,
    max_items: int = 100,
    parallelism: int = 2,
    force: bool = False,
) -> dict[str, Any]:
    selected = resolve_book_ids(book_ids)
    if max_items < 1 or max_items > 5000:
        raise ValueError("max_items 必须在 1 到 5000 之间；建议每次 100-500 个，便于观察进度")
    if parallelism < 1 or parallelism > 4:
        raise ValueError("audio parallelism 必须在 1 到 4 之间；默认使用 2")
    return _create_job(
        "audio",
        {
            "book_ids": list(selected),
            "max_items": max_items,
            "parallelism": parallelism,
            "force": force,
            "model": deps.setting_value("MIMO_TTS_MODEL", config.MIMO_TTS_MODEL),
            "voice": deps.setting_value("MIMO_TTS_VOICE", config.MIMO_TTS_VOICE),
        },
        _run_audio_worker,
    )


def _term_complete_sql(alias: str = "") -> str:
    prefix = f"{alias}." if alias else ""
    return f"""COALESCE({prefix}enrichment_status, 'pending') = 'completed'
      AND trim(COALESCE({prefix}meaning_zh, '')) != ''
      AND {prefix}meaning_zh != '待补充释义'
      AND trim(COALESCE({prefix}phonetic, '')) != ''
      AND trim(COALESCE({prefix}example_sentence, '')) != ''
      AND trim(COALESCE({prefix}example_translation, '')) != ''"""


def enrichment_status() -> dict[str, Any]:
    # The settings are persisted in .env; load them before reporting the
    # runtime key count so the MCP status reflects the configured pool.
    deps.load_env_file()
    with deps.connect() as conn:
        names = {
            row["id"]: row["name"]
            for row in conn.execute(
                f"SELECT id, name FROM word_books WHERE id IN ({_placeholders(BOOK_IDS)})", BOOK_IDS
            ).fetchall()
        }
        books: list[dict[str, Any]] = []
        for book_id in BOOK_IDS:
            total = conn.execute("SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id = ?", (book_id,)).fetchone()["count"]
            completed = conn.execute(
                f"SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id = ? AND {_term_complete_sql()}",
                (book_id,),
            ).fetchone()["count"]
            failed = conn.execute(
                "SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id = ? AND enrichment_status = 'failed'",
                (book_id,),
            ).fetchone()["count"]
            books.append({
                "book_id": book_id,
                "name": names.get(book_id, book_id),
                "total_entries": total,
                "complete_entries": completed,
                "incomplete_entries": total - completed,
                "failed_entries": failed,
            })

        union_total = conn.execute(
            f"SELECT COUNT(*) AS count FROM (SELECT lower(trim(text)) FROM word_book_entries WHERE book_id IN ({_placeholders(BOOK_IDS)}) GROUP BY lower(trim(text)))",
            BOOK_IDS,
        ).fetchone()["count"]
        complete_union = conn.execute(
            f"""
            SELECT COUNT(*) AS count FROM (
              SELECT lower(trim(text)) AS normalized_text
              FROM word_book_entries
              WHERE book_id IN ({_placeholders(BOOK_IDS)})
              GROUP BY lower(trim(text))
              HAVING SUM(CASE WHEN NOT ({_term_complete_sql()}) THEN 1 ELSE 0 END) = 0
            )
            """,
            BOOK_IDS,
        ).fetchone()["count"]
        audio_rows = conn.execute(
            "SELECT normalized_text, file_path FROM word_book_audio_assets WHERE provider = 'mimo' AND format = 'wav'"
        ).fetchall()
        audio_ready = sum(1 for row in audio_rows if (deps.AUDIO_DIR / Path(row["file_path"]).name).exists())
        complete_audio_rows = conn.execute(
            f"""
            SELECT lower(trim(text)) AS normalized_text
            FROM word_book_entries
            WHERE book_id IN ({_placeholders(BOOK_IDS)})
            GROUP BY lower(trim(text))
            HAVING SUM(CASE WHEN NOT ({_term_complete_sql()}) THEN 1 ELSE 0 END) = 0
            """,
            BOOK_IDS,
        ).fetchall()
        ready_set = {row["normalized_text"] for row in audio_rows if (deps.AUDIO_DIR / Path(row["file_path"]).name).exists()}
        complete_audio_ready = sum(1 for row in complete_audio_rows if row["normalized_text"] in ready_set)
    return {
        "books": books,
        "union": {
            "unique_terms": union_total,
            "complete_terms": complete_union,
            "incomplete_terms": union_total - complete_union,
            "completion_percent": round(complete_union / union_total * 100, 2) if union_total else 100,
        },
        "audio": {
            "cached_files": audio_ready,
            "complete_union_terms_with_audio": complete_audio_ready,
            "missing_for_complete_union": max(0, complete_union - complete_audio_ready),
            "model": deps.setting_value("MIMO_TTS_MODEL", config.MIMO_TTS_MODEL),
            "voice": deps.setting_value("MIMO_TTS_VOICE", config.MIMO_TTS_VOICE),
        },
        "agent": {
            "model": deps.setting_value("SENSENOVA_MODEL", config.SENSENOVA_MODEL),
            "configured_key_count": agent_service.sensenova_api_key_count(),
        },
        "jobs": list_jobs(),
    }


def list_failures(
    book_ids: list[str] | None = None,
    limit: int = 50,
    offset: int = 0,
    include_incomplete: bool = True,
) -> dict[str, Any]:
    selected = resolve_book_ids(book_ids)
    placeholders = _placeholders(selected)
    incomplete_clause = "" if include_incomplete else " AND enrichment_status = 'failed'"
    with deps.connect() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id IN ({placeholders}) AND (enrichment_status = 'failed' OR NOT ({_term_complete_sql()})){incomplete_clause}",
            [*selected],
        ).fetchone()["count"]
        rows = conn.execute(
            f"""
            SELECT e.id, e.book_id, b.name, e.text, e.enrichment_status, e.enrichment_error,
                   e.meaning_zh, e.phonetic, e.example_sentence, e.example_translation
            FROM word_book_entries e JOIN word_books b ON b.id = e.book_id
            WHERE e.book_id IN ({placeholders}) AND (e.enrichment_status = 'failed' OR NOT ({_term_complete_sql('e')})){incomplete_clause}
            ORDER BY e.book_id, e.position
            LIMIT ? OFFSET ?
            """,
            [*selected, limit, offset],
        ).fetchall()
    return {
        "total": total,
        "count": len(rows),
        "offset": offset,
        "limit": limit,
        "has_more": offset + len(rows) < total,
        "items": [dict(row) for row in rows],
    }
