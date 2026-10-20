from __future__ import annotations

import json
import os
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from pathlib import Path
from typing import Any, Callable, Iterator

SKILLS = ("reading", "listening", "spelling", "speaking", "usage")
RECOGNIZE_SKILLS = ("reading", "listening")
VIDEO_INITIAL_SKILLS = ("listening", "speaking")
CET_WORD_BOOK_ID = "cet4-6"
CET4_WORD_BOOK_ID = "cet4"
CET6_WORD_BOOK_ID = "cet6"
KAOYAN_WORD_BOOK_ID = "kaoyan-english"
IELTS_WORD_BOOK_ID = "ielts-english"

_REQUEST_ENV_FILE_CACHE: ContextVar[dict[Path, dict[str, str]] | None] = ContextVar(
    "request_env_file_cache", default=None
)
_REQUEST_SETTING_CACHE: ContextVar[dict[tuple[Any, ...], Any] | None] = ContextVar(
    "request_setting_cache", default=None
)
_CACHE_MISS = object()

RESOURCE_ROOT = Path(os.environ.get("VOCAB_RESOURCE_DIR", str(Path.cwd())))
DATA_ROOT = Path(os.environ.get("VOCAB_DATA_DIR", str(Path.cwd() / "work")))
DEFAULT_DB_PATH = DATA_ROOT / "vocab_mvp.sqlite"
DEFAULT_AUDIO_DIR = DATA_ROOT / "audio"
DEFAULT_CET_WORD_LIST_PATH = Path(
    os.environ.get("CET_WORD_LIST_PATH", str(RESOURCE_ROOT / "data" / "cet4-6-word-list.txt"))
)
DEFAULT_CET4_WORD_LIST_PATH = Path(
    os.environ.get("CET4_WORD_LIST_PATH", str(RESOURCE_ROOT / "data" / "cet4-word-list.txt"))
)
DEFAULT_CET6_WORD_LIST_PATH = Path(
    os.environ.get("CET6_WORD_LIST_PATH", str(RESOURCE_ROOT / "data" / "cet6-word-list.txt"))
)
DEFAULT_KAOYAN_WORD_LIST_PATH = Path(
    os.environ.get("KAOYAN_WORD_LIST_PATH", str(RESOURCE_ROOT / "data" / "kaoyan-english-word-list.txt"))
)
DEFAULT_IELTS_WORD_LIST_PATH = Path(
    os.environ.get("IELTS_WORD_LIST_PATH", str(RESOURCE_ROOT / "data" / "ielts-english-word-list.txt"))
)

SENSENOVA_API_URL = "https://token.sensenova.cn/v1/chat/completions"
SENSENOVA_MODEL = "sensenova-6.8-flash-lite"
SENSENOVA_MODELS = (
    "sensenova-6.7-flash-lite",
    "sensenova-6.8-flash-lite",
    "deepseek-v4-pro",
    "deepseek-v4-flash",
)
MIMO_API_BASE_URL = "https://api.xiaomimimo.com/v1"
MIMO_TTS_MODEL = "mimo-v2.5-tts"
MIMO_TTS_VOICE = "Chloe"
GEMINI_TTS_API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
GEMINI_TTS_MODEL = "gemini-3.8-flash-tts"
GEMINI_TTS_VOICE = "Kore"
ELEVENLABS_API_BASE_URL = "https://api.elevenlabs.io/v1"
ELEVENLABS_TTS_MODEL = "eleven_multilingual_v2"
ELEVENLABS_TTS_VOICE = "JBFqnCBsd6RMkjVDRZzb"
MIMO_ASR_MODEL = "mimo-v2.5-asr"
MIMO_ASR_LANGUAGE = "auto"
FREE_DICTIONARY_API_URL = "https://api.dictionaryapi.dev/api/v2/entries/en"
WIKIMEDIA_COMMONS_API_URL = "https://commons.wikimedia.org/w/api.php"

