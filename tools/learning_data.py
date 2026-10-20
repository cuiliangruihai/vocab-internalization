"""Resolve the writable learning-data directory for local maintenance tools.

The desktop client and the local Web service share one learning profile on this
Mac (see docs/product/desktop-app.md D11 and desktop/README.md).  The shared
profile is discovered in the same order the services use:

  1. ``VOCAB_DATA_DIR`` already points at the learning data directory.
  2. ``VOCAB_LOCAL_PROFILE`` points at the profile root, whose ``work``
     sub-directory holds the database and materials.
  3. ``work/local-profile.json`` records the linked profile root.
  4. Otherwise the repository's own ``work`` directory is used.

Read-only caches and downloaded source archives stay in the repository ``work``
directory; only the learning database and user materials follow the profile.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO_WORK = ROOT / "work"


def learning_data_dir() -> Path:
    """Return the directory holding the learning database and user materials."""
    data_dir = os.environ.get("VOCAB_DATA_DIR")
    if data_dir:
        return Path(data_dir).expanduser().resolve()
    profile = os.environ.get("VOCAB_LOCAL_PROFILE")
    if profile:
        return (Path(profile).expanduser().resolve() / "work")
    marker = REPO_WORK / "local-profile.json"
    if marker.is_file():
        config = json.loads(marker.read_text(encoding="utf-8"))
        root = config.get("profile")
        if config.get("version") == 1 and isinstance(root, str) and root:
            return (Path(root).expanduser().resolve() / "work")
    return REPO_WORK


def learning_database() -> Path:
    """Return the learning database path inside the shared data directory."""
    return learning_data_dir() / "vocab_mvp.sqlite"


def materials_dir(name: str) -> Path:
    """Return a user-material directory (audio, exams, ...) in the shared root."""
    return learning_data_dir() / name


def cache_dir(name: str) -> Path:
    """Return a repository-local cache path for downloaded source data."""
    return REPO_WORK / name


def apply_profile_environment() -> Path:
    """Point the service configuration at the shared learning profile.

    Maintenance tools import ``api.deps`` and ``api.config``, which read the
    data directory from the environment.  Call this before importing them so
    the tools operate on the same database and materials as the running
    services instead of the repository's own ``work`` directory.
    """
    data_dir = learning_data_dir()
    if not os.environ.get("VOCAB_DATA_DIR"):
        os.environ["VOCAB_DATA_DIR"] = str(data_dir)
    return data_dir
