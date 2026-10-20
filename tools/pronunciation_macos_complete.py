"""Generate missing pronunciation audio with the macOS system speech voices.

The system ``say`` command is free and unlimited, so it covers the long tail
of terms that no TTS account has quota for. The result is a fallback voice:
terms covered by a human recording or a better TTS provider keep their audio.

Resumable: a term is recorded in the database as soon as its file is saved, so
re-running only synthesizes what is still missing.

Usage::

    python -m tools.pronunciation_macos_complete --workers 4
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from uuid import uuid4

from api import deps
from tools.pronunciation_cache_complete import candidate_terms, missing_terms

DEFAULT_VOICE = "Eddy (英语（美国）)"
VOICE_LABEL = "macOS 系统语音 · Eddy"
AUDIO_SUFFIX = ".m4a"


def now_str() -> str:
    from datetime import datetime

    return datetime.now().strftime("%H:%M:%S")


def synthesize(term: str, voice: str) -> tuple[str, bytes | None, str]:
    """Return (term, m4a_bytes, status) for one term."""
    if not shutil.which("say"):
        return term, None, "say_not_found"
    with tempfile.TemporaryDirectory() as workdir:
        raw_path = Path(workdir) / "voice.aiff"
        try:
            result = subprocess.run(
                ["say", "-v", voice, "-o", str(raw_path), term],
                capture_output=True,
                timeout=30,
            )
        except subprocess.TimeoutExpired:
            return term, None, "timeout"
        if result.returncode != 0 or not raw_path.exists():
            return term, None, "say_failed"
        converted = Path(workdir) / "voice.m4a"
        try:
            convert = subprocess.run(
                ["afconvert", "-f", "m4af", "-d", "aac", str(raw_path), str(converted)],
                capture_output=True,
                timeout=30,
            )
        except subprocess.TimeoutExpired:
            return term, None, "timeout"
        if convert.returncode != 0 or not converted.exists():
            return term, None, "convert_failed"
        audio = converted.read_bytes()
    if len(audio) < 1000:
        return term, None, "file_too_small"
    return term, audio, "downloaded"


def save_asset(term: str, audio_bytes: bytes, voice: str) -> str:
    """Write the audio file and record it in the pronunciation cache."""
    content_hash = hashlib.sha256(audio_bytes).hexdigest()
    label = f"macOS 系统语音 · {voice}"
    audio_key = hashlib.sha256(f"{term}|macos_say|{label}|{content_hash}".encode()).hexdigest()[:16]
    file_name = f"{audio_key}{AUDIO_SUFFIX}"
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    audio_dir.mkdir(parents=True, exist_ok=True)
    destination = audio_dir / file_name
    if not destination.is_file() or destination.stat().st_size == 0:
        temporary = destination.with_suffix(AUDIO_SUFFIX + ".tmp")
        temporary.write_bytes(audio_bytes)
        temporary.replace(destination)
    conn = sqlite3.connect(deps.DB_PATH, timeout=30)
    try:
        conn.execute(
            """INSERT OR IGNORE INTO pronunciation_audio_assets
               (id, normalized_text, text, provider, accent, speaker, phonetic,
                license_name, license_url, source_url, audio_key, format, file_path)
               VALUES (?, ?, ?, 'macos_say', 'en', ?, NULL, NULL, NULL, NULL, ?, 'm4a', ?)""",
            (str(uuid4()), term, term, label, audio_key, file_name),
        )
        conn.commit()
    finally:
        conn.close()
    return file_name


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--voice", default=DEFAULT_VOICE, help="macOS voice name.")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent say processes (1-8).")
    parser.add_argument("--limit", type=int, default=0, help="Maximum terms this run (0 = all missing).")
    parser.add_argument("--dry-run", action="store_true", help="Only report what would be generated.")
    args = parser.parse_args()

    deps.load_env_file()
    with deps.connect() as conn:
        terms, _skipped = candidate_terms(conn, ("items",))
        missing = missing_terms(conn, terms, deps.PRONUNCIATION_AUDIO_DIR)
    if args.limit > 0:
        missing = missing[: args.limit]

    print(f"[{now_str()}] missing={len(missing)} voice={args.voice!r} workers={args.workers} dry_run={args.dry_run}", flush=True)
    if not missing or args.dry_run:
        return 0

    downloaded = 0
    failed = 0
    with ThreadPoolExecutor(max_workers=args.workers, thread_name_prefix="macos-say") as pool:
        futures = {pool.submit(synthesize, term, args.voice): term for term in missing}
        for future in as_completed(futures):
            term = futures[future]
            try:
                result_term, audio_bytes, status = future.result()
            except Exception as exc:  # noqa: BLE001 - per-term boundary
                result_term, audio_bytes, status = term, None, type(exc).__name__
            if audio_bytes:
                save_asset(result_term, audio_bytes, args.voice)
                downloaded += 1
            else:
                failed += 1
                print(f"[{now_str()}] failed term={result_term!r} status={status}", flush=True)
            if (downloaded + failed) % 100 == 0:
                print(f"[{now_str()}] generated={downloaded} failed={failed}", flush=True)
    print(f"[{now_str()}] done generated={downloaded} failed={failed}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
