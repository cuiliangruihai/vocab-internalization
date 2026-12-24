from __future__ import annotations

import json
import random
import sqlite3
import time
from typing import Any, Literal

from api import config, deps
from api.request_diagnostics import log_slow_request_phases
from api.schemas import LearningPlanSelection, LearningSettingsUpdate, Skill
from api.services import items as items_service
from api.services import practice as practice_service
from api.services import wordbook as wordbook_service
from api.services import learning_sets as learning_sets_service
from api.services.learning_item_intake import (
    lookup_missing_meanings,
)
from api.services.progression import is_skill_unlocked
from api.services.learning_unit_selection import LearningUnitSelection
from api.services.plan_versions import input_version
from api.services.study_calendar import current_time, study_operation, overdue_study_days, study_day
from api.utils import normalize_term, parse_iso, parse_item_phonetic_parts, row_to_dict

SKILLS = config.SKILLS


def practice_ready(item: dict[str, Any]) -> bool:
    return practice_service.has_practice_meaning(item)


def _unstarted_items(
    conn: sqlite3.Connection,
    user_id: str | None,
    learning_set_ids: list[str],
) -> list[dict[str, Any]]:
    return learning_sets_service.item_entries_for_selected_sets(conn, user_id, learning_set_ids)


def _new_item_candidates(
    conn: sqlite3.Connection,
    user_id: str | None,
    learning_set_ids: list[str],
    *,
    unstarted_items: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    items = unstarted_items if unstarted_items is not None else _unstarted_items(conn, user_id, learning_set_ids)

    if deps.practice_item_scope() == "cet4_6_only":
        cet_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4-6'")
        }
        items = [item for item in items if normalize_term(item["text"]) in cet_terms]
    progressive = deps.progressive_practice_settings()
    enabled_skills = deps.mixed_practice_skills()
    video_items = {
        row["item_id"]
        for row in conn.execute(
            "SELECT item_id FROM video_contexts WHERE owner_scope = ?",
            (_user_scope(user_id),),
        ).fetchall()
    }
    return [
        item for item in items
        if item["id"] in video_items
        or (
            item["primary_skill"] in enabled_skills
            and is_skill_unlocked(item["primary_skill"], item.get("skills", {}), progressive)
        )
    ]


def _user_scope(user_id: str | None) -> str:
    return f"user:{user_id}" if user_id else "anonymous"


def cross_skill_scoring_enabled(conn: sqlite3.Connection, user_id: str | None) -> bool:
    row = conn.execute(
        "SELECT cross_skill_scoring_enabled FROM user_learning_settings WHERE user_scope = ?",
        (_user_scope(user_id),),
    ).fetchone()
    return True if row is None else bool(row["cross_skill_scoring_enabled"])


def set_cross_skill_scoring_enabled(
    conn: sqlite3.Connection,
    user_id: str | None,
    enabled: bool,
) -> None:
    get_settings(conn, user_id)
    conn.execute(
        "UPDATE user_learning_settings SET cross_skill_scoring_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE user_scope = ?",
        (int(enabled), _user_scope(user_id)),
    )


def _in_practice_scope(conn: sqlite3.Connection, text: str) -> bool:
    if deps.practice_item_scope() != "cet4_6_only":
        return True
    return bool(
        conn.execute(
            "SELECT 1 FROM word_book_entries WHERE book_id = 'cet4-6' AND text = ? LIMIT 1",
            (normalize_term(text),),
        ).fetchone()
    )


def get_settings(
    conn: sqlite3.Connection,
    user_id: str | None,
    *,
    initialize: bool = True,
) -> dict[str, Any]:
    scope = _user_scope(user_id)
    personal_set_id = learning_sets_service.personal_set_id(user_id)
    row = conn.execute(
        "SELECT daily_new_limit, daily_review_limit, selected_book_id, selected_learning_set_ids FROM user_learning_settings WHERE user_scope = ?",
        (scope,),
    ).fetchone()
    if row is None and initialize:
        personal_set_id = learning_sets_service.ensure_personal_set(conn, user_id)
        conn.execute(
            """INSERT OR IGNORE INTO user_learning_settings
               (user_scope, daily_new_limit, daily_review_limit, selected_book_id, selected_learning_set_ids)
               VALUES (?, 10, 200, NULL, ?)""", (scope, json.dumps([personal_set_id])),
        )
        row = conn.execute(
            "SELECT daily_new_limit, daily_review_limit, selected_book_id, selected_learning_set_ids FROM user_learning_settings WHERE user_scope = ?",
            (scope,),
        ).fetchone()
    settings = dict(row) if row else {
        "daily_new_limit": 10,
        "daily_review_limit": 200,
        "selected_book_id": None,
        "selected_learning_set_ids": json.dumps([personal_set_id]),
    }
    try:
        settings["selected_learning_set_ids"] = json.loads(settings["selected_learning_set_ids"] or "[]")
    except json.JSONDecodeError:
        settings["selected_learning_set_ids"] = []
    settings["selected_book_id"] = None
    if len(settings["selected_learning_set_ids"]) == 1:
        selected_set = learning_sets_service._accessible_set(conn, settings["selected_learning_set_ids"][0], user_id)
        if selected_set and selected_set["source_kind"] == "wordbook":
            settings["selected_book_id"] = selected_set["source_id"]
    return settings


@study_operation()
def update_settings(
    conn: sqlite3.Connection,
    payload: LearningSettingsUpdate,
    user_id: str | None,
) -> dict[str, Any]:
    current = get_settings(conn, user_id)
    updates = payload.model_dump(exclude_unset=True)
    selected_set_ids = current["selected_learning_set_ids"]
    if "selected_learning_set_ids" in updates:
        selected_set_ids = learning_sets_service.validate_set_ids(
            conn,
            updates["selected_learning_set_ids"] or [],
            user_id,
        )
    elif "selected_book_id" in updates:
        selected_book_id = updates["selected_book_id"]
        selected_set_ids = [] if selected_book_id is None else [f"wordbook:{selected_book_id}"]
        selected_set_ids = learning_sets_service.validate_set_ids(conn, selected_set_ids, user_id)
    for field in ("daily_new_limit", "daily_review_limit"):
        if field in updates and updates[field] is not None:
            current[field] = updates[field]
    current["selected_learning_set_ids"] = selected_set_ids
    current["selected_book_id"] = None
    if len(selected_set_ids) == 1:
        selected_set = learning_sets_service._accessible_set(conn, selected_set_ids[0], user_id)
        if selected_set and selected_set["source_kind"] == "wordbook":
            current["selected_book_id"] = selected_set["source_id"]

    scope = _user_scope(user_id)
    conn.execute(
        """UPDATE user_learning_settings
           SET daily_new_limit = ?, daily_review_limit = ?,
               selected_book_id = ?, selected_learning_set_ids = ?, updated_at = CURRENT_TIMESTAMP
           WHERE user_scope = ?""",
        (
            current["daily_new_limit"],
            current["daily_review_limit"],
            current["selected_book_id"],
            json.dumps(selected_set_ids),
            scope,
        ),
    )
    return get_settings(conn, user_id)


