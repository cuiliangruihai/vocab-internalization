from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from api import deps
from api.routers import auth
from api.schemas import LearningBatchInput, LearningPlanSelection, LearningSettingsUpdate
from api.services import learning_workflow as learning_workflow_service

router = APIRouter()


@router.post("/api/learning/batch", status_code=201)
def add_learning_batch(
    payload: LearningBatchInput,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        return learning_workflow_service.add_batch(conn, payload, user_id)


@router.get("/api/learning/queue")
def get_learning_queue(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        items = learning_workflow_service.waiting_items(conn, user_id)
        return {"queued_count": len(items), "items": items}


@router.get("/api/learning/settings")
def get_learning_settings(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return learning_workflow_service.get_settings(conn, user_id)


@router.put("/api/learning/settings")
def update_learning_settings(
    payload: LearningSettingsUpdate,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return learning_workflow_service.update_settings(conn, payload, user_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail="词书不存在") from exc


@router.get("/api/learning/plan")
def get_learning_plan(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return learning_workflow_service.get_plan(conn, user_id)


@router.put("/api/learning/plan")
def update_learning_plan(
    payload: LearningPlanSelection,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return learning_workflow_service.update_plan(conn, payload, user_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="学习计划中的条目无效或超过每日新学上限") from exc


@router.get("/api/learning/progress")
def get_learning_progress(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return learning_workflow_service.get_plan(conn, user_id)["progress"]
