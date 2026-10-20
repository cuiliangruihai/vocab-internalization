from __future__ import annotations

import ipaddress
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request

from api import config, deps

router = APIRouter()


@router.get("/api/dev/diagnostics")
def get_dev_diagnostics(request: Request) -> dict[str, object]:
    client_host = request.client.host if request.client else ""
    try:
        is_loopback = ipaddress.ip_address(client_host).is_loopback
    except ValueError:
        is_loopback = False
    origin = request.headers.get("origin", "")
    if origin:
        origin_host = urlsplit(origin).hostname or ""
        try:
            is_local_origin = ipaddress.ip_address(origin_host).is_loopback
        except ValueError:
            is_local_origin = origin_host in {"localhost"}
        is_loopback = is_loopback and is_local_origin
    if not is_loopback:
        raise HTTPException(status_code=403, detail="本地诊断仅允许 loopback 请求")

    tts_provider = deps.setting_value("TTS_PROVIDER", "gemini").lower()
    gemini_provider = tts_provider == "gemini"
    elevenlabs_provider = tts_provider == "elevenlabs"
    return {
        "data_root": str(config.DATA_ROOT.resolve()),
        "database_path": str(deps.DB_PATH.resolve()),
        "pronunciation_audio_path": str(deps.PRONUNCIATION_AUDIO_DIR.resolve()),
        "gemini_tts_enabled": (
            gemini_provider
            and deps.setting_value("GEMINI_TTS_ENABLED", "true").lower() == "true"
        ),
        "gemini_api_key_configured": deps.key_status("GEMINI_API_KEY")["configured"],
        "elevenlabs_tts_enabled": (
            elevenlabs_provider
            and deps.setting_value("ELEVENLABS_TTS_ENABLED", "true").lower() == "true"
        ),
        "elevenlabs_api_key_configured": deps.key_status("ELEVENLABS_API_KEY")["configured"],
    }