SETTINGS_KEYS = {
    "SENSENOVA_AGENT_ENABLED",
    "SENSENOVA_API_KEY",
    "SENSENOVA_API_URL",
    "SENSENOVA_MODEL",
    "MIMO_TTS_ENABLED",
    "MIMO_API_KEY",
    "MIMO_API_BASE_URL",
    "MIMO_TTS_MODEL",
    "MIMO_TTS_VOICE",
    "TTS_PROVIDER",
    "GEMINI_API_KEY",
    "GEMINI_TTS_ENABLED",
    "GEMINI_TTS_MODEL",
    "GEMINI_TTS_VOICE",
    "ELEVENLABS_API_KEY",
    "ELEVENLABS_TTS_ENABLED",
    "ELEVENLABS_TTS_MODEL",
    "ELEVENLABS_TTS_VOICE",
    "ELEVENLABS_API_BASE_URL",
    "MIMO_ASR_ENABLED",
    "MIMO_ASR_MODEL",
    "MIMO_ASR_LANGUAGE",
    "MIXED_PRACTICE_SKILLS",
    "PRACTICE_ITEM_SCOPE",
    "PROGRESSIVE_PRACTICE_ENABLED",
    "PROGRESSIVE_UNLOCK_RULES",
}


def default_env_path() -> Path:
    return Path(os.environ.get("VOCAB_ENV_PATH", str(Path.cwd() / ".env")))


@contextmanager
def _request_config_cache_scope() -> Iterator[None]:
    env_cache = _REQUEST_ENV_FILE_CACHE.get()
    settings_cache = _REQUEST_SETTING_CACHE.get()
    env_token = _REQUEST_ENV_FILE_CACHE.set({}) if env_cache is None else None
    settings_token = _REQUEST_SETTING_CACHE.set({}) if settings_cache is None else None
    try:
        yield
    finally:
        if settings_token is not None:
            _REQUEST_SETTING_CACHE.reset(settings_token)
        if env_token is not None:
            _REQUEST_ENV_FILE_CACHE.reset(env_token)


