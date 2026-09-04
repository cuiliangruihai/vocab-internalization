"""Complete vocabulary materials for all built-in English word books.

The script is resumable: each run only requests terms that still lack a
meaning, IPA phonetic transcription, or a bilingual example sentence.
"""

from __future__ import annotations

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from api import deps
from api.config import CET_WORD_BOOK_ID, CET4_WORD_BOOK_ID, CET6_WORD_BOOK_ID, IELTS_WORD_BOOK_ID, KAOYAN_WORD_BOOK_ID
from api.services import agent as agent_service
from api.utils import normalize_term


BOOK_IDS = [CET_WORD_BOOK_ID, CET4_WORD_BOOK_ID, CET6_WORD_BOOK_ID, KAOYAN_WORD_BOOK_ID, IELTS_WORD_BOOK_ID]
BATCH_SIZE = max(1, min(int(os.environ.get("ENRICH_BATCH_SIZE", "8")), 12))
MAX_ROUNDS = max(1, int(os.environ.get("ENRICH_MAX_ROUNDS", "3")))
CHUNK_SIZE = max(8, int(os.environ.get("ENRICH_CHUNK_SIZE", "32")))


def _placeholders(values: list[str]) -> str:
    return ",".join("?" for _ in values)


def _incomplete_terms(conn) -> list[str]:
    placeholders = _placeholders(BOOK_IDS)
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
        ORDER BY normalized_text
        """,
        BOOK_IDS,
    ).fetchall()
    return [row["normalized_text"] for row in rows if row["normalized_text"]]


def _is_complete(value: dict[str, Any] | None) -> bool:
    if not value:
        return False
    meaning = str(value.get("meaning_zh") or "").strip()
    return bool(
        meaning
        and meaning != "待补充释义"
        and str(value.get("phonetic") or "").strip()
        and str(value.get("example_sentence") or "").strip()
        and str(value.get("example_translation") or "").strip()
    )


def _lookup_batch(terms: list[str]) -> dict[str, dict[str, Any]]:
    for attempt in range(2):
        values, _provider = agent_service.sensenova_lookup_batch(terms, deps.load_env_file)
        if values:
            return values
        if attempt == 0:
            time.sleep(1)
    return {}


def _lookup_single(term: str) -> tuple[str, dict[str, Any] | None]:
    for attempt in range(MAX_ROUNDS):
        value, _provider = agent_service.sensenova_lookup(term, deps.load_env_file)
        if _is_complete(value):
            return term, value
        if attempt + 1 < MAX_ROUNDS:
            time.sleep(1)
    return term, value


def _save_lookup_results(conn, values: dict[str, dict[str, Any]]) -> tuple[int, int]:
    placeholders = _placeholders(BOOK_IDS)
    completed = 0
    incomplete = 0
    for term, value in values.items():
        if not _is_complete(value):
            incomplete += 1
            continue
        phonetic_parts = value.get("phonetic_parts")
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
                value.get("meaning_zh"),
                value.get("phonetic"),
                json.dumps(phonetic_parts, ensure_ascii=False) if phonetic_parts else None,
                value.get("example_sentence"),
                value.get("example_translation"),
                *BOOK_IDS,
                normalize_term(term),
            ],
        )
        completed += 1
    conn.commit()
    return completed, incomplete


def main() -> None:
    deps.load_env_file()
    key_count = max(1, agent_service.sensenova_api_key_count())
    print(f"books={','.join(BOOK_IDS)} single_term_requests chunk_size={CHUNK_SIZE} parallel_keys={key_count}", flush=True)
    started = time.time()
    round_number = 0
    while round_number < MAX_ROUNDS:
        round_number += 1
        with deps.connect() as conn:
            terms = _incomplete_terms(conn)
        if not terms:
            print(f"complete elapsed_seconds={time.time() - started:.1f}", flush=True)
            return

        print(f"round={round_number} terms={len(terms)}", flush=True)
        round_saved = 0
        round_incomplete = 0
        for chunk_start in range(0, len(terms), CHUNK_SIZE):
            chunk = terms[chunk_start:chunk_start + CHUNK_SIZE]
            values: dict[str, dict[str, Any]] = {}
            with ThreadPoolExecutor(max_workers=key_count) as executor:
                futures = {executor.submit(_lookup_single, term): term for term in chunk}
                for future in as_completed(futures):
                    term, value = future.result()
                    if value:
                        values[term] = value
            with deps.connect() as conn:
                completed, still_incomplete = _save_lookup_results(conn, values)
                round_saved += completed
                round_incomplete += still_incomplete
                remaining = len(_incomplete_terms(conn))
            print(
                f"progress={min(chunk_start + len(chunk), len(terms))}/{len(terms)} saved={round_saved} "
                f"incomplete_results={round_incomplete} remaining={remaining} elapsed_seconds={time.time() - started:.1f}",
                flush=True,
            )
        with deps.connect() as conn:
            remaining = len(_incomplete_terms(conn))
        print(
            f"round={round_number} saved={round_saved} incomplete_results={round_incomplete} remaining={remaining} "
            f"elapsed_seconds={time.time() - started:.1f}",
            flush=True,
        )
        if remaining == 0:
            print(f"complete elapsed_seconds={time.time() - started:.1f}", flush=True)
            return

    with deps.connect() as conn:
        remaining = _incomplete_terms(conn)
    print(f"incomplete_after_rounds={len(remaining)} sample={remaining[:30]}", flush=True)
    raise SystemExit(2)


if __name__ == "__main__":
    main()
