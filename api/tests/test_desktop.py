from __future__ import annotations

import hashlib
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import deps
from api.desktop_security import DesktopAccessMiddleware
from api.tests.helpers import fresh_app
from desktop.data import DATABASE, FORMAT, create_backup, import_legacy, restore_backup, recover_pending


@pytest.fixture
def legacy(tmp_path, monkeypatch):
    source = tmp_path / "legacy"
    source.mkdir()
    client = fresh_app(source, monkeypatch)
    work = source / "work"
    work.mkdir()
    target = work / DATABASE
    with sqlite3.connect(deps.DB_PATH) as original, sqlite3.connect(target) as copied:
        original.backup(copied)
    monkeypatch.setattr(deps, "DB_PATH", target)
    return source, client


def _add_item(client, text, headers=None):
    response = client.post("/api/items", json={"text": text, "item_type": "word", "meaning_zh": "测试释义"}, headers=headers or {})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_import_unifies_own_identities_and_preserves_source_and_materials(legacy, tmp_path):
    source, client = legacy
    anonymous = _add_item(client, "canvas")
    token = client.post("/api/auth/register", json={"email": "desktop@example.test", "password": "password123"}).json()["access_token"]
    account = _add_item(client, "Canvas", {"Authorization": "Bearer " + token})
    _add_item(client, "project", {"Authorization": "Bearer " + token})
    with deps.connect() as conn:
        user = conn.execute("SELECT id FROM users").fetchone()[0]
        conn.execute("UPDATE item_skill_states SET score=80,review_count=3 WHERE item_id=? AND skill='reading'", (account,))
        conn.execute("UPDATE item_skill_states SET score=50,review_count=2 WHERE item_id=? AND skill='reading'", (anonymous,))
        conn.execute("INSERT INTO video_library_files(id,owner_scope,title,file_name,mime_type,size,created_at,updated_at) VALUES('video',?,'Video','sample.mp4','video/mp4',5,'2026-01-01','2026-01-01')", (user,))
        conn.execute("INSERT INTO exam_papers(id,user_id,title,original_name,original_path,status) VALUES('paper',?,'Paper','paper.pdf',?,'ready')", (user, str(source / "work/exams" / user / "paper/original.pdf")))
    material = source / "work/video-library" / user / "video.mp4"
    material.parent.mkdir(parents=True)
    material.write_bytes(b"video")
    pdf = source / "work/exams" / user / "paper/original.pdf"
    pdf.parent.mkdir(parents=True)
    pdf.write_bytes(b"pdf")
    original_digest = hashlib.sha256((source / "work" / DATABASE).read_bytes()).hexdigest()
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    assert hashlib.sha256((source / "work" / DATABASE).read_bytes()).hexdigest() == original_digest
    assert material.read_bytes() == b"video"
    with sqlite3.connect(root / "work" / DATABASE) as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 2
        assert conn.execute("SELECT COUNT(*) FROM learning_items WHERE user_id IS NOT NULL").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
        assert conn.execute("SELECT score,review_count FROM item_skill_states WHERE skill='reading' AND item_id=(SELECT id FROM learning_items WHERE normalized_text='canvas')").fetchone() == (80, 5)
        assert conn.execute("SELECT owner_scope FROM video_library_files").fetchone()[0] == "anonymous"
        assert Path(conn.execute("SELECT original_path FROM exam_papers").fetchone()[0]).read_bytes() == b"pdf"
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    assert (root / "work/video-library/anonymous/video.mp4").read_bytes() == b"video"
    assert (root / "work/exams/local/paper/original.pdf").read_bytes() == b"pdf"


def test_backup_includes_runtime_additions_restores_and_keeps_recovery(legacy, tmp_path):
    source, client = legacy
    _add_item(client, "canvas")
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    (root / ".env").write_text("SENSENOVA_API_KEY=private-test-key\n")
    added = root / "work/pronunciation-audio/1234567890abcdef.wav"
    added.parent.mkdir()
    added.write_bytes(b"dynamic audio")
    backup = create_backup(root / "work", tmp_path / "snapshot.vocab-backup")
    with zipfile.ZipFile(backup) as archive:
        assert ".env" not in archive.namelist()
        assert archive.read("pronunciation-audio/1234567890abcdef.wav") == b"dynamic audio"
    with sqlite3.connect(root / "work" / DATABASE) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("DELETE FROM learning_items")
    added.write_bytes(b"changed")
    result = restore_backup(backup, root)
    assert Path(result["recoveryPath"]).is_file()
    assert added.read_bytes() == b"dynamic audio"
    assert "private-test-key" in (root / ".env").read_text()
    with sqlite3.connect(root / "work" / DATABASE) as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 1
    with zipfile.ZipFile(result["recoveryPath"]) as archive:
        assert archive.read("pronunciation-audio/1234567890abcdef.wav") == b"changed"


