from __future__ import annotations

import hashlib
import errno
import json
import os
import shutil
import sqlite3
import stat
import tempfile
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from uuid import uuid4

DATABASE = "vocab_mvp.sqlite"
MATERIAL_DIRS = ("audio", "pronunciation-audio", "video-library", "exams", "exam-audio", "phonetic-audio")
FORMAT = "vocab-desktop-backup"


def _stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")


def _digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def _snapshot(source: Path, destination: Path) -> None:
    if not source.is_file() or source.is_symlink():
        raise ValueError("找不到可用的学习数据库")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True) as original:
        with sqlite3.connect(destination) as copied:
            original.backup(copied)
    _check_database(destination)


def _check_database(path: Path) -> None:
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "learning_items" not in tables or conn.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise ValueError("学习数据库损坏或格式不受支持")
        if conn.execute("PRAGMA foreign_key_check").fetchall():
            raise ValueError("学习数据库中的关联记录不完整")


def _copy_materials(source: Path, destination: Path) -> None:
    for name in MATERIAL_DIRS:
        directory = source / name
        if not directory.exists():
            continue
        if directory.is_symlink():
            raise ValueError("材料目录不能是符号链接")
        for path in directory.rglob("*"):
            if path.is_symlink():
                raise ValueError("材料目录中包含符号链接")
            if path.is_file():
                target = destination / path.relative_to(source)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, target)


def create_backup(work: Path, destination: Path, *, overwrite: bool = False) -> Path:
    """Called with the managed backend stopped; credentials are never included."""
    work, destination = work.resolve(), destination.resolve()
    if destination.is_relative_to(work):
        raise ValueError("请将备份保存到学习数据目录以外")
    if destination.exists() and not overwrite:
        raise ValueError("备份文件已存在，请选择新文件名")
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_name(destination.name + ".partial-" + uuid4().hex)
    try:
        with tempfile.TemporaryDirectory(prefix="vocab-backup-") as temporary:
            copied = Path(temporary) / DATABASE
            _snapshot(work / DATABASE, copied)
            sources = [(copied, DATABASE)]
            for name in MATERIAL_DIRS:
                directory = work / name
                if directory.is_symlink():
                    raise ValueError("材料目录不能是符号链接")
                for path in directory.rglob("*"):
                    if path.is_symlink():
                        raise ValueError("材料目录中包含符号链接")
                    if path.is_file():
                        sources.append((path, path.relative_to(work).as_posix()))
            entries = []
            with zipfile.ZipFile(partial, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
                for path, relative in sorted(sources, key=lambda pair: pair[1]):
                    entries.append({"path": relative, "size": path.stat().st_size, "sha256": _digest(path)})
                    archive.write(path, relative)
                archive.writestr("manifest.json", json.dumps({
                    "format": FORMAT, "version": 1, "createdAt": _stamp(), "files": entries,
                }, ensure_ascii=False))
            partial.chmod(0o600)
            if overwrite:
                os.replace(partial, destination)
            else:
                try:
                    os.link(partial, destination)
                except OSError as error:
                    if error.errno not in {errno.EPERM, errno.EOPNOTSUPP, errno.ENOTSUP}:
                        raise
                    # Some removable drives do not support hard links.
                    with destination.open("xb") as writer, partial.open("rb") as reader:
                        shutil.copyfileobj(reader, writer, 1024 * 1024)
        return destination
    finally:
        partial.unlink(missing_ok=True)


def _extract_backup(source: Path, destination: Path) -> None:
    with zipfile.ZipFile(source) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or "manifest.json" not in names:
            raise ValueError("备份清单无效")
        if archive.getinfo("manifest.json").file_size > 8 * 1024 * 1024:
            raise ValueError("备份清单过大")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("format") != FORMAT or manifest.get("version") != 1:
            raise ValueError("备份版本不受支持")
        files = manifest.get("files", [])
        if not isinstance(files, list):
            raise ValueError("备份文件清单无效")
        expected = {entry["path"] for entry in files}
        if len(expected) != len(files) or expected | {"manifest.json"} != set(names) or DATABASE not in expected:
            raise ValueError("备份文件和清单不一致")
        for entry in files:
            relative = PurePosixPath(entry["path"])
            allowed = relative.as_posix() == DATABASE or (len(relative.parts) > 1 and relative.parts[0] in MATERIAL_DIRS)
            if not allowed or relative.is_absolute() or ".." in relative.parts or "\\" in entry["path"]:
                raise ValueError("备份包含越界文件路径")
            info = archive.getinfo(entry["path"])
            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode) or (mode and not stat.S_ISREG(mode)) or info.file_size != entry["size"]:
                raise ValueError("备份文件类型或大小无效")
            target = destination.joinpath(*relative.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as reader, target.open("xb") as writer:
                shutil.copyfileobj(reader, writer, 1024 * 1024)
            if _digest(target) != entry["sha256"]:
                raise ValueError("备份校验失败，文件可能已损坏")
    _check_database(destination / DATABASE)


def _install(staged: Path, root: Path) -> dict:
    work = root / "work"
    recovery = None
    if (work / DATABASE).exists():
        recovery = create_backup(work, root / "backups" / f"before-replace-{_stamp()}.vocab-backup")
    previous = root / (".previous-" + uuid4().hex)
    journal = root / ".data-replacement.json"
    journal.write_text(json.dumps({"previous": previous.name, "staged": str(staged.relative_to(root))}))
    journal.chmod(0o600)
    if work.exists():
        work.rename(previous)
    try:
        staged.rename(work)
    except Exception:
        if previous.exists():
            previous.rename(work)
        journal.unlink(missing_ok=True)
        raise
    journal.unlink(missing_ok=True)
    shutil.rmtree(previous, ignore_errors=True)
    return {"recoveryPath": str(recovery) if recovery else None}


def recover_pending(root: Path) -> None:
    """Rollback an interrupted directory replacement before initializing a DB."""
    journal = root / ".data-replacement.json"
    if not journal.exists():
        return
    state = json.loads(journal.read_text())
    previous = root / state["previous"]
    staged = root / state["staged"]
    for path in (previous, staged):
        if not path.resolve().is_relative_to(root.resolve()) or path.is_symlink():
            raise ValueError("本地恢复记录中的路径无效")
    if not previous.name.startswith(".previous-") or not staged.parent.name.startswith((".import-", ".restore-")):
        raise ValueError("本地恢复记录无效")
    work = root / "work"
    if not work.exists():
        if previous.exists():
            previous.rename(work)
        elif staged.exists():
            staged.rename(work)
        else:
            raise ValueError("中断的数据操作缺少恢复副本，请检查本地备份")
    _check_database(work / DATABASE)
    journal.unlink()


def restore_backup(source: Path, root: Path) -> dict:
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix=".restore-", dir=root) as temporary:
        staged = Path(temporary) / "work"
        staged.mkdir()
        _extract_backup(source, staged)
        _rewrite_paths(staged / DATABASE, None, root / "work")
        _upgrade(staged)
        _check_database(staged / DATABASE)
        return _install(staged, root)


