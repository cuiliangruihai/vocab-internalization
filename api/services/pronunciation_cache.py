"""Persist and select pronunciation recordings, independently of their sources."""
from __future__ import annotations

import hashlib
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

from api.utils import normalize_term

HUMAN_PROVIDERS = frozenset({"lingua_libre", "wikimedia_commons", "kaikki_wiktionary", "free_dictionary"})
_SYNTHETIC_SOURCES = {
    "elevenlabs": ("https://elevenlabs.io/", "ElevenLabs 服务条款（AI 生成）", "https://elevenlabs.io/terms"),
    "minimax": ("https://www.minimax.cn/audio/text-to-speech", "MiniMax 语音付费服务协议（AI 生成）", "https://www.minimax.cn/audio/doc/payment-policy.html"),
    "gemini": ("https://ai.google.dev/gemini-api/docs/speech-generation", "Google Gemini API 服务条款（AI 生成）", "https://ai.google.dev/terms"),
    "macos_say": ("https://support.apple.com/guide/mac-help/speak-text-listen-to-it-mchlp1168/mac", "macOS 系统语音合成（本地生成）", "https://support.apple.com/guide/mac-help/speak-text-listen-to-it-mchlp1168/mac"),
}


def source_metadata(provider: str) -> dict[str, str]:
    """Recognize stable provider IDs and historical model-labelled provider IDs."""
    name = provider.lower()
    family = next((key for key in _SYNTHETIC_SOURCES if name.startswith(key)), None)
    if family is None:
        return {}
    source_url, license_name, license_url = _SYNTHETIC_SOURCES[family]
    return {"source_url": source_url, "license_name": license_name, "license_url": license_url}


def _priority(provider: str) -> int:
    if provider in HUMAN_PROVIDERS:
        return 0
    return 2 if provider == "macos_say" else 1


@dataclass(frozen=True)
class PronunciationRecording:
    provider: str
    audio_bytes: bytes
    format: str
    accent: str | None = None
    speaker: str | None = None
    phonetic: str | None = None
    source_url: str | None = None
    license_name: str | None = None
    license_url: str | None = None
    # Immutable upstream recordings can retain their existing cache identity.
    source_identity: str | None = None


def cache_recording(
    conn: sqlite3.Connection,
    text: str,
    recording: PronunciationRecording,
    audio_dir: Path,
) -> str:
    """Write one recording with provenance; return its immutable cache filename.

    The caller owns the SQLite transaction. A row is only inserted after the
    complete file has been atomically published. Repeating an import is safe.
    """
    term = normalize_term(text)
    fmt = recording.format.lower().lstrip(".")
    if not term or not recording.audio_bytes:
        raise ValueError("发音文本和音频不能为空")
    if fmt not in {"wav", "mp3", "ogg", "m4a", "webm"}:
        raise ValueError("不支持的音频格式")
    meta = source_metadata(recording.provider)
    source_url = recording.source_url or meta.get("source_url")
    identity = recording.source_identity or "|".join((
        recording.source_url or "", recording.speaker or "",
        hashlib.sha256(recording.audio_bytes).hexdigest(),
    ))
    audio_key = hashlib.sha256(f"{term}|{recording.provider}|{identity}".encode()).hexdigest()[:16]
    filename = f"{audio_key}.{fmt}"
    audio_dir.mkdir(parents=True, exist_ok=True)
    destination = audio_dir / filename
    if not destination.is_file() or destination.stat().st_size == 0:
        temporary = destination.with_name(f".{filename}.{uuid4().hex}.tmp")
        try:
            temporary.write_bytes(recording.audio_bytes)
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
    conn.execute(
        """INSERT OR IGNORE INTO pronunciation_audio_assets
           (id, normalized_text, text, provider, accent, speaker, phonetic,
            license_name, license_url, source_url, audio_key, format, file_path)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (str(uuid4()), term, term, recording.provider, recording.accent, recording.speaker,
         recording.phonetic, recording.license_name or meta.get("license_name"),
         recording.license_url or meta.get("license_url"), source_url, audio_key, fmt, filename),
    )
    return filename


def cached_pronunciations(conn: sqlite3.Connection, text: str, audio_dir: Path) -> dict[str, Any]:
    """Return playable recordings ordered by source tier, then stable age."""
    term = normalize_term(text)
    rows = conn.execute(
        """SELECT * FROM pronunciation_audio_assets WHERE normalized_text = ?
           ORDER BY created_at ASC, id ASC""", (term,),
    ).fetchall()
    assets = sorted((dict(row) for row in rows), key=lambda asset: _priority(asset["provider"]))
    phonetics: list[dict[str, Any]] = []
    provider = ""
    source_urls: list[str] = []
    for asset in assets:
        file_path = audio_dir / Path(asset["file_path"]).name
        if not file_path.is_file() or file_path.stat().st_size == 0:
            continue
        meta = source_metadata(asset["provider"])
        source_url = asset["source_url"] or meta.get("source_url")
        phonetics.append({
            "audio_url": f"/api/pronunciation-audio/{file_path.name}",
            "phonetic": asset["phonetic"], "accent": asset["accent"],
            "source_url": source_url, "speaker": asset["speaker"],
            "license_name": asset["license_name"] or meta.get("license_name"),
            "license_url": asset["license_url"] or meta.get("license_url"), "saved": True,
        })
        provider = provider or asset["provider"]
        if source_url and source_url not in source_urls:
            source_urls.append(source_url)
    return {"provider": provider, "word": term, "phonetics": phonetics, "source_urls": source_urls, "saved": True}


def needs_recording(conn: sqlite3.Connection, text: str, audio_dir: Path, provider: str | None = None) -> bool:
    """A missing or lower-tier cache may be filled by this source."""
    rows = conn.execute(
        "SELECT provider, file_path FROM pronunciation_audio_assets WHERE normalized_text = ?",
        (normalize_term(text),),
    )
    for row in rows:
        path = audio_dir / Path(row["file_path"]).name
        if path.is_file() and path.stat().st_size > 0:
            if provider is None or _priority(row["provider"]) <= _priority(provider):
                return False
    return True


def backfill_source_metadata(conn: sqlite3.Connection, *, dry_run: bool = False) -> dict[str, int]:
    """Repair historical synthetic assets without replacing existing attribution."""
    updated: dict[str, int] = {}
    providers = [row[0] for row in conn.execute("SELECT DISTINCT provider FROM pronunciation_audio_assets")]
    for provider in providers:
        meta = source_metadata(provider)
        if not meta:
            continue
        missing = "(NULLIF(source_url, '') IS NULL OR NULLIF(license_name, '') IS NULL OR NULLIF(license_url, '') IS NULL)"
        count = conn.execute(
            f"SELECT COUNT(*) FROM pronunciation_audio_assets WHERE provider = ? AND {missing}", (provider,),
        ).fetchone()[0]
        if not count:
            continue
        if not dry_run:
            conn.execute(
                f"""UPDATE pronunciation_audio_assets
                    SET source_url = COALESCE(NULLIF(source_url, ''), ?),
                        license_name = COALESCE(NULLIF(license_name, ''), ?),
                        license_url = COALESCE(NULLIF(license_url, ''), ?)
                    WHERE provider = ? AND {missing}""",
                (meta["source_url"], meta["license_name"], meta["license_url"], provider),
            )
        updated[provider] = count
    return updated
