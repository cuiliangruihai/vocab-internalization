from __future__ import annotations

from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException

from api import config
from api import deps
from api.routers import auth
from api.schemas import Skill, SubmitPractice
from api.services import items as items_service
from api.services import memory as memory_service
from api.services import practice as practice_service
from api.services import learning_workflow as learning_workflow_service
from api.services import tts as tts_service
from api.services import wordbook as wordbook_service
from api.services.progression import is_skill_unlocked, unlock_rules_by_target
from api.utils import clamp_score, normalize_answer, now_iso, row_to_dict

router = APIRouter()

SKILLS = config.SKILLS


def practice_scope_clause(scope: str) -> str:
    if scope != "cet4_6_only":
        return ""
    return """
      AND EXISTS (
        SELECT 1 FROM word_book_entries
        WHERE word_book_entries.book_id = 'cet4-6'
          AND word_book_entries.text = lower(trim(learning_items.text))
      )
    """


def practice_ready_clause() -> str:
    return "AND trim(COALESCE(learning_items.meaning_zh, '')) != '' AND learning_items.meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')"


def progressive_clause(settings: dict[str, Any]) -> str:
    if not settings.get("progressive_enabled"):
        return ""
    rules_by_target = unlock_rules_by_target(settings)
    if not rules_by_target:
        return ""
    unlocked_targets = set(rules_by_target)
    free_skills = ", ".join(f"'{skill}'" for skill in SKILLS if skill not in unlocked_targets)
    free_clause = f"item_skill_states.skill IN ({free_skills})" if free_skills else "0"
    def prerequisites_for(target: str, visiting: set[str] | None = None) -> list[str]:
        if target in (visiting or set()):
            return ["0"]
        next_visiting = {*(visiting or set()), target}
        prerequisites: list[str] = []
        for rule in rules_by_target.get(target, []):
            source = str(rule["from_skill"])
            min_score = max(0, min(100, int(rule.get("min_score", 60))))
            prerequisites.append(
                f"""COALESCE((SELECT score FROM item_skill_states prereq
                              WHERE prereq.item_id = learning_items.id AND prereq.skill = '{source}'), 0) >= {min_score}"""
            )
            prerequisites.extend(prerequisites_for(source, next_visiting))
        return prerequisites

    target_clauses = []
    for target, target_rules in rules_by_target.items():
        prerequisites = prerequisites_for(target)
        if prerequisites:
            target_clauses.append(f"(item_skill_states.skill = '{target}' AND ({' AND '.join(prerequisites)}))")
    joined = " OR ".join([free_clause, *target_clauses])
    return f"""
      AND ({joined})
    """


@router.post("/api/items/{item_id}/practice", status_code=201)
def create_item_practice(item_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone())
        if not item:
            raise HTTPException(status_code=404, detail="学习项不存在")
        if not practice_service.has_practice_meaning(item):
            return {"tasks": []}
        if not learning_workflow_service.ensure_item_scheduled(conn, item_id, user_id):
            raise HTTPException(status_code=409, detail="今日学习计划已达到数量上限")
        progressive = deps.progressive_practice_settings()
        scores = {
            row["skill"]: row["score"]
            for row in conn.execute("SELECT skill, score FROM item_skill_states WHERE item_id = ?", (item_id,))
        }
        states = conn.execute(
            """
            SELECT * FROM item_skill_states
            WHERE item_id = ?
            ORDER BY
              CASE WHEN next_practice_focus IS NOT NULL THEN 0 ELSE 1 END ASC,
              stability_level ASC,
              score ASC,
              mistake_count DESC
            """,
            (item_id,),
        ).fetchall()
        states = [state for state in states if is_skill_unlocked(state["skill"], scores, progressive)]
        specs = [(item, state["skill"], None) for state in states]
        matches = wordbook_service.word_book_matches(conn, [item["text"] for item, _skill, _context in specs]) if specs else {}
        first_audio_spec = next((spec for spec in specs if spec[1] in ("reading", "listening")), None)
        audio = tts_service.cached_audio_assets(conn, [first_audio_spec[0]["id"]], deps.AUDIO_DIR) if first_audio_spec else {}
        tasks = practice_service.create_tasks_batch(conn, specs, matches, audio)
        learning_workflow_service.bind_tasks_to_current_plan(conn, tasks, user_id)
        return {"tasks": tasks}


