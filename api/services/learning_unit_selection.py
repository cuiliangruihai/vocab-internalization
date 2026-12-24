from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any, Iterable

from api import config, deps
from api.services import items as items_service
from api.services import learning_progress
from api.services.progression import is_skill_unlocked
from api.services.study_calendar import study_day, study_day_range, study_operation
from api.utils import parse_iso


class LearningUnitSelection:
    """Read one batch of learning facts and choose its available abilities.

    A selection is a read-only snapshot. Recreate it after writing practice
    results or tasks. Callers supply learning items, not query caches; all
    selection rules and batched task/result reads stay inside this module.
    """

    @study_operation()
    def __init__(
        self,
        conn: sqlite3.Connection,
        items: Iterable[dict[str, Any]],
        now: datetime | None = None,
    ):
        self._conn = conn
        self._now = learning_progress.current_time(now)
        self._enabled = set(deps.mixed_practice_skills())
        self._progressive = deps.progressive_practice_settings()
        self._states: dict[str, dict[str, dict[str, Any]]] = {}
        self._video_items: set[str] = set()
        self._pending: dict[str, set[str]] = {}
        self._practiced: dict[str, set[str]] = {}
        self._activity_loaded = False
        scoped_ids: dict[str | None, set[str]] = {}
        for item in items:
            if item.get("id"):
                scoped_ids.setdefault(item.get("user_id"), set()).add(str(item["id"]))
        self._scoped_ids: dict[str | None, list[str]] = {
            user_id: sorted(ids) for user_id, ids in scoped_ids.items()
        }
        for user_id, item_ids in self._scoped_ids.items():
            scope = f"user:{user_id}" if user_id else "anonymous"
            for offset in range(0, len(item_ids), 500):
                batch = item_ids[offset:offset + 500]
                placeholders = ",".join("?" for _ in batch)
                for row in conn.execute(
                    f"""SELECT item_id, skill, score, review_count, linked_review_count, next_review_at
                        FROM item_skill_states WHERE item_id IN ({placeholders})""",
                    batch,
                ):
                    self._states.setdefault(row["item_id"], {})[row["skill"]] = dict(row)
                self._video_items.update(
                    row["item_id"] for row in conn.execute(
                        f"""SELECT DISTINCT item_id FROM video_contexts
                            WHERE item_id IN ({placeholders}) AND owner_scope = ?""",
                        [*batch, scope],
                    )
                )

    def _ensure_daily_activity_loaded(self) -> None:
        if self._activity_loaded:
            return
        self._activity_loaded = True
        learning_day = study_day(self._now)
        plan_date = learning_day.isoformat()
        result_range = study_day_range(learning_day)
        for user_id, item_ids in self._scoped_ids.items():
            scope = f"user:{user_id}" if user_id else "anonymous"
            for offset in range(0, len(item_ids), 500):
                batch = item_ids[offset:offset + 500]
                placeholders = ",".join("?" for _ in batch)
                for row in self._conn.execute(
                    f"""SELECT practice_tasks.item_id, practice_tasks.skill
                        FROM practice_tasks
                        JOIN learning_daily_plan_tasks ON learning_daily_plan_tasks.task_id = practice_tasks.id
                        WHERE practice_tasks.item_id IN ({placeholders})
                          AND practice_tasks.user_id IS ? AND practice_tasks.status = 'pending'
                          AND learning_daily_plan_tasks.user_scope = ?
                          AND learning_daily_plan_tasks.plan_date = ?""",
                    [*batch, user_id, scope, plan_date],
                ):
                    self._pending.setdefault(row["item_id"], set()).add(row["skill"])
                for row in self._conn.execute(
                    f"""SELECT DISTINCT item_id, skill FROM practice_results
                        WHERE item_id IN ({placeholders})
                          AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)""",
                    [*batch, *result_range],
                ):
                    self._practiced.setdefault(row["item_id"], set()).add(row["skill"])

    def scores_for(self, item: dict[str, Any]) -> dict[str, int]:
        states = self._states.get(item["id"], {})
        return {skill: int(states.get(skill, {}).get("score") or 0) for skill in config.SKILLS}

    def unpracticed_video_skills(self, item: dict[str, Any]) -> list[str]:
        if item.get("priority") == "skip" or item.get("status") == "archived" or item["id"] not in self._video_items:
            return []
        selected = items_service.selected_practice_skills(item)
        states = self._states.get(item["id"], {})
        return [
            skill for skill in config.VIDEO_INITIAL_SKILLS
            if skill in selected and int(states.get(skill, {}).get("review_count") or 0) == 0
        ]

    def due_skills_for(self, item: dict[str, Any]) -> list[str]:
        if not item.get("started_at"):
            return []
        selected = items_service.selected_practice_skills(item)
        states = self._states.get(item["id"], {})
        scores = self.scores_for(item)
        due = []
        for skill in selected:
            state = states.get(skill, {})
            due_at = parse_iso(state.get("next_review_at"))
            if (
                (int(state.get("review_count") or 0) > 0 or int(state.get("linked_review_count") or 0) > 0)
                and due_at is not None
                and due_at <= self._now
                and skill in self._enabled
                and is_skill_unlocked(skill, scores, self._progressive)
            ):
                due.append(skill)
        return due

    def forms_for(
        self,
        item: dict[str, Any],
        kind: str,
        *,
        planned_skills: list[str] | None = None,
    ) -> list[str]:
        selected = items_service.selected_practice_skills(item)
        scores = self.scores_for(item)
        video_priority = self.unpracticed_video_skills(item)
        is_video = item["id"] in self._video_items
        if is_video and (kind == "new" or not item.get("started_at")):
            candidates = video_priority
        elif kind == "new" or not item.get("started_at"):
            if item["primary_skill"] == "reading" and scores["reading"] >= learning_progress.READING_MASTERED_THRESHOLD:
                candidates = [
                    skill for skill in selected
                    if skill != "reading" and skill in self._enabled
                    and is_skill_unlocked(skill, scores, self._progressive)
                ][:1]
            else:
                candidates = [item["primary_skill"]]
        else:
            candidates = self.due_skills_for(item)
        candidates = list(dict.fromkeys([*video_priority, *candidates]))
        candidates = [
            skill for skill in candidates
            if skill in video_priority
            or (skill in self._enabled and is_skill_unlocked(skill, scores, self._progressive))
        ]
        self._ensure_daily_activity_loaded()
        pending = self._pending.get(item["id"], set())
        practiced = self._practiced.get(item["id"], set())
        if pending:
            candidates = [
                skill for skill in selected
                if skill in pending or (skill in candidates and skill not in practiced)
            ]
        else:
            candidates = [skill for skill in candidates if skill not in practiced]
        if planned_skills is not None:
            candidates = [skill for skill in candidates if skill in planned_skills]
        if is_video:
            candidates = [
                *[skill for skill in config.VIDEO_INITIAL_SKILLS if skill in candidates and skill in video_priority],
                *[skill for skill in candidates if skill not in video_priority],
            ]
        return list(dict.fromkeys(candidates))
