from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from pathlib import Path
from typing import Any

from api import deps
from api.services import items as items_service
from api.utils import normalize_term

_MISSING_MEANINGS = {"", "待补充释义", "正在补全释义…", "释义暂时不可用"}
_STATE_COUNTERS = ("review_count", "retrieval_count", "mistake_count", "lapse_count", "linked_review_count")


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
            if counter in metadata.keys():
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


def _merge_item_fields(conn: sqlite3.Connection, canonical_id: str, rows: list[dict[str, Any]], *, same_expression: bool = True) -> None:
    canonical = conn.execute("SELECT * FROM learning_items WHERE id = ?", (canonical_id,)).fetchone()
    newest_first = sorted(rows, key=lambda row: (row.get("created_at") or "", row["id"]), reverse=True)
    updates: dict[str, Any] = {"normalized_text": normalize_term(canonical["text"])}
    updates["queue_priority"] = max([int(canonical["queue_priority"] or 0)] + [int(row.get("queue_priority") or 0) for row in rows])
    start_dates = [row for row in [canonical, *newest_first] if row["started_at"]]
    if start_dates:
        updates["started_at"] = min(row["started_at"] for row in start_dates)
    for column in ("meaning_zh", "phonetic", "phonetic_parts", "example_sentence", "example_translation"):
        if not same_expression and column in {"phonetic", "phonetic_parts"}:
            continue
        current = canonical[column]
        missing = column == "meaning_zh" and (current or "").strip() in _MISSING_MEANINGS
        if column != "meaning_zh":
            missing = not (current or "").strip()
        if missing:
            candidate = next((row.get(column) for row in newest_first if (row.get(column) or "").strip() and not (column == "meaning_zh" and row[column].strip() in _MISSING_MEANINGS)), None)
            if candidate:
                updates[column] = candidate
                if column == "example_sentence":
                    source = next(row for row in newest_first if row.get(column) == candidate)
                    for field in ("example_source_type", "example_source_id"):
                        if field in canonical.keys():
                            updates[field] = source.get(field)
    if "practice_skills" in canonical.keys():
        updates["practice_skills"] = json.dumps(list(dict.fromkeys(
            skill for row in [dict(canonical), *newest_first]
            for skill in items_service.selected_practice_skills(row)
        )))
    if "note" in canonical.keys():
        updates["note"] = "\n".join(dict.fromkeys(row.get("note") for row in [dict(canonical), *newest_first] if row.get("note"))) or None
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
            columns = {field["name"] for field in conn.execute("PRAGMA table_info(item_examples)")}
            values = {"id": f"migration-example-{row['id']}", "item_id": canonical_id, "sentence": sentence,
                      "translation": row.get("example_translation"), "source_type": row.get("example_source_type") or "ai",
                      "source_id": row.get("example_source_id"),
                      "source_article_id": None}
            if "source_article_id" in columns and row.get("example_source_type") == "article" and row.get("example_source_id"):
                article = conn.execute("SELECT id FROM reading_articles WHERE id = ?", (row["example_source_id"],)).fetchone()
                values["source_article_id"] = article["id"] if article else None
            fields = [field for field in values if field in columns]
            conn.execute(f"INSERT OR IGNORE INTO item_examples ({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})",
                         [values[field] for field in fields])


