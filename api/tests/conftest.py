from __future__ import annotations

from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from api import deps
from api.tests import helpers

_REPO_WORK = (Path(__file__).resolve().parents[2] / "work").resolve()


@pytest.fixture(autouse=True)
def _isolate_backend_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Guard every backend test against leaking paths into repository work/ or .env."""
    helpers.reset_managed_wordlist_tracking()
    guard_root = tmp_path / "_isolated_runtime"
    guard_root.mkdir(parents=True, exist_ok=True)
    helpers.isolate_deps_paths(guard_root, monkeypatch)
    yield
    helpers.reset_managed_wordlist_tracking()
    active_db = Path(deps.DB_PATH).resolve()
    assert not active_db.is_relative_to(_REPO_WORK), (
        f"Test leaked deps.DB_PATH into repository work/: {active_db}"
    )


@pytest.fixture
def isolated_paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    """Patch all api.deps runtime paths into tmp_path and return the path mapping."""
    return helpers.isolate_deps_paths(tmp_path, monkeypatch)


@pytest.fixture
def app_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """Return a TestClient backed by a fast, fully isolated SQLite database."""
    return helpers.fresh_app(tmp_path, monkeypatch)
