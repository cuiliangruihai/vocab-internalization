from __future__ import annotations

import argparse
import sqlite3
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from api import deps
from api.services import items as items_service
from api.utils import normalize_term

_MISSING_MEANINGS = {"", "待补充释义", "正在补全释义…", "释义暂时不可用"}
_STATE_COUNTERS = ("review_count", "retrieval_count", "mistake_count", "lapse_count")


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


def _latest(rows: list[sqlite3.Row]) -> sqlite3.Row:
    return max(rows, key=lambda row: (row["updated_at"] or row["created_at"] or "", row["id"]))


def _merge_skill_states(conn: sqlite3.Connection, canonical_id: str, item_ids: list[str]) -> None:
    marks = ",".join("?" for _ in item_ids)
    rows = conn.execute(
        f"SELECT * FROM item_skill_states WHERE item_id IN ({marks}) ORDER BY skill, id",
        item_ids,
    ).fetchall()
    by_skill: dict[str, list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        by_skill[row["skill"]].append(row)
    for skill_rows in by_skill.values():
        canonical = next((row for row in skill_rows if row["item_id"] == canonical_id), None)
        state_id = canonical["id"] if canonical else _latest(skill_rows)["id"]
        score_state = max(skill_rows, key=lambda row: (int(row["score"] or 0), int(row["stability_level"] or 0), row["updated_at"] or "", row["id"]))
        metadata = _latest(skill_rows)
        values = {key: metadata[key] for key in metadata.keys() if key not in {"id", "item_id", "skill"}}
        values["score"] = score_state["score"]
        values["stability_level"] = score_state["stability_level"]
        values["next_review_at"] = min((row["next_review_at"] for row in skill_rows if row["next_review_at"]), default=None)
        values["created_at"] = min((row["created_at"] for row in skill_rows if row["created_at"]), default=None)
        for counter in _STATE_COUNTERS:
            values[counter] = sum(int(row[counter] or 0) for row in skill_rows)
        columns = [name for name in values if name in {row["name"] for row in conn.execute("PRAGMA table_info(item_skill_states)")}]
        assignments = ", ".join(f'"{column}" = ?' for column in columns)
        conn.execute(
            f"UPDATE item_skill_states SET item_id = ?, {assignments} WHERE id = ?",
            [canonical_id, *(values[column] for column in columns), state_id],
        )
        conn.execute("DELETE FROM item_skill_states WHERE item_id IN (" + marks + ") AND skill = ? AND id != ?", [*item_ids, skill_rows[0]["skill"], state_id])


def _audio_file_exists(file_path: str, audio_dir: Path) -> bool:
    path = Path(file_path)
    return (path if path.is_absolute() else audio_dir / path.name).is_file()


def _merge_audio_assets(conn: sqlite3.Connection, canonical_id: str, item_ids: list[str], audio_dir: Path) -> None:
    marks = ",".join("?" for _ in item_ids)
    rows = conn.execute(f"SELECT * FROM audio_assets WHERE item_id IN ({marks})", item_ids).fetchall()
    grouped: dict[tuple[str, str, str, str], list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        grouped[(row["provider"], row["model"], row["voice"], row["format"])].append(row)
    for assets in grouped.values():
        winner = max(
            assets,
            key=lambda row: (
                row["item_id"] == canonical_id and _audio_file_exists(row["file_path"], audio_dir),
                _audio_file_exists(row["file_path"], audio_dir),
                row["item_id"] == canonical_id,
                row["created_at"] or "",
                row["id"],
            ),
        )
        for asset in assets:
            if asset["id"] != winner["id"]:
                conn.execute("DELETE FROM audio_assets WHERE id = ?", (asset["id"],))
        if winner["item_id"] != canonical_id:
            conn.execute("UPDATE audio_assets SET item_id = ? WHERE id = ?", (canonical_id, winner["id"]))


def _merge_unique_context_rows(
    conn: sqlite3.Connection,
    table: str,
    unique_column: str,
    canonical_id: str,
    duplicate_ids: list[str],
) -> None:
    marks = ",".join("?" for _ in duplicate_ids)
    rows = conn.execute(f'SELECT * FROM "{table}" WHERE item_id IN ({marks})', duplicate_ids).fetchall()
    columns = {row["name"] for row in conn.execute(f'PRAGMA table_info("{table}")')}
    for row in rows:
        canonical = conn.execute(
            f'SELECT * FROM "{table}" WHERE item_id = ? AND "{unique_column}" = ?',
            (canonical_id, row[unique_column]),
        ).fetchone()
        if not canonical:
            conn.execute(f'UPDATE "{table}" SET item_id = ? WHERE id = ?', (canonical_id, row["id"]))
            continue
        values = {}
        for column in ("translation", "part_of_speech", "source_article_id", "source_sentence", "source_url"):
            if column in columns and not canonical[column] and row[column]:
                values[column] = row[column]
        if values:
            assignments = ", ".join(f'"{column}" = ?' for column in values)
            conn.execute(f'UPDATE "{table}" SET {assignments} WHERE id = ?', [*values.values(), canonical["id"]])
        conn.execute(f'DELETE FROM "{table}" WHERE id = ?', (row["id"],))


def _merge_daily_plan_rows(conn: sqlite3.Connection, canonical_id: str, duplicate_ids: list[str]) -> None:
    marks = ",".join("?" for _ in duplicate_ids)
    rows = conn.execute(f"SELECT * FROM learning_daily_plan_items WHERE item_id IN ({marks})", duplicate_ids).fetchall()
    for row in rows:
        target = conn.execute(
            """SELECT rowid FROM learning_daily_plan_items
               WHERE user_scope = ? AND plan_date = ? AND item_id = ? AND plan_kind = ?""",
            (row["user_scope"], row["plan_date"], canonical_id, row["plan_kind"]),
        ).fetchone()
        if target:
            conn.execute(
                """UPDATE learning_daily_plan_items SET
                     position = MIN(position, ?), prompt_count = MAX(prompt_count, ?),
                     is_active = MAX(is_active, ?), created_at = MIN(created_at, ?)
                   WHERE rowid = ?""",
                (row["position"], row["prompt_count"], row["is_active"], row["created_at"], target["rowid"]),
            )
            conn.execute(
                "DELETE FROM learning_daily_plan_items WHERE user_scope = ? AND plan_date = ? AND item_id = ? AND plan_kind = ?",
                (row["user_scope"], row["plan_date"], row["item_id"], row["plan_kind"]),
            )
        else:
            conn.execute(
                "UPDATE learning_daily_plan_items SET item_id = ? WHERE user_scope = ? AND plan_date = ? AND item_id = ? AND plan_kind = ?",
                (canonical_id, row["user_scope"], row["plan_date"], row["item_id"], row["plan_kind"]),
            )


def _merge_pending_tasks(conn: sqlite3.Connection, canonical_id: str, item_ids: list[str]) -> None:
    marks = ",".join("?" for _ in item_ids)
    rows = conn.execute(
        f"SELECT id, skill, status, created_at FROM practice_tasks WHERE item_id IN ({marks}) AND status = 'pending' ORDER BY skill, created_at DESC, id DESC",
        item_ids,
    ).fetchall()
    newest_by_skill: dict[str, str] = {}
    for row in rows:
        if row["skill"] not in newest_by_skill:
            newest_by_skill[row["skill"]] = row["id"]
        else:
            conn.execute("UPDATE practice_tasks SET status = 'superseded' WHERE id = ?", (row["id"],))
    conn.execute(f"UPDATE practice_tasks SET item_id = ? WHERE item_id IN ({marks})", [canonical_id, *item_ids])


def _merge_item_fields(conn: sqlite3.Connection, canonical_id: str, rows: list[dict[str, Any]]) -> None:
    canonical = conn.execute("SELECT * FROM learning_items WHERE id = ?", (canonical_id,)).fetchone()
    newest_first = sorted(rows, key=lambda row: (row.get("created_at") or "", row["id"]), reverse=True)
    updates: dict[str, Any] = {"normalized_text": normalize_term(canonical["text"])}
    updates["queue_priority"] = max([int(canonical["queue_priority"] or 0)] + [int(row.get("queue_priority") or 0) for row in rows])
    start_dates = [row for row in [canonical, *newest_first] if row["started_at"]]
    if start_dates:
        updates["started_at"] = min(row["started_at"] for row in start_dates)
    for column in ("meaning_zh", "phonetic", "phonetic_parts", "example_sentence", "example_translation"):
        current = canonical[column]
        missing = column == "meaning_zh" and (current or "").strip() in _MISSING_MEANINGS
        if column != "meaning_zh":
            missing = not (current or "").strip()
        if missing:
            candidate = next((row.get(column) for row in newest_first if (row.get(column) or "").strip() and not (column == "meaning_zh" and row[column].strip() in _MISSING_MEANINGS)), None)
            if candidate:
                updates[column] = candidate
    latest_updated = max((row.get("updated_at") or "" for row in rows), default="")
    if latest_updated:
        updates["updated_at"] = latest_updated
    assignments = ", ".join(f'"{column}" = ?' for column in updates)
    conn.execute(f"UPDATE learning_items SET {assignments} WHERE id = ?", [*updates.values(), canonical_id])

    primary_meaning = updates.get("meaning_zh", canonical["meaning_zh"])
    for row in newest_first:
        meaning = (row.get("meaning_zh") or "").strip()
        if meaning and meaning not in _MISSING_MEANINGS and meaning != primary_meaning:
            conn.execute(
                "INSERT OR IGNORE INTO item_senses (id, item_id, meaning_zh, is_primary) VALUES (?, ?, ?, 0)",
                (f"migration-sense-{row['id']}", canonical_id, meaning),
            )
        sentence = (row.get("example_sentence") or "").strip()
        if sentence and sentence != (updates.get("example_sentence") or canonical["example_sentence"] or "").strip():
            conn.execute(
                "INSERT OR IGNORE INTO item_examples (id, item_id, sentence, translation) VALUES (?, ?, ?, ?)",
                (f"migration-example-{row['id']}", canonical_id, sentence, row.get("example_translation")),
            )


def _reparent_remaining_item_references(conn: sqlite3.Connection, canonical_id: str, duplicate_ids: list[str]) -> None:
    handled = {
        "item_skill_states",
        "practice_tasks",
        "audio_assets",
        "item_senses",
        "item_examples",
        "learning_daily_plan_items",
    }
    marks = ",".join("?" for _ in duplicate_ids)
    tables = [row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")]
    for table in tables:
        if table in handled or table.startswith("sqlite_"):
            continue
        if not any(
            fk["table"] == "learning_items" and fk["from"] == "item_id"
            for fk in conn.execute(f'PRAGMA foreign_key_list("{table}")')
        ):
            continue
        conn.execute(f'UPDATE "{table}" SET item_id = ? WHERE item_id IN ({marks})', [canonical_id, *duplicate_ids])


def _merge_group(conn: sqlite3.Connection, rows: list[dict[str, Any]], audio_dir: Path) -> None:
    canonical_id = rows[0]["id"]
    duplicate_ids = [row["id"] for row in rows[1:]]
    item_ids = [canonical_id, *duplicate_ids]
    _merge_item_fields(conn, canonical_id, rows)
    _merge_skill_states(conn, canonical_id, item_ids)
    _merge_pending_tasks(conn, canonical_id, item_ids)
    _merge_audio_assets(conn, canonical_id, item_ids, audio_dir)
    _merge_unique_context_rows(conn, "item_senses", "meaning_zh", canonical_id, duplicate_ids)
    _merge_unique_context_rows(conn, "item_examples", "sentence", canonical_id, duplicate_ids)
    _merge_daily_plan_rows(conn, canonical_id, duplicate_ids)
    _reparent_remaining_item_references(conn, canonical_id, duplicate_ids)
    conn.execute("UPDATE learning_items SET normalized_text = ? WHERE id = ?", (normalize_term(rows[0]["text"]), canonical_id))
    conn.execute(f"DELETE FROM learning_items WHERE id IN ({','.join('?' for _ in duplicate_ids)})", duplicate_ids)
    items_service.refresh_item_status(conn, canonical_id)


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
