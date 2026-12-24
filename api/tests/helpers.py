from __future__ import annotations

import atexit
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
from functools import lru_cache
from pathlib import Path
from typing import Any, Sequence

from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[2]

DEFAULT_WORD_LISTS: tuple[tuple[str, str, str], ...] = (
    ("CET_WORD_LIST_PATH", "word-list.txt", "apple\nbanana\naccording to\nache achieve\n"),
    ("CET4_WORD_LIST_PATH", "cet4.txt", "access\nproject\n"),
    ("CET6_WORD_LIST_PATH", "cet6.txt", "consistent\nbattery\n"),
    ("KAOYAN_WORD_LIST_PATH", "kaoyan.txt", "apple\naccess\nconsistent\n"),
    ("IELTS_WORD_LIST_PATH", "ielts.txt", "banana\nproject\n"),
)

_TEMPLATE_LOCK = threading.Lock()
_TEMPLATE_DIR: Path | None = None
_TEMPLATE_DBS: dict[tuple[tuple[str, str], ...], Path] = {}
_MANAGED_WORDLIST_PATHS: dict[str, tuple[str, str]] = {}


def _cleanup_template_dir() -> None:
    global _TEMPLATE_DIR
    if _TEMPLATE_DIR is not None:
        shutil.rmtree(_TEMPLATE_DIR, ignore_errors=True)
        _TEMPLATE_DIR = None
        _TEMPLATE_DBS.clear()


atexit.register(_cleanup_template_dir)


def reset_managed_wordlist_tracking() -> None:
    """Clear per-test tracking of wordlist env vars created by fresh_app()."""
    _MANAGED_WORDLIST_PATHS.clear()


def isolate_deps_paths(
    root: Path,
    monkeypatch,
    *,
    db_name: str = "test.sqlite",
    db_path: Path | None = None,
) -> dict[str, Path]:
    """Patch all api.deps runtime paths into an isolated temporary directory.

    Subdirectories are intentionally left uncreated so tests asserting lazy
    directory creation (e.g. ``assert not deps.PRONUNCIATION_AUDIO_DIR.exists()``)
    retain exact runtime behavior.
    """
    from api import deps

    base = Path(root)
    target_db = Path(db_path) if db_path is not None else base / db_name
    paths: dict[str, Path] = {
        "DB_PATH": target_db,
        "AUDIO_DIR": base / "audio",
        "VIDEO_LIBRARY_DIR": base / "video-library",
        "PRONUNCIATION_AUDIO_DIR": base / "pronunciation-audio",
        "KAIKKI_AUDIO_STATE_PATH": base / "kaikki_wiktionary_audio_state.json",
        "EXAM_DIR": base / "exams",
        "EXAM_AUDIO_DIR": base / "exam-audio",
        "env_path": base / "settings.env",
    }
    monkeypatch.setattr(deps, "DB_PATH", paths["DB_PATH"])
    monkeypatch.setattr(deps, "AUDIO_DIR", paths["AUDIO_DIR"])
    monkeypatch.setattr(deps, "VIDEO_LIBRARY_DIR", paths["VIDEO_LIBRARY_DIR"])
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", paths["PRONUNCIATION_AUDIO_DIR"])
    monkeypatch.setattr(deps, "KAIKKI_AUDIO_STATE_PATH", paths["KAIKKI_AUDIO_STATE_PATH"])
    monkeypatch.setattr(deps, "EXAM_DIR", paths["EXAM_DIR"])
    monkeypatch.setattr(deps, "EXAM_AUDIO_DIR", paths["EXAM_AUDIO_DIR"])
    monkeypatch.setattr(deps, "env_path", lambda path=paths["env_path"]: path)
    return paths


def _get_template_db(specs: Sequence[tuple[str, str, str]]) -> Path:
    """Build (once per process) and return a pre-initialized template SQLite DB."""
    global _TEMPLATE_DIR
    cache_key = tuple((env_key, content) for env_key, _filename, content in specs)
    cached = _TEMPLATE_DBS.get(cache_key)
    if cached is not None and cached.is_file():
        return cached

    with _TEMPLATE_LOCK:
        cached = _TEMPLATE_DBS.get(cache_key)
        if cached is not None and cached.is_file():
            return cached

        if _TEMPLATE_DIR is None:
            _TEMPLATE_DIR = Path(tempfile.mkdtemp(prefix="vocab-test-template-"))

        template_root = _TEMPLATE_DIR / f"tpl-{len(_TEMPLATE_DBS)}"
        template_root.mkdir(parents=True, exist_ok=True)
        template_db = template_root / "template.sqlite"

        from api import deps
        import api.main as main

        previous_db_path = deps.DB_PATH
        previous_env = {env_key: os.environ.get(env_key) for env_key, _filename, _content in specs}
        try:
            for env_key, filename, content in specs:
                word_file = template_root / filename
                word_file.write_text(content, encoding="utf-8")
                os.environ[env_key] = str(word_file)
            deps.DB_PATH = template_db
            main.init_db()
            # Flush WAL frames into the main DB file so a single shutil.copy2
            # gives each test a clean, self-contained SQLite database.
            with sqlite3.connect(template_db) as conn:
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            deps.DB_PATH = previous_db_path
            for env_key, old_value in previous_env.items():
                if old_value is None:
                    os.environ.pop(env_key, None)
                else:
                    os.environ[env_key] = old_value

        _TEMPLATE_DBS[cache_key] = template_db
        return template_db


