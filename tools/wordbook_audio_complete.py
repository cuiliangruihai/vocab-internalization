"""Generate local WAV recordings for every word-book term that lacks one.

Targeted and resumable: only terms whose learning materials are complete but
which have no usable local recording are processed.  Each successful term is
committed immediately, so re-running the script simply continues with whatever
is still missing.
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any

from tools.learning_data import apply_profile_environment  # noqa: E402

apply_profile_environment()

from api import config, deps
from api.services import tts as tts_service

TERM_COMPLETE = """COALESCE(enrichment_status, 'pending') = 'completed'
      AND trim(COALESCE(meaning_zh, '')) != ''
      AND meaning_zh != '待补充释义'
      AND trim(COALESCE(phonetic, '')) != ''
      AND trim(COALESCE(example_sentence, '')) != ''
      AND trim(COALESCE(example_translation, '')) != ''"""

_LOCK = threading.Lock()
_COUNTER = {"processed": 0, "ok": 0, "failed": 0, "skipped": 0}
_START = time.monotonic()


def now_str() -> str:
    return datetime.now().strftime("%H:%M:%S")


def find_missing_terms(
    conn: sqlite3.Connection,
    model: str,
    voice: str,
    audio_dir: Path,
) -> list[str]:
    rows = conn.execute(
        f"""SELECT lower(trim(text)) normalized, MIN(text) text
            FROM word_book_entries
            GROUP BY lower(trim(text))
            HAVING SUM(CASE WHEN NOT ({TERM_COMPLETE}) THEN 1 ELSE 0 END) = 0
            ORDER BY normalized"""
    ).fetchall()
    missing: list[str] = []
    for row in rows:
        asset = conn.execute(
            """SELECT file_path FROM word_book_audio_assets
               WHERE normalized_text = ? AND provider = 'mimo'
                 AND model = ? AND voice = ? AND format = 'wav'""",
            (row["normalized"], model, voice),
        ).fetchone()
        ok = bool(asset) and (audio_dir / Path(asset["file_path"]).name).exists()
        if not ok:
            missing.append(row["text"])
    return missing


def prepare_one(
    text: str,
    audio_dir: Path,
    force: bool,
) -> tuple[str, bool, str]:
    """Generate (or reuse) one term's recording. Returns (term, ok, error)."""
    error = ""
    for attempt in range(3):
        try:
            with deps.connect() as conn:
                tts_service.ensure_word_book_audio(
                    conn,
                    text,
                    audio_dir,
                    deps.generate_mimo_tts,
                    force=force,
                )
                conn.commit()
            return text, True, ""
        except Exception as exc:  # noqa: BLE001 - retry boundary
            error = f"{type(exc).__name__}: {exc}"
            if attempt < 2:
                time.sleep(2**attempt)
    return text, False, error


def bump(processed: int, ok: int, failed: int, skipped: int) -> None:
    with _LOCK:
        _COUNTER["processed"] += processed
        _COUNTER["ok"] += ok
        _COUNTER["failed"] += failed
        _COUNTER["skipped"] += skipped
        return dict(_COUNTER)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parallelism", type=int, default=2, help="Concurrent TTS requests (1-4).")
    parser.add_argument("--limit", type=int, default=0, help="Maximum terms this run (0 = all missing).")
    parser.add_argument("--force", action="store_true", help="Regenerate even when a recording exists.")
    args = parser.parse_args()

    if not 1 <= args.parallelism <= 4:
        print("parallelism must be 1..4", file=sys.stderr)
        return 2

    deps.load_env_file()
    model = deps.setting_value("MIMO_TTS_MODEL", config.MIMO_TTS_MODEL)
    voice = deps.setting_value("MIMO_TTS_VOICE", config.MIMO_TTS_VOICE)
    audio_dir = deps.AUDIO_DIR

    with deps.connect() as conn:
        terms = find_missing_terms(conn, model, voice, audio_dir)
    if args.limit > 0:
        terms = terms[: args.limit]
    total = len(terms)
    print(f"[{now_str()}] starting: missing={total} model={model} voice={voice} parallelism={args.parallelism}", flush=True)
    if not total:
        print("nothing to do.", flush=True)
        return 0

    failures: list[tuple[str, str]] = []
    with ThreadPoolExecutor(max_workers=args.parallelism, thread_name_prefix="vocab-tts") as pool:
        futures = [pool.submit(prepare_one, text, audio_dir, args.force) for text in terms]
        done = 0
        for future in as_completed(futures):
            text, ok, error = future.result()
            done += 1
            with _LOCK:
                _COUNTER["processed"] += 1
                if ok:
                    _COUNTER["ok"] += 1
                else:
                    _COUNTER["failed"] += 1
                    failures.append((text, error))
            if done % 50 == 0 or done == total:
                elapsed = time.monotonic() - _START
                rate = done / elapsed if elapsed else 0
                eta = (total - done) / rate / 60 if rate else 0
                print(
                    f"[{now_str()}] {done}/{total} ok={_COUNTER['ok']} failed={_COUNTER['failed']} "
                    f"rate={rate:.2f}/s eta={eta:.1f}min",
                    flush=True,
                )

    print(f"[{now_str()}] finished: ok={_COUNTER['ok']} failed={_COUNTER['failed']}", flush=True)
    if failures:
        print(f"--- {len(failures)} failures (retry with the same command) ---", flush=True)
        for text, error in failures[:50]:
            print(f"{text}\t{error}", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