def test_corrupt_restore_keeps_current_data(legacy, tmp_path):
    source, _client = legacy
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    backup = create_backup(root / "work", tmp_path / "good.vocab-backup")
    corrupt = tmp_path / "corrupt.vocab-backup"
    with zipfile.ZipFile(backup) as original, zipfile.ZipFile(corrupt, "w") as target:
        for name in original.namelist():
            data = original.read(name)
            target.writestr(original.getinfo(name), b"invalid database" if name == DATABASE else data)
    before = (root / "work" / DATABASE).read_bytes()
    with pytest.raises(ValueError):
        restore_backup(corrupt, root)
    assert (root / "work" / DATABASE).read_bytes() == before


def test_backup_supports_confirmed_replacement_and_removable_drives(legacy, tmp_path, monkeypatch):
    import errno
    import desktop.data as transfer

    source, _client = legacy
    backup = tmp_path / "removable.vocab-backup"

    def unsupported(*_args):
        raise OSError(errno.EOPNOTSUPP, "Hard links unsupported")

    monkeypatch.setattr(transfer.os, "link", unsupported)
    create_backup(source / "work", backup)
    assert zipfile.is_zipfile(backup)
    with pytest.raises(ValueError):
        create_backup(source / "work", backup)
    create_backup(source / "work", backup, overwrite=True)
    assert zipfile.is_zipfile(backup)


def test_restore_rejects_path_traversal_before_replacing_data(legacy, tmp_path):
    source, _client = legacy
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    invalid = tmp_path / "invalid.vocab-backup"
    with zipfile.ZipFile(invalid, "w") as archive:
        entries = [{"path": "audio/../../escaped", "size": 0, "sha256": ""}, {"path": DATABASE, "size": 0, "sha256": ""}]
        archive.writestr("manifest.json", json.dumps({"format": FORMAT, "version": 1, "files": entries}))
        archive.writestr(DATABASE, b"")
        archive.writestr("audio/../../escaped", b"")
    with pytest.raises(ValueError, match="越界"):
        restore_backup(invalid, root)
    assert not (root / "escaped").exists()
    assert (root / "work" / DATABASE).is_file()


def test_interrupted_directory_replacement_recovers_before_startup(legacy, tmp_path):
    source, client = legacy
    _add_item(client, "canvas")
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    (root / "work").rename(root / ".previous-test")
    journal = root / ".data-replacement.json"
    journal.write_text(json.dumps({"previous": ".previous-test", "staged": ".restore-test/work"}))
    recover_pending(root)
    assert not journal.exists()
    with sqlite3.connect(root / "work" / DATABASE) as conn:
        assert conn.execute("SELECT text FROM learning_items").fetchone()[0] == "canvas"


def test_desktop_server_requires_capability_and_rejects_external_origins(monkeypatch):
    monkeypatch.setenv("VOCAB_DESKTOP_TOKEN", "test-launch-capability")
    app = FastAPI()
    app.add_middleware(DesktopAccessMiddleware)

    @app.get("/health")
    def health():
        return {"ok": True}

    client = TestClient(app)
    assert client.get("/health").status_code == 403
    headers = {"X-Vocab-Desktop-Token": "test-launch-capability"}
    assert client.get("/health", headers=headers).status_code == 200
    assert client.get("/health", headers={**headers, "Origin": "https://untrusted.example"}).status_code == 403
    assert client.get("/health", headers={**headers, "Origin": "vocab://app"}).status_code == 200


