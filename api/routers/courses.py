from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api import deps
from api.routers import auth
from api.services import course_tasks

router = APIRouter(prefix="/api/learning/course-tasks")
CourseId = Literal["morphology", "phonics", "phonetic-chart"]


class CourseTaskInput(BaseModel):
    course_id: CourseId
    lesson_id: str = Field(min_length=1, max_length=120)


class CoursePracticeInput(BaseModel):
    course_id: CourseId | None = None
    include_offline_materials: bool = False


class CourseAnswer(BaseModel):
    user_answer: str = Field(min_length=1, max_length=2000)


def _error(error: Exception) -> HTTPException:
    return HTTPException(status_code=404 if isinstance(error, LookupError) else 409, detail=str(error))


@router.get("")
def list_tasks(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return course_tasks.today_tasks(conn, user_id)


@router.post("", status_code=201)
def add_task(payload: CourseTaskInput, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return course_tasks.add_task(conn, user_id, payload.course_id, payload.lesson_id)
        except (LookupError, ValueError) as error:
            raise _error(error) from error


@router.post("/practice")
def start_practice(payload: CoursePracticeInput, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return course_tasks.start_practice(
                conn,
                user_id,
                payload.course_id,
                include_offline_materials=payload.include_offline_materials,
            )
        except LookupError as error:
            raise _error(error) from error


@router.post("/practice/{task_id}/submit")
def submit_answer(task_id: str, payload: CourseAnswer, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return course_tasks.submit_answer(conn, user_id, task_id, payload.user_answer)
        except (LookupError, ValueError) as error:
            raise _error(error) from error


@router.delete("/{task_id}")
def remove_task(task_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            course_tasks.remove_task(conn, user_id, task_id)
        except (LookupError, ValueError) as error:
            raise _error(error) from error
        return course_tasks.today_tasks(conn, user_id)