@contextmanager
def _runtime(work: Path):
    from api import deps

    values = {"DB_PATH": work / DATABASE, "AUDIO_DIR": work / "audio",
              "VIDEO_LIBRARY_DIR": work / "video-library", "PRONUNCIATION_AUDIO_DIR": work / "pronunciation-audio",
              "EXAM_DIR": work / "exams", "EXAM_AUDIO_DIR": work / "exam-audio"}
    previous = {key: getattr(deps, key) for key in values}
    try:
        for key, value in values.items():
            setattr(deps, key, value)
        yield
    finally:
        for key, value in previous.items():
            setattr(deps, key, value)


def _upgrade(work: Path) -> None:
    from api.init_db import init_db

    with _runtime(work):
        init_db()


def _table_rows(conn, table: str) -> list[dict]:
    return [dict(row) for row in conn.execute(f'SELECT * FROM "{table}"')]


def _replace_rows(conn, table: str, rows: list[dict], keys: tuple[str, ...]) -> dict[str, str]:
    """Coalesce scope collisions and return IDs that need parent remapping."""
    grouped = {}
    remap = {}
    for row in sorted(rows, key=lambda value: str(value.get("updated_at") or value.get("created_at") or ""), reverse=True):
        key = tuple(row[column] for column in keys)
        kept = grouped.get(key)
        if kept is None:
            grouped[key] = row.copy()
            continue
        if "id" in row and row["id"] != kept["id"]:
            remap[row["id"]] = kept["id"]
        for column in ("correct_count", "attempt_count", "prompt_count", "is_active", "is_extra", "new_is_customized"):
            if column in kept:
                kept[column] = max(kept[column] or 0, row[column] or 0)
        for column, value in row.items():
            if not kept[column] and value:
                kept[column] = value
    conn.execute(f'DELETE FROM "{table}"')
    for row in grouped.values():
        columns = list(row)
        conn.execute(f'INSERT INTO "{table}" ({",".join(columns)}) VALUES ({",".join("?" for _ in columns)})', [row[column] for column in columns])
    return remap


def _remap(conn, table: str, column: str, mapping: dict[str, str], keys: tuple[str, ...] | None = None) -> None:
    rows = _table_rows(conn, table)
    for row in rows:
        row[column] = mapping.get(row[column], row[column])
    _replace_rows(conn, table, rows, keys or ("id",))


