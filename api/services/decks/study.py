from __future__ import annotations

import sqlite3
from typing import Any

from api.services.progression import is_skill_unlocked
from api.utils import now_iso, row_to_dict
from .common import _path_terms_cte, _selected_terms_cte, _tree_terms_cte

def study_tasks(conn: sqlite3.Connection, deck_ids: list[str], mode: str, skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    if not deck_ids:
        return []
    selected_sql, params = _selected_terms_cte(deck_ids, mode)
    skill_placeholders = ",".join("?" for _ in skills)
    states = conn.execute(
        f"""
        SELECT item_skill_states.*
        FROM item_skill_states
        JOIN learning_items ON learning_items.id = item_skill_states.item_id
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE item_skill_states.next_review_at <= ?
          AND learning_items.user_id IS current_user_id()
          AND item_skill_states.skill IN ({skill_placeholders})
          AND item_skill_states.skill IN (SELECT value FROM json_each(learning_items.practice_skills))
          AND learning_items.status != 'archived'
          AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
          AND learning_items.meaning_zh != '待补充释义'
        ORDER BY item_skill_states.stability_level, item_skill_states.score, item_skill_states.mistake_count DESC
        LIMIT 50
        """,
        [*params, now_iso(), *skills],
    ).fetchall()
    tasks: list[dict[str, Any]] = []
    for state in states:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (state["item_id"],)).fetchone())
        if not item:
            continue
        scores = {row["skill"]: row["score"] for row in conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item["id"],))}
        if not is_skill_unlocked(state["skill"], scores, progressive):
            continue
        tasks.append(create_task(conn, item, state["skill"]))
    return tasks


def study_path_tasks(conn: sqlite3.Connection, deck_ids: list[str], operators: list[str], skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    selected_sql, params = _path_terms_cte(deck_ids, operators)
    return _study_from_terms(conn, selected_sql, params, skills, progressive, create_task)


def study_tree_tasks(conn: sqlite3.Connection, tree: dict[str, Any], skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    selected_sql, params, _ = _tree_terms_cte(tree)
    return _study_from_terms(conn, selected_sql, params, skills, progressive, create_task)


def _study_from_terms(conn: sqlite3.Connection, selected_sql: str, params: list[Any], skills: list[str], progressive: dict[str, Any], create_task) -> list[dict[str, Any]]:
    skill_placeholders = ",".join("?" for _ in skills)
    states = conn.execute(
        f"""SELECT item_skill_states.* FROM item_skill_states
        JOIN learning_items ON learning_items.id = item_skill_states.item_id
        JOIN ({selected_sql}) selected ON selected.normalized_text = lower(trim(learning_items.text))
        WHERE item_skill_states.next_review_at <= ?
          AND item_skill_states.skill IN ({skill_placeholders})
          AND item_skill_states.skill IN (SELECT value FROM json_each(learning_items.practice_skills))
          AND learning_items.user_id IS current_user_id()
          AND learning_items.status != 'archived' AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
          AND learning_items.meaning_zh != '待补充释义'
        ORDER BY item_skill_states.stability_level, item_skill_states.score, item_skill_states.mistake_count DESC LIMIT 50""",
        [*params, now_iso(), *skills],
    ).fetchall()
    tasks: list[dict[str, Any]] = []
    for state in states:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (state["item_id"],)).fetchone())
        if not item:
            continue
        scores = {row["skill"]: row["score"] for row in conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item["id"],))}
        if is_skill_unlocked(state["skill"], scores, progressive):
            tasks.append(create_task(conn, item, state["skill"]))
    return tasks
