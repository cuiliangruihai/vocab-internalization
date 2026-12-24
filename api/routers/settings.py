from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from api import config
from api import deps
from api.routers import auth
from api.schemas import AppSettingsUpdate, TTSPreviewRequest
from api.services import daily_plan as daily_plan_service

router = APIRouter()

SENSENOVA_API_URL = config.SENSENOVA_API_URL
SENSENOVA_MODEL = config.SENSENOVA_MODEL
MIMO_API_BASE_URL = config.MIMO_API_BASE_URL
MIMO_TTS_MODEL = config.MIMO_TTS_MODEL
MIMO_TTS_VOICE = config.MIMO_TTS_VOICE
GEMINI_TTS_MODEL = config.GEMINI_TTS_MODEL
GEMINI_TTS_VOICE = config.GEMINI_TTS_VOICE
ELEVENLABS_TTS_MODEL = config.ELEVENLABS_TTS_MODEL
ELEVENLABS_TTS_VOICE = config.ELEVENLABS_TTS_VOICE
ELEVENLABS_API_BASE_URL = config.ELEVENLABS_API_BASE_URL


@router.get("/api/settings")
def get_settings(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    progressive = deps.progressive_practice_settings()
    agent_keys = config.sensenova_api_keys(deps.env_path)
    agent_key_statuses = [
        {"configured": True, "preview": f"...{key[-6:]}" if len(key) >= 6 else ""}
        for key in agent_keys
    ]
    with deps.connect() as conn:
        cross_skill_enabled = daily_plan_service.cross_skill_scoring_enabled(conn, user_id)
    tts_provider = deps.setting_value("TTS_PROVIDER", "gemini").lower()
    if tts_provider == "elevenlabs":
        tts_settings = {
            "provider": "elevenlabs",
            "enabled": deps.setting_value("ELEVENLABS_TTS_ENABLED", "true").lower() == "true",
            "base_url": deps.setting_value("ELEVENLABS_API_BASE_URL", ELEVENLABS_API_BASE_URL),
            "model": deps.setting_value("ELEVENLABS_TTS_MODEL", ELEVENLABS_TTS_MODEL),
            "voice": deps.setting_value("ELEVENLABS_TTS_VOICE", ELEVENLABS_TTS_VOICE),
            "api_key": deps.key_status("ELEVENLABS_API_KEY"),
        }
    elif tts_provider == "gemini":
        tts_settings = {
            "provider": "gemini",
            "enabled": deps.setting_value("GEMINI_TTS_ENABLED", "true").lower() == "true",
            "base_url": "https://generativelanguage.googleapis.com/v1beta",
            "model": deps.setting_value("GEMINI_TTS_MODEL", GEMINI_TTS_MODEL),
            "voice": deps.setting_value("GEMINI_TTS_VOICE", GEMINI_TTS_VOICE),
            "api_key": deps.key_status("GEMINI_API_KEY"),
        }
    else:
        # Keep older settings clients on the MiMo configuration contract.
        tts_settings = {
            "provider": "mimo",
            "enabled": False,
            "base_url": deps.setting_value("MIMO_API_BASE_URL", MIMO_API_BASE_URL),
            "model": deps.setting_value("MIMO_TTS_MODEL", MIMO_TTS_MODEL),
            "voice": deps.setting_value("MIMO_TTS_VOICE", MIMO_TTS_VOICE),
            "api_key": deps.key_status("MIMO_API_KEY"),
        }
    return {
        "agent": {
            "enabled": deps.setting_value("SENSENOVA_AGENT_ENABLED", "false").lower() == "true",
            "api_url": deps.setting_value("SENSENOVA_API_URL", SENSENOVA_API_URL),
            "model": deps.setting_value("SENSENOVA_MODEL", SENSENOVA_MODEL),
            "model_options": list(config.SENSENOVA_MODELS),
            "api_key": agent_key_statuses[0] if agent_key_statuses else {"configured": False, "preview": ""},
            "api_keys": agent_key_statuses,
        },
        "tts": tts_settings,
        "practice": {
            "mixed_skills": deps.mixed_practice_skills(),
            "item_scope": deps.practice_item_scope(),
            "cross_skill_scoring_enabled": cross_skill_enabled,
            **progressive,
        },
    }


@router.put("/api/settings")
def update_settings(
    payload: AppSettingsUpdate,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    tts_provider = payload.tts.provider or "mimo"
    updates = {
        "SENSENOVA_AGENT_ENABLED": "true" if payload.agent.enabled else "false",
        "SENSENOVA_API_URL": (payload.agent.api_url or SENSENOVA_API_URL).strip(),
        "SENSENOVA_MODEL": (payload.agent.model or SENSENOVA_MODEL).strip(),
        "MIXED_PRACTICE_SKILLS": ",".join(payload.practice.mixed_skills),
        "PRACTICE_ITEM_SCOPE": payload.practice.item_scope,
        "PROGRESSIVE_PRACTICE_ENABLED": "true" if payload.practice.progressive_enabled else "false",
        "PROGRESSIVE_SPELLING_READING_MIN": str(payload.practice.spelling_reading_min),
        "PROGRESSIVE_LISTENING_SPEAKING_MIN": str(payload.practice.listening_speaking_min),
        "PROGRESSIVE_SPEAKING_READING_MIN": str(payload.practice.speaking_reading_min),
        "PROGRESSIVE_UNLOCK_RULES": json.dumps([rule.model_dump() for rule in payload.practice.unlock_rules], ensure_ascii=False),
    }
    agent_fields = payload.agent.model_fields_set
    if "api_keys" in agent_fields and payload.agent.api_keys is not None:
        keys = list(dict.fromkeys(key.strip() for key in payload.agent.api_keys if key and key.strip()))
        updates["SENSENOVA_API_KEYS"] = ",".join(keys)
        updates["SENSENOVA_API_KEY"] = ""
    elif payload.agent.api_key is not None and payload.agent.api_key.strip():
        updates["SENSENOVA_API_KEY"] = payload.agent.api_key.strip()
    if payload.tts.api_key is not None and payload.tts.api_key.strip():
        if tts_provider == "elevenlabs":
            updates["ELEVENLABS_API_KEY"] = payload.tts.api_key.strip()
        elif tts_provider == "gemini":
            updates["GEMINI_API_KEY"] = payload.tts.api_key.strip()
        else:
            updates["MIMO_API_KEY"] = payload.tts.api_key.strip()
    if tts_provider == "elevenlabs":
        updates.update({
            "TTS_PROVIDER": "elevenlabs",
            "ELEVENLABS_TTS_ENABLED": "true" if payload.tts.enabled else "false",
            "ELEVENLABS_API_BASE_URL": (payload.tts.base_url or ELEVENLABS_API_BASE_URL).strip().rstrip("/"),
            "ELEVENLABS_TTS_MODEL": (payload.tts.model or ELEVENLABS_TTS_MODEL).strip(),
            "ELEVENLABS_TTS_VOICE": (payload.tts.voice or ELEVENLABS_TTS_VOICE).strip(),
        })
    elif tts_provider == "gemini":
        updates.update({
            "TTS_PROVIDER": "gemini",
            "GEMINI_TTS_ENABLED": "true" if payload.tts.enabled else "false",
            "GEMINI_TTS_MODEL": (payload.tts.model or GEMINI_TTS_MODEL).strip(),
            "GEMINI_TTS_VOICE": (payload.tts.voice or GEMINI_TTS_VOICE).strip(),
        })
    else:
        updates.update({
            "TTS_PROVIDER": "mimo",
            "MIMO_TTS_ENABLED": "false",
            "MIMO_API_BASE_URL": (payload.tts.base_url or MIMO_API_BASE_URL).strip().rstrip("/"),
            "MIMO_TTS_MODEL": (payload.tts.model or MIMO_TTS_MODEL).strip(),
            "MIMO_TTS_VOICE": (payload.tts.voice or MIMO_TTS_VOICE).strip(),
        })
    deps.write_env_values(updates)
    if "cross_skill_scoring_enabled" in payload.practice.model_fields_set:
        with deps.connect() as conn:
            daily_plan_service.set_cross_skill_scoring_enabled(
                conn,
                user_id,
                payload.practice.cross_skill_scoring_enabled,
            )
    return get_settings(user_id)


@router.post("/api/settings/tts/preview")
async def preview_gemini_tts(payload: TTSPreviewRequest) -> Response:
    tts_provider = deps.setting_value("TTS_PROVIDER", "gemini").lower()
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="试听文本不能为空")

    if tts_provider == "elevenlabs":
        if deps.setting_value("ELEVENLABS_TTS_ENABLED", "true").lower() != "true":
            raise HTTPException(status_code=409, detail="ElevenLabs TTS 当前已关闭，请在设置页启用")
        audio_bytes, model, voice, fmt = await deps.generate_elevenlabs_tts_async(text)
        media_type = "audio/mpeg" if fmt == "mp3" else "audio/wav"
        return Response(
            content=audio_bytes,
            media_type=media_type,
            headers={"X-TTS-Model": model, "X-TTS-Voice": voice, "Cache-Control": "no-store"},
        )
    elif tts_provider == "gemini":
        if deps.setting_value("GEMINI_TTS_ENABLED", "true").lower() != "true":
            raise HTTPException(status_code=409, detail="Gemini TTS 当前已关闭，请在设置页启用")
        audio_bytes, model, voice = await deps.generate_gemini_tts_async(text)
        return Response(
            content=audio_bytes,
            media_type="audio/wav",
            headers={"X-TTS-Model": model, "X-TTS-Voice": voice, "Cache-Control": "no-store"},
        )
    else:
        raise HTTPException(status_code=409, detail="当前 TTS 供应商不支持在线试听，请切换为 ElevenLabs 或 Gemini")
