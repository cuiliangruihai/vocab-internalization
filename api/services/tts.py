from __future__ import annotations

import hashlib
import os
import sqlite3
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from fastapi import HTTPException

from api.config import MIMO_TTS_MODEL, MIMO_TTS_VOICE
from api.utils import normalize_term, row_to_dict


def audio_public_url(asset: dict[str, Any]) -> str:
    return f"/api/audio/{asset['id']}.{asset['format']}"


def get_audio_asset(conn: sqlite3.Connection, item_id: str, model: str, voice: str, audio_dir: Path) -> dict[str, Any] | None:
    row = row_to_dict(
        conn.execute(
            """
            SELECT * FROM audio_assets
            WHERE item_id = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            LIMIT 1
            """,
            (item_id, model, voice),
        ).fetchone()
    )
    if not row:
        return None
    if not (audio_dir / Path(row["file_path"]).name).exists():
        conn.execute("DELETE FROM audio_assets WHERE id = ?", (row["id"],))
        return None
    row["audio_url"] = audio_public_url(row)
    row["cached"] = True
    return row


def cached_audio_assets(
    conn: sqlite3.Connection,
    item_ids: list[str],
    audio_dir: Path,
) -> dict[str, dict[str, Any]]:
    """Return existing local audio metadata for several items in one query."""
    if not item_ids:
        return {}
    model = os.environ.get("MIMO_TTS_MODEL", MIMO_TTS_MODEL)
    voice = os.environ.get("MIMO_TTS_VOICE", MIMO_TTS_VOICE)
    assets: dict[str, dict[str, Any]] = {}
    for start in range(0, len(item_ids), 500):
        batch_ids = item_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch_ids)
        rows = conn.execute(
            f"""
            SELECT * FROM audio_assets
            WHERE item_id IN ({placeholders})
              AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            """,
            [*batch_ids, model, voice],
        ).fetchall()
        for row in rows:
            asset = row_to_dict(row)
            if not asset or asset["item_id"] in assets:
                continue
            if not (audio_dir / Path(asset["file_path"]).name).exists():
                continue
            assets[asset["item_id"]] = {
                "id": asset["id"],
                "audio_url": audio_public_url(asset),
                "cached": True,
                "provider": asset["provider"],
                "model": asset["model"],
                "voice": asset["voice"],
                "format": asset["format"],
            }
    return assets


def get_word_book_audio_asset(
    conn: sqlite3.Connection,
    text: str,
    model: str,
    voice: str,
    audio_dir: Path,
) -> dict[str, Any] | None:
    """Return a prepared audio file for a word-book entry, if one exists."""
    normalized_text = normalize_term(text)
    row = row_to_dict(
        conn.execute(
            """
            SELECT * FROM word_book_audio_assets
            WHERE normalized_text = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            LIMIT 1
            """,
            (normalized_text, model, voice),
        ).fetchone()
    )
    if not row:
        return None
    file_path = audio_dir / Path(row["file_path"]).name
    if not file_path.exists():
        conn.execute("DELETE FROM word_book_audio_assets WHERE id = ?", (row["id"],))
        return None
    row["audio_url"] = audio_public_url(row)
    row["cached"] = True
    return row


