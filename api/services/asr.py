from __future__ import annotations

import base64
import os
from typing import Any, Callable

import httpx
from fastapi import HTTPException

from api.config import MIMO_API_BASE_URL, MIMO_ASR_LANGUAGE, MIMO_ASR_MODEL


def _message_text(message: Any) -> str:
    if isinstance(message, str):
        return message.strip()
    if isinstance(message, list):
        parts: list[str] = []
        for part in message:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict) and isinstance(part.get("text"), str):
                parts.append(part["text"])
        return "".join(parts).strip()
    return ""


def transcribe_mimo_audio(
    audio_bytes: bytes,
    mime_type: str,
    filename: str,
    load_env: Callable[[], None],
) -> tuple[str, str]:
    """Transcribe one uploaded audio file with MiMo ASR.

    MiMo returns plain transcript text for the current API shape. Word-level
    timestamps can be added later without changing the article import flow.
    """
    load_env()
    if os.environ.get("MIMO_ASR_ENABLED", "true").lower() == "false":
        raise HTTPException(status_code=503, detail="MiMo ASR 已关闭")
    api_key = os.environ.get("MIMO_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="MiMo ASR 未配置")
    base_url = os.environ.get("MIMO_API_BASE_URL", MIMO_API_BASE_URL).rstrip("/")
    model = os.environ.get("MIMO_ASR_MODEL", MIMO_ASR_MODEL)
    language = os.environ.get("MIMO_ASR_LANGUAGE", MIMO_ASR_LANGUAGE)
    data_url = f"data:{mime_type};base64,{base64.b64encode(audio_bytes).decode('ascii')}"
    payload = {
        "model": model,
        "messages": [{
            "role": "user",
            "content": [{
                "type": "input_audio",
                "input_audio": {"data": data_url},
            }],
        }],
        "asr_options": {"language": language},
    }
    try:
        response = httpx.post(
            f"{base_url}/chat/completions",
            headers={"api-key": api_key, "Content-Type": "application/json"},
            json=payload,
            timeout=300,
        )
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail=f"MiMo ASR 请求失败：{exc.__class__.__name__}") from exc
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        detail = response.text[:240] if response.text else str(exc)
        raise HTTPException(status_code=502, detail=f"MiMo ASR 转录失败：{detail}") from exc
    try:
        data: dict[str, Any] = response.json()
        message = data["choices"][0]["message"]
        transcript = _message_text(message.get("content") if isinstance(message, dict) else message)
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(status_code=502, detail="MiMo ASR 返回格式异常") from exc
    if not transcript:
        raise HTTPException(status_code=502, detail=f"MiMo ASR 未返回转录文本：{filename}")
    return transcript, model