@router.get("/api/practice/today")
def today_practice(
    skill: Skill | Literal["mixed"] | None = None,
    offset: int = 0,
    limit: int = 50,
    include_tasks: bool = True,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    skill_filter = None if skill in (None, "mixed") else skill
    with deps.connect() as conn:
        plan = learning_workflow_service.get_plan(conn, user_id)
        plan_item_ids = list(dict.fromkeys(
            item["id"] for item in [*plan["new_items"], *plan["review_items"]]
        ))
        plan_filter = "AND learning_items.id IN (" + ",".join("?" for _ in plan_item_ids) + ")" if plan_item_ids else "AND 0"
        enabled_mixed_skills = deps.mixed_practice_skills()
        scope_clause = practice_scope_clause(deps.practice_item_scope())
        ready_clause = practice_ready_clause()
        progressive_filter = progressive_clause(deps.progressive_practice_settings())
        skill_clause = "AND item_skill_states.skill = ?" if skill_filter else f"AND item_skill_states.skill IN ({','.join(['?'] * len(enabled_mixed_skills))})"
        params: list[Any] = [now_iso(), user_id]
        if skill_filter:
            params.append(skill_filter)
        else:
            params.extend(enabled_mixed_skills)
        tasks = []
        if include_tasks:
            due = conn.execute(
                f"""
                SELECT item_skill_states.*
                FROM item_skill_states
                JOIN learning_items ON learning_items.id = item_skill_states.item_id
                WHERE next_review_at <= ? AND learning_items.user_id IS ? AND learning_items.status != 'archived'
                {skill_clause}
                {scope_clause}
                {ready_clause}
                {progressive_filter}
                {plan_filter}
                ORDER BY
                  CASE WHEN next_practice_focus IS NOT NULL THEN 0 ELSE 1 END ASC,
                  stability_level ASC,
                  score ASC,
                  mistake_count DESC,
                  CASE learning_items.priority WHEN 'core' THEN 0 ELSE 1 END ASC
                LIMIT ? OFFSET ?
                """,
                params + plan_item_ids + [limit, offset],
            ).fetchall()
            item_ids = list(dict.fromkeys(state["item_id"] for state in due))
            items_by_id: dict[str, dict[str, Any]] = {}
            for start in range(0, len(item_ids), 500):
                batch_ids = item_ids[start:start + 500]
                placeholders = ",".join("?" for _ in batch_ids)
                items_by_id.update({
                    row["id"]: row_to_dict(row)
                    for row in conn.execute(
                        f"SELECT * FROM learning_items WHERE id IN ({placeholders})",
                        batch_ids,
                    ).fetchall()
                })
            task_specs = []
            for state in due:
                item = items_by_id.get(state["item_id"])
                if item:
                    task_specs.append((item, state["skill"], None))
            if task_specs:
                matches = wordbook_service.word_book_matches(conn, [item["text"] for item, _skill, _context in task_specs])
                first_audio_spec = next((spec for spec in task_specs if spec[1] in ("reading", "listening")), None)
                audio = tts_service.cached_audio_assets(conn, [first_audio_spec[0]["id"]], deps.AUDIO_DIR) if first_audio_spec else {}
                tasks.extend(practice_service.create_tasks_batch(conn, task_specs, matches, audio))
        learning_workflow_service.bind_tasks_to_current_plan(conn, tasks, user_id)
        weak = conn.execute(
            f"""
            SELECT item_skill_states.skill, AVG(item_skill_states.score) AS avg_score
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE learning_items.user_id IS ? AND learning_items.status != 'archived'
            {scope_clause}
            {ready_clause}
            {progressive_filter}
            GROUP BY item_skill_states.skill
            ORDER BY avg_score ASC
            LIMIT 1
            """
        , (user_id,)).fetchone()
        skill_counts = {
            row["skill"]: row["count"]
            for row in conn.execute(
                f"""
                SELECT item_skill_states.skill, COUNT(*) AS count
                FROM item_skill_states
                JOIN learning_items ON learning_items.id = item_skill_states.item_id
                WHERE next_review_at <= ? AND learning_items.user_id IS ? AND learning_items.status != 'archived'
                {scope_clause}
                {ready_clause}
                {progressive_filter}
                {plan_filter}
                GROUP BY item_skill_states.skill
                """,
                [now_iso(), user_id, *plan_item_ids],
            )
        }
        total_due = conn.execute(
            f"""
            SELECT COUNT(*) AS count
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE next_review_at <= ? AND learning_items.user_id IS ? AND learning_items.status != 'archived'
            {skill_clause}
            {scope_clause}
            {ready_clause}
            {progressive_filter}
            {plan_filter}
            """,
            [now_iso(), user_id] + ([skill_filter] if skill_filter else enabled_mixed_skills) + plan_item_ids,
        ).fetchone()["count"]
        return {
            "review_count": total_due,
            "offset": offset,
            "limit": limit,
            "learning_count": conn.execute(
                f"""
                SELECT COUNT(*) AS count
                FROM learning_items
                WHERE status != 'archived'
                  AND user_id IS ?
                {scope_clause}
                {ready_clause}
                """
            , (user_id,)).fetchone()["count"],
            "internalized_count": conn.execute(
                f"""
                SELECT COUNT(*) AS count
                FROM learning_items
                WHERE status = 'internalized'
                  AND user_id IS ?
                {scope_clause}
                {ready_clause}
                """
            , (user_id,)).fetchone()["count"],
            "weak_skill": weak["skill"] if weak else None,
            "skill_counts": {skill_name: skill_counts.get(skill_name, 0) for skill_name in SKILLS},
            "new_item_count": len(plan["new_items"]),
            "review_item_count": len(plan["review_items"]),
            "overdue_review_count": plan["overdue_review_count"],
            "plan_progress": plan["progress"],
            "tasks": tasks,
        }


@router.post("/api/practice/{task_id}/submit")
def submit_practice(task_id: str, payload: SubmitPractice, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        if not learning_workflow_service.task_is_currently_scheduled(conn, task_id, user_id):
            raise HTTPException(status_code=409, detail="练习任务已不在今日计划中")
        task = row_to_dict(conn.execute("SELECT * FROM practice_tasks WHERE id = ? AND user_id IS ?", (task_id, user_id)).fetchone())
        if not task:
            raise HTTPException(status_code=404, detail="练习任务不存在")
        if task["status"] != "pending":
            raise HTTPException(status_code=409, detail="练习任务已完成")
        state = row_to_dict(
            conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?", (task["item_id"], task["skill"])).fetchone()
        )
        if not state:
            raise HTTPException(status_code=400, detail="能力维度不存在")

        self_rating = payload.self_rating
        user_answer = payload.user_answer
        if task["task_type"] in ("reading_choice", "listening_choice"):
            is_correct = user_answer == task["correct_answer"]
            score_change = 10 if is_correct else -5
            feedback = "回答正确" if is_correct else "识别不对"
        elif task["task_type"] == "spelling_input":
            is_correct = normalize_answer(user_answer) == normalize_answer(task["correct_answer"])
            score_change = 12 if is_correct else -8
            feedback = "拼写正确" if is_correct else "拼写需要复习"
        elif task["task_type"] == "usage_self_check":
            is_correct = self_rating == "success"
            score_change = 10 if self_rating == "success" else 3 if self_rating == "almost" else -6
            feedback = "使用自然" if self_rating == "success" else "句子还可以再打磨" if self_rating == "almost" else "先看例句，再重新造句"
        else:
            is_correct = self_rating == "success"
            score_change = 12 if self_rating == "success" else 3 if self_rating == "almost" else -6
            feedback = "口语输出成功" if self_rating == "success" else "差一点，继续加固" if self_rating == "almost" else "先记住答案，再安排复习"

        is_dont_know = (
            user_answer == "__unknown__"
            or (task["task_type"] == "spelling_input" and user_answer == "")
            or (task["task_type"] in ("speaking_self_check", "usage_self_check") and self_rating == "failed")
        )
        interval_qualified = memory_service.is_interval_qualified(state)
        interval_days = memory_service.actual_interval_days(state)
        stability_change = 0
        retrieval_delta = 0
        lapse_delta = 0
        consecutive_successes = state["consecutive_successes"] or 0
        mistake_type = memory_service.mistake_type_for_task(task["task_type"])
        next_practice_focus = None

        if is_correct:
            retrieval_delta = 1
            consecutive_successes += 1
            next_practice_focus = None
            if interval_qualified:
                stability_change = 1
                feedback = f"{feedback}，间隔后提取成功，稳定度提升"
            else:
                early_ratio = memory_service.early_review_ratio(state)
                if early_ratio >= 0.8:
                    score_change = round(score_change * 0.7)
                    feedback = f"{feedback}，接近复习间隔，获得部分分数"
                elif early_ratio >= 0.5:
                    score_change = round(score_change * 0.5)
                    feedback = f"{feedback}，离复习间隔还有一段时间"
                else:
                    score_change = min(score_change, 5)
                    feedback = f"{feedback}，本次未到复习间隔，稳定度暂不提升"
        elif self_rating == "almost":
            score_change = min(score_change, 3)
            consecutive_successes = 0
            feedback = f"{feedback}，保留当前稳定度"
        else:
            if is_dont_know:
                # "不知道": milder penalty, schedule quick re-review
                score_change = -3
                consecutive_successes = 0
                feedback = "已标记为不知道，稍后再来"
            else:
                lapse_delta = 1
                consecutive_successes = 0
                stability_change = -1 if (state["stability_level"] or 0) > 0 else 0
                next_practice_focus = memory_service.focus_for_mistake(mistake_type)

        next_stability = max(0, min(5, (state["stability_level"] or 0) + stability_change))
        next_ease = min(state["ease_level"] + 1, 5) if is_correct and interval_qualified else state["ease_level"] if is_correct or self_rating == "almost" else max(state["ease_level"] - 1, 0)
        next_score = clamp_score(state["score"] + score_change)
        if not is_correct and self_rating != "almost":
            # A failed retrieval must remain due. Otherwise abandoning a
            # session after an error makes the item disappear from today.
            from datetime import datetime as _dt, timedelta as _td, timezone as _tz
            next_review = (_dt.now(_tz.utc) - _td(minutes=1)).isoformat()
        else:
            next_review = memory_service.next_review_at(next_ease, next_stability)
        should_record_mistake = not is_dont_know and (
            (task["task_type"] in ("reading_choice", "listening_choice") and not is_correct)
            or (task["task_type"] == "spelling_input" and not is_correct)
            or (task["task_type"] == "speaking_self_check" and self_rating == "failed")
            or (task["task_type"] == "usage_self_check" and self_rating == "failed")
        )

        claimed = conn.execute(
            """UPDATE practice_tasks
               SET status = 'completed', completed_at = CURRENT_TIMESTAMP
               WHERE id = ? AND user_id IS ? AND status = 'pending'""",
            (task_id, user_id),
        ).rowcount
        if claimed != 1:
            raise HTTPException(status_code=409, detail="练习任务已完成")

        conn.execute(
            """
            INSERT INTO practice_results
              (id, user_id, task_id, item_id, skill, task_type, user_answer, correct_answer, is_correct, self_rating, score_change, stability_change, interval_qualified, feedback)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(uuid4()),
                user_id,
                task_id,
                task["item_id"],
                task["skill"],
                task["task_type"],
                user_answer,
                task["correct_answer"],
                int(is_correct),
                self_rating,
                score_change,
                stability_change,
                int(interval_qualified),
                feedback,
            ),
        )
        conn.execute(
            """
            UPDATE item_skill_states
            SET score = ?,
                stability_level = ?,
                ease_level = ?,
                review_count = review_count + 1,
                retrieval_count = retrieval_count + ?,
                mistake_count = mistake_count + ?,
                lapse_count = lapse_count + ?,
                consecutive_successes = ?,
                last_result = ?,
                last_interval_days = ?,
                last_success_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE last_success_at END,
                last_mistake_type = ?,
                next_practice_focus = ?,
                last_reviewed_at = CURRENT_TIMESTAMP,
                next_review_at = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (
                next_score,
                next_stability,
                next_ease,
                retrieval_delta,
                1 if should_record_mistake else 0,
                lapse_delta,
                consecutive_successes,
                "success" if is_correct else "almost" if self_rating == "almost" else "failed",
                interval_days,
                int(is_correct),
                mistake_type if should_record_mistake else None,
                next_practice_focus,
                next_review,
                state["id"],
            ),
        )
        if should_record_mistake:
            conn.execute(
                """
                INSERT INTO mistakes
                  (id, user_id, item_id, skill, task_type, user_answer, correct_answer, mistake_type)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (str(uuid4()), user_id, task["item_id"], task["skill"], task["task_type"], user_answer or self_rating, task["correct_answer"], mistake_type),
            )
        status = items_service.refresh_item_status(conn, task["item_id"])
        return {
            "is_correct": is_correct,
            "self_rating": self_rating,
            "correct_answer": task["correct_answer"],
            "score_change": score_change,
            "stability_change": stability_change,
            "new_skill_score": next_score,
            "new_stability_level": next_stability,
            "interval_qualified": interval_qualified,
            "next_review_at": next_review,
            "item_status": status,
            "feedback": feedback,
        }
