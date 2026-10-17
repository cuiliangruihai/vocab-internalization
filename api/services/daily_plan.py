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
from api.services.plan_versions import input_version
from api.services.study_calendar import overdue_study_days, study_day, study_day_range
from api.utils import normalize_term, now_iso, parse_iso, parse_item_phonetic_parts, row_to_dict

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
    item["due_skills"] = _available_due_skills(conn, item)
    item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
    parse_item_phonetic_parts(item)
    return item


def _available_due_skills(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    now=None,
    *,
    skill_states: dict[str, dict[str, Any]] | None = None,
    enabled_skills: set[str] | None = None,
    progressive_settings: dict[str, Any] | None = None,
) -> list[str]:
    from api.services.learning_progress import current_time

    selected = items_service.selected_practice_skills(item)
    if not item.get("started_at"):
        return []
    states = skill_states
    if states is None:
        states = {
            row["skill"]: row_to_dict(row)
            for row in conn.execute(
                "SELECT skill, next_review_at, review_count, linked_review_count FROM item_skill_states WHERE item_id = ?",
                (item["id"],),
            )
        }
    scores = item.get("skills") or items_service.get_skill_scores(conn, item["id"])
    enabled = enabled_skills if enabled_skills is not None else set(deps.mixed_practice_skills())
    progressive = progressive_settings if progressive_settings is not None else deps.progressive_practice_settings()
    current = current_time(now)
    due = []
    for skill in selected:
        due_at = parse_iso(states.get(skill, {}).get("next_review_at"))
        if (
            (int(states.get(skill, {}).get("review_count") or 0) > 0
             or int(states.get(skill, {}).get("linked_review_count") or 0) > 0)
            and due_at is not None
            and current_time(due_at) <= current
            and skill in enabled
            and is_skill_unlocked(skill, scores, progressive)
        ):
            due.append(skill)
    return due


