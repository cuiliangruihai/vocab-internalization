from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import sqlite3
import threading
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from fastapi import HTTPException

import httpx
import requests

from api.config import (
    ELEVENLABS_API_BASE_URL,
    ELEVENLABS_TTS_MODEL,
    ELEVENLABS_TTS_VOICE,
    GEMINI_TTS_API_URL,
    GEMINI_TTS_MODEL,
    GEMINI_TTS_VOICE,
    MIMO_TTS_MODEL,
    MIMO_TTS_VOICE,
)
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


GEMINI_TTS_CONNECT_TIMEOUT_SECONDS = 3.0
GEMINI_TTS_READ_TIMEOUT_SECONDS = 30.0
GEMINI_TTS_DEADLINE_SECONDS = 15.0


def _post_gemini_tts(api_key: str, payload: dict[str, Any], deadline: float) -> requests.Response:
    """POST to Gemini TTS with a hard wall-clock deadline.

    ``requests`` applies the connect timeout to every resolved address, so an
    unreachable host can block a request for minutes. Pronunciation is optional
    for practice, so cap the total wait and let the caller surface a retryable
    error instead of leaving the client waiting.
    """
    outcome: dict[str, Any] = {}

    def send() -> None:
        try:
            outcome["response"] = requests.post(
                GEMINI_TTS_API_URL,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=payload,
                timeout=(GEMINI_TTS_CONNECT_TIMEOUT_SECONDS, GEMINI_TTS_READ_TIMEOUT_SECONDS),
            )
        except BaseException as exc:  # noqa: BLE001 - re-raised on the caller's thread
            outcome["error"] = exc

    worker = threading.Thread(target=send, name="gemini-tts", daemon=True)
    worker.start()
    worker.join(deadline)
    if worker.is_alive():
        raise TimeoutError("Gemini TTS 请求超时")
    error = outcome.get("error")
    if isinstance(error, BaseException):
        raise error
    response = outcome.get("response")
    if not isinstance(response, requests.Response):
        raise RuntimeError("Gemini TTS 请求没有返回响应")
    return response


def _gemini_tts_input(text: str, load_env: Callable[[], None]) -> tuple[str, dict[str, Any], str, str]:
    load_env()
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=409, detail="请先在设置页配置 Gemini API Key")

    model = os.environ.get("GEMINI_TTS_MODEL", "").strip() or GEMINI_TTS_MODEL
    voice = os.environ.get("GEMINI_TTS_VOICE", "").strip() or GEMINI_TTS_VOICE
    payload = {
        "model": model,
        "input": [{
            "type": "user_input",
            "content": [{
                "type": "text",
                "text": text,
                "annotations": [{
                    "type": "speech_metadata",
                    "style": "Speak clearly at a measured pace, suitable for an English language learner.",
                }],
            }],
        }],
        "response_format": {"type": "audio"},
        "generation_config": {"speech_config": [{"voice": voice}]},
    }
    return api_key, payload, model, voice


def generate_gemini_tts(text: str, load_env: Callable[[], None]) -> tuple[bytes, str, str]:
    """Generate one WAV pronunciation with Gemini 3.8 Flash TTS."""
    api_key, payload, model, voice = _gemini_tts_input(text, load_env)
    try:
        response = _post_gemini_tts(api_key, payload, GEMINI_TTS_DEADLINE_SECONDS)
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Gemini TTS 响应超时，请检查网络或代理后重试") from exc
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail="无法连接 Gemini TTS，请检查网络后重试") from exc
    return _gemini_tts_audio(response), model, voice


def _gemini_tts_audio(response: requests.Response | httpx.Response) -> bytes:
    if not 200 <= response.status_code < 400:
        try:
            error_data = response.json().get("error", {})
            error_message = str(error_data.get("message") or "")
        except (ValueError, AttributeError):
            error_message = ""
        detail = f"Gemini TTS 请求失败（HTTP {response.status_code}）"
        if error_message:
            detail = f"{detail}：{error_message[:300]}"
        raise HTTPException(status_code=502, detail=detail)

    try:
        result = response.json()
        audio_data = next(
            content["data"]
            for step in reversed(result.get("steps", []))
            if step.get("type") == "model_output"
            for content in reversed(step.get("content", []))
            if content.get("type") == "audio" and content.get("data")
        )
        audio_bytes = base64.b64decode(audio_data, validate=True)
    except (ValueError, KeyError, TypeError, StopIteration, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=502, detail="Gemini TTS 返回了无法识别的音频数据") from exc

    if not audio_bytes.startswith(b"RIFF") or audio_bytes[8:12] != b"WAVE":
        raise HTTPException(status_code=502, detail="Gemini TTS 返回的内容不是 WAV 音频")
    return audio_bytes


