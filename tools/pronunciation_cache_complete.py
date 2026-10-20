"""Cache pronunciation audio for every learning term that lacks it.

Two providers are supported:

* ``minimax`` (default): the China MiniMax T2A API, configured through
  ``MINIMAX_API_KEY`` / ``MINIMAX_TTS_MODEL`` / ``MINIMAX_TTS_VOICE`` in the
  app's ``.env``. Reachable without a proxy and billed per character.
* ``gemini``: the newer Google TTS path, which needs network access to Google
  and still applies its own quota.

Resumable: each term is committed as soon as its WAV is saved, so re-running
the command continues with whatever is still missing.

Examples::

    python -m tools.pronunciation_cache_complete --provider minimax --workers 2
    HTTPS_PROXY=http://127.0.0.1:7890 python -m tools.pronunciation_cache_complete --provider gemini
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable
from uuid import uuid4

import httpx

from tools.learning_data import apply_profile_environment  # noqa: E402

apply_profile_environment()

from api import deps
from api.services import pronunciation as pronunciation_service
from api.utils import normalize_term

PRONUNCIATION_PATTERN = re.compile(r"[a-z]+(?:[ -][a-z]+)*")
LOCK = threading.Lock()
STATS = {"processed": 0, "ok": 0, "failed": 0}
START = time.monotonic()
MAX_CONSECUTIVE_FAILURES = 30
RATE_LOCK = threading.Lock()
RATE = {"last": 0.0, "interval": 0.0}


def wait_for_slot() -> None:
    """Keep generated requests under the provider's RPM limit."""
    interval = RATE["interval"]
    if interval <= 0:
        return
    with RATE_LOCK:
        now = time.monotonic()
        wait = RATE["last"] + interval - now
        if wait > 0:
            time.sleep(wait)
        RATE["last"] = max(now, RATE["last"] + interval)


class FatalTtsError(RuntimeError):
    """Stop the run: credentials, balance or voice configuration are wrong."""


def now_str() -> str:
    return datetime.now().strftime("%H:%M:%S")


def candidate_terms(conn: sqlite3.Connection, sources: Iterable[str]) -> tuple[list[str], int]:
    rows: list[sqlite3.Row] = []
    if "items" in sources:
        rows += conn.execute("SELECT text FROM learning_items WHERE trim(text) <> ''").fetchall()
    if "books" in sources:
        rows += conn.execute("SELECT text FROM word_book_entries WHERE trim(text) <> ''").fetchall()

    seen: set[str] = set()
    terms: list[str] = []
    skipped = 0
    for row in rows:
        term = normalize_term(row["text"])
        if not term or term in seen:
            continue
        seen.add(term)
        if not PRONUNCIATION_PATTERN.fullmatch(term):
            skipped += 1
            continue
        terms.append(term)
    return terms, skipped


def missing_terms(conn: sqlite3.Connection, terms: Iterable[str], audio_dir: Path) -> list[str]:
    missing: list[str] = []
    for term in terms:
        existing = pronunciation_service.saved_pronunciations(
            conn,
            term,
            audio_dir,
            legacy_audio_dir=deps.AUDIO_DIR,
            legacy_state_path=deps.KAIKKI_AUDIO_STATE_PATH,
        )
        if not existing["phonetics"]:
            missing.append(term)
    return missing


def minimax_settings() -> dict[str, str]:
    return {
        "url": os.environ.get("MINIMAX_TTS_API_URL", "https://api.minimax.cn/v1/t2a_v2"),
        "model": os.environ.get("MINIMAX_TTS_MODEL", "speech-2.8-turbo"),
        "voice": os.environ.get("MINIMAX_TTS_VOICE", "English_Graceful_Lady"),
        "key": os.environ.get("MINIMAX_API_KEY", ""),
    }