def _decorate_item(conn: sqlite3.Connection, row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    items_service.decorate_skill_progress(conn, item)
    learning_sets_service.decorate_item_video_contexts(conn, item, item.get("user_id"))
    item["due_skills"] = LearningUnitSelection(conn, [item]).due_skills_for(item)
    item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
    parse_item_phonetic_parts(item)
    return item


@study_operation()
def start_learning_items_batch(conn: sqlite3.Connection, item_ids: list[str] | set[str]) -> None:
    from api.services.learning_progress import current_time

    unique_ids = list(dict.fromkeys(item_ids))
    if not unique_ids:
        return
    started_at = current_time().isoformat()
    for start in range(0, len(unique_ids), 500):
        batch = unique_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        conn.execute(
            f"""UPDATE learning_items
                SET started_at = COALESCE(started_at, ?),
                    status = CASE WHEN status = 'archived' THEN status
                                  WHEN COALESCE((SELECT score FROM item_skill_states
                                                 WHERE item_id = learning_items.id AND skill = 'reading'), 0) >= 80
                                    THEN 'reading_mastered' ELSE 'learning' END,
                    updated_at = ?
                WHERE id IN ({placeholders})""",
            [started_at, started_at, *batch],
        )


@study_operation()
def start_learning_item(conn: sqlite3.Connection, item_id: str) -> None:
    start_learning_items_batch(conn, [item_id])


@study_operation()
def waiting_items(
    conn: sqlite3.Connection,
    user_id: str | None,
    *,
    settings: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    settings = settings or get_settings(conn, user_id)
    items = _unstarted_items(conn, user_id, settings["selected_learning_set_ids"])
    plan_rows = conn.execute(
        """SELECT item_id FROM learning_daily_plan_items
           WHERE user_scope = ? AND plan_date = study_day() AND plan_kind = 'new' AND is_active = 1""",
        (_user_scope(user_id),),
    ).fetchall()
    scheduled = {row["item_id"] for row in plan_rows}
    return [item for item in items if item["id"] not in scheduled]


def _waiting_item_count(
    conn: sqlite3.Connection,
    user_id: str | None,
    learning_set_ids: list[str],
) -> int:
    if not learning_set_ids:
        return 0

    selected_sets = ", ".join("(?)" for _ in learning_set_ids)
    row = conn.execute(
        f"""WITH selected_sets(set_id) AS (VALUES {selected_sets})
             SELECT COUNT(*) FROM learning_items AS li
             WHERE li.user_id IS ?
               AND li.started_at IS NULL
               AND (li.status IS NULL OR li.status != 'archived')
               AND (li.priority IS NULL OR li.priority != 'skip')
               AND EXISTS (
                 SELECT 1 FROM selected_sets
                 JOIN learning_sets ON learning_sets.id = selected_sets.set_id
                   AND learning_sets.owner_scope IN ('global', ?)
                 JOIN learning_set_entries ON learning_set_entries.learning_set_id = learning_sets.id
                   AND learning_set_entries.normalized_text = li.normalized_text
               )
               AND NOT EXISTS (
                 SELECT 1 FROM learning_items AS earlier
                 WHERE earlier.user_id IS li.user_id
                   AND earlier.normalized_text = li.normalized_text
                   AND (
                     (earlier.created_at IS NULL AND li.created_at IS NOT NULL)
                     OR earlier.created_at < li.created_at
                     OR (earlier.created_at IS li.created_at AND earlier.rowid < li.rowid)
                   )
               )""",
        [*learning_set_ids, user_id, learning_sets_service.user_scope(user_id)],
    ).fetchone()
    return int(row[0] or 0)


def _decode_planned_skills(value: Any) -> list[str]:
    if isinstance(value, list):
        skills = value
    else:
        try:
            skills = json.loads(value or "[]")
        except (TypeError, json.JSONDecodeError):
            skills = []
    return list(dict.fromkeys(skill for skill in skills if skill in SKILLS))


def _planned_unit_count(items: list[dict[str, Any]]) -> int:
    return sum(len(_decode_planned_skills(item.get("planned_skills"))) for item in items)


def _take_plan_units(items: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    selected: list[dict[str, Any]] = []
    remaining = max(0, limit)
    for item in items:
        if remaining <= 0:
            break
        skills = _decode_planned_skills(item.get("planned_skills"))
        chosen = skills[:remaining]
        if chosen:
            extra_skills = [skill for skill in _decode_planned_skills(item.get("extra_skills")) if skill in chosen]
            selected.append({**item, "planned_skills": chosen, "extra_skills": extra_skills})
            remaining -= len(chosen)
    return selected


def _set_plan_item_skills(
    conn: sqlite3.Connection,
    user_id: str | None,
    item_id: str,
    kind: str,
    skills: list[str],
    extra_skills: list[str] | None = None,
) -> None:
    normalized = _decode_planned_skills(skills)
    normalized_extra = [skill for skill in _decode_planned_skills(extra_skills) if skill in normalized]
    conn.execute(
        """UPDATE learning_daily_plan_items
           SET planned_skills = ?, extra_skills = ?, prompt_count = ?, is_active = ?
           WHERE user_scope = ? AND plan_date = study_day()
             AND item_id = ? AND plan_kind = ?""",
        (json.dumps(normalized), json.dumps(normalized_extra), len(normalized), int(bool(normalized)), _user_scope(user_id), item_id, kind),
    )


def _strip_extra_skills(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    stripped: list[dict[str, Any]] = []
    for item in items:
        extra_skills = set(item["extra_skills"])
        if extra_skills:
            stripped.append({
                **item,
                "planned_skills": [skill for skill in item["planned_skills"] if skill not in extra_skills],
            })
        else:
            stripped.append(item)
    return stripped


def _all_plan_rows(
    conn: sqlite3.Connection,
    user_id: str | None,
    *,
    include_inactive: bool = False,
) -> tuple[list[dict[str, Any]], LearningUnitSelection]:
    active_filter = "" if include_inactive else "AND learning_daily_plan_items.is_active = 1"
    rows = conn.execute(
        f"""SELECT learning_daily_plan_items.item_id, learning_daily_plan_items.plan_kind,
                  learning_daily_plan_items.position,
                  learning_daily_plan_items.prompt_count,
                  learning_daily_plan_items.planned_skills,
                  learning_daily_plan_items.extra_skills,
                  learning_daily_plan_items.is_active,
                  learning_daily_plan_items.is_extra,
                  learning_items.*
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = study_day()
             AND learning_items.user_id IS ?
             {active_filter}
           ORDER BY learning_daily_plan_items.plan_kind ASC,
                    learning_daily_plan_items.position ASC,
                    learning_items.created_at ASC""",
        (_user_scope(user_id), user_id),
    ).fetchall()
    raw_items = [dict(row) for row in rows]
    selection = LearningUnitSelection(conn, raw_items)
    items = _decorate_items(conn, raw_items, user_id, selection=selection)
    return items, selection


def _plan_rows(
    conn: sqlite3.Connection,
    user_id: str | None,
    kind: str,
    *,
    include_inactive: bool = False,
    exclude_extra: bool = False,
) -> list[dict[str, Any]]:
    active_filter = "" if include_inactive else "AND learning_daily_plan_items.is_active = 1"
    extra_filter = "AND learning_daily_plan_items.is_extra = 0" if exclude_extra else ""
    rows = conn.execute(
        f"""SELECT learning_daily_plan_items.item_id, learning_daily_plan_items.plan_kind,
                  learning_daily_plan_items.position,
                  learning_daily_plan_items.prompt_count,
                  learning_daily_plan_items.planned_skills,
                  learning_daily_plan_items.extra_skills,
                  learning_daily_plan_items.is_active,
                  learning_daily_plan_items.is_extra,
                  learning_items.*
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = study_day()
             AND learning_daily_plan_items.plan_kind = ?
             AND learning_items.user_id IS ?
             {active_filter}
             {extra_filter}
           ORDER BY learning_daily_plan_items.position ASC, learning_items.created_at ASC""",
        (_user_scope(user_id), kind, user_id),
    ).fetchall()
    items = _decorate_items(conn, rows, user_id)
    if exclude_extra:
        return _strip_extra_skills(items)
    return items


@study_operation()
def scheduled_skills_for_item(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
    kind: str | None = None,
) -> list[str]:
    kind_filter = " AND plan_kind = ?" if kind else ""
    params: tuple[Any, ...] = (_user_scope(user_id), item_id)
    if kind:
        params = (*params, kind)
    row = conn.execute(
        f"""SELECT planned_skills FROM learning_daily_plan_items
            WHERE user_scope = ? AND plan_date = study_day()
              AND item_id = ? AND is_active = 1{kind_filter}
            LIMIT 1""",
        params,
    ).fetchone()
    return _decode_planned_skills(row["planned_skills"]) if row else []


@study_operation()
def scheduled_kind_for_item(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
) -> str | None:
    row = conn.execute(
        """SELECT plan_kind FROM learning_daily_plan_items
            WHERE user_scope = ? AND plan_date = study_day()
              AND item_id = ? AND is_active = 1
            LIMIT 1""",
        (_user_scope(user_id), item_id),
    ).fetchone()
    return str(row["plan_kind"]) if row else None


def _decorate_items(
    conn: sqlite3.Connection,
    rows: list[sqlite3.Row] | list[dict[str, Any]],
    user_id: str | None,
    *,
    selection: LearningUnitSelection | None = None,
) -> list[dict[str, Any]]:
    """Decorate plan rows using a bounded number of reads for the whole batch."""
    items = [row if isinstance(row, dict) else dict(row) for row in rows]
    if not items:
        return []

    item_ids = list(dict.fromkeys(item["id"] for item in items))
    states_by_item: dict[str, dict[str, dict[str, Any]]] = {}
    scores_by_item: dict[str, dict[str, int]] = {}
    video_contexts_by_item: dict[str, list[dict[str, Any]]] = {}
    # Keep each IN clause below SQLite's commonly configured bind-variable limit.
    for start in range(0, len(item_ids), 500):
        item_id_batch = item_ids[start:start + 500]
        placeholders = ",".join("?" for _ in item_id_batch)
        state_rows = conn.execute(
            f"""SELECT item_id, skill, score, review_count, retrieval_count, mistake_count,
                       lapse_count, consecutive_successes, last_result, last_interval_days,
                       next_practice_focus, last_reviewed_at, linked_review_count, next_review_at
                FROM item_skill_states
                WHERE item_id IN ({placeholders}) AND skill IN ({','.join('?' for _ in SKILLS)})
                ORDER BY item_id, skill""",
            [*item_id_batch, *SKILLS],
        ).fetchall()
        for row in state_rows:
            state = dict(row)
            item_id = str(state.pop("item_id"))
            skill = state["skill"]
            states_by_item.setdefault(item_id, {})[skill] = state
            scores_by_item.setdefault(item_id, {})[skill] = int(state.get("score") or 0)

        context_rows = conn.execute(
            f"""SELECT video_contexts.item_id, video_contexts.video_id,
                      learning_sets.name AS video_title, video_contexts.sentence,
                      video_contexts.start_seconds, learning_sets.replay_available
               FROM video_contexts
               JOIN learning_sets ON learning_sets.id = video_contexts.learning_set_id
               WHERE video_contexts.item_id IN ({placeholders})
                 AND video_contexts.owner_scope = ?
               ORDER BY video_contexts.item_id, video_contexts.start_seconds,
                        video_contexts.created_at""",
            [*item_id_batch, learning_sets_service.user_scope(user_id)],
        ).fetchall()
        for row in context_rows:
            context = dict(row)
            item_id = str(context.pop("item_id"))
            context["replay_available"] = bool(context["replay_available"])
            video_contexts_by_item.setdefault(item_id, []).append(context)

    if selection is None:
        selection = LearningUnitSelection(conn, items)
    for item in items:
        item_id = str(item["id"])
        items_service.selected_practice_skills(item)
        states = states_by_item.get(item_id, {})
        for state in states.values():
            if int(state.get("review_count") or 0) == 0 and int(state.get("linked_review_count") or 0) == 0:
                state["next_review_at"] = None
        ordered_states = [states[skill] for skill in SKILLS if skill in states]
        item["skills"] = {skill: scores_by_item.get(item_id, {}).get(skill, 0) for skill in SKILLS}
        item["skill_states"] = ordered_states
        item["next_review_at"] = min(
            (
                state["next_review_at"] for state in ordered_states
                if (int(state.get("review_count") or 0) > 0
                    or int(state.get("linked_review_count") or 0) > 0)
                and state.get("next_review_at")
            ),
            default=None,
        )
        item["video_contexts"] = video_contexts_by_item.get(item_id, [])
        item["due_skills"] = selection.due_skills_for(item)
        item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
        item["planned_skills"] = _decode_planned_skills(item.get("planned_skills"))
        item["extra_skills"] = _decode_planned_skills(item.get("extra_skills"))
        for key in (
            "mastery_score", "memory_interval_step", "memory_next_review_at",
            "memory_last_result", "memory_last_reviewed_at", "memory_review_count",
        ):
            item.pop(key, None)
        parse_item_phonetic_parts(item)
    legacy_items = [item for item in items if item.get("plan_kind") and not item["planned_skills"]]
    for item in legacy_items:
        item["planned_skills"] = selection.forms_for(item, item["plan_kind"])
    return items


def _insert_plan_items_batch(
    conn: sqlite3.Connection,
    user_id: str | None,
    entries: list[tuple[str, str, int, bool, list[str], list[str] | None]],
) -> None:
    if not entries:
        return
    scope = _user_scope(user_id)
    plan_date = conn.execute("SELECT study_day()").fetchone()[0]
    rows: list[tuple[Any, ...]] = []
    for item_id, kind, position, is_extra, skills, extra_skills in entries:
        planned_skills = _decode_planned_skills(skills)
        planned_extra_skills = (
            _decode_planned_skills(extra_skills)
            if extra_skills is not None
            else planned_skills if is_extra else []
        )
        planned_extra_skills = [skill for skill in planned_extra_skills if skill in planned_skills]
        rows.append((
            scope,
            plan_date,
            item_id,
            kind,
            position,
            len(planned_skills),
            json.dumps(planned_skills),
            json.dumps(planned_extra_skills),
            int(is_extra),
        ))
    for start in range(0, len(rows), 100):
        batch = rows[start:start + 100]
        values = ",".join("(?,?,?,?,?,?,?,?,1,?)" for _ in batch)
        params = [value for row in batch for value in row]
        conn.execute(
            f"""INSERT INTO learning_daily_plan_items
               (user_scope, plan_date, item_id, plan_kind, position, prompt_count, planned_skills, extra_skills, is_active, is_extra)
               VALUES {values}
               ON CONFLICT(user_scope, plan_date, item_id, plan_kind)
               DO UPDATE SET position = excluded.position, prompt_count = excluded.prompt_count,
                             planned_skills = excluded.planned_skills, extra_skills = excluded.extra_skills,
                             is_active = 1,
                             is_extra = excluded.is_extra""",
            params,
        )


def _insert_plan_item(
    conn: sqlite3.Connection,
    user_id: str | None,
    item_id: str,
    kind: str,
    position: int,
    *,
    is_extra: bool = False,
    item: dict[str, Any] | None = None,
    skills: list[str] | None = None,
    extra_skills: list[str] | None = None,
) -> None:
    if item is None:
        item_row = conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone()
        item = dict(item_row) if item_row else None
    planned_skills = _decode_planned_skills(
        skills if skills is not None else practice_service.forms_for_learning_unit(conn, item, kind)
        if item else []
    )
    planned_extra_skills = (
        _decode_planned_skills(extra_skills)
        if extra_skills is not None
        else planned_skills if is_extra else []
    )
    planned_extra_skills = [skill for skill in planned_extra_skills if skill in planned_skills]
    prompt_count = len(planned_skills)
    conn.execute(
        """INSERT INTO learning_daily_plan_items
           (user_scope, plan_date, item_id, plan_kind, position, prompt_count, planned_skills, extra_skills, is_active, is_extra)
           VALUES (?, study_day(), ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(user_scope, plan_date, item_id, plan_kind)
           DO UPDATE SET position = excluded.position, prompt_count = excluded.prompt_count,
                         planned_skills = excluded.planned_skills, extra_skills = excluded.extra_skills,
                         is_active = 1,
                         is_extra = excluded.is_extra""",
        (
            _user_scope(user_id),
            item_id,
            kind,
            position,
            prompt_count,
            json.dumps(planned_skills),
            json.dumps(planned_extra_skills),
            int(is_extra),
        ),
    )


def _started_new_items_today(conn: sqlite3.Connection, user_id: str | None) -> set[str]:
    rows = conn.execute(
        """SELECT DISTINCT learning_items.id
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = study_day()
             AND learning_daily_plan_items.plan_kind = 'new'
             AND learning_daily_plan_items.is_extra = 0
             AND learning_daily_plan_items.is_active = 1
             AND learning_items.user_id IS ?
             AND learning_items.started_at IS NOT NULL
             AND study_day(learning_items.started_at) = study_day()""",
        (_user_scope(user_id), user_id),
    ).fetchall()
    return {row["id"] for row in rows}


def _fill_new_plan(
    conn: sqlite3.Connection,
    user_id: str | None,
    learning_set_ids: list[str],
    limit: int,
    intake_results: list[dict[str, Any]] | None = None,
    *,
    is_extra: bool = False,
) -> None:
    existing = _plan_rows(conn, user_id, "new", exclude_extra=not is_extra)
    existing_units = _planned_unit_count(existing)
    remaining_units = max(0, limit - existing_units)
    if remaining_units == 0:
        return
    selected_ids = {item["id"] for item in existing}
    candidates = [
        item for item in _new_item_candidates(conn, user_id, learning_set_ids)
        if item["id"] not in selected_ids and practice_ready(item)
    ]
    additions: list[tuple[str, list[str]]] = []
    selection = LearningUnitSelection(conn, candidates)
    for item in candidates:
        forms = selection.forms_for(item, "new")
        selected_forms = forms[:remaining_units]
        if not selected_forms:
            continue
        additions.append((item["id"], selected_forms))
        selected_ids.add(item["id"])
        remaining_units -= len(selected_forms)
        if remaining_units == 0:
            break

    if remaining_units > 0:
        selected_terms = {
            normalize_term(item["text"])
            for item in [*existing, *[item for item in candidates if practice_ready(item)]]
        }
        target_count = max(remaining_units * 4, remaining_units)
        entries_to_materialize: list[dict[str, Any]] = []
        existing_items_by_term: dict[str, dict[str, Any]] = {}
        for page in learning_sets_service.iter_unmaterialized_plan_entries(
            conn,
            learning_set_ids,
            user_id,
            page_size=max(target_count * 3, 120),
        ):
            page_existing = learning_sets_service.find_user_items_by_terms(
                conn,
                user_id,
                [entry["normalized_text"] for entry in page],
            )
            existing_items_by_term.update(page_existing)
            for entry in page:
                term = entry["normalized_text"]
                if term in selected_terms or not _in_practice_scope(conn, entry["text"]):
                    continue
                selected_terms.add(term)
                current_item = page_existing.get(term)
                if current_item and (
                    current_item.get("started_at")
                    or current_item.get("status") == "archived"
                    or current_item.get("priority") == "skip"
                ):
                    continue
                entries_to_materialize.append(entry)
                if len(entries_to_materialize) >= target_count:
                    break
            if len(entries_to_materialize) >= target_count:
                break

        # Commit plan-state updates before batched dictionary lookup and the
        # per-item intake transactions.
        conn.commit()
        lookup_terms = [
            (entry["text"], entry.get("item_type") or "word")
            for entry in entries_to_materialize
            if items_service.meaning_is_missing(entry.get("meaning_zh"))
        ]
        lookups = lookup_missing_meanings(conn, lookup_terms) if lookup_terms else {}

        def lookup_adapter(text: str, _item_type: str) -> dict[str, Any] | None:
            return lookups.get(normalize_term(text))

        for entry in entries_to_materialize:
            if remaining_units <= 0:
                break
            existing_item = existing_items_by_term.get(entry["normalized_text"])
            try:
                item = learning_sets_service.materialize_entry(
                    conn,
                    entry,
                    user_id,
                    lookup_adapter=lookup_adapter,
                )
            except Exception:
                if intake_results is not None:
                    intake_results.append({"text": entry["text"], "result": "failed", "needs_definition": True})
                continue
            if intake_results is not None:
                intake_results.append({
                    "id": item["id"],
                    "text": item["text"],
                    "result": "reused" if existing_item else "created",
                    "needs_definition": item.get("needs_definition", True),
                })
            if not practice_ready(item) or item["id"] in selected_ids:
                continue
            forms = LearningUnitSelection(conn, [item]).forms_for(item, "new")
            selected_forms = forms[:remaining_units]
            if not selected_forms:
                continue
            selected_ids.add(item["id"])
            additions.append((item["id"], selected_forms))
            remaining_units -= len(selected_forms)

    _insert_plan_items_batch(
        conn,
        user_id,
        [
            (item_id, "new", position, is_extra, skills, None)
            for position, (item_id, skills) in enumerate(additions, start=len(existing))
        ],
    )


def _review_candidates(
    conn: sqlite3.Connection,
    user_id: str | None,
    excluded_ids: set[str],
    now: str,
) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT learning_items.*
           FROM learning_items
           WHERE user_id IS ? AND started_at IS NOT NULL
             AND status != 'archived' AND priority != 'skip'
             AND trim(COALESCE(meaning_zh, '')) != ''
             AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
           ORDER BY created_at ASC, rowid ASC""",
        (user_id,),
    ).fetchall()
    now_value = parse_iso(now)
    if not rows or not now_value:
        return []

    state_rows = conn.execute(
        """SELECT item_skill_states.item_id, item_skill_states.skill,
                  item_skill_states.score, item_skill_states.review_count,
                  item_skill_states.linked_review_count, item_skill_states.next_review_at
           FROM item_skill_states
           JOIN learning_items ON learning_items.id = item_skill_states.item_id
             AND learning_items.user_id IS item_skill_states.user_id
           WHERE learning_items.user_id IS ? AND learning_items.started_at IS NOT NULL
             AND learning_items.status != 'archived' AND learning_items.priority != 'skip'
             AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
             AND learning_items.meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')""",
        (user_id,),
    ).fetchall()
    states_by_item: dict[str, dict[str, dict[str, Any]]] = {}
    for state_row in state_rows:
        item_id = str(state_row["item_id"])
        state = row_to_dict(state_row)
        states_by_item.setdefault(item_id, {})[state["skill"]] = state

    practice_scope_terms = None
    if deps.practice_item_scope() == "cet4_6_only":
        practice_scope_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4-6'")
        }
    selection = LearningUnitSelection(conn, [dict(row) for row in rows], now_value)
    candidates: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item_id = str(item["id"])
        if item_id in excluded_ids:
            continue
        started_at = parse_iso(item.get("started_at"))
        skill_states = states_by_item.get(item_id, {})
        item["skills"] = selection.scores_for(item)
        unpracticed_video_forms = selection.unpracticed_video_skills(item)
        if started_at and study_day(started_at) == study_day(now_value) and not unpracticed_video_forms:
            continue
        if practice_scope_terms is not None and normalize_term(item["text"]) not in practice_scope_terms:
            continue
        due_skills = selection.due_skills_for(item)
        if not due_skills and not unpracticed_video_forms:
            continue
        due_dates = [parse_iso(skill_states[skill]["next_review_at"]) for skill in due_skills]
        item["due_skills"] = due_skills
        item["due_at"] = min(due_dates) if due_dates else now_value
        item["overdue_days"] = max(
            (overdue_study_days(skill_states[skill]["next_review_at"], now_value) for skill in due_skills),
            default=0,
        )
        item["high_risk"] = item["overdue_days"] >= 3
        item["available_skills"] = selection.forms_for(item, "review")
        candidates.append(item)
    random.shuffle(candidates)

    return candidates


def _fill_review_plan(conn: sqlite3.Connection, user_id: str | None, limit: int) -> None:
    new_ids = {item["id"] for item in _plan_rows(conn, user_id, "new")}
    existing = _plan_rows(conn, user_id, "review")
    existing = _take_plan_units(existing, limit)
    for position, item in enumerate(existing):
        _set_plan_item_skills(conn, user_id, item["id"], "review", item["planned_skills"])
        item["position"] = position
    remaining_units = max(0, limit - _planned_unit_count(existing))
    if remaining_units == 0:
        return
    selected_ids = {item["id"] for item in existing}
    excluded = new_ids | selected_ids
    now = current_time().isoformat()
    for candidate in _review_candidates(conn, user_id, excluded, now):
        if remaining_units <= 0:
            break
        forms = candidate["available_skills"]
        selected_forms = forms[:remaining_units]
        if not selected_forms:
            continue
        _insert_plan_item(
            conn,
            user_id,
            candidate["id"],
            "review",
            len(existing),
            item=candidate,
            skills=selected_forms,
        )
        existing.append({"id": candidate["id"], "planned_skills": selected_forms})
        remaining_units -= len(selected_forms)


def _today_task_item_states(
    conn: sqlite3.Connection,
    user_id: str | None,
) -> tuple[set[tuple[str, str, str]], set[tuple[str, str, str]], set[tuple[str, str, str]]]:
    rows = conn.execute(
        """SELECT practice_tasks.item_id,
                  practice_tasks.skill,
                  learning_daily_plan_items.plan_kind,
                  COUNT(*) AS task_count,
                  SUM(CASE WHEN practice_tasks.status = 'pending' THEN 1 ELSE 0 END) AS pending_count
           FROM learning_daily_plan_tasks
           JOIN practice_tasks ON practice_tasks.id = learning_daily_plan_tasks.task_id
           JOIN learning_daily_plan_items
             ON learning_daily_plan_items.user_scope = learning_daily_plan_tasks.user_scope
            AND learning_daily_plan_items.plan_date = learning_daily_plan_tasks.plan_date
            AND learning_daily_plan_items.item_id = practice_tasks.item_id
           WHERE learning_daily_plan_tasks.user_scope = ?
             AND learning_daily_plan_tasks.plan_date = study_day()
           GROUP BY practice_tasks.item_id, practice_tasks.skill, learning_daily_plan_items.plan_kind""",
        (_user_scope(user_id),),
    ).fetchall()
    attempted_ids = {
        (row["item_id"], row["skill"], row["plan_kind"])
        for row in rows
        if int(row["task_count"] or 0) > int(row["pending_count"] or 0)
    }
    completed_ids = {
        (row["item_id"], row["skill"], row["plan_kind"])
        for row in rows
        if int(row["task_count"] or 0) > 0 and int(row["pending_count"] or 0) == 0
    }
    pending_ids = {
        (row["item_id"], row["skill"], row["plan_kind"])
        for row in rows
        if int(row["pending_count"] or 0) > 0
    }
    return attempted_ids, completed_ids, pending_ids


def _rebuild_daily_plan(
    conn: sqlite3.Connection,
    user_id: str | None,
    settings: dict[str, Any],
    state: sqlite3.Row,
    intake_results: list[dict[str, Any]] | None = None,
    *,
    refill_customized_new: bool = False,
) -> None:
    scope = _user_scope(user_id)
    new_count = max(0, int(settings["daily_new_limit"]))
    review_count = max(0, int(settings["daily_review_limit"]))
    customized_new = bool(state["new_is_customized"])
    all_plan_items, _ = _all_plan_rows(conn, user_id, include_inactive=True)
    all_previous_new = _strip_extra_skills([
        item for item in all_plan_items if item["plan_kind"] == "new" and not item.get("is_extra")
    ])
    previous_new = [item for item in all_previous_new if item.get("is_active")]
    if previous_new:
        selected_terms = learning_sets_service.terms_in_sets(
            conn,
            settings["selected_learning_set_ids"],
            user_id,
            [item["text"] for item in previous_new],
        )
        selected_previous_new = [
            item for item in previous_new if normalize_term(item["text"]) in selected_terms
        ]
    else:
        selected_previous_new = []
    all_previous_reviews = _strip_extra_skills([
        item for item in all_plan_items if item["plan_kind"] == "review" and not item.get("is_extra")
    ])
    previous_reviews = [item for item in all_previous_reviews if item.get("is_active")]
    previous_extra_reviews = []
    for item in all_plan_items:
        if item["plan_kind"] != "review":
            continue
        extra_skills = item["planned_skills"] if item.get("is_extra") else item["extra_skills"]
        if extra_skills and item.get("is_active"):
            previous_extra_reviews.append({
                **item,
                "planned_skills": extra_skills,
                "extra_skills": extra_skills,
            })
    has_active_extra_rows = any(item.get("is_active") and item.get("is_extra") for item in all_plan_items)
    attempted_ids, completed_ids, pending_ids = _today_task_item_states(conn, user_id)
    started_today_ids = _started_new_items_today(conn, user_id)
    active_units = attempted_ids | completed_ids | pending_ids

    preserved_new = [
        item
        for item in all_previous_new
        if any((item["id"], skill, "new") in active_units for skill in item["planned_skills"])
        or (item["is_active"] and item["id"] in started_today_ids)
    ]
    preserved_new_units = _planned_unit_count(preserved_new)
    new_count = max(new_count, preserved_new_units)
    preserved_new_ids = {item["id"] for item in preserved_new}
    manually_selected_new = [
        item for item in selected_previous_new if item["id"] not in preserved_new_ids
    ] if customized_new else []
    previously_planned_new = [
        item
        for item in selected_previous_new
        if item["id"] not in preserved_new_ids and not item.get("started_at")
    ] if not customized_new else []
    new_slots = max(0, new_count - preserved_new_units)
    retained_new = [
        *preserved_new,
        *_take_plan_units([*manually_selected_new, *previously_planned_new], new_slots),
    ]

    conn.execute(
        """UPDATE learning_daily_plan_items SET is_active = 0
           WHERE user_scope = ? AND plan_date = study_day()
             AND plan_kind = 'new' AND is_extra = 0""",
        (scope,),
    )
    _insert_plan_items_batch(
        conn,
        user_id,
        [
            (item["id"], "new", position, False, item["planned_skills"], None)
            for position, item in enumerate(retained_new)
        ],
    )

    should_fill_new = not customized_new or refill_customized_new
    if should_fill_new and _planned_unit_count(retained_new) <= new_count:
        _fill_new_plan(
            conn,
            user_id,
            settings["selected_learning_set_ids"],
            new_count,
            intake_results,
        )
    selected_new = _plan_rows(conn, user_id, "new", exclude_extra=True)
    selected_new_ids = {item["id"] for item in selected_new}

    preserved_reviews = [
        item
        for item in all_previous_reviews
        if any((item["id"], skill, "review") in active_units for skill in item["planned_skills"])
    ]
    preserved_review_units = _planned_unit_count(preserved_reviews)
    review_count = max(review_count, preserved_review_units)
    preserved_review_ids = {item["id"] for item in preserved_reviews}
    review_slots = max(0, review_count - preserved_review_units)
    due_reviews = _review_candidates(
        conn,
        user_id,
        selected_new_ids,
        current_time().isoformat(),
    )
    due_by_id = {item["id"]: item for item in due_reviews}
    selected_reviews = []
    for item in preserved_reviews:
        candidate = due_by_id.pop(item["id"], None)
        planned_skills = list(item["planned_skills"])
        if candidate is not None and review_slots > 0:
            additional_skills = [
                skill for skill in candidate["available_skills"]
                if skill not in planned_skills
            ][:review_slots]
            planned_skills.extend(additional_skills)
            review_slots -= len(additional_skills)
        selected_reviews.append({**item, "planned_skills": planned_skills})

    ordered_reviews = []
    for item in previous_reviews:
        candidate = due_by_id.pop(item["id"], None)
        if candidate is not None and item["id"] not in preserved_review_ids:
            ordered_reviews.append(candidate)
    ordered_reviews.extend(due_by_id.values())
    for item in ordered_reviews:
        if review_slots <= 0:
            continue
        forms = item["available_skills"]
        chosen = forms[:review_slots]
        if chosen:
            selected_reviews.append({**item, "planned_skills": chosen})
            review_slots -= len(chosen)

    conn.execute(
        """UPDATE learning_daily_plan_items SET is_active = 0
           WHERE user_scope = ? AND plan_date = study_day()
             AND plan_kind = 'review' AND is_extra = 0""",
        (scope,),
    )
    _insert_plan_items_batch(
        conn,
        user_id,
        [
            (item["id"], "review", position, False, item["planned_skills"], None)
            for position, item in enumerate(selected_reviews)
        ],
    )

    if has_active_extra_rows:
        conn.execute(
            """UPDATE learning_daily_plan_items SET is_active = 0
               WHERE user_scope = ? AND plan_date = study_day()
                 AND plan_kind = 'new' AND is_extra = 1""",
            (scope,),
        )
        conn.execute(
            """UPDATE learning_daily_plan_items SET is_active = 0
               WHERE user_scope = ? AND plan_date = study_day()
                 AND plan_kind = 'review' AND is_extra = 1""",
            (scope,),
        )
    if previous_extra_reviews:
        current_regular_reviews = {
            item["id"]: {**item, "position": position}
            for position, item in enumerate(selected_reviews)
        }
        current_due_reviews = {
            item["id"]: item
            for item in _review_candidates(
                conn,
                user_id,
                selected_new_ids,
                current_time().isoformat(),
            )
        }
        next_extra_position = len(selected_reviews)
        extra_batch: list[tuple[str, str, int, bool, list[str], list[str] | None]] = []
        for item in previous_extra_reviews:
            candidate = current_due_reviews.get(item["id"])
            currently_due = set(candidate["available_skills"]) if candidate else set()
            keep_skills = [
                skill for skill in item["planned_skills"]
                if (item["id"], skill, "review") in active_units or skill in currently_due
            ]
            if not keep_skills:
                continue
            regular_item = current_regular_reviews.get(item["id"])
            regular_skills = _decode_planned_skills(regular_item.get("planned_skills")) if regular_item else []
            retained_extra_skills = [skill for skill in keep_skills if skill not in regular_skills]
            if not retained_extra_skills:
                continue
            combined_skills = [*regular_skills, *retained_extra_skills]
            position = int(regular_item["position"]) if regular_item else next_extra_position
            if regular_item is None:
                next_extra_position += 1
            extra_batch.append((
                item["id"],
                "review",
                position,
                regular_item is None,
                combined_skills,
                retained_extra_skills,
            ))
        _insert_plan_items_batch(conn, user_id, extra_batch)


def _current_plan_version(conn: sqlite3.Connection, user_id: str | None) -> bool:
    state = conn.execute(
        "SELECT input_version, next_refresh_at FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = study_day()",
        (_user_scope(user_id),),
    ).fetchone()
    return bool(state and state["input_version"] == input_version(conn, user_id)
                and (not state["next_refresh_at"] or state["next_refresh_at"] > current_time().isoformat()))


@study_operation()
def ensure_daily_plan(
    conn: sqlite3.Connection,
    user_id: str | None,
    intake_results: list[dict[str, Any]] | None = None,
    *,
    refill_customized_new: bool = False,
) -> dict[str, Any]:
    if not refill_customized_new and _current_plan_version(conn, user_id):
        return get_settings(conn, user_id, initialize=False)
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    # Another request may have refreshed the plan while this request waited.
    if not refill_customized_new and _current_plan_version(conn, user_id):
        return get_settings(conn, user_id, initialize=False)
    settings = get_settings(conn, user_id)
    scope = _user_scope(user_id)
    conn.execute(
        """INSERT OR IGNORE INTO learning_daily_plan_state
           (user_scope, plan_date, new_is_customized)
           VALUES (?, study_day(), 0)""", (scope,),
    )
    state = conn.execute(
        "SELECT new_is_customized FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = study_day()",
        (scope,),
    ).fetchone()
    _rebuild_daily_plan(conn, user_id, settings, state, intake_results,
                        refill_customized_new=refill_customized_new)
    next_due = conn.execute(
        """SELECT MIN(item_skill_states.next_review_at) FROM item_skill_states
           JOIN learning_items ON learning_items.id = item_skill_states.item_id
           WHERE learning_items.user_id IS ? AND learning_items.started_at IS NOT NULL
             AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0)
             AND item_skill_states.next_review_at > ?""", (user_id, current_time().isoformat()),
    ).fetchone()[0]
    conn.execute(
        """UPDATE learning_daily_plan_state SET input_version = ?, next_refresh_at = ?
           WHERE user_scope = ? AND plan_date = study_day()""",
        (input_version(conn, user_id), next_due, scope),
    )
    return settings


@study_operation()
def add_unscheduled_due_reviews(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    started = time.perf_counter()
    phase_started = started
    phase_durations_ms: dict[str, float] = {}

    ensure_daily_plan(conn, user_id)
    now = time.perf_counter()
    phase_durations_ms["ensure_daily_plan"] = (now - phase_started) * 1000

    phase_started = now
    scheduled_new_ids = {item["id"] for item in _plan_rows(conn, user_id, "new")}
    scheduled_reviews = {
        item["id"]: item for item in _plan_rows(conn, user_id, "review")
    }
    scheduled_review_ids = set(scheduled_reviews)
    now = time.perf_counter()
    phase_durations_ms["load_scheduled_items"] = (now - phase_started) * 1000

    phase_started = now
    candidates = _review_candidates(
        conn,
        user_id,
        scheduled_new_ids,
        current_time().isoformat(),
    )
    now = time.perf_counter()
    phase_durations_ms["find_due_candidates"] = (now - phase_started) * 1000

    phase_started = now
    added_unit_count = 0
    next_position = len(scheduled_review_ids)
    insert_batch: list[tuple[str, str, int, bool, list[str], list[str] | None]] = []
    for item in candidates:
        skills = item["available_skills"]
        scheduled = scheduled_reviews.get(item["id"])
        current_skills = _decode_planned_skills(scheduled.get("planned_skills")) if scheduled else []
        missing_skills = [skill for skill in skills if skill not in current_skills]
        if not missing_skills:
            continue
        combined_skills = [*current_skills, *missing_skills]
        existing_extra_skills = _decode_planned_skills(scheduled.get("extra_skills")) if scheduled else []
        is_extra = not scheduled or bool(scheduled.get("is_extra"))
        extra_skills = (
            combined_skills
            if is_extra
            else list(dict.fromkeys([*existing_extra_skills, *missing_skills]))
        )
        position = int(scheduled["position"]) if scheduled else next_position
        insert_batch.append((
            item["id"],
            "review",
            position,
            is_extra,
            combined_skills,
            extra_skills,
        ))
        added_unit_count += len(missing_skills)
        if not scheduled:
            next_position += 1
    _insert_plan_items_batch(conn, user_id, insert_batch)
    now = time.perf_counter()
    phase_durations_ms["insert_reviews"] = (now - phase_started) * 1000

    phase_started = now
    plan = get_plan(conn, user_id)
    finished = time.perf_counter()
    phase_durations_ms["get_plan"] = (finished - phase_started) * 1000
    log_slow_request_phases(
        "add_unscheduled_reviews",
        phase_durations_ms,
        (finished - started) * 1000,
    )
    return {"added_review_count": added_unit_count, "plan": plan}


@study_operation()
def update_plan(
    conn: sqlite3.Connection,
    payload: LearningPlanSelection,
    user_id: str | None,
) -> dict[str, Any]:
    settings = get_settings(conn, user_id)
    if payload.selected_learning_set_ids is not None:
        settings = update_settings(
            conn,
            LearningSettingsUpdate(selected_learning_set_ids=payload.selected_learning_set_ids),
            user_id,
        )
    elif payload.book_id and payload.book_id != settings["selected_book_id"]:
        settings = update_settings(conn, LearningSettingsUpdate(selected_book_id=payload.book_id), user_id)
    if payload.new_item_ids is None:
        return get_plan(conn, user_id)
    ensure_daily_plan(conn, user_id)
    settings = get_settings(conn, user_id)
    item_ids = list(dict.fromkeys(payload.new_item_ids))
    new_item_limit = int(settings["daily_new_limit"])
    eligible_items = {
        item["id"]: item
        for item in _new_item_candidates(conn, user_id, settings["selected_learning_set_ids"])
        if practice_ready(item)
    }
    existing_rows = _plan_rows(conn, user_id, "new", include_inactive=True, exclude_extra=True)
    enabled_skills = deps.mixed_practice_skills()
    progressive = deps.progressive_practice_settings()
    for item in existing_rows:
        if (
            item.get("started_at")
            and item.get("status") != "archived"
            and item.get("priority") != "skip"
            and practice_ready(item)
            and _in_practice_scope(conn, item["text"])
            and any(is_skill_unlocked(skill, item.get("skills", {}), progressive) for skill in enabled_skills)
        ):
            eligible_items[item["id"]] = item
    if any(item_id not in eligible_items for item_id in item_ids):
        raise ValueError("learning item is not waiting")
    attempted_units, completed_units, _pending_units = _today_task_item_states(conn, user_id)
    protected_units = {
        unit for unit in attempted_units | completed_units
        if unit[2] == "new"
    } if item_ids else set()
    protected_by_id: dict[str, set[str]] = {}
    for item_id, skill, _kind in protected_units:
        protected_by_id.setdefault(item_id, set()).add(skill)
    protected_ids = set(protected_by_id)
    effective_new_item_limit = max(new_item_limit, len(protected_units))
    remaining_units = max(0, effective_new_item_limit - len(protected_units))
    selected_skills_by_id: dict[str, list[str]] = {
        item_id: sorted(skills, key=SKILLS.index)
        for item_id, skills in protected_by_id.items()
    }
    selection = LearningUnitSelection(conn, [eligible_items[item_id] for item_id in item_ids])
    for item_id in item_ids:
        if item_id in protected_ids:
            continue
        forms = selection.forms_for(eligible_items[item_id], "new")
        selected = forms[:remaining_units]
        if selected:
            selected_skills_by_id[item_id] = selected
            remaining_units -= len(selected)
        elif forms:
            raise ValueError("daily new limit would be exceeded by started learning units")
    selected_ids = protected_ids | set(selected_skills_by_id)
    scope = _user_scope(user_id)
    conn.execute(
        f"""UPDATE learning_daily_plan_items SET is_active = 0
            WHERE user_scope = ? AND plan_date = study_day() AND plan_kind = 'new' AND is_extra = 0
              AND item_id NOT IN ({','.join('?' for _ in selected_ids) if selected_ids else "'__none__'"})""",
        [scope, *selected_ids],
    )
    ordered_ids = [item_id for item_id in item_ids if item_id in selected_skills_by_id]
    ordered_ids.extend(item_id for item_id in protected_ids if item_id not in ordered_ids)
    for position, item_id in enumerate(ordered_ids):
        _insert_plan_item(
            conn,
            user_id,
            item_id,
            "new",
            position,
            skills=selected_skills_by_id[item_id],
        )
    conn.execute(
        """INSERT INTO learning_daily_plan_state (user_scope, plan_date, new_is_customized, input_version)
           VALUES (?, study_day(), 1, ?)
           ON CONFLICT(user_scope, plan_date) DO UPDATE SET new_is_customized = 1, input_version = excluded.input_version""",
        (scope, input_version(conn, user_id)),
    )
    return get_plan(conn, user_id)


def _progress_summary(
    conn: sqlite3.Connection,
    user_id: str | None,
    *,
    settings: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return _stored_today_summary(conn, user_id, 0, 0)["plan_progress"]


@config.cache_env_file_reads
@study_operation()
def get_plan(
    conn: sqlite3.Connection,
    user_id: str | None,
    *,
    release_write_lock: bool = False,
) -> dict[str, Any]:
    intake_results: list[dict[str, Any]] = []
    started_transaction = not conn.in_transaction
    settings = ensure_daily_plan(conn, user_id, intake_results)
    if release_write_lock and started_transaction:
        conn.commit()
        conn.execute("BEGIN")
    all_plan_items, plan_selection = _all_plan_rows(conn, user_id, include_inactive=True)
    new_items = [item for item in all_plan_items if item["plan_kind"] == "new" and item.get("is_active")]
    historical_new_items = _strip_extra_skills([
        item for item in all_plan_items if item["plan_kind"] == "new" and not item.get("is_extra")
    ])
    review_items = [item for item in all_plan_items if item["plan_kind"] == "review" and item.get("is_active")]
    unstarted = _unstarted_items(conn, user_id, settings["selected_learning_set_ids"])
    candidates = _new_item_candidates(conn, user_id, settings["selected_learning_set_ids"], unstarted_items=unstarted)
    extra_ids = {
        item["id"]
        for item in [*new_items, *review_items]
        if item.get("is_extra")
    }
    candidates_by_id = {
        item["id"]: item for item in historical_new_items if item.get("started_at")
    }
    candidates_by_id.update({item["id"]: item for item in new_items if not item.get("is_extra")})
    candidates_by_id.update({item["id"]: item for item in candidates if item["id"] not in extra_ids})
    new_candidates = list(candidates_by_id.values())
    plan_item_ids = {item["id"] for item in all_plan_items}
    extra_candidate_items = [item for item in new_candidates if item["id"] not in plan_item_ids]
    candidate_selection = (
        LearningUnitSelection(conn, extra_candidate_items)
        if extra_candidate_items
        else None
    )
    for item in new_candidates:
        sel = plan_selection if item["id"] in plan_item_ids else candidate_selection
        assert sel is not None
        item["new_skills"] = sel.forms_for(item, "new")
    active_planned = [*new_items, *review_items]
    progress = _stored_today_summary(
        conn,
        user_id,
        0,
        0,
        settings=settings,
        planned_items=active_planned,
        selection=plan_selection,
    )["plan_progress"]
    scheduled_new_ids = {item["id"] for item in new_items}
    waiting = [
        {key: item.get(key) for key in ("id", "text", "priority", "needs_definition")}
        for item in unstarted if item["id"] not in scheduled_new_ids
    ]
    return {
        "settings": settings,
        "new_item_count": _planned_unit_count(new_items),
        "review_item_count": _planned_unit_count(review_items),
        "intake_results": intake_results,
        "new_items": new_items,
        "review_items": review_items,
        "new_candidates": new_candidates,
        "waiting_items": waiting,
        "overdue_review_count": progress["overdue_review_count"],
        "progress": progress,
    }


def _active_plan_items_with_selection(
    conn: sqlite3.Connection,
    user_id: str | None,
) -> tuple[list[dict[str, Any]], LearningUnitSelection]:
    plan_rows = conn.execute(
        """SELECT learning_daily_plan_items.item_id,
                  learning_daily_plan_items.plan_kind,
                  learning_daily_plan_items.prompt_count,
                  learning_daily_plan_items.planned_skills,
                  learning_daily_plan_items.extra_skills,
                  learning_items.*
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = study_day()
             AND learning_daily_plan_items.is_active = 1
             AND learning_items.user_id IS ?
           ORDER BY learning_daily_plan_items.plan_kind,
                    learning_daily_plan_items.position,
                    learning_items.created_at""",
        (_user_scope(user_id), user_id),
    ).fetchall()
    planned_items = [dict(row) for row in plan_rows]
    selection = LearningUnitSelection(conn, planned_items)
    for item in planned_items:
        item["skills"] = selection.scores_for(item)
        item["planned_skills"] = _decode_planned_skills(item["planned_skills"])
        item["extra_skills"] = _decode_planned_skills(item["extra_skills"])
        if not item["planned_skills"]:
            item["planned_skills"] = selection.forms_for(item, item["plan_kind"])
    return planned_items, selection


def _stored_today_summary(
    conn: sqlite3.Connection,
    user_id: str | None,
    offset: int,
    limit: int,
    *,
    settings: dict[str, Any] | None = None,
    planned_items: list[dict[str, Any]] | None = None,
    selection: LearningUnitSelection | None = None,
) -> dict[str, Any] | None:
    if planned_items is None:
        state = conn.execute(
            """SELECT 1 FROM learning_daily_plan_state
               WHERE user_scope = ? AND plan_date = study_day()""",
            (_user_scope(user_id),),
        ).fetchone()
        if not state:
            return None
        planned_items, selection = _active_plan_items_with_selection(conn, user_id)
    elif selection is None:
        selection = LearningUnitSelection(conn, planned_items)

    from api.services.learning_progress import current_time

    now = current_time()
    new_items = [item for item in planned_items if item["plan_kind"] == "new"]
    review_items = [item for item in planned_items if item["plan_kind"] == "review"]
    skill_counts = {name: 0 for name in SKILLS}
    selected_states: list[tuple[str, int]] = []
    review_count = 0
    for kind, items in (("new", new_items), ("review", review_items)):
        for item in items:
            if item.get("priority") == "skip" or not practice_service.has_practice_meaning(item):
                continue
            items_service.selected_practice_skills(item)
            forms = selection.forms_for(item, kind, planned_skills=item["planned_skills"])
            for skill in forms:
                if skill in SKILLS:
                    skill_counts[skill] += 1
                    review_count += 1
            selected_states.extend(
                (skill, int(item["skills"].get(skill, 0) or 0))
                for skill in item["practice_skills"]
            )
    skill_avg = {
        skill_name: sum(score for state_skill, score in selected_states if state_skill == skill_name)
        / max(1, sum(state_skill == skill_name for state_skill, _score in selected_states))
        for skill_name in SKILLS
    }
    weak_skill = min(
        (name for name, count in skill_counts.items() if count),
        key=lambda name: skill_avg.get(name, 0),
        default=None,
    )

    scope = _user_scope(user_id)
    scheduled_units = {
        (item["id"], skill)
        for item in [*new_items, *review_items]
        for skill in item["planned_skills"]
    }
    overdue_review_count = _stored_overdue_review_count(
        conn,
        user_id,
        scheduled_units,
        now,
    )
    task_counts = {
        (row["item_id"], row["skill"]): (int(row["task_count"] or 0), int(row["pending_count"] or 0))
        for row in conn.execute(
            """SELECT practice_tasks.item_id, practice_tasks.skill,
                      COUNT(*) AS task_count,
                      SUM(CASE WHEN practice_tasks.status = 'pending' THEN 1 ELSE 0 END) AS pending_count
               FROM learning_daily_plan_tasks
               JOIN practice_tasks ON practice_tasks.id = learning_daily_plan_tasks.task_id
               WHERE learning_daily_plan_tasks.user_scope = ?
                 AND learning_daily_plan_tasks.plan_date = study_day()
               GROUP BY practice_tasks.item_id, practice_tasks.skill""",
            (scope,),
        )
    }
    planned_ids = list(dict.fromkeys(item["id"] for item in [*new_items, *review_items]))
    planned_units = scheduled_units
    total_prompts = sum(
        max(1, task_counts.get(unit, (0, 0))[0])
        for unit in planned_units
    )
    completed_item_count = sum(
        1 for unit in planned_units
        if task_counts.get(unit, (0, 0))[0] > 0 and task_counts[unit][1] == 0
    )
    completed_prompts = 0
    if planned_ids:
        placeholders = ",".join("?" for _ in planned_ids)
        completed_result_rows = conn.execute(
            f"""SELECT practice_results.item_id, practice_results.skill
                FROM practice_results
                JOIN learning_daily_plan_tasks
                  ON learning_daily_plan_tasks.task_id = practice_results.task_id
                WHERE learning_daily_plan_tasks.user_scope = ?
                  AND learning_daily_plan_tasks.plan_date = study_day()
                  AND practice_results.item_id IN ({placeholders})""",
            [scope, *planned_ids],
        ).fetchall()
        completed_prompts = sum(
            1 for row in completed_result_rows
            if (row["item_id"], row["skill"]) in planned_units
        )
    completed_prompts = min(completed_prompts, total_prompts)
    resolved_settings = settings if settings is not None else get_settings(conn, user_id, initialize=False)
    queued_items = _waiting_item_count(
        conn,
        user_id,
        resolved_settings["selected_learning_set_ids"],
    )
    status_counts = conn.execute(
        """SELECT
             SUM(CASE WHEN started_at IS NOT NULL AND status != 'archived' AND priority != 'skip' THEN 1 ELSE 0 END) AS started_count,
             SUM(CASE WHEN status = 'reading_mastered' THEN 1 ELSE 0 END) AS mastered_count
           FROM learning_items WHERE user_id IS ?""",
        (user_id,),
    ).fetchone()
    mastered_items = int(status_counts["mastered_count"] or 0)
    progress = {
        "queued_items": queued_items,
        "started_items": int(status_counts["started_count"] or 0),
        "mastered_items": mastered_items,
        "overdue_review_count": overdue_review_count,
        "today_items": {"completed": completed_item_count, "total": len(planned_units)},
        "today_prompts": {"completed": completed_prompts, "total": total_prompts},
    }
    return {
        "review_count": review_count,
        "offset": offset,
        "limit": limit,
        "learning_count": _planned_unit_count(new_items),
        "internalized_count": mastered_items,
        "weak_skill": weak_skill,
        "skill_counts": skill_counts,
        "new_item_count": _planned_unit_count(new_items),
        "review_item_count": _planned_unit_count(review_items),
        "overdue_review_count": overdue_review_count,
        "plan_progress": progress,
        "tasks": [],
    }


@config.cache_env_file_reads
@study_operation()
def get_progress(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    settings = ensure_daily_plan(conn, user_id)
    if conn.in_transaction:
        conn.commit()
    conn.execute("BEGIN")
    summary = _stored_today_summary(conn, user_id, 0, 0, settings=settings)
    return summary["plan_progress"]


def _stored_overdue_review_count(
    conn: sqlite3.Connection,
    user_id: str | None,
    excluded_units: set[tuple[str, str]],
    now,
) -> int:
    from api.services.learning_progress import current_time

    now_value = current_time(now)
    # Restrict the batch before decoding ability states. Video items also need
    # consideration before their first direct listening/speaking review.
    rows = conn.execute(
        """SELECT * FROM learning_items
           WHERE user_id IS ? AND started_at IS NOT NULL
             AND status != 'archived' AND priority != 'skip'
             AND trim(COALESCE(meaning_zh, '')) != ''
             AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
             AND EXISTS (SELECT 1 FROM item_skill_states WHERE item_id = learning_items.id)
             AND (
               EXISTS (
                 SELECT 1 FROM item_skill_states
                 WHERE item_id = learning_items.id
                   AND (review_count > 0 OR linked_review_count > 0)
                   AND julianday(next_review_at) <= julianday(?)
               )
               OR EXISTS (
                 SELECT 1 FROM video_contexts
                 WHERE item_id = learning_items.id AND owner_scope = ?
               )
             )""",
        (user_id, now_value.isoformat(), _user_scope(user_id)),
    ).fetchall()
    items = [dict(row) for row in rows]
    if deps.practice_item_scope() == "cet4_6_only":
        cet_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4-6'")
        }
        items = [item for item in items if normalize_term(item["text"]) in cet_terms]
    selection = LearningUnitSelection(conn, items, now_value)
    current_day = study_day(now_value)
    overdue_count = 0
    for item in items:
        unpracticed_video_forms = selection.unpracticed_video_skills(item)
        started_at = parse_iso(item.get("started_at"))
        if (
            started_at
            and study_day(started_at) == current_day
            and not unpracticed_video_forms
        ):
            continue
        available = set([*selection.due_skills_for(item), *unpracticed_video_forms])
        overdue_count += sum((item["id"], skill) not in excluded_units for skill in available)
    return overdue_count


@study_operation()
def ensure_item_scheduled(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
    skill: str | None = None,
) -> bool:
    row = row_to_dict(
        conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone()
    )
    if not row or not practice_ready(row) or row["status"] == "archived" or row["priority"] == "skip" or not _in_practice_scope(conn, row["text"]):
        return False
    ensure_daily_plan(conn, user_id)
    planned_skills = scheduled_skills_for_item(conn, item_id, user_id)
    return bool(planned_skills) and (skill is None or skill in planned_skills)


@study_operation()
def schedule_unpracticed_skill(
    conn: sqlite3.Connection,
    item_id: str,
    skill: str,
    user_id: str | None,
) -> bool:
    """Add a learner-started ability only while the daily review quantity has room."""
    row = row_to_dict(
        conn.execute(
            "SELECT * FROM learning_items WHERE id = ? AND user_id IS ?",
            (item_id, user_id),
        ).fetchone()
    )
    if (
        not row
        or row.get("status") == "archived"
        or row.get("priority") == "skip"
        or not practice_ready(row)
        or not _in_practice_scope(conn, row["text"])
        or skill not in items_service.selected_practice_skills(row)
    ):
        return False
    state = conn.execute(
        "SELECT review_count, linked_review_count FROM item_skill_states WHERE item_id = ? AND skill = ?",
        (item_id, skill),
    ).fetchone()
    if (
        not state
        or int(state["review_count"] or 0) > 0
        or int(state["linked_review_count"] or 0) > 0
    ):
        return False

    settings = ensure_daily_plan(conn, user_id)
    scope = _user_scope(user_id)
    scheduled = conn.execute(
        """SELECT plan_kind, planned_skills, is_extra FROM learning_daily_plan_items
           WHERE user_scope = ? AND plan_date = study_day()
             AND item_id = ? AND is_active = 1 LIMIT 1""",
        (scope, item_id),
    ).fetchone()
    current_skills = _decode_planned_skills(scheduled["planned_skills"]) if scheduled else []
    if skill in current_skills:
        return True
    kind = scheduled["plan_kind"] if scheduled else ("review" if row.get("started_at") else "new")
    is_extra = bool(scheduled["is_extra"]) if scheduled else False
    active_units = _planned_unit_count(_plan_rows(conn, user_id, kind))
    limit = int(settings["daily_new_limit"] if kind == "new" else settings["daily_review_limit"])
    if not is_extra and active_units + 1 > limit:
        return False
    position = (
        int(conn.execute(
            """SELECT COALESCE(MAX(position), -1) + 1 FROM learning_daily_plan_items
               WHERE user_scope = ? AND plan_date = study_day() AND plan_kind = ? AND is_active = 1""",
            (scope, kind),
        ).fetchone()[0])
        if scheduled else len(_plan_rows(conn, user_id, kind))
    )
    _insert_plan_item(
        conn,
        user_id,
        item_id,
        kind,
        position,
        is_extra=is_extra,
        item=row,
        skills=[*current_skills, skill],
    )
    return True


@study_operation()
def bind_tasks_to_current_plan(
    conn: sqlite3.Connection,
    tasks: list[dict[str, Any]],
    user_id: str | None,
) -> None:
    task_ids = list(dict.fromkeys(task["id"] for task in tasks if task.get("id")))
    if not task_ids:
        return
    scope = _user_scope(user_id)
    plan_date = conn.execute("SELECT study_day()").fetchone()[0]
    already_bound: set[str] = set()
    for start in range(0, len(task_ids), 500):
        batch = task_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        already_bound.update(
            row["task_id"]
            for row in conn.execute(
                f"""SELECT task_id FROM learning_daily_plan_tasks
                    WHERE user_scope = ? AND plan_date = ? AND task_id IN ({placeholders})""",
                [scope, plan_date, *batch],
            )
        )
    missing = [task_id for task_id in task_ids if task_id not in already_bound]
    if not missing:
        return
    _bind_tasks_to_plan(
        conn,
        [(task_id, scope, plan_date) for task_id in missing],
    )


@study_operation()
def bind_task_to_existing_plan(
    conn: sqlite3.Connection,
    task_id: str,
    source_task_id: str,
) -> None:
    binding = conn.execute(
        "SELECT user_scope, plan_date FROM learning_daily_plan_tasks WHERE task_id = ?",
        (source_task_id,),
    ).fetchone()
    if not binding:
        return
    _bind_tasks_to_plan(conn, [(task_id, binding["user_scope"], binding["plan_date"])])


def _bind_tasks_to_plan(
    conn: sqlite3.Connection,
    task_bindings: list[tuple[str, str, str]],
) -> None:
    if not task_bindings:
        return
    for start in range(0, len(task_bindings), 200):
        batch = task_bindings[start:start + 200]
        values = ",".join("(?,?,?)" for _ in batch)
        params = [value for row in batch for value in row]
        conn.execute(
            f"""INSERT INTO learning_daily_plan_tasks (task_id, user_scope, plan_date)
                VALUES {values}
                ON CONFLICT(task_id) DO UPDATE SET
                  user_scope = excluded.user_scope,
                  plan_date = excluded.plan_date
                WHERE learning_daily_plan_tasks.user_scope IS NOT excluded.user_scope
                   OR learning_daily_plan_tasks.plan_date IS NOT excluded.plan_date""",
            params,
        )


@study_operation()
def task_is_currently_scheduled(
    conn: sqlite3.Connection,
    task_id: str,
    user_id: str | None,
) -> bool:
    owned_task = conn.execute(
        "SELECT 1 FROM practice_tasks WHERE id = ? AND user_id IS ?",
        (task_id, user_id),
    ).fetchone()
    if not owned_task:
        return True
    binding = conn.execute(
        "SELECT user_scope, plan_date FROM learning_daily_plan_tasks WHERE task_id = ?",
        (task_id,),
    ).fetchone()
    if not binding:
        return True
    scope = _user_scope(user_id)
    if binding["user_scope"] != scope or binding["plan_date"] != conn.execute("SELECT study_day()").fetchone()[0]:
        return False
    plan_row = conn.execute(
        """SELECT learning_daily_plan_items.planned_skills,
                  practice_tasks.skill
           FROM learning_daily_plan_tasks
           JOIN practice_tasks ON practice_tasks.id = learning_daily_plan_tasks.task_id
           JOIN learning_daily_plan_items
             ON learning_daily_plan_items.user_scope = learning_daily_plan_tasks.user_scope
            AND learning_daily_plan_items.plan_date = learning_daily_plan_tasks.plan_date
            AND learning_daily_plan_items.item_id = practice_tasks.item_id
           WHERE learning_daily_plan_tasks.task_id = ?
             AND learning_daily_plan_items.is_active = 1""",
        (task_id,),
    ).fetchone()
    return bool(plan_row and plan_row["skill"] in _decode_planned_skills(plan_row["planned_skills"]))


@config.cache_env_file_reads
@study_operation()
def get_today_practice(
    conn: sqlite3.Connection,
    user_id: str | None = None,
    skill: Skill | Literal["mixed"] | None = None,
    offset: int = 0,
    limit: int = 50,
    include_tasks: bool = True,
) -> dict[str, Any]:
    skill_filter = None if skill in (None, "mixed") else skill
    if not include_tasks:
        if not _current_plan_version(conn, user_id):
            settings = ensure_daily_plan(conn, user_id)
        else:
            settings = get_settings(conn, user_id, initialize=False)
        if conn.in_transaction:
            conn.commit()
        conn.execute("BEGIN")
        summary = _stored_today_summary(conn, user_id, offset, limit, settings=settings)
        if summary is not None:
            return summary
    settings = ensure_daily_plan(conn, user_id)
    planned_items, selection = _active_plan_items_with_selection(conn, user_id)
    new_items = [item for item in planned_items if item["plan_kind"] == "new"]
    review_items = [item for item in planned_items if item["plan_kind"] == "review"]
    summary = _stored_today_summary(
        conn,
        user_id,
        offset,
        limit,
        settings=settings,
        planned_items=planned_items,
        selection=selection,
    )
    assert summary is not None
    task_specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]] = []
    filtered_task_specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]] = []
    skill_counts = {name: 0 for name in SKILLS}
    for kind, items in (("new", new_items), ("review", review_items)):
        specs_by_skill: dict[str, list[tuple[dict[str, Any], Skill, dict[str, Any] | None]]] = {
            name: [] for name in SKILLS
        }
        for item in items:
            if item.get("priority") == "skip" or not practice_service.has_practice_meaning(item):
                continue
            forms = selection.forms_for(
                item, kind, planned_skills=_decode_planned_skills(item.get("planned_skills"))
            )
            for form in forms:
                if form not in SKILLS:
                    continue
                skill_counts[form] += 1
                specs_by_skill[form].append((item, form, None))
        for form in SKILLS:
            specs = specs_by_skill[form]
            task_specs.extend(specs)
            if not skill_filter or form == skill_filter:
                filtered_task_specs.extend(specs)
    due_count = len(filtered_task_specs)
    tasks = []
    if include_tasks and task_specs:
        visible_specs = filtered_task_specs[offset: offset + limit]
        visible_item_ids = {item["id"] for item, _form, _context in visible_specs}
        matches = wordbook_service.word_book_matches(
            conn, [item["text"] for item, _form, _context in visible_specs]
        )
        changes_before = conn.total_changes
        all_tasks = practice_service.create_tasks_batch(
            conn,
            task_specs,
            matches,
            snapshot_item_ids=visible_item_ids,
        )
        started_ids = {
            item["id"] for item, _form, _context in task_specs
            if item.get("started_at") is None
        }
        start_learning_items_batch(conn, started_ids)
        bind_tasks_to_current_plan(conn, all_tasks, user_id)
        if conn.total_changes > changes_before:
            version = input_version(conn, user_id)
            conn.execute(
                """UPDATE learning_daily_plan_state SET input_version = ?
                   WHERE user_scope = ? AND plan_date = study_day() AND input_version IS NOT ?""",
                (version, _user_scope(user_id), version),
            )
        visible_ids = {f"{item['id']}:{form}" for item, form, _context in filtered_task_specs}
        visible_tasks = [task for task in all_tasks if f"{task['item_id']}:{task['skill']}" in visible_ids]
        tasks = visible_tasks[offset: offset + limit]
        practice_service.attach_listening_audio_context(conn, tasks, user_id)
    return {
        "review_count": due_count,
        "offset": offset,
        "limit": limit,
        "learning_count": summary["learning_count"],
        "internalized_count": summary["internalized_count"],
        "weak_skill": summary["weak_skill"],
        "skill_counts": skill_counts,
        "new_item_count": summary["new_item_count"],
        "review_item_count": summary["review_item_count"],
        "overdue_review_count": summary["overdue_review_count"],
        "plan_progress": summary["plan_progress"],
        "tasks": tasks,
    }
