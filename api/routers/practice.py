from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException

from api import deps
from api.request_diagnostics import collect_request_phases, measure_request_phase
from api.routers import auth
from api.schemas import Skill, SubmitPractice
from api.services import daily_plan as daily_plan_service
from api.services import course_tasks
from api.services import practice as practice_service
from api.services import practice_submission as practice_submission_service

router = APIRouter()

PRACTICE_START_ERROR_RESPONSES = {
    "item_not_found": (404, "学习项不存在"),
    "skill_not_selected": (400, "该能力未加入此学习项"),
    "skill_state_missing": (400, "能力维度不存在"),
    "skill_locked": (409, "该能力尚未解锁"),
    "primary_skill_not_practiced": (409, "请先完成该单词主练能力的首次练习"),
    "unit_completed_today": (409, "今日该学习项已经完成"),
    "daily_kind_limit_reached": (409, "这类学习项已达到每日安排数量"),
    "skill_not_due": (409, "该能力尚未到复习时间"),
    "skill_practiced_today": (409, "该能力今天已经练习"),
}


@router.post("/api/items/{item_id}/practice", status_code=201)
def create_item_practice(
    item_id: str,
    skill: Skill | None = None,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            tasks = practice_service.start_item_practice(conn, item_id, user_id, skill)
        except practice_service.PracticeStartError as error:
            status_code, detail = PRACTICE_START_ERROR_RESPONSES[error.reason]
            raise HTTPException(status_code=status_code, detail=detail) from error
        return {"tasks": tasks}


@router.get("/api/practice/today")
def today_practice(
    skill: Skill | Literal["mixed"] | None = None,
    offset: int = 0,
    limit: int = 50,
    include_tasks: bool = True,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        today = daily_plan_service.get_today_practice(
            conn,
            user_id=user_id,
            skill=skill,
            offset=offset,
            limit=limit,
            include_tasks=include_tasks,
        )
        today["course_tasks"] = course_tasks.today_tasks(conn, user_id)
        return today


@router.post("/api/practice/{task_id}/submit")
def submit_practice(task_id: str, payload: SubmitPractice, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with collect_request_phases("practice_submit"):
        with deps.connect() as conn:
            try:
                with measure_request_phase("submit_logic"):
                    return practice_submission_service.submit_practice(conn, task_id, payload, user_id)
            except practice_submission_service.PracticeTaskNotScheduledError:
                raise HTTPException(status_code=409, detail="练习任务已不在今日计划中")
            except practice_submission_service.PracticeTaskNotFoundError:
                raise HTTPException(status_code=404, detail="练习任务不存在")
            except practice_submission_service.PracticeTaskAlreadyCompletedError:
                raise HTTPException(status_code=409, detail="练习任务已经提交")
            except practice_submission_service.PracticeSkillStateNotFoundError:
                raise HTTPException(status_code=400, detail="能力维度不存在")