def generate_minimax_audio(term: str, settings: dict[str, str]) -> bytes:
    payload = {
        "model": settings["model"],
        "text": term,
        "stream": False,
        "language_boost": "English",
        "voice_setting": {"voice_id": settings["voice"], "speed": 1, "vol": 1, "pitch": 0},
        "audio_setting": {"sample_rate": 24000, "bitrate": 128000, "format": "wav", "channel": 1},
    }
    response = httpx.post(
        settings["url"],
        headers={"Authorization": f"Bearer {settings['key']}"},
        json=payload,
        timeout=60,
    )
    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError(f"MiniMax 返回了非 JSON 响应：HTTP {response.status_code}") from exc
    base = data.get("base_resp") or {}
    code = base.get("status_code")
    message = base.get("status_msg") or ""
    if code == 1008:
        raise FatalTtsError("MiniMax 余额不足（1008）：请先在 platform.minimax.cn 充值后再运行")
    if code in {1004, 20132, 2049}:
        raise FatalTtsError(f"MiniMax 配置错误（{code}）：{message}")
    if code in {1002, 2045}:
        raise RuntimeError(f"MiniMax 限流（{code}）：{message}")
    if code != 0:
        raise RuntimeError(f"MiniMax 合成失败（{code}）：{message}")
    audio_hex = (data.get("data") or {}).get("audio")
    if not isinstance(audio_hex, str) or not audio_hex:
        raise RuntimeError("MiniMax 没有返回音频数据")
    audio_bytes = bytes.fromhex(audio_hex)
    if not audio_bytes.startswith(b"RIFF") or audio_bytes[8:12] != b"WAVE":
        raise RuntimeError("MiniMax 返回的音频不是 WAV 格式")
    return audio_bytes


def save_minimax_asset(conn: sqlite3.Connection, term: str, audio_bytes: bytes, model: str, voice: str) -> None:
    content_hash = hashlib.sha256(audio_bytes).hexdigest()
    audio_key = hashlib.sha256(f"{term}|minimax_tts|{model}|{voice}|{content_hash}".encode()).hexdigest()[:16]
    file_name = f"{audio_key}.wav"
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    audio_dir.mkdir(parents=True, exist_ok=True)
    destination = audio_dir / file_name
    if not destination.is_file() or destination.stat().st_size == 0:
        temporary = destination.with_name(f".{file_name}.{uuid4().hex}.tmp")
        try:
            temporary.write_bytes(audio_bytes)
            temporary.replace(destination)
        except OSError:
            temporary.unlink(missing_ok=True)
            raise
    conn.execute(
        """INSERT OR IGNORE INTO pronunciation_audio_assets
           (id, normalized_text, text, provider, accent, speaker, phonetic,
            license_name, license_url, source_url, audio_key, format, file_path)
           VALUES (?, ?, ?, 'minimax_tts', ?, ?, NULL, NULL, NULL, NULL, ?, 'wav', ?)""",
        (
            str(uuid4()),
            term,
            term,
            f"MiniMax TTS · {model}",
            f"MiniMax · {voice}",
            audio_key,
            file_name,
        ),
    )


def cache_one(term: str, audio_dir: Path, provider: str, minimax: dict[str, str]) -> tuple[str, bool, str]:
    """Generate and save one term; returns (term, ok, error)."""
    error = ""
    for attempt in range(3):
        try:
            wait_for_slot()
            with deps.connect() as conn:
                if provider == "minimax":
                    audio_bytes = generate_minimax_audio(term, minimax)
                    save_minimax_asset(conn, term, audio_bytes, minimax["model"], minimax["voice"])
                else:
                    pronunciation_service.ensure_pronunciation(
                        conn,
                        term,
                        audio_dir,
                        legacy_audio_dir=deps.AUDIO_DIR,
                        legacy_state_path=deps.KAIKKI_AUDIO_STATE_PATH,
                        tts_generator=deps.generate_gemini_tts,
                    )
            return term, True, ""
        except FatalTtsError:
            raise
        except Exception as exc:  # noqa: BLE001 - retry boundary
            error = f"{type(exc).__name__}: {exc}"
            if attempt < 2:
                time.sleep(1 + attempt * 2)
    return term, False, error


