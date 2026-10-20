from __future__ import annotations

import json
import sqlite3

from api import deps
from api.db import ensure_columns


def install_plan_versions(conn: sqlite3.Connection) -> None:
    """Persist scoped invalidation, including writes from imports and other clients."""
    conn.execute("CREATE TABLE IF NOT EXISTS learning_data_revisions (user_scope TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0)")
    ensure_columns(conn, "learning_daily_plan_state", {"input_version": "TEXT", "next_refresh_at": "TEXT"})
    scopes = {
        "learning_items": "CASE WHEN {row}.user_id IS NULL THEN 'anonymous' ELSE 'user:' || {row}.user_id END",
        "practice_tasks": "CASE WHEN {row}.user_id IS NULL THEN 'anonymous' ELSE 'user:' || {row}.user_id END",
        "practice_results": "CASE WHEN {row}.user_id IS NULL THEN 'anonymous' ELSE 'user:' || {row}.user_id END",
        "item_skill_states": "COALESCE((SELECT CASE WHEN user_id IS NULL THEN 'anonymous' ELSE 'user:' || user_id END FROM learning_items WHERE id = {row}.item_id), 'global')",
        "learning_sets": "{row}.owner_scope",
        "learning_set_entries": "COALESCE((SELECT owner_scope FROM learning_sets WHERE id = {row}.learning_set_id), 'global')",
        "learning_set_memberships": "{row}.user_scope",
        "item_form_decisions": "{row}.user_scope",
        "video_contexts": "{row}.owner_scope",
        "user_learning_settings": "{row}.user_scope",
        "learning_daily_plan_tasks": "{row}.user_scope",
    }
    for table, expression in scopes.items():
        columns = [row["name"] for row in conn.execute(f"PRAGMA table_info({table})") if row["name"] != "updated_at"]
        changes = " OR ".join(f"NEW.{column} IS NOT OLD.{column}" for column in columns)
        for event in ("INSERT", "UPDATE", "DELETE"):
            row = "OLD" if event == "DELETE" else "NEW"
            scope = expression.format(row=row)
            condition = f" WHEN {changes}" if event == "UPDATE" else ""
            # Updates can transfer ownership. Invalidate the old scope as well.
            old = expression.format(row="OLD")
            old_update = f"INSERT INTO learning_data_revisions SELECT {old}, 1 WHERE {old} IS NOT {scope} ON CONFLICT(user_scope) DO UPDATE SET revision = revision + 1;" if event == "UPDATE" else ""
            conn.execute(f"""CREATE TRIGGER IF NOT EXISTS plan_revision_{table}_{event.lower()}
                AFTER {event} ON {table}{condition}
                BEGIN
                  INSERT INTO learning_data_revisions VALUES ({scope}, 1)
                    ON CONFLICT(user_scope) DO UPDATE SET revision = revision + 1;
                  {old_update}
                END""")


def input_version(conn: sqlite3.Connection, user_id: str | None) -> str:
    scope = f"user:{user_id}" if user_id else "anonymous"
    revision = conn.execute(
        "SELECT COALESCE(SUM(revision), 0) FROM learning_data_revisions WHERE user_scope IN (?, 'global')",
        (scope,),
    ).fetchone()[0]
    return json.dumps(["skill-units-v1", revision, deps.practice_item_scope(), deps.mixed_practice_skills(),
                       deps.progressive_practice_settings()], sort_keys=True)