def _local_learning_sets(conn, *, flatten: bool = False) -> list[dict]:
    from api.services.learning_sets import personal_set_id, video_set_id

    system_decks = {row[0] for row in conn.execute("SELECT id FROM decks WHERE is_system=1")}
    rows = _table_rows(conn, "learning_sets")
    for row in rows:
        if row["source_kind"] == "wordbook" or (row["source_kind"] == "deck" and row["source_id"] in system_decks):
            row["owner_scope"] = "global"
        elif flatten and row["owner_scope"] != "global":
            row["owner_scope"] = "anonymous"
        if row["owner_scope"] == "anonymous":
            if row["source_kind"] == "personal":
                row["id"] = personal_set_id(None)
            elif row["source_kind"] == "video":
                row["id"] = video_set_id(row["source_id"], None)
    return rows


def _install_local_learning_sets(conn, rows: list[dict]) -> None:
    original = _table_rows(conn, "learning_sets")
    mapping = {old["id"]: new["id"] for old, new in zip(original, rows) if old["id"] != new["id"]}
    merged = _replace_rows(conn, "learning_sets", rows, ("owner_scope", "source_kind", "source_id"))
    mapping = {key: merged.get(value, value) for key, value in mapping.items()}
    mapping.update(merged)
    _remap(conn, "learning_set_entries", "learning_set_id", mapping, ("learning_set_id", "normalized_text"))
    _remap(conn, "learning_set_memberships", "learning_set_id", mapping, ("user_scope", "learning_set_id", "item_id"))
    _remap(conn, "video_contexts", "learning_set_id", mapping)
    for row in _table_rows(conn, "user_learning_settings"):
        selected = list(dict.fromkeys(mapping.get(key, key) for key in json.loads(row["selected_learning_set_ids"] or "[]")))
        conn.execute("UPDATE user_learning_settings SET selected_learning_set_ids=? WHERE user_scope=?", (json.dumps(selected), row["user_scope"]))


def repair_local_learning_sets(root: Path) -> None:
    """Repair IDs left by early desktop imports before API initialization."""
    database = root / "work" / DATABASE
    if not database.is_file():
        return
    with sqlite3.connect(database) as conn:
        conn.row_factory = sqlite3.Row
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='learning_sets'").fetchone():
            return
        rows = _local_learning_sets(conn)
        if rows == _table_rows(conn, "learning_sets"):
            return
        backup = root / "backups" / f"before-learning-set-repair-{_stamp()}.sqlite"
        _snapshot(database, backup)
        with conn:
            _install_local_learning_sets(conn, rows)
            if conn.execute("PRAGMA foreign_key_check").fetchall():
                raise ValueError("学习集修复后的关联记录不完整")


def _flatten_identity(path: Path, work: Path) -> None:
    from scripts.merge_duplicate_learning_items import _groups, _merge_group, _create_identity_indexes

    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = OFF")
    conn.execute("PRAGMA secure_delete = ON")
    try:
        with conn:
            conn.execute("DROP INDEX IF EXISTS uq_learning_items_anonymous_term")
            conn.execute("DROP INDEX IF EXISTS uq_learning_items_user_term")
            # Parent scope keys are coalesced before dependent references change.
            _install_local_learning_sets(conn, _local_learning_sets(conn, flatten=True))
            rows = _table_rows(conn, "course_daily_tasks")
            for row in rows:
                row["user_scope"] = "anonymous"
            lessons = _replace_rows(conn, "course_daily_tasks", rows, ("user_scope", "study_date", "course_id", "lesson_id"))
            _remap(conn, "course_card_tasks", "lesson_task_id", lessons, ("lesson_task_id", "card_id"))
            scope_keys = {
                "course_card_progress": ("user_scope", "card_id"),
                "item_form_decisions": ("user_scope", "form", "context_key"),
                "item_redirects": ("old_id",),
                "user_learning_settings": ("user_scope",),
                "learning_set_memberships": ("user_scope", "learning_set_id", "item_id"),
                "video_contexts": ("owner_scope", "video_id", "item_id"),
                "video_library_files": ("owner_scope", "id"),
                "learning_daily_plan_items": ("user_scope", "plan_date", "item_id", "plan_kind"),
                "learning_daily_plan_state": ("user_scope", "plan_date"),
                "learning_daily_plan_tasks": ("task_id",),
                "word_book_quick_review_states": ("user_scope", "book_id", "normalized_text"),
            }
            for table, keys in scope_keys.items():
                rows = _table_rows(conn, table)
                for row in rows:
                    for column in ("user_scope", "owner_scope"):
                        if column in row:
                            row[column] = "anonymous"
                _replace_rows(conn, table, rows, keys)
            for row in conn.execute("SELECT * FROM user_word_book_progress ORDER BY updated_at"):
                conn.execute("UPDATE word_book_progress SET is_active=?,daily_new_goal=?,updated_at=? WHERE book_id=?", (row["is_active"], row["daily_new_goal"], row["updated_at"], row["book_id"]))
            conn.execute("DELETE FROM user_word_book_progress")
            for table_row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall():
                table = table_row[0]
                if "user_id" in {row[1] for row in conn.execute(f'PRAGMA table_info("{table}")')} and table != "sync_changes":
                    conn.execute(f'UPDATE "{table}" SET user_id=NULL')
            for group in _groups(conn):
                notes = list(dict.fromkeys(row["note"] for row in group if row.get("note")))
                skills = list(dict.fromkeys(skill for row in group for skill in json.loads(row.get("practice_skills") or "[]")))
                conn.execute("UPDATE learning_items SET note=?,practice_skills=? WHERE id=?", ("\n\n".join(notes) or None, json.dumps(skills), group[0]["id"]))
                ids = {row["id"]: group[0]["id"] for row in group}
                _remap(conn, "learning_set_memberships", "item_id", ids, ("user_scope", "learning_set_id", "item_id"))
                _remap(conn, "video_contexts", "item_id", ids, ("owner_scope", "video_id", "item_id"))
                _merge_group(conn, group, work / "audio")
            _create_identity_indexes(conn)
            conn.execute("DELETE FROM sync_changes")
            conn.execute("DELETE FROM users")
        conn.execute("VACUUM")
    finally:
        conn.close()


