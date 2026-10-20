"""Legacy archive note for the retired project-local learning database."""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path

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
    marker = learning_data.REPO_WORK / "local-profile.json"
    if marker.exists():
        pytest.skip("本机已配置共用学习资料")
    assert learning_data.learning_data_dir() == learning_data.REPO_WORK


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


def test_archived_legacy_database_still_reads():
    archive = learning_data.REPO_WORK / "legacy-archive" / "vocab_mvp.sqlite.pre-shared-20261020"
    if not archive.is_file():
        pytest.skip("旧库备份不在本机")
    conn = sqlite3.connect(f"file:{archive}?mode=ro", uri=True)
    try:
        assert conn.execute("pragma integrity_check").fetchone()[0] == "ok"
        assert conn.execute("select count(*) from learning_items").fetchone()[0] == 9487
    finally:
        conn.close()
