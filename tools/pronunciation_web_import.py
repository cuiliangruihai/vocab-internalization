"""Import pronunciation MP3s generated from the MiniMax web app into the cache.

The web product (https://www.minimax.cn/audio/text-to-speech) bills a monthly
voice-credit allowance instead of the open-platform balance, so it is the
practical source when the API account has no balance. The browser script saves
one MP3 per term under ``work/minimax-web/<term>.mp3``; this tool copies those
files into the pronunciation audio directory and records them as
``provider = minimax_web`` unless a human recording already exists.

Usage::

    python -m tools.pronunciation_web_import
"""

from __future__ import annotations

import argparse
import hashlib
import sqlite3
import sys
from pathlib import Path
from uuid import uuid4

from tools.learning_data import apply_profile_environment  # noqa: E402

apply_profile_environment()

from api import deps
from api.utils import normalize_term

SOURCE_DIR = Path("work/minimax-web")
VOICE_LABEL = "MiniMax Web · 活力学姐"


def save_one(conn: sqlite3.Connection, term: str, audio_bytes: bytes, suffix: str) -> str:
    content_hash = hashlib.sha256(audio_bytes).hexdigest()
    audio_key = hashlib.sha256(f"{term}|minimax_web|{VOICE_LABEL}|{content_hash}".encode()).hexdigest()[:16]
    file_name = f"{audio_key}.{suffix}"
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    audio_dir.mkdir(parents=True, exist_ok=True)
    destination = audio_dir / file_name
    if not destination.is_file() or destination.stat().st_size == 0:
        destination.write_bytes(audio_bytes)
    conn.execute(
        """INSERT OR IGNORE INTO pronunciation_audio_assets
           (id, normalized_text, text, provider, accent, speaker, phonetic,
            license_name, license_url, source_url, audio_key, format, file_path)
           VALUES (?, ?, ?, 'minimax_web', ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?)""",
        (
            str(uuid4()),
            term,
            term,
            VOICE_LABEL,
            VOICE_LABEL,
            audio_key,
            suffix,
            file_name,
        ),
    )
    return file_name


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dir", default=str(SOURCE_DIR), help="Directory holding <term>.mp3/.wav files.")
    args = parser.parse_args()

    deps.load_env_file()
    source = Path(args.dir)
    files = sorted([*source.glob("*.mp3"), *source.glob("*.wav")])
    if not files:
        print(f"no audio files under {source}", file=sys.stderr)
        return 1

    imported = 0
    skipped = 0
    with deps.connect() as conn:
        for path in files:
            term = normalize_term(path.stem.replace("_", " "))
            audio_bytes = path.read_bytes()
            if len(audio_bytes) < 1000:
                print(f"skip too small: {path.name}", file=sys.stderr)
                skipped += 1
                continue
            existing = conn.execute(
                "SELECT provider FROM pronunciation_audio_assets WHERE normalized_text = ?",
                (term,),
            ).fetchall()
            providers = {row["provider"] for row in existing}
            if providers & {"wikimedia_commons", "lingua_libre"}:
                skipped += 1
                continue
            save_one(conn, term, audio_bytes, path.suffix.lstrip(".").lower())
            imported += 1
    print(f"imported={imported} skipped={skipped} total_files={len(files)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