def start_learning_item(conn: sqlite3.Connection, item_id: str) -> None:
    from api.services.learning_progress import current_time

    started_at = current_time().isoformat()
    conn.execute(
        """UPDATE learning_items
           SET started_at = COALESCE(started_at, ?),
               status = CASE WHEN status = 'archived' THEN status
                             WHEN COALESCE((SELECT score FROM item_skill_states
                                            WHERE item_id = learning_items.id AND skill = 'reading'), 0) >= 80
                               THEN 'reading_mastered' ELSE 'learning' END,
               updated_at = ?
           WHERE id = ?""",
        (started_at, started_at, item_id),
    )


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
           WHERE user_scope = ? AND plan_date = date('now','+4 hours') AND plan_kind = 'new' AND is_active = 1""",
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
        f"""WITH selected_sets(set_id) AS (VALUES {selected_sets}),
             first_items AS (
               SELECT id, normalized_text, started_at, status, priority,
                      ROW_NUMBER() OVER (
                        PARTITION BY normalized_text ORDER BY created_at, rowid
                      ) AS item_position
               FROM learning_items WHERE user_id IS ?
             )
             SELECT COUNT(*) FROM first_items
             WHERE item_position = 1 AND started_at IS NULL
               AND (status IS NULL OR status != 'archived')
               AND (priority IS NULL OR priority != 'skip')
               AND EXISTS (
                 SELECT 1 FROM selected_sets
                 JOIN learning_sets ON learning_sets.id = selected_sets.set_id
                   AND learning_sets.owner_scope IN ('global', ?)
                 JOIN learning_set_entries ON learning_set_entries.learning_set_id = learning_sets.id
                   AND learning_set_entries.normalized_text = first_items.normalized_text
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


def _learning_unit_skills(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    kind: str,
) -> list[str]:
    return _decode_planned_skills(practice_service.forms_for_learning_unit(conn, item, kind))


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
           WHERE user_scope = ? AND plan_date = date('now','+4 hours')
             AND item_id = ? AND plan_kind = ?""",
        (json.dumps(normalized), json.dumps(normalized_extra), len(normalized), int(bool(normalized)), _user_scope(user_id), item_id, kind),
    )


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
             AND learning_daily_plan_items.plan_date = date('now','+4 hours')
             AND learning_daily_plan_items.plan_kind = ?
             AND learning_items.user_id IS ?
             {active_filter}
             {extra_filter}
           ORDER BY learning_daily_plan_items.position ASC, learning_items.created_at ASC""",
        (_user_scope(user_id), kind, user_id),
    ).fetchall()
    items = _decorate_items(conn, rows, user_id)
    if exclude_extra:
        for item in items:
            extra_skills = set(item["extra_skills"])
            item["planned_skills"] = [
                skill for skill in item["planned_skills"] if skill not in extra_skills
            ]
    return items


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
            WHERE user_scope = ? AND plan_date = date('now','+4 hours')
              AND item_id = ? AND is_active = 1{kind_filter}
            LIMIT 1""",
        params,
    ).fetchone()
    return _decode_planned_skills(row["planned_skills"]) if row else []


def scheduled_kind_for_item(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
) -> str | None:
    row = conn.execute(
        """SELECT plan_kind FROM learning_daily_plan_items
            WHERE user_scope = ? AND plan_date = date('now','+4 hours')
              AND item_id = ? AND is_active = 1
            LIMIT 1""",
        (_user_scope(user_id), item_id),
    ).fetchone()
    return str(row["plan_kind"]) if row else None


def _decorate_items(
    conn: sqlite3.Connection,
    rows: list[sqlite3.Row],
    user_id: str | None,
) -> list[dict[str, Any]]:
    """Decorate plan rows using a bounded number of reads for the whole batch."""
    items = [dict(row) for row in rows]
    if not items:
        return []

    item_ids = [item["id"] for item in items]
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

    enabled_skills = set(deps.mixed_practice_skills())
    progressive = deps.progressive_practice_settings()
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
        item["due_skills"] = _available_due_skills(
            conn,
            item,
            skill_states=states,
            enabled_skills=enabled_skills,
            progressive_settings=progressive,
        )
        item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
        item["planned_skills"] = _decode_planned_skills(item.get("planned_skills"))
        item["extra_skills"] = _decode_planned_skills(item.get("extra_skills"))
        if item.get("plan_kind") and not item["planned_skills"]:
            item["planned_skills"] = practice_service.forms_for_learning_unit(
                conn, item, item["plan_kind"]
            )
        for key in (
            "mastery_score", "memory_interval_step", "memory_next_review_at",
            "memory_last_result", "memory_last_reviewed_at", "memory_review_count",
        ):
            item.pop(key, None)
        parse_item_phonetic_parts(item)
    return items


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
           VALUES (?, date('now','+4 hours'), ?, ?, ?, ?, ?, ?, 1, ?)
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
             AND learning_daily_plan_items.plan_date = date('now','+4 hours')
             AND learning_daily_plan_items.plan_kind = 'new'
             AND learning_daily_plan_items.is_extra = 0
             AND learning_daily_plan_items.is_active = 1
             AND learning_items.user_id IS ?
             AND learning_items.started_at IS NOT NULL
             AND date(learning_items.started_at,'+4 hours') = date('now','+4 hours')""",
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
    for item in candidates:
        forms = _learning_unit_skills(conn, item, "new")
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
        selected_entries = learning_sets_service.plan_entries(conn, learning_set_ids, user_id)
        existing_items_by_term = learning_sets_service.find_user_items_by_terms(
            conn,
            user_id,
            [entry["normalized_text"] for entry in selected_entries],
        )
        entries_to_materialize: list[dict[str, Any]] = []
        for entry in selected_entries:
            term = entry["normalized_text"]
            if term in selected_terms or not _in_practice_scope(conn, entry["text"]):
                continue
            selected_terms.add(term)
            current_item = existing_items_by_term.get(term)
            if current_item and (
                current_item.get("started_at")
                or current_item.get("status") == "archived"
                or current_item.get("priority") == "skip"
            ):
                continue
            entries_to_materialize.append(entry)
            if len(entries_to_materialize) >= max(remaining_units * 4, remaining_units):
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
            forms = _learning_unit_skills(conn, item, "new")
            selected_forms = forms[:remaining_units]
            if not selected_forms:
                continue
            selected_ids.add(item["id"])
            additions.append((item["id"], selected_forms))
            remaining_units -= len(selected_forms)

    for position, (item_id, skills) in enumerate(additions, start=len(existing)):
        _insert_plan_item(conn, user_id, item_id, "new", position, is_extra=is_extra, skills=skills)


