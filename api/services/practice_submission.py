from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any
from uuid import uuid4

from api.request_diagnostics import measure_request_phase
from api.schemas import SubmitPractice
from api.services import daily_plan as daily_plan_service
from api.services import learning_progress as learning_progress_service
from api.services import learning_sync as learning_sync_service
from api.services.study_calendar import study_operation, next_study_day_at, study_day_range
from api.utils import normalize_answer, row_to_dict


class PracticeTaskNotFoundError(LookupError):
    """The task is missing or does not belong to the current learner."""


class PracticeTaskAlreadyCompletedError(ValueError):
    """A completed prompt cannot be submitted again for additional score."""


class PracticeTaskNotScheduledError(ValueError):
    """The task is no longer an active ability in today's plan."""


class PracticeSkillStateNotFoundError(LookupError):
    """The task does not have a corresponding learner skill state."""


@study_operation()
def submit_practice(
    conn: sqlite3.Connection,
    task_id: str,
    payload: SubmitPractice,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Submit one prompt, including plan eligibility, retries and unit completion."""
    with measure_request_phase("plan_validation"):
        if not daily_plan_service.task_is_currently_scheduled(conn, task_id, user_id):
            raise PracticeTaskNotScheduledError
    task = row_to_dict(conn.execute("SELECT * FROM practice_tasks WHERE id = ? AND user_id IS ?", (task_id, user_id)).fetchone())
    if not task:
        raise PracticeTaskNotFoundError
    if task.get("status") != "pending":
        raise PracticeTaskAlreadyCompletedError
    state = row_to_dict(
        conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?", (task["item_id"], task["skill"])).fetchone()
    )
    if not state:
        raise PracticeSkillStateNotFoundError
    item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (task["item_id"], user_id)).fetchone())
    if not item:
        raise PracticeTaskNotFoundError

    operation_time = learning_progress_service.current_time()
    operation_time_text = operation_time.isoformat()
    plan_binding = conn.execute(
        """SELECT learning_daily_plan_tasks.user_scope, learning_daily_plan_tasks.plan_date,
                  learning_daily_plan_items.plan_kind
           FROM learning_daily_plan_tasks
           LEFT JOIN learning_daily_plan_items
             ON learning_daily_plan_items.user_scope = learning_daily_plan_tasks.user_scope
            AND learning_daily_plan_items.plan_date = learning_daily_plan_tasks.plan_date
            AND learning_daily_plan_items.item_id = ?
           WHERE learning_daily_plan_tasks.task_id = ?""",
        (task["item_id"], task_id),
    ).fetchone()
    unit_kind = plan_binding["plan_kind"] if plan_binding else ("new" if item.get("memory_review_count", 0) == 0 else "review")
    first_skill_practice = int(state.get("review_count") or 0) == 0
    self_rating = payload.self_rating
    user_answer = payload.user_answer
    scoring_rating = "failure" if user_answer == "__unknown__" and self_rating is None else self_rating
    is_self_check = task["task_type"] in ("speaking_self_check", "usage_self_check") or self_rating is not None
    if is_self_check:
        is_correct = self_rating == "success"
        feedback = "回答成功" if is_correct else "差一点" if self_rating == "almost" else "本次还没掌握"
    elif task["task_type"] == "spelling_input":
        is_correct = normalize_answer(user_answer) == normalize_answer(task["correct_answer"])
        feedback = "拼写正确" if is_correct else "拼写需要复习"
    else:
        is_correct = user_answer == task["correct_answer"]
        feedback = "回答正确" if is_correct else "识别不对"

    scoring_due_at = None if unit_kind == "new" or first_skill_practice else state.get("next_review_at")
    score_change = learning_progress_service.practice_evidence_change(
        task["task_type"], is_correct, scoring_rating,
        scoring_due_at, operation_time
    )
    if score_change < 0:
        study_date = learning_progress_service.study_day(operation_time).isoformat()
        already_deducted = conn.execute(
            """SELECT 1 FROM practice_results
               WHERE item_id = ? AND skill = ?
                 AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)
                 AND is_correct = 0 AND COALESCE(self_rating, '') != 'almost'
               LIMIT 1""",
            (task["item_id"], task["skill"], *study_day_range(study_date)),
        ).fetchone()
        if already_deducted:
            score_change = 0
    linked_skill = (
        learning_progress_service.linked_skill_for(task["skill"])
        if daily_plan_service.cross_skill_scoring_enabled(conn, user_id)
        else None
    )
    linked_score_change = 0
    new_linked_skill_score: int | None = None
    linked_next_review_at: str | None = None
    linked_state = None
    apply_linked_evidence = False
    sync_linked_score_delta = 0
    if linked_skill:
        linked_state = row_to_dict(
            conn.execute(
                "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
                (task["item_id"], linked_skill),
            ).fetchone()
        )
        if linked_state:
            evidence_change = learning_progress_service.linked_practice_evidence_change(
                task["skill"], is_correct, scoring_due_at, operation_time
            )
            if evidence_change < 0:
                study_date = learning_progress_service.study_day(operation_time).isoformat()
                already_transferred = conn.execute(
                    """SELECT 1 FROM practice_results
                       WHERE item_id = ? AND skill = ? AND linked_skill = ?
                         AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)
                         AND is_correct = 0 AND COALESCE(self_rating, '') != 'almost'
                       LIMIT 1""",
                    (task["item_id"], task["skill"], linked_skill, *study_day_range(study_date)),
                ).fetchone()
                if already_transferred:
                    evidence_change = 0
                else:
                    apply_linked_evidence = True
            else:
                apply_linked_evidence = True
            if apply_linked_evidence:
                sync_linked_score_delta = evidence_change
            linked_old_score = int(linked_state["score"] or 0)
            new_linked_skill_score = learning_progress_service.clamp_score(linked_old_score + evidence_change)
            linked_score_change = new_linked_skill_score - linked_old_score
            if apply_linked_evidence:
                has_linked_history = (
                    int(linked_state.get("review_count") or 0) > 0
                    or int(linked_state.get("linked_review_count") or 0) > 0
                )
                linked_interval_days = (
                    learning_progress_service.review_interval_days(new_linked_skill_score)
                    if has_linked_history
                    else 1
                )
                linked_next_review_at = learning_progress_service.next_review_at_with_capacity(
                    conn,
                    task["item_id"],
                    linked_skill,
                    linked_interval_days,
                    now=operation_time,
                    user_id=user_id,
                )
            else:
                linked_next_review_at = linked_state.get("next_review_at")
    interval_qualified = (
        False if unit_kind == "new" or first_skill_practice
        else learning_progress_service.is_interval_qualified(state.get("next_review_at"), operation_time)
    )
    is_dont_know = user_answer == "__unknown__"
    should_record_mistake = not is_dont_know and not is_correct and self_rating != "almost"
    mistake_type = learning_progress_service.mistake_type_for_task(task["task_type"])
    if is_dont_know:
        feedback = "已标记为不知道"

    result_id = str(uuid4())
    conn.execute(
        """INSERT INTO practice_results
           (id, user_id, task_id, item_id, skill, task_type, user_answer, correct_answer, is_correct, self_rating, score_change, linked_skill, linked_score_change, stability_change, interval_qualified, feedback, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)""",
        (
            result_id, user_id, task_id, task["item_id"], task["skill"], task["task_type"],
            user_answer, task["correct_answer"], int(is_correct), self_rating, score_change,
            linked_skill, linked_score_change if linked_skill else None,
            int(interval_qualified), feedback, operation_time_text,
        ),
    )
    conn.execute(
        "UPDATE practice_tasks SET status = 'completed', completed_at = ? WHERE id = ?",
        (operation_time_text, task_id),
    )
    old_score = int(state["score"] or 0)
    new_skill_score = learning_progress_service.clamp_score(old_score + score_change)
    applied_score_change = new_skill_score - old_score
    conn.execute(
        "UPDATE item_skill_states SET score = ?, next_practice_focus = ?, updated_at = ? WHERE id = ?",
        (
            new_skill_score,
            task["skill"] if not is_correct and self_rating != "almost" else None,
            operation_time_text,
            state["id"],
        ),
    )
    if (
        linked_state and linked_skill and new_linked_skill_score is not None
        and linked_next_review_at and apply_linked_evidence
    ):
        conn.execute(
            """UPDATE item_skill_states
               SET score = ?, linked_review_count = linked_review_count + 1,
                   next_review_at = ?, updated_at = ?
               WHERE id = ?""",
            (new_linked_skill_score, linked_next_review_at, operation_time_text, linked_state["id"]),
        )
    status = learning_progress_service.refresh_item_status(conn, task["item_id"], operation_time)
    if should_record_mistake:
        conn.execute(
            """INSERT INTO mistakes (id, user_id, item_id, skill, task_type, user_answer, correct_answer, mistake_type)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (str(uuid4()), user_id, task["item_id"], task["skill"], task["task_type"], user_answer or self_rating, task["correct_answer"], mistake_type),
        )

    retry_required = not is_correct and self_rating != "almost"
    retry_task_id = None
    if retry_required:
        retry_task_id = str(uuid4())
        conn.execute(
            """INSERT INTO practice_tasks
               (id, user_id, item_id, skill, task_type, prompt, correct_answer, options)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                retry_task_id, user_id, task["item_id"], task["skill"], task["task_type"],
                task["prompt"], task["correct_answer"], task.get("options"),
            ),
        )
        daily_plan_service.bind_task_to_existing_plan(conn, retry_task_id, task_id)

    completion = _complete_learning_unit(conn, task, item, user_id, plan_binding, operation_time)
    unit_complete = completion is not None
    if completion is not None:
        skill_outcome, interval_step, next_due = completion
        final_state = row_to_dict(
            conn.execute(
                "SELECT score, next_review_at FROM item_skill_states WHERE item_id = ? AND skill = ?",
                (task["item_id"], task["skill"]),
            ).fetchone()
        )
        new_skill_score = int(final_state["score"] or 0) if final_state else new_skill_score
        next_due = final_state["next_review_at"] if final_state else next_due
        interval_days = (
            1 if first_skill_practice
            else learning_progress_service.review_interval_days(new_skill_score)
        )
        status = learning_progress_service.refresh_item_status(conn, task["item_id"], operation_time)
        outcome = skill_outcome
    else:
        outcome = None
        interval_days = (
            1 if first_skill_practice
            else learning_progress_service.review_interval_days(new_skill_score)
        )
        next_due = state.get("next_review_at")

    learning_sync_service.record_practice_result(
        conn,
        result_id=result_id,
        task=task,
        item=item,
        before_state=state,
        before_linked_state=linked_state,
        score_delta=score_change,
        linked_skill=linked_skill,
        linked_score_delta=sync_linked_score_delta,
        is_correct=is_correct,
        self_rating=self_rating,
        interval_qualified=interval_qualified,
        happened_at=operation_time_text,
    )

    return {
        "is_correct": is_correct,
        "self_rating": self_rating,
        "skill": task["skill"],
        "correct_answer": task["correct_answer"],
        "score_change": applied_score_change,
        "new_skill_score": new_skill_score,
        "linked_skill": linked_skill,
        "linked_score_change": linked_score_change if linked_skill else 0,
        "new_linked_skill_score": new_linked_skill_score,
        "linked_next_review_at": linked_next_review_at,
        "item_status": status,
        "unit_complete": unit_complete,
        "unit_result": outcome,
        "review_interval_days": interval_days,
        "next_review_at": next_due,
        "retry_required": retry_required,
        "retry_task_id": retry_task_id,
        "feedback": feedback,
    }


def _complete_learning_unit(
    conn: sqlite3.Connection,
    task: dict[str, Any],
    item: dict[str, Any],
    user_id: str | None,
    plan_binding: sqlite3.Row | None,
    operation_time: datetime,
) -> tuple[str, int, str] | None:
    """Finish only this ability; update the item summary after its last ability."""
    if plan_binding:
        pending = conn.execute(
            """SELECT practice_tasks.skill FROM practice_tasks
               JOIN learning_daily_plan_tasks ON learning_daily_plan_tasks.task_id = practice_tasks.id
               WHERE learning_daily_plan_tasks.user_scope = ?
                 AND learning_daily_plan_tasks.plan_date = ?
                 AND practice_tasks.item_id = ? AND practice_tasks.user_id IS ?
                 AND practice_tasks.status = 'pending'""",
            (plan_binding["user_scope"], plan_binding["plan_date"], task["item_id"], user_id),
        ).fetchall()
    else:
        pending = conn.execute(
            """SELECT skill FROM practice_tasks
               WHERE item_id = ? AND user_id IS ? AND status = 'pending'""",
            (task["item_id"], user_id),
        ).fetchall()
    if any(row["skill"] == task["skill"] for row in pending):
        return None
    update_item_summary = not pending
    from api.services import items as items_service

    operation_time_text = operation_time.isoformat()
    learning_day = plan_binding["plan_date"] if plan_binding else learning_progress_service.study_day(operation_time).isoformat()
    results = conn.execute(
        """SELECT * FROM practice_results
           WHERE item_id = ? AND study_day(created_at) = ?
           ORDER BY created_at ASC""",
        (item["id"], learning_day),
    ).fetchall()
    if not results:
        return (
            item.get("memory_last_result") or "success",
            int(item.get("memory_interval_step") or 0),
            item.get("memory_next_review_at") or next_study_day_at(now=operation_time),
        )

    result_rows = [dict(row) for row in results]
    by_skill: dict[str, list[dict[str, Any]]] = {}
    for result in result_rows:
        by_skill.setdefault(result["skill"], []).append(result)
    selected = items_service.selected_practice_skills(item)
    first_review_at = next_study_day_at(1, operation_time)
    scheduled_dates: list[tuple[datetime, str, int]] = []
    outcomes: list[str] = []

    for skill, skill_results in by_skill.items():
        if skill not in selected:
            continue
        last_result = skill_results[-1]
        skill_failed = not last_result["is_correct"] and last_result.get("self_rating") != "almost"
        skill_result = "failed" if skill_failed else "almost" if last_result.get("self_rating") == "almost" else "success"
        outcomes.append(skill_result)
        if skill != task["skill"]:
            continue
        state = row_to_dict(
            conn.execute(
                "SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?",
                (item["id"], skill),
            ).fetchone()
        )
        if not state:
            continue
        failure = next(
            (row for row in reversed(skill_results) if not row["is_correct"] and row.get("self_rating") != "almost"),
            None,
        )
        mistake_type = learning_progress_service.mistake_type_for_task(failure["task_type"]) if failure else None
        next_focus = learning_progress_service.focus_for_mistake(mistake_type) if failure and mistake_type else None
        interval_days = learning_progress_service.actual_interval_days(state, operation_time)
        score = int(state["score"] or 0)
        first_skill_review = int(state.get("review_count") or 0) == 0
        skill_next_review_at = learning_progress_service.next_review_at_with_capacity(
            conn,
            item["id"],
            skill,
            1 if first_skill_review else learning_progress_service.review_interval_days(score),
            operation_time,
            user_id,
        )
        conn.execute(
            """UPDATE item_skill_states
               SET review_count = review_count + 1,
                   retrieval_count = retrieval_count + ?,
                   mistake_count = mistake_count + ?, lapse_count = lapse_count + ?,
                   consecutive_successes = CASE WHEN ? = 'success' THEN consecutive_successes + 1 ELSE 0 END,
                   last_result = ?, last_interval_days = ?,
                   last_success_at = CASE WHEN ? = 'success' THEN ? ELSE last_success_at END,
                   last_mistake_type = ?, next_practice_focus = ?,
                   last_reviewed_at = ?, next_review_at = ?, updated_at = ?
               WHERE id = ?""",
            (
                int(skill_result == "success"),
                sum(1 for row in skill_results if not row["is_correct"] and row.get("self_rating") != "almost"),
                int(skill_failed),
                skill_result,
                skill_result,
                interval_days,
                skill_result,
                operation_time_text,
                mistake_type,
                next_focus,
                operation_time_text,
                skill_next_review_at,
                operation_time_text,
                state["id"],
            ),
        )
        scheduled_interval_days = 1 if first_skill_review else learning_progress_service.review_interval_days(score)
        scheduled_dates.append(
            (
                learning_progress_service.current_time(datetime.fromisoformat(skill_next_review_at)),
                skill_next_review_at,
                scheduled_interval_days,
            )
        )
    outcome = "failed" if "failed" in outcomes else "almost" if "almost" in outcomes else "success"
    if update_item_summary:
        practiced_states = conn.execute(
            """SELECT score, next_review_at FROM item_skill_states
               WHERE item_id = ? AND skill IN (%s) AND review_count > 0"""
            % ",".join("?" for _ in selected),
            (item["id"], *selected),
        ).fetchall() if selected else []
        scheduled_dates = [
            (learning_progress_service.current_time(datetime.fromisoformat(row["next_review_at"])), row["next_review_at"], learning_progress_service.review_interval_days(int(row["score"] or 0)))
            for row in practiced_states if row["next_review_at"]
        ]
    if scheduled_dates:
        _, next_due, interval_days = min(scheduled_dates, key=lambda row: row[0])
        interval_step = learning_progress_service.REVIEW_INTERVAL_DAYS.index(interval_days)
    else:
        next_due = first_review_at
        interval_step = 0

    if update_item_summary:
        conn.execute(
            """UPDATE learning_items
               SET memory_interval_step = ?, memory_next_review_at = ?, memory_last_result = ?,
                   memory_last_reviewed_at = ?, memory_review_count = memory_review_count + 1,
                   started_at = COALESCE(started_at, ?), updated_at = ?
               WHERE id = ? AND user_id IS ?""",
            (
                interval_step,
                next_due,
                outcome,
                operation_time_text,
                operation_time_text,
                operation_time_text,
                item["id"],
                user_id,
            ),
        )
    learning_progress_service.refresh_item_status(conn, item["id"], operation_time)
    return _result_outcome(by_skill[task["skill"]][-1]), interval_step, next_due


def _result_outcome(result: dict[str, Any]) -> str:
    if not result["is_correct"] and result.get("self_rating") != "almost":
        return "failed"
    return "almost" if result.get("self_rating") == "almost" else "success"