async def _post_tts_async(provider: str, url: str, headers: dict[str, str], payload: dict[str, Any], deadline: float) -> httpx.Response:
    try:
        async with asyncio.timeout(deadline):
            async with httpx.AsyncClient(timeout=httpx.Timeout(deadline, connect=3.0)) as client:
                return await client.post(url, headers=headers, json=payload)
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise HTTPException(status_code=504, detail=f"{provider} TTS 响应超时，请检查网络或代理后重试") from exc
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"无法连接 {provider} TTS，请检查网络后重试") from exc


async def generate_gemini_tts_async(text: str, load_env: Callable[[], None]) -> tuple[bytes, str, str]:
    api_key, payload, model, voice = _gemini_tts_input(text, load_env)
    response = await _post_tts_async("Gemini", GEMINI_TTS_API_URL, {
        "x-goog-api-key": api_key, "Content-Type": "application/json",
    }, payload, GEMINI_TTS_DEADLINE_SECONDS)
    return _gemini_tts_audio(response), model, voice


ELEVENLABS_TTS_CONNECT_TIMEOUT_SECONDS = 3.0
ELEVENLABS_TTS_READ_TIMEOUT_SECONDS = 30.0
ELEVENLABS_TTS_DEADLINE_SECONDS = 15.0


def _post_elevenlabs_tts(api_key: str, url: str, payload: dict[str, Any], deadline: float) -> requests.Response:
    outcome: dict[str, Any] = {}

    def send() -> None:
        try:
            outcome["response"] = requests.post(
                url,
                headers={
                    "xi-api-key": api_key,
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=(ELEVENLABS_TTS_CONNECT_TIMEOUT_SECONDS, ELEVENLABS_TTS_READ_TIMEOUT_SECONDS),
            )
        except BaseException as exc:  # noqa: BLE001
            outcome["error"] = exc

    worker = threading.Thread(target=send, name="elevenlabs-tts", daemon=True)
    worker.start()
    worker.join(deadline)
    if worker.is_alive():
        raise TimeoutError("ElevenLabs TTS 请求超时")
    error = outcome.get("error")
    if isinstance(error, BaseException):
        raise error
    response = outcome.get("response")
    if not isinstance(response, requests.Response):
        raise RuntimeError("ElevenLabs TTS 请求没有返回响应")
    return response


def _elevenlabs_tts_input(text: str, load_env: Callable[[], None]) -> tuple[str, str, dict[str, Any], str, str]:
    load_env()
    api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=409, detail="请先在设置页配置 ElevenLabs API Key")

    base_url = (os.environ.get("ELEVENLABS_API_BASE_URL", "").strip() or ELEVENLABS_API_BASE_URL).rstrip("/")
    voice = os.environ.get("ELEVENLABS_TTS_VOICE", "").strip() or ELEVENLABS_TTS_VOICE
    model = os.environ.get("ELEVENLABS_TTS_MODEL", "").strip() or ELEVENLABS_TTS_MODEL

    url = f"{base_url}/text-to-speech/{voice}?output_format=mp3_44100_128"
    payload = {
        "text": text,
        "model_id": model,
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
        },
    }
    return api_key, url, payload, model, voice


def generate_elevenlabs_tts(text: str, load_env: Callable[[], None]) -> tuple[bytes, str, str, str]:
    """Generate one MP3 pronunciation with ElevenLabs Text-to-Speech."""
    api_key, url, payload, model, voice = _elevenlabs_tts_input(text, load_env)
    try:
        response = _post_elevenlabs_tts(api_key, url, payload, ELEVENLABS_TTS_DEADLINE_SECONDS)
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail="ElevenLabs TTS 响应超时，请检查网络或代理后重试") from exc
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail="无法连接 ElevenLabs TTS，请检查网络后重试") from exc
    return _elevenlabs_tts_audio(response), model, voice, "mp3"


def _elevenlabs_tts_audio(response: requests.Response | httpx.Response) -> bytes:
    if not 200 <= response.status_code < 400:
        try:
            error_data = response.json()
            error_detail = error_data.get("detail")
            if isinstance(error_detail, dict):
                error_message = str(error_detail.get("message") or "")
            elif isinstance(error_detail, str):
                error_message = error_detail
            else:
                error_message = str(error_data.get("message") or "")
        except (ValueError, AttributeError):
            error_message = ""
        detail = f"ElevenLabs TTS 请求失败（HTTP {response.status_code}）"
        if error_message:
            detail = f"{detail}：{error_message[:300]}"
        raise HTTPException(status_code=502, detail=detail)

    audio_bytes = response.content
    if not audio_bytes:
        raise HTTPException(status_code=502, detail="ElevenLabs TTS 返回了空音频数据")
    return audio_bytes


async def generate_elevenlabs_tts_async(text: str, load_env: Callable[[], None]) -> tuple[bytes, str, str, str]:
    api_key, url, payload, model, voice = _elevenlabs_tts_input(text, load_env)
    response = await _post_tts_async("ElevenLabs", url, {
        "xi-api-key": api_key, "Content-Type": "application/json",
    }, payload, ELEVENLABS_TTS_DEADLINE_SECONDS)
    return _elevenlabs_tts_audio(response), model, voice, "mp3"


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