def _localize_materials(work: Path, database: Path) -> None:
    with sqlite3.connect(database) as conn:
        videos = conn.execute("SELECT id,owner_scope,file_name FROM video_library_files ORDER BY updated_at DESC").fetchall()
        papers = conn.execute("SELECT id,user_id FROM exam_papers").fetchall()
    seen = set()
    for video_id, owner, name in videos:
        if video_id in seen:
            continue
        seen.add(video_id)
        source = work / "video-library" / owner / f"{video_id}{Path(name).suffix.lower()}"
        if not source.resolve().is_relative_to(work.resolve()):
            raise ValueError("视频材料路径越界")
        target = work / "video-library" / "anonymous" / source.name
        if source.is_file() and source != target:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
    for paper_id, owner in papers:
        source = work / "exams" / (owner or "local") / paper_id
        if not source.resolve().is_relative_to(work.resolve()):
            raise ValueError("试卷材料路径越界")
        target = work / "exams" / "local" / paper_id
        if source.is_dir() and source != target:
            shutil.copytree(source, target, dirs_exist_ok=True)


def _rewrite_paths(database: Path, old_work: Path | None, new_work: Path) -> None:
    # Only persistent file-path columns are rewritten, never article text or notes.
    with sqlite3.connect(database) as conn:
        for table, column in (("audio_assets", "file_path"), ("word_book_audio_assets", "file_path"),
                              ("pronunciation_audio_assets", "file_path"), ("reading_articles", "audio_path"),
                              ("exam_audio_assets", "file_path"), ("exam_papers", "original_path"),
                              ("exam_content_blocks", "image_path"), ("exam_answer_sources", "file_path")):
            columns = {row[1] for row in conn.execute(f'PRAGMA table_info("{table}")')}
            if column not in columns:
                continue
            for rowid, value in conn.execute(f'SELECT rowid,"{column}" FROM "{table}"').fetchall():
                if not value or not Path(value).is_absolute():
                    continue
                relative = None
                if old_work and Path(value).is_relative_to(old_work):
                    relative = Path(value).relative_to(old_work)
                elif "/work/" in value:
                    relative = Path(value.split("/work/", 1)[1])
                if relative and relative.parts[0] in MATERIAL_DIRS and ".." not in relative.parts:
                    conn.execute(f'UPDATE "{table}" SET "{column}"=? WHERE rowid=?', (str(new_work / relative), rowid))


def import_legacy(source: Path, root: Path) -> dict:
    source = source.expanduser().resolve()
    if source.is_dir():
        source = source / "work" / DATABASE
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if source.is_relative_to(root):
        raise ValueError("请选择原 Web 项目的数据库")
    with tempfile.TemporaryDirectory(prefix=".import-", dir=root) as temporary:
        staged = Path(temporary) / "work"
        staged.mkdir()
        _snapshot(source, staged / DATABASE)
        _copy_materials(source.parent, staged)
        _upgrade(staged)
        _localize_materials(staged, staged / DATABASE)
        _flatten_identity(staged / DATABASE, staged)
        _rewrite_paths(staged / DATABASE, source.parent, root / "work")
        _check_database(staged / DATABASE)
        return _install(staged, root)
