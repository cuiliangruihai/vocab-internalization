"""Tests for learning-data path resolution and read-only legacy archive access."""
from __future__ import annotations

import os
import sqlite3

import pytest

from tools import learning_data


def test_explicit_data_dir_wins(tmp_path, monkeypatch):
    monkeypatch.setenv("VOCAB_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("VOCAB_LOCAL_PROFILE", str(tmp_path / "ignored"))
    assert learning_data.learning_data_dir() == tmp_path.resolve()


def test_local_profile_environment_is_used(tmp_path, monkeypatch):
    monkeypatch.delenv("VOCAB_DATA_DIR", raising=False)
    profile = tmp_path / "profile"
    monkeypatch.setenv("VOCAB_LOCAL_PROFILE", str(profile))
    assert learning_data.learning_data_dir() == (profile / "work").resolve()


def test_local_profile_marker_is_used(tmp_path, monkeypatch):
    monkeypatch.delenv("VOCAB_DATA_DIR", raising=False)
    monkeypatch.delenv("VOCAB_LOCAL_PROFILE", raising=False)
    profile = tmp_path / "profile"
    (profile / "work").mkdir(parents=True)
    repo_work = tmp_path / "repo-work"
    repo_work.mkdir()
    monkeypatch.setattr(learning_data, "REPO_WORK", repo_work)
    (repo_work / "local-profile.json").write_text(
        '{"version": 1, "profile": "%s"}' % profile, encoding="utf-8"
    )
    assert learning_data.learning_data_dir() == (profile / "work").resolve()


def test_repository_work_is_the_fallback(tmp_path, monkeypatch):
    monkeypatch.delenv("VOCAB_DATA_DIR", raising=False)
    monkeypatch.delenv("VOCAB_LOCAL_PROFILE", raising=False)
    repo_work = tmp_path / "repo-work"
    repo_work.mkdir()
    monkeypatch.setattr(learning_data, "REPO_WORK", repo_work)
    assert not (repo_work / "local-profile.json").exists()
    assert learning_data.learning_data_dir() == repo_work


def test_learning_database_and_materials_follow_the_profile(tmp_path, monkeypatch):
    monkeypatch.setenv("VOCAB_DATA_DIR", str(tmp_path))
    assert learning_data.learning_database() == (tmp_path / "vocab_mvp.sqlite").resolve()
    assert learning_data.materials_dir("audio") == (tmp_path / "audio").resolve()


def test_cache_stays_in_the_repository(tmp_path, monkeypatch):
    monkeypatch.setenv("VOCAB_DATA_DIR", str(tmp_path))
    assert learning_data.cache_dir("kaikki_tar_index.json") == (
        learning_data.REPO_WORK / "kaikki_tar_index.json"
    )


def test_apply_profile_environment_sets_the_data_dir(tmp_path, monkeypatch):
    monkeypatch.delenv("VOCAB_DATA_DIR", raising=False)
    profile = tmp_path / "profile"
    monkeypatch.setenv("VOCAB_LOCAL_PROFILE", str(profile))
    data_dir = learning_data.apply_profile_environment()
    assert data_dir == (profile / "work").resolve()
    assert os.environ["VOCAB_DATA_DIR"] == str(data_dir)


def test_archived_legacy_database_still_reads(tmp_path, monkeypatch):
    repo_work = tmp_path / "repo-work"
    archive_dir = repo_work / "legacy-archive"
    archive_dir.mkdir(parents=True)
    archive = archive_dir / "vocab_mvp.sqlite.pre-shared-20261020"
    with sqlite3.connect(archive) as seed:
        seed.execute(
            "CREATE TABLE learning_items (id TEXT PRIMARY KEY, text TEXT NOT NULL, meaning_zh TEXT NOT NULL)"
        )
        seed.executemany(
            "INSERT INTO learning_items (id, text, meaning_zh) VALUES (?, ?, ?)",
            [
                ("legacy-1", "apple", "苹果"),
                ("legacy-2", "banana", "香蕉"),
                ("legacy-3", "canvas", "画布"),
            ],
        )
        seed.commit()

    monkeypatch.setattr(learning_data, "REPO_WORK", repo_work)
    resolved_archive = learning_data.cache_dir("legacy-archive") / "vocab_mvp.sqlite.pre-shared-20261020"
    assert resolved_archive.is_file()

    conn = sqlite3.connect(f"file:{resolved_archive}?mode=ro", uri=True)
    try:
        assert conn.execute("pragma integrity_check").fetchone()[0] == "ok"
        assert conn.execute("select count(*) from learning_items").fetchone()[0] == 3
        with pytest.raises(sqlite3.OperationalError):
            conn.execute("DELETE FROM learning_items")
    finally:
        conn.close()
