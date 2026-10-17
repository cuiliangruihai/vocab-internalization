from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from api import deps

router = APIRouter()

_PRONUNCIATION_AUDIO_RE = re.compile(r"[0-9a-f]{16}\.(?:wav|mp3|ogg|m4a|webm)$", re.IGNORECASE)
_PRONUNCIATION_MEDIA_TYPES = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".webm": "audio/webm",
}
PHONICS_AUDIO_DIR = Path(__file__).resolve().parents[2] / "work" / "phonetic-audio" / "pindushu"
PHONETIC_AUDIO_DIR = PHONICS_AUDIO_DIR / "phonemes"
_PHONETIC_AUDIO_RE = re.compile(r"ph_[a-z0-9_]{1,32}\.mp3$", re.IGNORECASE)
_PHONICS_AUDIO_CATEGORIES = {"phonemes", "syllables", "words", "sentences"}
_PHONICS_AUDIO_RE = re.compile(r"[a-z0-9_]{1,96}\.mp3$")


@router.api_route("/api/phonetic-audio/{filename}", methods=["GET", "HEAD"])
def serve_phonetic_audio(filename: str) -> FileResponse:
    if not _PHONETIC_AUDIO_RE.fullmatch(filename):
        raise HTTPException(status_code=404, detail="音素录音不存在")
    file_path = PHONETIC_AUDIO_DIR / filename
    if not file_path.is_file() or file_path.parent.resolve() != PHONETIC_AUDIO_DIR.resolve():
        raise HTTPException(status_code=404, detail="音素录音不存在，请先下载本地音频资源")
    return FileResponse(
        file_path,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.api_route("/api/phonics-audio/{category}/{filename}", methods=["GET", "HEAD"])
def serve_phonics_audio(category: str, filename: str) -> FileResponse:
    if category not in _PHONICS_AUDIO_CATEGORIES or not _PHONICS_AUDIO_RE.fullmatch(filename):
        raise HTTPException(status_code=404, detail="自然拼读录音不存在")
    audio_dir = PHONICS_AUDIO_DIR / category
    file_path = audio_dir / filename
    if not file_path.is_file() or file_path.parent.resolve() != audio_dir.resolve():
        raise HTTPException(status_code=404, detail="自然拼读录音不存在，请先下载本地音频资源")
    return FileResponse(
        file_path,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/api/pronunciation-audio/{filename}")
def serve_pronunciation_audio(filename: str) -> FileResponse:
    if not _PRONUNCIATION_AUDIO_RE.fullmatch(filename):
        raise HTTPException(status_code=404, detail="音频不存在")
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    file_path = audio_dir / filename
    if not file_path.exists() or file_path.parent.resolve() != audio_dir.resolve():
        raise HTTPException(status_code=404, detail="音频不存在")
    return FileResponse(
        file_path,
        media_type=_PRONUNCIATION_MEDIA_TYPES.get(file_path.suffix.lower(), "application/octet-stream"),
        filename=filename,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/api/audio/{filename}")
def serve_audio(filename: str) -> FileResponse:
    if not re.fullmatch(r"[0-9a-f-]{36}\.wav", filename):
        raise HTTPException(status_code=404, detail="音频不存在")
    raise HTTPException(status_code=410, detail="MiMo TTS 音频已暂停，请使用 pronunciation-audio 真人发音")