def _review_candidates(
    conn: sqlite3.Connection,
    user_id: str | None,
    excluded_ids: set[str],
    now: str,
) -> list[dict[str, Any]]:
    video_scope = _user_scope(user_id)
    rows = conn.execute(
        """SELECT learning_items.*,
                  EXISTS (
                    SELECT 1 FROM video_contexts
                    WHERE video_contexts.item_id = learning_items.id
                      AND video_contexts.owner_scope = ?
                  ) AS has_video_context
           FROM learning_items
           WHERE user_id IS ? AND started_at IS NOT NULL
             AND status != 'archived' AND priority != 'skip'
             AND trim(COALESCE(meaning_zh, '')) != ''
             AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
           ORDER BY created_at ASC, rowid ASC""",
        (video_scope, user_id),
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
    scores_by_item: dict[str, dict[str, int]] = {}
    for state_row in state_rows:
        item_id = str(state_row["item_id"])
        state = row_to_dict(state_row)
        states_by_item.setdefault(item_id, {})[state["skill"]] = state
        scores_by_item.setdefault(item_id, {})[state["skill"]] = int(state["score"] or 0)

    practice_scope_terms = None
    if deps.practice_item_scope() == "cet4_6_only":
        practice_scope_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4-6'")
        }
    enabled_skills = set(deps.mixed_practice_skills())
    progressive = deps.progressive_practice_settings()
    from api.services.learning_progress import current_time

    current = current_time(now_value)
    candidates: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item_id = str(item["id"])
        if item_id in excluded_ids:
            continue
        has_video_context = bool(item.pop("has_video_context"))
        started_at = parse_iso(item.get("started_at"))
        skill_states = states_by_item.get(item_id, {})
        scores = scores_by_item.get(item_id, {})
        item["skills"] = {skill: scores.get(skill, 0) for skill in SKILLS}
        item["_plan_is_video_item"] = has_video_context
        item["_plan_video_priority_forms"] = []
        selected_skills = items_service.selected_practice_skills(item)
        unpracticed_video_forms = []
        if has_video_context:
            unpracticed_video_forms = [
                skill
                for skill in config.VIDEO_INITIAL_SKILLS
                if skill in selected_skills
                and int(skill_states.get(skill, {}).get("review_count") or 0) == 0
            ]
            item["_plan_video_priority_forms"] = unpracticed_video_forms
        if started_at and study_day(started_at) == study_day(now_value) and not unpracticed_video_forms:
            continue
        if practice_scope_terms is not None and normalize_term(item["text"]) not in practice_scope_terms:
            continue
        due_skills = []
        for skill in selected_skills:
            state = skill_states.get(skill, {})
            due_at = parse_iso(state.get("next_review_at"))
            if (
                (int(state.get("review_count") or 0) > 0
                 or int(state.get("linked_review_count") or 0) > 0)
                and due_at is not None
                and current_time(due_at) <= current
                and skill in enabled_skills
                and is_skill_unlocked(skill, scores, progressive)
            ):
                due_skills.append(skill)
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
        candidates.append(item)
    random.shuffle(candidates)

    # Cache the per-item task/result inputs used by forms_for_learning_unit so
    # inserting a large due-review batch does not issue two reads per item.
    candidate_ids = [str(item["id"]) for item in candidates]
    pending_by_item: dict[str, set[str]] = {}
    practiced_by_item: dict[str, set[str]] = {}
    for start in range(0, len(candidate_ids), 500):
        item_id_batch = candidate_ids[start:start + 500]
        placeholders = ",".join("?" for _ in item_id_batch)
        pending_rows = conn.execute(
            f"""SELECT practice_tasks.item_id, practice_tasks.skill
                FROM practice_tasks
                JOIN learning_daily_plan_tasks ON learning_daily_plan_tasks.task_id = practice_tasks.id
                WHERE practice_tasks.item_id IN ({placeholders})
                  AND practice_tasks.user_id IS ? AND practice_tasks.status = 'pending'
                  AND learning_daily_plan_tasks.user_scope = ?
                  AND learning_daily_plan_tasks.plan_date = date('now', '+4 hours')""",
            [*item_id_batch, user_id, _user_scope(user_id)],
        ).fetchall()
        for row in pending_rows:
            pending_by_item.setdefault(str(row["item_id"]), set()).add(row["skill"])
        practiced_rows = conn.execute(
            f"""SELECT DISTINCT item_id, skill
                FROM practice_results
                WHERE item_id IN ({placeholders})
                  AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)""",
            [*item_id_batch, *study_day_range()],
        ).fetchall()
        for row in practiced_rows:
            practiced_by_item.setdefault(str(row["item_id"]), set()).add(row["skill"])
    for item in candidates:
        item_id = str(item["id"])
        item["_plan_pending_forms"] = pending_by_item.get(item_id, set())
        item["_plan_practiced_forms"] = practiced_by_item.get(item_id, set())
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
    now = now_iso()
    for candidate in _review_candidates(conn, user_id, excluded, now):
        if remaining_units <= 0:
            break
        forms = _learning_unit_skills(conn, candidate, "review")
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
             AND learning_daily_plan_tasks.plan_date = date('now', '+4 hours')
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
    previous_new = _plan_rows(conn, user_id, "new", exclude_extra=True)
    all_previous_new = _plan_rows(conn, user_id, "new", include_inactive=True, exclude_extra=True)
    selected_terms = {
        entry["normalized_text"]
        for entry in learning_sets_service.plan_entries(
            conn,
            settings["selected_learning_set_ids"],
            user_id,
        )
    }
    selected_previous_new = [
        item for item in previous_new if normalize_term(item["text"]) in selected_terms
    ]
    previous_reviews = _plan_rows(conn, user_id, "review", exclude_extra=True)
    all_previous_reviews = _plan_rows(conn, user_id, "review", include_inactive=True, exclude_extra=True)
    previous_extra_reviews = []
    for item in _plan_rows(conn, user_id, "review", include_inactive=True):
        extra_skills = item["planned_skills"] if item.get("is_extra") else item["extra_skills"]
        if extra_skills and item.get("is_active"):
            previous_extra_reviews.append({
                **item,
                "planned_skills": extra_skills,
                "extra_skills": extra_skills,
            })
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
           WHERE user_scope = ? AND plan_date = date('now', '+4 hours')
             AND plan_kind = 'new' AND is_extra = 0""",
        (scope,),
    )
    for position, item in enumerate(retained_new):
        _insert_plan_item(conn, user_id, item["id"], "new", position, skills=item["planned_skills"])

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
        now_iso(),
    )
    due_by_id = {item["id"]: item for item in due_reviews}
    selected_reviews = []
    for item in preserved_reviews:
        candidate = due_by_id.pop(item["id"], None)
        planned_skills = list(item["planned_skills"])
        if candidate is not None and review_slots > 0:
            additional_skills = [
                skill for skill in _learning_unit_skills(conn, candidate, "review")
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
        forms = _learning_unit_skills(conn, item, "review")
        chosen = forms[:review_slots]
        if chosen:
            selected_reviews.append({**item, "planned_skills": chosen})
            review_slots -= len(chosen)

    conn.execute(
        """UPDATE learning_daily_plan_items SET is_active = 0
           WHERE user_scope = ? AND plan_date = date('now', '+4 hours')
             AND plan_kind = 'review' AND is_extra = 0""",
        (scope,),
    )
    for position, item in enumerate(selected_reviews):
        _insert_plan_item(
            conn,
            user_id,
            item["id"],
            "review",
            position,
            item=item,
            skills=item["planned_skills"],
        )

    selected_new_ids = {item["id"] for item in _plan_rows(conn, user_id, "new", exclude_extra=True)}
    current_regular_reviews = {
        item["id"]: item for item in _plan_rows(conn, user_id, "review", exclude_extra=True)
    }
    current_due_reviews = {
        item["id"]: item
        for item in _review_candidates(
            conn,
            user_id,
            selected_new_ids,
            now_iso(),
        )
    }

    conn.execute(
        """UPDATE learning_daily_plan_items SET is_active = 0
           WHERE user_scope = ? AND plan_date = date('now','+4 hours')
             AND plan_kind = 'new' AND is_extra = 1""",
        (scope,),
    )
    conn.execute(
        """UPDATE learning_daily_plan_items SET is_active = 0
           WHERE user_scope = ? AND plan_date = date('now','+4 hours')
             AND plan_kind = 'review' AND is_extra = 1""",
        (scope,),
    )
    next_extra_position = max(
        (
            int(item["position"])
            for item in selected_reviews
            if item.get("position") is not None
        ),
        default=-1,
    ) + 1
    for item in previous_extra_reviews:
        candidate = current_due_reviews.get(item["id"])
        currently_due = set(_learning_unit_skills(conn, candidate, "review")) if candidate else set()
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
        _insert_plan_item(
            conn,
            user_id,
            item["id"],
            "review",
            position,
            is_extra=regular_item is None,
            item=candidate or item,
            skills=combined_skills,
            extra_skills=retained_extra_skills,
        )


def _current_plan_version(conn: sqlite3.Connection, user_id: str | None) -> bool:
    state = conn.execute(
        "SELECT input_version, next_refresh_at FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = date('now','+4 hours')",
        (_user_scope(user_id),),
    ).fetchone()
    return bool(state and state["input_version"] == input_version(conn, user_id)
                and (not state["next_refresh_at"] or state["next_refresh_at"] > now_iso()))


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
           VALUES (?, date('now','+4 hours'), 0)""", (scope,),
    )
    state = conn.execute(
        "SELECT new_is_customized FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = date('now','+4 hours')",
        (scope,),
    ).fetchone()
    _rebuild_daily_plan(conn, user_id, settings, state, intake_results,
                        refill_customized_new=refill_customized_new)
    next_due = conn.execute(
        """SELECT MIN(item_skill_states.next_review_at) FROM item_skill_states
           JOIN learning_items ON learning_items.id = item_skill_states.item_id
           WHERE learning_items.user_id IS ? AND learning_items.started_at IS NOT NULL
             AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0)
             AND item_skill_states.next_review_at > ?""", (user_id, now_iso()),
    ).fetchone()[0]
    conn.execute(
        """UPDATE learning_daily_plan_state SET input_version = ?, next_refresh_at = ?
           WHERE user_scope = ? AND plan_date = date('now','+4 hours')""",
        (input_version(conn, user_id), next_due, scope),
    )
    return settings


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
        now_iso(),
    )
    now = time.perf_counter()
    phase_durations_ms["find_due_candidates"] = (now - phase_started) * 1000

    phase_started = now
    added_unit_count = 0
    next_position = len(scheduled_review_ids)
    for item in candidates:
        skills = _learning_unit_skills(conn, item, "review")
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
        _insert_plan_item(
            conn,
            user_id,
            item["id"],
            "review",
            position,
            is_extra=is_extra,
            item=item,
            skills=combined_skills,
            extra_skills=extra_skills,
        )
        added_unit_count += len(missing_skills)
        if not scheduled:
            next_position += 1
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
    existing_by_id = {item["id"]: item for item in existing_rows}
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
    for item_id in item_ids:
        if item_id in protected_ids:
            continue
        forms = _learning_unit_skills(conn, eligible_items[item_id], "new")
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
            WHERE user_scope = ? AND plan_date = date('now','+4 hours') AND plan_kind = 'new' AND is_extra = 0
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
           VALUES (?, date('now','+4 hours'), 1, ?)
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
    new_items = _plan_rows(conn, user_id, "new")
    historical_new_items = _plan_rows(conn, user_id, "new", include_inactive=True, exclude_extra=True)
    review_items = _plan_rows(conn, user_id, "review")
    unstarted = _unstarted_items(conn, user_id, settings["selected_learning_set_ids"])
    candidates = _new_item_candidates(conn, user_id, settings["selected_learning_set_ids"], unstarted_items=unstarted)
    extra_ids = {
        item["id"]
        for kind in ("new", "review")
        for item in _plan_rows(conn, user_id, kind)
        if item.get("is_extra")
    }
    candidates_by_id = {
        item["id"]: item for item in historical_new_items if item.get("started_at")
    }
    candidates_by_id.update({item["id"]: item for item in new_items if not item.get("is_extra")})
    candidates_by_id.update({item["id"]: item for item in candidates if item["id"] not in extra_ids})
    new_candidates = list(candidates_by_id.values())
    for item in new_candidates:
        item["new_skills"] = _learning_unit_skills(conn, item, "new")
    progress = _progress_summary(conn, user_id)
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