def _reparent_remaining_item_references(conn: sqlite3.Connection, canonical_id: str, duplicate_ids: list[str]) -> None:
    handled = {
        "item_skill_states",
        "practice_tasks",
        "audio_assets",
        "item_senses",
        "item_examples",
        "learning_daily_plan_items",
        "learning_set_memberships",
        "video_contexts",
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


def _merge_set_memberships(conn: sqlite3.Connection, canonical_id: str, duplicate_ids: list[str]) -> None:
    tables = {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    for duplicate_id in duplicate_ids:
        if "learning_set_memberships" in tables:
            for row in conn.execute("SELECT * FROM learning_set_memberships WHERE item_id = ?", (duplicate_id,)).fetchall():
                conn.execute(
                    """INSERT INTO learning_set_memberships
                         (user_scope, learning_set_id, item_id, normalized_text, position, created_at)
                       VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(user_scope, learning_set_id, item_id) DO UPDATE SET
                         position = MIN(position, excluded.position), created_at = MIN(created_at, excluded.created_at)""",
                    (row["user_scope"], row["learning_set_id"], canonical_id, row["normalized_text"], row["position"], row["created_at"]),
                )
            conn.execute("DELETE FROM learning_set_memberships WHERE item_id = ?", (duplicate_id,))
        if "video_contexts" in tables:
            for row in conn.execute("SELECT * FROM video_contexts WHERE item_id = ?", (duplicate_id,)).fetchall():
                # Keep every sentence even when both forms came from one video.
                conn.execute(
                    """INSERT OR IGNORE INTO item_examples (id, item_id, sentence, source_type, source_id)
                       VALUES (?, ?, ?, 'video', ?)""",
                    (f"merged-video-{row['id']}", canonical_id, row["sentence"], row["video_id"]),
                )
                conn.execute(
                    """INSERT INTO video_contexts
                         (id, owner_scope, video_id, learning_set_id, item_id, sentence, start_seconds, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(owner_scope, video_id, item_id) DO UPDATE SET
                         sentence = CASE WHEN excluded.start_seconds < start_seconds THEN excluded.sentence ELSE sentence END,
                         start_seconds = MIN(start_seconds, excluded.start_seconds)""",
                    (f"merged-{row['id']}", row["owner_scope"], row["video_id"], row["learning_set_id"], canonical_id,
                     row["sentence"], row["start_seconds"], row["created_at"]),
                )
            conn.execute("DELETE FROM video_contexts WHERE item_id = ?", (duplicate_id,))


def canonicalize_owned_entries(conn: sqlite3.Connection, item_id: str, old_terms: list[str], base: str) -> None:
    item = dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone())
    scope = f"user:{item['user_id']}" if item["user_id"] else "anonymous"
    for term in old_terms:
        if term == base:
            continue
        rows = conn.execute(
            """SELECT entries.*, sets.source_kind, sets.source_id FROM learning_set_entries AS entries
               JOIN learning_sets AS sets ON sets.id = entries.learning_set_id AND sets.owner_scope = ?
               JOIN learning_set_memberships AS members ON members.learning_set_id = sets.id
                 AND members.item_id = ? AND members.user_scope = ?
               WHERE entries.normalized_text = ?""", (scope, item_id, scope, term),
        ).fetchall()
        for row in rows:
            if row["example_sentence"]:
                conn.execute(
                    """INSERT OR IGNORE INTO item_examples
                         (id, item_id, sentence, translation, source_type, source_id) VALUES (?, ?, ?, ?, ?, ?)""",
                    (f"merged-set-example-{row['id']}", item_id, row["example_sentence"], row["example_translation"],
                     "video" if row["source_kind"] == "video" else "ai", row["source_id"] if row["source_kind"] == "video" else None),
                )
            existing = conn.execute("SELECT id FROM learning_set_entries WHERE learning_set_id = ? AND normalized_text = ?",
                                    (row["learning_set_id"], base)).fetchone()
            if existing:
                conn.execute("UPDATE learning_set_entries SET position = MIN(position, ?) WHERE id = ?", (row["position"], existing["id"]))
                conn.execute("DELETE FROM learning_set_entries WHERE id = ?", (row["id"],))
            else:
                conn.execute("UPDATE learning_set_entries SET text = ?, normalized_text = ? WHERE id = ?", (base, base, row["id"]))
            conn.execute("UPDATE learning_set_memberships SET normalized_text = ? WHERE item_id = ? AND learning_set_id = ? AND user_scope = ?",
                         (base, item_id, row["learning_set_id"], scope))


def merge_group(conn: sqlite3.Connection, rows: list[dict[str, Any]], audio_dir: Path | None = None, *, same_expression: bool = True) -> None:
    if not rows or len({row.get("user_id") for row in rows}) != 1:
        raise ValueError("只能归并同一学习者的学习项")
    canonical_id = rows[0]["id"]
    duplicate_ids = [row["id"] for row in rows[1:]]
    item_ids = [canonical_id, *duplicate_ids]
    _merge_item_fields(conn, canonical_id, rows, same_expression=same_expression)
    _merge_skill_states(conn, canonical_id, item_ids)
    _merge_pending_tasks(conn, canonical_id, item_ids)
    if same_expression:
        _merge_audio_assets(conn, canonical_id, item_ids, audio_dir or deps.AUDIO_DIR)
    else:
        # Cached speech for an inflected form must not be played as the base.
        conn.execute(f"DELETE FROM audio_assets WHERE item_id IN ({','.join('?' for _ in duplicate_ids)})", duplicate_ids)
    _merge_unique_context_rows(conn, "item_senses", "meaning_zh", canonical_id, duplicate_ids)
    _merge_unique_context_rows(conn, "item_examples", "sentence", canonical_id, duplicate_ids)
    _merge_daily_plan_rows(conn, canonical_id, duplicate_ids)
    _merge_set_memberships(conn, canonical_id, duplicate_ids)
    _reparent_remaining_item_references(conn, canonical_id, duplicate_ids)
    tables = {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "item_redirects" in tables:
        scope = f"user:{rows[0]['user_id']}" if rows[0].get("user_id") else "anonymous"
        for duplicate_id in duplicate_ids:
            conn.execute("INSERT OR REPLACE INTO item_redirects (old_id, user_scope, item_id) VALUES (?, ?, ?)",
                         (duplicate_id, scope, canonical_id))
    if not same_expression and "learning_set_memberships" in tables:
        canonicalize_owned_entries(conn, canonical_id, [normalize_term(row["text"]) for row in rows], normalize_term(rows[0]["text"]))
    conn.execute("UPDATE learning_items SET normalized_text = ? WHERE id = ?", (normalize_term(rows[0]["text"]), canonical_id))
    conn.execute(f"DELETE FROM learning_items WHERE id IN ({','.join('?' for _ in duplicate_ids)})", duplicate_ids)
    items_service.refresh_item_status(conn, canonical_id)