def log_progress(total: int) -> None:
    processed = STATS["processed"]
    elapsed = max(time.monotonic() - START, 0.001)
    rate = processed / elapsed
    remaining = max(total - processed, 0)
    eta = remaining / rate if rate else 0
    print(
        f"[{now_str()}] {processed}/{total} ok={STATS['ok']} failed={STATS['failed']} "
        f"rate={rate:.2f}/s eta={eta / 60:.1f}min",
        flush=True,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=("minimax", "gemini"), default="minimax")
    parser.add_argument("--source", choices=("items", "books", "both"), default="items",
                        help="Which learning terms to warm: learning items, word-book entries, or both.")
    parser.add_argument("--workers", type=int, default=0, help="Concurrent TTS requests (default: 2 minimax, 8 gemini).")
    parser.add_argument("--rpm", type=int, default=0, help="Requests per minute cap (default: 20 for minimax, unlimited for gemini).")
    parser.add_argument("--limit", type=int, default=0, help="Maximum terms this run (0 = all missing).")
    parser.add_argument("--dry-run", action="store_true", help="Only report what would be generated.")
    args = parser.parse_args()

    workers = args.workers or (2 if args.provider == "minimax" else 8)
    rpm = args.rpm or (20 if args.provider == "minimax" else 0)
    RATE["interval"] = 60.0 / rpm if rpm > 0 else 0.0
    if not 1 <= workers <= 16:
        print("workers must be 1..16", file=sys.stderr)
        return 2

    deps.load_env_file()
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    sources = ("items", "books") if args.source == "both" else (args.source,)
    minimax = minimax_settings()
    if args.provider == "minimax" and not minimax["key"]:
        print("MINIMAX_API_KEY is not configured", file=sys.stderr)
        return 2

    with deps.connect() as conn:
        terms, skipped = candidate_terms(conn, sources)
        missing = missing_terms(conn, terms, audio_dir)
    if args.limit > 0:
        missing = missing[: args.limit]

    total = len(missing)
    print(
        f"[{now_str()}] provider={args.provider} source={args.source} candidates={len(terms)} "
        f"unpronounceable_skipped={skipped} missing={total} workers={workers} rpm={rpm or 'unlimited'}"
        + (f" model={minimax['model']} voice={minimax['voice']}" if args.provider == "minimax" else ""),
        flush=True,
    )
    if args.dry_run or not total:
        return 0

    failures: list[tuple[str, str]] = []
    consecutive_failures = 0
    aborted = False
    fatal = ""
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="pron-cache") as pool:
        futures = {pool.submit(cache_one, term, audio_dir, args.provider, minimax): term for term in missing}
        for future in as_completed(futures):
            try:
                term, ok, error = future.result()
            except FatalTtsError as exc:
                fatal = str(exc)
                aborted = True
                for pending in futures:
                    pending.cancel()
                break
            with LOCK:
                STATS["processed"] += 1
                if ok:
                    STATS["ok"] += 1
                    consecutive_failures = 0
                else:
                    STATS["failed"] += 1
                    consecutive_failures += 1
                    failures.append((term, error))
                processed = STATS["processed"]
            if not ok:
                print(f"[{now_str()}] failed term={term!r} error={error}", flush=True)
            if processed % 20 == 0:
                log_progress(total)
            if consecutive_failures >= MAX_CONSECUTIVE_FAILURES:
                aborted = True
                fatal = f"{consecutive_failures} consecutive failures"
                print(f"[{now_str()}] aborting after {consecutive_failures} consecutive failures", flush=True)
                for pending in futures:
                    pending.cancel()
                break

    log_progress(total)
    print(
        f"[{now_str()}] done: ok={STATS['ok']} failed={STATS['failed']} "
        f"remaining={max(total - STATS['processed'], 0)} aborted={aborted}"
        + (f" reason={fatal}" if fatal else ""),
        flush=True,
    )
    for term, error in failures[:10]:
        print(f"  {term}: {error}", flush=True)
    return 0 if not failures and not fatal else 1


if __name__ == "__main__":
    raise SystemExit(main())