def _stored_summary_forms(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    kind: str,
    *,
    enabled_skills: set[str],
    progressive_settings: dict[str, Any],
    video_item_ids: set[str],
    pending_forms: dict[str, set[str]],
    already_practiced: dict[str, set[str]],
) -> list[str]:
    selected = items_service.selected_practice_skills(item)
    scores = item.get("skills") or {}
    is_video_item = item["id"] in video_item_ids
    video_priority_forms = []
    if is_video_item and item.get("priority") != "skip" and item.get("status") != "archived":
        video_priority_forms = [
            skill for skill in config.VIDEO_INITIAL_SKILLS
            if skill in selected
            and int(item["_skill_states"].get(skill, {}).get("review_count") or 0) == 0
        ]

    if is_video_item and (kind == "new" or not item.get("started_at")):
        candidate_forms = video_priority_forms
    elif kind == "new" or not item.get("started_at"):
        from api.services.learning_progress import READING_MASTERED_THRESHOLD

        if item["primary_skill"] == "reading" and int(scores.get("reading", 0) or 0) >= READING_MASTERED_THRESHOLD:
            candidate_forms = [
                skill for skill in selected
                if skill != "reading"
                and skill in enabled_skills
                and is_skill_unlocked(skill, scores, progressive_settings)
            ][:1]
        else:
            candidate_forms = [item["primary_skill"]]
    else:
        candidate_forms = list(item.get("due_skills") or [])

    if is_video_item:
        candidate_forms = list(dict.fromkeys([*video_priority_forms, *candidate_forms]))
    priority_set = set(video_priority_forms)
    candidate_forms = [
        skill for skill in candidate_forms
        if skill in priority_set
        or (skill in enabled_skills and is_skill_unlocked(skill, scores, progressive_settings))
    ]
    planned_skills = set(_decode_planned_skills(item.get("planned_skills")))
    candidate_forms = [skill for skill in candidate_forms if skill in planned_skills]

    item_pending_forms = pending_forms.get(item["id"], set())
    item_already_practiced = already_practiced.get(item["id"], set())
    if item_pending_forms:
        candidate_forms = [
            skill for skill in selected
            if skill in planned_skills and skill in item_pending_forms
            or (skill in candidate_forms and skill not in item_already_practiced)
        ]
    else:
        candidate_forms = [skill for skill in candidate_forms if skill not in item_already_practiced]

    if is_video_item:
        candidate_forms = [
            *[skill for skill in config.VIDEO_INITIAL_SKILLS if skill in candidate_forms and skill in priority_set],
            *[skill for skill in candidate_forms if skill not in priority_set],
        ]
    return list(dict.fromkeys(candidate_forms))