def cache_env_file_reads(function: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(function)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        with _request_config_cache_scope():
            return function(*args, **kwargs)

    return wrapped


def cache_request_setting(function: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(function)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        with _request_config_cache_scope():
            cache = _REQUEST_SETTING_CACHE.get()
            assert cache is not None
            key = (function, args, tuple(sorted(kwargs.items())))
            cached = cache.get(key, _CACHE_MISS)
            if cached is not _CACHE_MISS:
                return cached
            result = function(*args, **kwargs)
            cache[key] = result
            return result

    return wrapped


def load_env_file(path_provider: Callable[[], Path] = default_env_path) -> None:
    path = path_provider()
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def read_env_file_values(path_provider: Callable[[], Path] = default_env_path) -> dict[str, str]:
    path = path_provider()
    request_cache = _REQUEST_ENV_FILE_CACHE.get()
    if request_cache is not None and path in request_cache:
        return request_cache[path].copy()
    values: dict[str, str] = {}
    if not path.exists():
        if request_cache is not None:
            request_cache[path] = values
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    if request_cache is not None:
        request_cache[path] = values
    return values.copy()


def write_env_values(updates: dict[str, str], path_provider: Callable[[], Path] = default_env_path) -> None:
    path = path_provider()
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    updated_keys: set[str] = set()
    next_lines: list[str] = []
    for line in lines:
        if "=" in line and not line.strip().startswith("#"):
            key = line.split("=", 1)[0].strip()
            if key in updates:
                next_lines.append(f"{key}={updates[key]}")
                updated_keys.add(key)
                continue
        next_lines.append(line)
    for key, value in updates.items():
        if key not in updated_keys:
            next_lines.append(f"{key}={value}")
    path.write_text("\n".join(next_lines) + "\n", encoding="utf-8")
    path.chmod(0o600)
    request_cache = _REQUEST_ENV_FILE_CACHE.get()
    if request_cache is not None:
        request_cache.pop(path, None)
    setting_cache = _REQUEST_SETTING_CACHE.get()
    if setting_cache is not None:
        setting_cache.clear()
    for key, value in updates.items():
        os.environ[key] = value


def setting_value(key: str, default: str = "", path_provider: Callable[[], Path] = default_env_path) -> str:
    values = read_env_file_values(path_provider)
    return values.get(key) or os.environ.get(key, default)


def key_status(key: str, path_provider: Callable[[], Path] = default_env_path) -> dict[str, Any]:
    value = setting_value(key, path_provider=path_provider)
    return {
        "configured": bool(value),
        "preview": f"...{value[-6:]}" if len(value) >= 6 else "",
    }


def sensenova_api_keys(path_provider: Callable[[], Path] = default_env_path) -> list[str]:
    """Return the configured Sensenova key pool, preserving legacy single-key support."""
    path = path_provider()
    if path.exists():
        values = read_env_file_values(path_provider)
        raw_pool = values.get("SENSENOVA_API_KEYS", "")
        legacy_key = values.get("SENSENOVA_API_KEY", "")
    else:
        raw_pool = os.environ.get("SENSENOVA_API_KEYS", "")
        legacy_key = os.environ.get("SENSENOVA_API_KEY", "")

    keys = [part.strip() for part in raw_pool.replace("\n", ",").split(",") if part.strip()]
    if not keys and legacy_key.strip():
        keys = [legacy_key.strip()]
    return list(dict.fromkeys(keys))


@cache_request_setting
def mixed_practice_skills(path_provider: Callable[[], Path] = default_env_path) -> list[str]:
    raw = setting_value("MIXED_PRACTICE_SKILLS", ",".join(SKILLS), path_provider)
    skills = [skill.strip() for skill in raw.split(",") if skill.strip() in SKILLS]
    return skills or list(SKILLS)


@cache_request_setting
def practice_item_scope(path_provider: Callable[[], Path] = default_env_path) -> str:
    value = setting_value("PRACTICE_ITEM_SCOPE", "all", path_provider).strip()
    return value if value in {"all", "cet4_6_only"} else "all"


@cache_request_setting
def progressive_practice_settings(path_provider: Callable[[], Path] = default_env_path) -> dict[str, Any]:
    spelling_reading_min = int(setting_value("PROGRESSIVE_SPELLING_READING_MIN", "60", path_provider))
    listening_speaking_min = int(setting_value("PROGRESSIVE_LISTENING_SPEAKING_MIN", "40", path_provider))
    speaking_reading_min = int(setting_value("PROGRESSIVE_SPEAKING_READING_MIN", "50", path_provider))
    default_rules = [
        {"id": "reading-to-listening", "from_skill": "reading", "target_skill": "listening", "min_score": speaking_reading_min},
        {"id": "reading-to-spelling", "from_skill": "reading", "target_skill": "spelling", "min_score": spelling_reading_min},
        {"id": "listening-to-speaking", "from_skill": "listening", "target_skill": "speaking", "min_score": listening_speaking_min},
        {"id": "spelling-to-speaking", "from_skill": "spelling", "target_skill": "speaking", "min_score": listening_speaking_min},
        {"id": "speaking-to-usage", "from_skill": "speaking", "target_skill": "usage", "min_score": 60},
    ]
    raw_rules = setting_value("PROGRESSIVE_UNLOCK_RULES", "", path_provider)
    unlock_rules = default_rules
    if raw_rules:
        try:
            parsed = json.loads(raw_rules)
            if isinstance(parsed, list):
                rules: list[dict[str, Any]] = []
                for index, rule in enumerate(parsed):
                    if not isinstance(rule, dict):
                        continue
                    from_skill = rule.get("from_skill")
                    target_skill = rule.get("target_skill")
                    if from_skill not in SKILLS or target_skill not in SKILLS or from_skill == target_skill:
                        continue
                    try:
                        min_score = max(0, min(100, int(rule.get("min_score", 60))))
                    except (TypeError, ValueError):
                        min_score = 60
                    rules.append({
                        "id": str(rule.get("id") or f"{from_skill}-to-{target_skill}-{index}"),
                        "from_skill": from_skill,
                        "target_skill": target_skill,
                        "min_score": min_score,
                    })
                if rules:
                    unlock_rules = rules
        except json.JSONDecodeError:
            pass

    return {
        "progressive_enabled": setting_value("PROGRESSIVE_PRACTICE_ENABLED", "true", path_provider).lower() == "true",
        "spelling_reading_min": spelling_reading_min,
        "listening_speaking_min": listening_speaking_min,
        "speaking_reading_min": speaking_reading_min,
        "unlock_rules": unlock_rules,
    }