def _is_managed_untouched(env_key: str, current_value: str) -> bool:
    managed = _MANAGED_WORDLIST_PATHS.get(env_key)
    if managed is None or managed[0] != current_value:
        return False
    managed_path = Path(current_value)
    if not managed_path.is_file():
        return False
    return managed_path.read_text(encoding="utf-8") == managed[1]


def fresh_app(
    tmp_path,
    monkeypatch,
    *,
    word_lists: Sequence[tuple[str, str, str]] | None = None,
    db_name: str = "test.sqlite",
    db_path: Path | None = None,
) -> TestClient:
    root = Path(tmp_path)
    root.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "false")
    monkeypatch.setenv("MIXED_PRACTICE_SKILLS", "reading,listening,spelling,speaking,usage")
    monkeypatch.setenv("PRACTICE_ITEM_SCOPE", "all")
    monkeypatch.setenv("PROGRESSIVE_PRACTICE_ENABLED", "false")
    monkeypatch.delenv("PROGRESSIVE_UNLOCK_RULES", raising=False)
    # Tests must not inherit the local profile's TTS provider or API keys, or a
    # real configured provider answers lookups that the test expects to be
    # served by the human-recording sources.
    monkeypatch.setenv("TTS_PROVIDER", "none")
    monkeypatch.setenv("ELEVENLABS_TTS_ENABLED", "false")
    monkeypatch.setenv("GEMINI_TTS_ENABLED", "false")
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    specs = tuple(word_lists) if word_lists is not None else DEFAULT_WORD_LISTS
    caller_custom_wordlists = False
    for env_key, filename, content in specs:
        existing = os.environ.get(env_key)
        if existing is not None and not _is_managed_untouched(env_key, existing):
            caller_custom_wordlists = True
            continue
        target_file = root / filename
        target_file.write_text(content, encoding="utf-8")
        monkeypatch.setenv(env_key, str(target_file))
        _MANAGED_WORDLIST_PATHS[env_key] = (str(target_file), content)

    import api.main as main

    paths = isolate_deps_paths(root, monkeypatch, db_name=db_name, db_path=db_path)
    target_db = paths["DB_PATH"]
    target_db.parent.mkdir(parents=True, exist_ok=True)

    if caller_custom_wordlists:
        main.init_db()
    else:
        template_db = _get_template_db(specs)
        for suffix in ("-wal", "-shm"):
            Path(f"{target_db}{suffix}").unlink(missing_ok=True)
        shutil.copy2(template_db, target_db)

    return TestClient(main.app)


@lru_cache(maxsize=4)
def _can_import_hosted_stack_isolated(executable: str) -> bool:
    result = subprocess.run(
        [executable, "-s", "-c", "import fastapi, uvicorn"],
        capture_output=True,
        check=False,
    )
    return result.returncode == 0


def hosted_worker_python() -> str:
    """Return an interpreter that satisfies hosted worker PYTHONNOUSERSITE=1 isolation.

    Uses sys.executable whenever it has the hosted stack in its own site-packages
    (always true in .venv and CI). Falls back to the repo's .venv only when a
    developer invokes pytest with a global/conda interpreter whose FastAPI
    dependencies were installed into user site-packages (~/.local).
    """
    if _can_import_hosted_stack_isolated(sys.executable):
        return sys.executable
    venv_python = REPO_ROOT / ".venv" / "bin" / "python"
    if venv_python.is_file() and _can_import_hosted_stack_isolated(str(venv_python)):
        return str(venv_python)
    return sys.executable


def hosted_worker_options(tmp_path: Path) -> dict[str, Any]:
    """Build isolated, fast Workspaces(...) kwargs for hosted worker tests."""
    wordlist_dir = Path(tmp_path) / "_hosted_wordlists"
    wordlist_dir.mkdir(parents=True, exist_ok=True)
    word_list_env: dict[str, str] = {}
    for env_key, filename, content in DEFAULT_WORD_LISTS:
        path = wordlist_dir / filename
        if not path.exists():
            path.write_text(content, encoding="utf-8")
        word_list_env[env_key] = str(path)
    return {
        "python_executable": hosted_worker_python(),
        "word_list_env": word_list_env,
    }
