from __future__ import annotations

import argparse
import sqlite3
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from api import deps
from api.services.learning_item_merge import merge_group as _merge_group
from api.utils import normalize_term

def _connect(path: Path, *, readonly: bool = False) -> sqlite3.Connection:
    if readonly:
        conn = sqlite3.connect(f"file:{path.resolve()}?mode=ro", uri=True)
    else:
        conn = sqlite3.connect(path, timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def _groups(conn: sqlite3.Connection) -> list[list[dict[str, Any]]]:
    grouped: dict[tuple[str | None, str], list[dict[str, Any]]] = defaultdict(list)
    for row in conn.execute("SELECT * FROM learning_items"):
        grouped[(row["user_id"], normalize_term(row["text"]))].append(dict(row))
    groups = [rows for (_scope, term), rows in grouped.items() if term and len(rows) > 1]
    for rows in groups:
        rows.sort(key=lambda row: (row.get("created_at") or "", row["id"]))
    groups.sort(key=lambda rows: (rows[0].get("created_at") or "", rows[0]["id"]))
    return groups


def preview_duplicates(db_path: Path | str) -> dict[str, int]:
    """Read-only duplicate count. Item text is intentionally omitted."""
    path = Path(db_path)
    conn = _connect(path, readonly=True)
    try:
        groups = _groups(conn)
        return {
            "duplicate_groups": len(groups),
            "duplicate_items": sum(len(group) - 1 for group in groups),
        }
    finally:
        conn.close()


def _has_column(conn: sqlite3.Connection, table: str, name: str) -> bool:
    return name in {row["name"] for row in conn.execute(f'PRAGMA table_info("{table}")')}


def _ensure_normalized_text(conn: sqlite3.Connection) -> None:
    if not _has_column(conn, "learning_items", "normalized_text"):
        conn.execute("ALTER TABLE learning_items ADD COLUMN normalized_text TEXT NOT NULL DEFAULT ''")
    if not _has_column(conn, "learning_items", "queue_priority"):
        conn.execute("ALTER TABLE learning_items ADD COLUMN queue_priority INTEGER NOT NULL DEFAULT 0")
    for row in conn.execute("SELECT id, text, normalized_text FROM learning_items").fetchall():
        normalized = normalize_term(row["text"])
        if row["normalized_text"] != normalized:
            conn.execute("UPDATE learning_items SET normalized_text = ? WHERE id = ?", (normalized, row["id"]))


def _create_identity_indexes(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_items_anonymous_term
           ON learning_items(normalized_text)
           WHERE user_id IS NULL AND normalized_text != ''"""
    )
    conn.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_items_user_term
           ON learning_items(user_id, normalized_text)
           WHERE user_id IS NOT NULL AND normalized_text != ''"""
    )


def _backup_database(db_path: Path, backup_dir: Path) -> Path:
    backup_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    backup_path = backup_dir / f"{db_path.stem}.before-learning-item-merge-{timestamp}.sqlite3"
    source = _connect(db_path, readonly=True)
    target = sqlite3.connect(backup_path)
    try:
        source.backup(target)
        target.commit()
    finally:
        target.close()
        source.close()
    return backup_path


def execute_merge(
    db_path: Path | str,
    *,
    backup_dir: Path | str | None = None,
    audio_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Back up and merge duplicate items in one checked transaction."""
    path = Path(db_path)
    backup_path = _backup_database(path, Path(backup_dir) if backup_dir else path.parent / "backups")
    conn = _connect(path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        _ensure_normalized_text(conn)
        groups = _groups(conn)
        selected_audio_dir = Path(audio_dir) if audio_dir is not None else deps.AUDIO_DIR
        for group in groups:
            _merge_group(conn, group, selected_audio_dir)
        _create_identity_indexes(conn)
        if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise sqlite3.IntegrityError("database integrity check failed")
        if conn.execute("PRAGMA foreign_key_check").fetchall():
            raise sqlite3.IntegrityError("database foreign key check failed")
        conn.commit()
        return {
            "groups_merged": len(groups),
            "duplicate_items_removed": sum(len(group) - 1 for group in groups),
            "backup_path": backup_path,
        }
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Preview or merge historical duplicate learning items.")
    parser.add_argument("--db", type=Path, default=deps.DB_PATH, help="SQLite database path")
    parser.add_argument("--execute", action="store_true", help="Create a backup and perform the merge")
    parser.add_argument("--backup-dir", type=Path, help="Directory for the pre-merge SQLite backup")
    args = parser.parse_args()
    if not args.execute:
        summary = preview_duplicates(args.db)
        print(f"duplicate groups: {summary['duplicate_groups']}; items to remove: {summary['duplicate_items']}")
        print("Preview only. Add --execute to back up and merge.")
        return
    result = execute_merge(args.db, backup_dir=args.backup_dir)
    print(f"merged groups: {result['groups_merged']}; removed items: {result['duplicate_items_removed']}")
    print(f"backup: {result['backup_path']}")


if __name__ == "__main__":
    main()
