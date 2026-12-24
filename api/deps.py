from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from api import config
from api import db

DB_PATH = config.DEFAULT_DB_PATH
AUDIO_DIR = config.DEFAULT_AUDIO_DIR
VIDEO_LIBRARY_DIR = config.DATA_ROOT / "video-library"
PRONUNCIATION_AUDIO_DIR = config.DATA_ROOT / "pronunciation-audio"
KAIKKI_AUDIO_STATE_PATH = config.DATA_ROOT / "kaikki_wiktionary_audio_state.json"
EXAM_DIR = config.DATA_ROOT / "exams"
EXAM_AUDIO_DIR = config.DATA_ROOT / "exam-audio"
CET_WORD_LIST_PATH = config.DEFAULT_CET_WORD_LIST_PATH
CET_WORD_BOOK_ID = config.CET_WORD_BOOK_ID


@contextmanager
def connect() -> Iterator[Any]:
    with db.connect(DB_PATH) as conn:
        yield conn


def env_path() -> Path:
    return config.default_env_path()


def load_env_file() -> None:
    config.load_env_file(env_path)


def read_env_file_values() -> dict[str, str]:
    return config.read_env_file_values(env_path)


def write_env_values(updates: dict[str, str]) -> None:
    config.write_env_values(updates, env_path)


def setting_value(key: str, default: str = "") -> str:
    return config.setting_value(key, default, env_path)


def key_status(key: str) -> dict[str, Any]:
    return config.key_status(key, env_path)


def mixed_practice_skills() -> list[str]:
    return config.mixed_practice_skills(env_path)


def practice_item_scope() -> str:
    return config.practice_item_scope(env_path)


def progressive_practice_settings() -> dict[str, Any]:
    return config.progressive_practice_settings(env_path)


def generate_mimo_tts(text: str) -> tuple[bytes, str, str]:
    from api.services import tts as tts_service

    return tts_service.generate_mimo_tts(text, load_env_file)


def generate_gemini_tts(text: str) -> tuple[bytes, str, str]:
    from api.services import tts as tts_service

    return tts_service.generate_gemini_tts(text, load_env_file)


def generate_elevenlabs_tts(text: str) -> tuple[bytes, str, str, str]:
    from api.services import tts as tts_service

    return tts_service.generate_elevenlabs_tts(text, load_env_file)


async def generate_gemini_tts_async(text: str) -> tuple[bytes, str, str]:
    from api.services import tts as tts_service

    return await tts_service.generate_gemini_tts_async(text, load_env_file)


async def generate_elevenlabs_tts_async(text: str) -> tuple[bytes, str, str, str]:
    from api.services import tts as tts_service

    return await tts_service.generate_elevenlabs_tts_async(text, load_env_file)