def _stored_today_summary(
    conn: sqlite3.Connection,
    user_id: str | None,
    offset: int,
    limit: int,
) -> dict[str, Any] | None:
    state = conn.execute(
        """SELECT 1 FROM learning_daily_plan_state
           WHERE user_scope = ? AND plan_date = date('now','+4 hours')""",
        (_user_scope(user_id),),
    ).fetchone()
    if not state:
        return None

    plan_rows = conn.execute(
        """SELECT learning_daily_plan_items.item_id,
                  learning_daily_plan_items.plan_kind,
                  learning_daily_plan_items.prompt_count,
                  learning_daily_plan_items.planned_skills,
                  learning_daily_plan_items.extra_skills,
                  learning_items.*,
                  item_skill_states.skill AS state_skill,
                  item_skill_states.score AS state_score,
                  item_skill_states.review_count AS state_review_count,
                  item_skill_states.linked_review_count AS state_linked_review_count,
                  item_skill_states.next_review_at AS state_next_review_at
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           LEFT JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = date('now','+4 hours')
             AND learning_daily_plan_items.is_active = 1
             AND learning_items.user_id IS ?
           ORDER BY learning_daily_plan_items.plan_kind,
                    learning_daily_plan_items.position,
                    learning_items.created_at""",
        (_user_scope(user_id), user_id),
    ).fetchall()
    planned_items: dict[tuple[str, str], dict[str, Any]] = {}
    for row in plan_rows:
        key = (row["item_id"], row["plan_kind"])
        item = planned_items.get(key)
        if item is None:
            item = dict(row)
            for field in (
                "state_skill",
                "state_score",
                "state_review_count",
                "state_linked_review_count",
                "state_next_review_at",
            ):
                item.pop(field, None)
            item["skills"] = {}
            item["_skill_states"] = {}
            item["due_skills"] = []
            item["planned_skills"] = _decode_planned_skills(row["planned_skills"])
            item["extra_skills"] = _decode_planned_skills(row["extra_skills"])
            planned_items[key] = item
        skill = row["state_skill"]
        if skill:
            item["skills"][skill] = int(row["state_score"] or 0)
            item["_skill_states"][skill] = {
                "score": int(row["state_score"] or 0),
                "review_count": int(row["state_review_count"] or 0),
                "linked_review_count": int(row["state_linked_review_count"] or 0),
                "next_review_at": row["state_next_review_at"],
            }

    for (_item_id, kind), item in planned_items.items():
        if not item["planned_skills"]:
            item["planned_skills"] = _learning_unit_skills(conn, item, kind)

    enabled_skills = set(deps.mixed_practice_skills())
    progressive_settings = deps.progressive_practice_settings()
    from api.services.learning_progress import current_time

    now = current_time()
    new_items = [item for (item_id, kind), item in planned_items.items() if kind == "new"]
    review_items = [item for (item_id, kind), item in planned_items.items() if kind == "review"]
    planned_item_ids = {item["id"] for item in [*new_items, *review_items]}
    video_item_ids = {
        row["item_id"] for row in conn.execute(
            "SELECT DISTINCT item_id FROM video_contexts WHERE owner_scope = ?",
            (_user_scope(user_id),),
        )
    }
    pending_forms: dict[str, set[str]] = {}
    already_practiced: dict[str, set[str]] = {}
    if planned_item_ids:
        placeholders = ",".join("?" for _ in planned_item_ids)
        for row in conn.execute(
            f"""SELECT practice_tasks.item_id, practice_tasks.skill
                FROM practice_tasks
                JOIN learning_daily_plan_tasks ON learning_daily_plan_tasks.task_id = practice_tasks.id
                WHERE practice_tasks.item_id IN ({placeholders})
                  AND practice_tasks.user_id IS ?
                  AND practice_tasks.status = 'pending'
                  AND learning_daily_plan_tasks.user_scope = ?
                  AND learning_daily_plan_tasks.plan_date = date('now','+4 hours')""",
            [*planned_item_ids, user_id, _user_scope(user_id)],
        ):
            pending_forms.setdefault(row["item_id"], set()).add(row["skill"])
        for row in conn.execute(
            f"""SELECT DISTINCT item_id, skill FROM practice_results
                WHERE item_id IN ({placeholders})
                  AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)""",
            [*planned_item_ids, *study_day_range()],
        ):
            already_practiced.setdefault(row["item_id"], set()).add(row["skill"])
    skill_counts = {name: 0 for name in SKILLS}
    selected_states: list[tuple[str, int]] = []
    review_count = 0
    for kind, items in (("new", new_items), ("review", review_items)):
        for item in items:
            if item.get("priority") == "skip" or not practice_service.has_practice_meaning(item):
                continue
            items_service.selected_practice_skills(item)
            if kind == "review":
                item["due_skills"] = _available_due_skills(
                    conn,
                    item,
                    now,
                    skill_states=item["_skill_states"],
                    enabled_skills=enabled_skills,
                    progressive_settings=progressive_settings,
                )
            forms = _stored_summary_forms(
                conn,
                item,
                kind,
                enabled_skills=enabled_skills,
                progressive_settings=progressive_settings,
                video_item_ids=video_item_ids,
                pending_forms=pending_forms,
                already_practiced=already_practiced,
            )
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
        enabled_skills,
        progressive_settings,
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
                 AND learning_daily_plan_tasks.plan_date = date('now','+4 hours')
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
                  AND learning_daily_plan_tasks.plan_date = date('now','+4 hours')
                  AND practice_results.item_id IN ({placeholders})""",
            [scope, *planned_ids],
        ).fetchall()
        completed_prompts = sum(
            1 for row in completed_result_rows
            if (row["item_id"], row["skill"]) in planned_units
        )
    completed_prompts = min(completed_prompts, total_prompts)
    settings = get_settings(conn, user_id, initialize=False)
    queued_items = _waiting_item_count(
        conn,
        user_id,
        settings["selected_learning_set_ids"],
    )
    status_counts = conn.execute(
        """SELECT
             SUM(CASE WHEN started_at IS NOT NULL AND status != 'archived' AND priority != 'skip' THEN 1 ELSE 0 END) AS started_count,
             SUM(CASE WHEN status = 'reading_mastered' THEN 1 ELSE 0 END) AS mastered_count
           FROM learning_items WHERE user_id IS ?""",
        (user_id,),
    ).fetchone()
    progress = {
        "queued_items": queued_items,
        "started_items": int(status_counts["started_count"] or 0),
        "mastered_items": int(status_counts["mastered_count"] or 0),
        "overdue_review_count": overdue_review_count,
        "today_items": {"completed": completed_item_count, "total": len(planned_units)},
        "today_prompts": {"completed": completed_prompts, "total": total_prompts},
    }
    return {
        "review_count": review_count,
        "offset": offset,
        "limit": limit,
        "learning_count": _planned_unit_count(new_items),
        "internalized_count": int(conn.execute(
            "SELECT COUNT(*) FROM learning_items WHERE status = 'reading_mastered' AND user_id IS ?",
            (user_id,),
        ).fetchone()[0]),
        "weak_skill": weak_skill,
        "skill_counts": skill_counts,
        "new_item_count": _planned_unit_count(new_items),
        "review_item_count": _planned_unit_count(review_items),
        "overdue_review_count": overdue_review_count,
        "plan_progress": progress,
        "tasks": [],
    }


@config.cache_env_file_reads
def get_progress(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    ensure_daily_plan(conn, user_id)
    if conn.in_transaction:
        conn.commit()
    conn.execute("BEGIN")
    summary = _stored_today_summary(conn, user_id, 0, 0)
    return summary["plan_progress"]


def _stored_overdue_review_count(
    conn: sqlite3.Connection,
    user_id: str | None,
    excluded_units: set[tuple[str, str]],
    now,
    enabled_skills: set[str],
    progressive_settings: dict[str, Any],
) -> int:
    query = """SELECT learning_items.*,
                      item_skill_states.skill AS state_skill,
                      item_skill_states.score AS state_score,
                      item_skill_states.review_count AS state_review_count,
                      item_skill_states.linked_review_count AS state_linked_review_count,
                      item_skill_states.next_review_at AS state_next_review_at
               FROM learning_items
               JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
               WHERE learning_items.user_id IS ?
                 AND learning_items.started_at IS NOT NULL
                 AND learning_items.status != 'archived'
                 AND learning_items.priority != 'skip'
                 AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
                 AND learning_items.meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')"""
    rows = conn.execute(query, (user_id,)).fetchall()
    items: dict[str, dict[str, Any]] = {}
    for row in rows:
        item_id = row["id"]
        item = items.get(item_id)
        if item is None:
            item = dict(row)
            for field in (
                "state_skill",
                "state_score",
                "state_review_count",
                "state_linked_review_count",
                "state_next_review_at",
            ):
                item.pop(field, None)
            item["skills"] = {}
            item["_skill_states"] = {}
            items[item_id] = item
        skill = row["state_skill"]
        if skill:
            item["skills"][skill] = int(row["state_score"] or 0)
            item["_skill_states"][skill] = {
                "score": int(row["state_score"] or 0),
                "review_count": int(row["state_review_count"] or 0),
                "linked_review_count": int(row["state_linked_review_count"] or 0),
                "next_review_at": row["state_next_review_at"],
            }

    video_item_ids = {
        row["item_id"] for row in conn.execute(
            "SELECT DISTINCT item_id FROM video_contexts WHERE owner_scope = ?",
            (_user_scope(user_id),),
        )
    }
    cet_terms: set[str] | None = None
    if deps.practice_item_scope() == "cet4_6_only":
        cet_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4-6'")
        }
    from api.services.learning_progress import current_time

    now_value = current_time(now)
    overdue_count = 0
    for item_id, item in items.items():
        if cet_terms is not None and normalize_term(item["text"]) not in cet_terms:
            continue
        selected = items_service.selected_practice_skills(item)
        unpracticed_video_forms = [
            skill for skill in config.VIDEO_INITIAL_SKILLS
            if item_id in video_item_ids
            and skill in selected
            and int(item["_skill_states"].get(skill, {}).get("review_count") or 0) == 0
        ]
        started_at = parse_iso(item.get("started_at"))
        if (
            started_at
            and study_day(started_at) == study_day(now_value)
            and not unpracticed_video_forms
        ):
            continue
        due_skills = _available_due_skills(
            conn,
            item,
            now,
            skill_states=item["_skill_states"],
            enabled_skills=enabled_skills,
            progressive_settings=progressive_settings,
        )
        unscheduled_skills = set([*due_skills, *unpracticed_video_forms]) - {
            skill for scheduled_item_id, skill in excluded_units if scheduled_item_id == item_id
        }
        overdue_count += len(unscheduled_skills)
    return overdue_count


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
    scope = _user_scope(user_id)
    planned_skills = scheduled_skills_for_item(conn, item_id, user_id)
    return bool(planned_skills) and (skill is None or skill in planned_skills)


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
           WHERE user_scope = ? AND plan_date = date('now', '+4 hours')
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
               WHERE user_scope = ? AND plan_date = date('now','+4 hours') AND plan_kind = ? AND is_active = 1""",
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


def bind_tasks_to_current_plan(
    conn: sqlite3.Connection,
    tasks: list[dict[str, Any]],
    user_id: str | None,
) -> None:
    task_ids = list(dict.fromkeys(task["id"] for task in tasks if task.get("id")))
    if not task_ids:
        return
    plan_date = conn.execute("SELECT date('now', '+4 hours')").fetchone()[0]
    _bind_tasks_to_plan(
        conn,
        [(task_id, _user_scope(user_id), plan_date) for task_id in task_ids],
    )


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
    conn.executemany(
        """INSERT INTO learning_daily_plan_tasks (task_id, user_scope, plan_date)
           VALUES (?, ?, ?)
           ON CONFLICT(task_id) DO UPDATE SET
             user_scope = excluded.user_scope,
             plan_date = excluded.plan_date""",
        task_bindings,
    )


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
    if binding["user_scope"] != scope or binding["plan_date"] != conn.execute("SELECT date('now','+4 hours')").fetchone()[0]:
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
            ensure_daily_plan(conn, user_id)
        if conn.in_transaction:
            conn.commit()
        conn.execute("BEGIN")
        summary = _stored_today_summary(conn, user_id, offset, limit)
        if summary is not None:
            return summary
    plan = get_plan(conn, user_id, release_write_lock=not include_tasks)
    task_specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]] = []
    filtered_task_specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]] = []
    skill_counts = {name: 0 for name in SKILLS}
    for kind, items in (("new", plan["new_items"]), ("review", plan["review_items"])):
        specs_by_skill: dict[str, list[tuple[dict[str, Any], Skill, dict[str, Any] | None]]] = {
            name: [] for name in SKILLS
        }
        for item in items:
            if item.get("priority") == "skip" or not practice_service.has_practice_meaning(item):
                continue
            forms = practice_service.forms_for_learning_unit(conn, item, kind)
            planned_skills = set(_decode_planned_skills(item.get("planned_skills")))
            forms = [form for form in forms if form in planned_skills]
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
        matches = wordbook_service.word_book_matches(
            conn, [item["text"] for item, _form, _context in task_specs]
        )
        all_tasks = practice_service.create_tasks_batch(conn, task_specs, matches)
        started_ids = {
            item["id"] for item, _form, _context in task_specs
            if item.get("started_at") is None
        }
        for item_id in started_ids:
            start_learning_item(conn, item_id)
        bind_tasks_to_current_plan(conn, all_tasks, user_id)
        version = input_version(conn, user_id)
        conn.execute(
            """UPDATE learning_daily_plan_state SET input_version = ?
               WHERE user_scope = ? AND plan_date = date('now','+4 hours') AND input_version IS NOT ?""",
            (version, _user_scope(user_id), version),
        )
        visible_ids = {f"{item['id']}:{form}" for item, form, _context in filtered_task_specs}
        visible_tasks = [task for task in all_tasks if f"{task['item_id']}:{task['skill']}" in visible_ids]
        tasks = visible_tasks[offset: offset + limit]
    selected_states = [
        (state["skill"], int(state["score"] or 0))
        for item in [*plan["new_items"], *plan["review_items"]]
        for state in item.get("skill_states", [])
        if state["skill"] in item["practice_skills"]
    ]
    skill_avg = {
        skill_name: sum(score for state_skill, score in selected_states if state_skill == skill_name)
        / max(1, sum(state_skill == skill_name for state_skill, _score in selected_states))
        for skill_name in SKILLS
    }
    weak = min(
        (name for name, count in skill_counts.items() if count),
        key=lambda name: skill_avg.get(name, 0),
        default=None,
    )
    return {
        "review_count": due_count,
        "offset": offset,
        "limit": limit,
        "learning_count": _planned_unit_count(plan["new_items"]),
        "internalized_count": conn.execute(
            "SELECT COUNT(*) FROM learning_items WHERE status = 'reading_mastered' AND user_id IS ?",
            (user_id,),
        ).fetchone()[0],
        "weak_skill": weak,
        "skill_counts": skill_counts,
        "new_item_count": _planned_unit_count(plan["new_items"]),
        "review_item_count": _planned_unit_count(plan["review_items"]),
        "overdue_review_count": plan["overdue_review_count"],
        "plan_progress": plan["progress"],
        "tasks": tasks,
    }