def ensure_word_book_audio(
    conn: sqlite3.Connection,
    text: str,
    audio_dir: Path,
    tts_generator: Callable[[str], tuple[bytes, str, str]],
    force: bool = False,
) -> dict[str, Any]:
    """Prepare one audio file without creating a learning item.

    Existing learning-item audio is reused when the same word already has a
    local recording. This keeps the word-book cache small and avoids duplicate
    TTS requests after a word is enrolled later.
    """
    normalized_text = normalize_term(text)
    model = os.environ.get("MIMO_TTS_MODEL", MIMO_TTS_MODEL)
    voice = os.environ.get("MIMO_TTS_VOICE", MIMO_TTS_VOICE)
    if force:
        existing = conn.execute(
            """
            SELECT * FROM word_book_audio_assets
            WHERE normalized_text = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            """,
            (normalized_text, model, voice),
        ).fetchall()
        for row in existing:
            file_path = audio_dir / Path(row["file_path"]).name
            if file_path.exists():
                file_path.unlink()
        conn.execute(
            """
            DELETE FROM word_book_audio_assets
            WHERE normalized_text = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            """,
            (normalized_text, model, voice),
        )
    cached = get_word_book_audio_asset(conn, normalized_text, model, voice, audio_dir)
    if cached:
        return cached

    # Reuse an existing enrolled-item recording whenever possible.
    reusable = row_to_dict(
        conn.execute(
            """
            SELECT * FROM audio_assets
            WHERE lower(trim(text)) = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            ORDER BY created_at ASC
            LIMIT 1
            """,
            (normalized_text, model, voice),
        ).fetchone()
    )
    file_name: str
    generated = False
    if reusable and (audio_dir / Path(reusable["file_path"]).name).exists():
        file_name = Path(reusable["file_path"]).name
    else:
        audio_bytes, model, voice = tts_generator(text)
        audio_dir.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256(f"word-book:{normalized_text}:{model}:{voice}:wav".encode("utf-8")).hexdigest()[:20]
        file_name = f"{digest}.wav"
        (audio_dir / file_name).write_bytes(audio_bytes)
        generated = True

    asset_id = str(uuid4())
    conn.execute(
        """
        INSERT INTO word_book_audio_assets
          (id, normalized_text, text, provider, model, voice, format, file_path)
        VALUES (?, ?, ?, 'mimo', ?, ?, 'wav', ?)
        ON CONFLICT(normalized_text, provider, model, voice, format) DO UPDATE SET
          text = excluded.text, file_path = excluded.file_path
        """,
        (asset_id, normalized_text, text, model, voice, file_name),
    )
    asset = row_to_dict(
        conn.execute(
            """
            SELECT * FROM word_book_audio_assets
            WHERE normalized_text = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            LIMIT 1
            """,
            (normalized_text, model, voice),
        ).fetchone()
    )
    assert asset is not None
    asset["audio_url"] = audio_public_url(asset)
    asset["cached"] = not generated
    return asset


def generate_mimo_tts(text: str, load_env: Callable[[], None]) -> tuple[bytes, str, str]:
    del text, load_env
    raise HTTPException(status_code=410, detail="MiMo TTS 已暂停，请使用 pronunciation-audio 真人发音")


def ensure_listening_audio(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    audio_dir: Path,
    tts_generator: Callable[[str], tuple[bytes, str, str]],
    force: bool = False,
) -> dict[str, Any]:
    model = os.environ.get("MIMO_TTS_MODEL", MIMO_TTS_MODEL)
    voice = os.environ.get("MIMO_TTS_VOICE", MIMO_TTS_VOICE)
    if force:
        existing_rows = conn.execute(
            """
            SELECT * FROM audio_assets
            WHERE item_id = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            """,
            (item["id"], model, voice),
        ).fetchall()
        for row in existing_rows:
            file_path = audio_dir / Path(row["file_path"]).name
            if file_path.exists():
                file_path.unlink()
        conn.execute(
            """
            DELETE FROM audio_assets
            WHERE item_id = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'
            """,
            (item["id"], model, voice),
        )
    cached = get_audio_asset(conn, item["id"], model, voice, audio_dir)
    if cached:
        return cached
    audio_bytes, model, voice = tts_generator(item["text"])
    audio_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(f"{item['id']}:{model}:{voice}:wav".encode("utf-8")).hexdigest()[:20]
    asset_id = str(uuid4())
    file_path = audio_dir / f"{digest}.wav"
    file_path.write_bytes(audio_bytes)
    conn.execute(
        """
        INSERT INTO audio_assets (id, item_id, text, provider, model, voice, format, file_path)
        VALUES (?, ?, ?, 'mimo', ?, ?, 'wav', ?)
        """,
        (asset_id, item["id"], item["text"], model, voice, file_path.name),
    )
    asset = row_to_dict(conn.execute("SELECT * FROM audio_assets WHERE id = ?", (asset_id,)).fetchone())
    assert asset is not None
    asset["audio_url"] = audio_public_url(asset)
    asset["cached"] = False
    return asset