def test_imported_account_sets_survive_repeated_startup(legacy, tmp_path):
    from desktop.data import _upgrade
    from api.services.learning_sets import personal_set_id, video_set_id

    source, client = legacy
    token = client.post("/api/auth/register", json={"email": "restart@example.test", "password": "password123"}).json()["access_token"]
    item = _add_item(client, "project", {"Authorization": "Bearer " + token})
    with deps.connect() as conn:
        user = conn.execute("SELECT id FROM users").fetchone()[0]
        account_set = personal_set_id(user)
        conn.execute("UPDATE learning_sets SET updated_at='2099-01-01' WHERE id=?", (account_set,))
        video_set = video_set_id("restart-video", user)
        conn.execute("INSERT INTO learning_sets(id,owner_scope,name,source_kind,source_id) VALUES(?,?,'Video','video','restart-video')", (video_set, "user:" + user))
        conn.execute("INSERT INTO video_contexts(id,owner_scope,video_id,learning_set_id,item_id,sentence,start_seconds) VALUES('restart-context',?,'restart-video',?,?, 'A project.',0)", ("user:" + user, video_set, item))
        conn.execute("INSERT INTO user_learning_settings(user_scope,selected_learning_set_ids) VALUES(?,?) ON CONFLICT(user_scope) DO UPDATE SET selected_learning_set_ids=excluded.selected_learning_set_ids", ("user:" + user, json.dumps([account_set, video_set])))
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    for _ in range(2):
        _upgrade(root / "work")
    with sqlite3.connect(root / "work" / DATABASE) as conn:
        assert conn.execute("SELECT id FROM learning_sets WHERE source_kind='personal'").fetchall() == [(personal_set_id(None),)]
        assert conn.execute("SELECT id FROM learning_sets WHERE source_kind='video'").fetchall() == [(video_set_id("restart-video", None),)]
        assert conn.execute("SELECT learning_set_id,owner_scope FROM video_contexts").fetchall() == [(video_set_id("restart-video", None), "anonymous")]
        assert conn.execute("SELECT COUNT(*) FROM learning_sets WHERE source_kind='wordbook' AND owner_scope!='global'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM learning_sets JOIN decks ON learning_sets.source_id=decks.id WHERE learning_sets.source_kind='deck' AND decks.is_system=1 AND learning_sets.owner_scope!='global'").fetchone()[0] == 0
        assert json.loads(conn.execute("SELECT selected_learning_set_ids FROM user_learning_settings WHERE user_scope='anonymous'").fetchone()[0]) == [personal_set_id(None), video_set_id("restart-video", None)]
        assert conn.execute("SELECT COUNT(*) FROM learning_set_memberships WHERE learning_set_id=?", (personal_set_id(None),)).fetchone()[0] == 1
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()


def test_startup_repairs_previous_import_and_backs_up_database(legacy, tmp_path):
    from desktop.data import _upgrade, repair_local_learning_sets

    source, client = legacy
    _add_item(client, "canvas")
    root = tmp_path / "desktop"
    import_legacy(source / "work" / DATABASE, root)
    database = root / "work" / DATABASE
    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE learning_sets SET id='personal:user:old-account' WHERE id='personal:anonymous'")
        conn.execute("UPDATE learning_set_entries SET learning_set_id='personal:user:old-account' WHERE learning_set_id='personal:anonymous'")
        conn.execute("UPDATE learning_set_memberships SET learning_set_id='personal:user:old-account' WHERE learning_set_id='personal:anonymous'")
        conn.execute("UPDATE user_learning_settings SET selected_learning_set_ids=?", (json.dumps(["personal:user:old-account"]),))
        conn.execute("UPDATE learning_sets SET owner_scope='anonymous' WHERE source_kind IN ('wordbook','deck')")
    repair_local_learning_sets(root)
    backups = list((root / "backups").glob("before-learning-set-repair-*.sqlite"))
    assert len(backups) == 1
    repair_local_learning_sets(root)
    assert list((root / "backups").glob("before-learning-set-repair-*.sqlite")) == backups
    for _ in range(2):
        _upgrade(root / "work")
    with sqlite3.connect(database) as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM learning_set_memberships WHERE learning_set_id='personal:anonymous'").fetchone()[0] == 1
        assert all(json.loads(row[0]) == ["personal:anonymous"] for row in conn.execute("SELECT selected_learning_set_ids FROM user_learning_settings"))
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    with sqlite3.connect(backups[0]) as conn:
        assert conn.execute("SELECT id FROM learning_sets WHERE source_kind='personal'").fetchone()[0] == "personal:user:old-account"
