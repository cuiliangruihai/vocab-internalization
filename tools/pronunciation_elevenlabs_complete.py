"""Generate missing pronunciation audio with the ElevenLabs API.

The learning items contain many derived forms and proper nouns that the public
word books never covered. This tool asks ElevenLabs for speech for every term
that still has no cached audio, and stores the result in the same cache the app
reads.

Resumable: a term is recorded in the database as soon as its file is saved, so
re-running only synthesizes what is still missing.

Usage::

    python -m tools.pronunciation_elevenlabs_complete --workers 3
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from uuid import uuid4

import requests

from api import deps
from tools.pronunciation_cache_complete import candidate_terms, missing_terms

DEFAULT_MODEL = "eleven_multilingual_v2"
DEFAULT_VOICE = "JBFqnCBsd6RMkjVDRZzb"
VOICE_LABEL = "ElevenLabs · Rachel"
RETRY_BACKOFF_SECONDS = (5, 15, 40, 90)
LOCK = threading.Lock()


def now_str() -> str:
    from datetime import datetime

    return datetime.now().strftime("%H:%M:%S")


def settings() -> tuple[str, str, str, str]:
    """Return (api_key, base_url, model, voice) from the environment."""
    api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    base_url = (os.environ.get("ELEVENLABS_API_BASE_URL", "").strip()
                or "https://api.elevenlabs.io/v1").rstrip("/")
    model = os.environ.get("ELEVENLABS_TTS_MODEL", "").strip() or DEFAULT_MODEL
    voice = os.environ.get("ELEVENLABS_TTS_VOICE", "").strip() or DEFAULT_VOICE
    return api_key, base_url, model, voice


def synthesize(term: str, api_key: str, base_url: str, model: str, voice: str) -> tuple[str, bytes | None, str]:
    """Return (term, audio_bytes, status) for one term."""
    url = f"{base_url}/text-to-speech/{voice}"
    payload = {
        "text": term,
        "model_id": model,
        "voice_settings": {"stability": 0.5, "similarity_boost": 0.75},
    }
    for attempt in range(len(RETRY_BACKOFF_SECONDS)):
        try:
            response = requests.post(
                url,
                headers={"xi-api-key": api_key, "Content-Type": "application/json"},
                json=payload,
                timeout=(5, 60),
            )
        except requests.RequestException:
            time.sleep(RETRY_BACKOFF_SECONDS[attempt])
            continue
        if response.status_code in {429, 500, 502, 503, 504}:
            time.sleep(RETRY_BACKOFF_SECONDS[attempt])
            continue
        if response.status_code == 401:
            return term, None, "unauthorized"
        if response.status_code == 422:
            return term, None, "unprocessable"
        if response.status_code != 200:
            return term, None, f"http_{response.status_code}"
        if len(response.content) < 1000:
            return term, None, "file_too_small"
        return term, response.content, "downloaded"
    return term, None, "retry_exhausted"


def save_asset(term: str, audio_bytes: bytes) -> str:
    """Write the audio file and record it in the pronunciation cache."""
    content_hash = hashlib.sha256(audio_bytes).hexdigest()
    audio_key = hashlib.sha256(f"{term}|elevenlabs|{VOICE_LABEL}|{content_hash}".encode()).hexdigest()[:16]
    file_name = f"{audio_key}.mp3"
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    audio_dir.mkdir(parents=True, exist_ok=True)
    destination = audio_dir / file_name
    if not destination.is_file() or destination.stat().st_size == 0:
        temporary = destination.with_suffix(".mp3.tmp")
        temporary.write_bytes(audio_bytes)
        temporary.replace(destination)
    conn = sqlite3.connect(deps.DB_PATH, timeout=30)
    try:
        conn.execute(
            """INSERT OR IGNORE INTO pronunciation_audio_assets
               (id, normalized_text, text, provider, accent, speaker, phonetic,
                license_name, license_url, source_url, audio_key, format, file_path)
               VALUES (?, ?, ?, 'elevenlabs', 'en', ?, NULL, NULL, NULL, NULL, ?, 'mp3', ?)""",
            (str(uuid4()), term, term, VOICE_LABEL, audio_key, file_name),
        )
        conn.commit()
    finally:
        conn.close()
    return file_name


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=3, help="Concurrent requests (1-6).")
    parser.add_argument("--limit", type=int, default=0, help="Maximum terms this run (0 = all missing).")
    parser.add_argument("--dry-run", action="store_true", help="Only report what would be generated.")
    args = parser.parse_args()

    deps.load_env_file()
    api_key, base_url, model, voice = settings()
    if not api_key:
        print("ELEVENLABS_API_KEY is not configured", file=sys.stderr)
        return 1

    with deps.connect() as conn:
        terms, _skipped = candidate_terms(conn, ("items",))
        missing = missing_terms(conn, terms, deps.PRONUNCIATION_AUDIO_DIR)
    if args.limit > 0:
        missing = missing[: args.limit]

    total_chars = sum(len(term) for term in missing)
    print(f"[{now_str()}] missing={len(missing)} chars={total_chars} workers={args.workers} dry_run={args.dry_run}", flush=True)
    if not missing or args.dry_run:
        return 0

    downloaded = 0
    failed = 0
    spent_chars = 0
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=args.workers, thread_name_prefix="elevenlabs-tts") as pool:
        futures = {pool.submit(synthesize, term, api_key, base_url, model, voice): term for term in missing}
        for future in as_completed(futures):
            term = futures[future]
            try:
                result_term, audio_bytes, status = future.result()
            except Exception as exc:  # noqa: BLE001 - per-term boundary
                result_term, audio_bytes, status = term, None, type(exc).__name__
            if audio_bytes:
                save_asset(result_term, audio_bytes)
                downloaded += 1
                spent_chars += len(result_term)
            else:
                failed += 1
                print(f"[{now_str()}] failed term={result_term!r} status={status}", flush=True)
            if (downloaded + failed) % 50 == 0:
                elapsed = (time.monotonic() - started) / 60
                print(f"[{now_str()}] generated={downloaded} failed={failed} chars={spent_chars} elapsed_min={elapsed:.1f}", flush=True)
    elapsed = (time.monotonic() - started) / 60
    print(f"[{now_str()}] done generated={downloaded} failed={failed} chars={spent_chars} elapsed_min={elapsed:.1f}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
