from __future__ import annotations

from typing import Any, Literal
import json
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, FiniteFloat, field_validator, model_validator

from api import deps
from api.routers import auth
from api.schemas import (
    LearningBatchInput,
    LearningPlanSelection,
    LearningSetCreate,
    LearningSetOrderUpdate,
    LearningSettingsUpdate,
    VideoLearningImport,
)
from api.services import daily_plan as daily_plan_service
from api.services import ai_engineer
from api.services import learning_sets as learning_sets_service
from api.services import video_transcription as video_transcription_service
from api.services import learning_workflow as learning_workflow_service

router = APIRouter()


class VideoLibraryUpdate(BaseModel):
    sentences: list[dict[str, Any]]
    learned_words: list[str] = []


class VideoUrlImport(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    page_html: str | None = Field(default=None, max_length=ai_engineer.MAX_PAGE_BYTES)

    @field_validator("page_html")
    @classmethod
    def validate_page_size(cls, value: str | None) -> str | None:
        if value is not None and len(value.encode("utf-8")) > ai_engineer.MAX_PAGE_BYTES:
            raise ValueError("演讲页面不能超过 2 MB")
        return value


class NativeVideoSentence(BaseModel):
    id: str = Field(min_length=1)
    text: str
    start: FiniteFloat = Field(ge=0)
    end: FiniteFloat = Field(gt=0)

    @field_validator("text")
    @classmethod
    def clean_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("字幕文字为空")
        return value.strip()

    @model_validator(mode="after")
    def validate_timing(self):
        if self.end <= self.start:
            raise ValueError("字幕结束时间必须晚于开始时间")
        return self


class NativeVideoResult(BaseModel):
    expected_sentences: list[dict[str, Any]]
    sentences: list[NativeVideoSentence] = Field(min_length=1)


def _video_scope(user_id: str | None) -> str:
    return user_id or "anonymous"


def _video_clip(row, *, summary: bool = False) -> dict[str, Any]:
    clip = {
        "id": row["id"], "title": row["title"], "fileName": row["file_name"], "mimeType": row["mime_type"],
        "size": row["size"], "createdAt": row["created_at"], "updatedAt": row["updated_at"],
        "transcriptionStatus": row["transcription_status"], "transcriptionError": row["transcription_error"],
        "transcriptionModel": row["transcription_model"],
        "sourceType": row["source_type"], "sourceUrl": row["source_url"],
        "externalVideoId": row["external_video_id"], "durationSeconds": row["duration_seconds"],
    }
    if summary:
        clip.update(sentenceCount=row["sentence_count"], learnedWordCount=row["learned_word_count"])
    else:
        clip.update(sentences=json.loads(row["sentences_json"]), learnedWords=json.loads(row["learned_words_json"]))
    return clip


@router.get("/api/learning/video-library")
def list_video_library(summary: bool = False, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    columns = ("json_array_length(sentences_json) AS sentence_count, json_array_length(learned_words_json) AS learned_word_count"
               if summary else "sentences_json, learned_words_json")
    with deps.connect() as conn:
        rows = conn.execute(
            f"""SELECT id,title,file_name,mime_type,size,created_at,updated_at,
                       transcription_status,transcription_error,transcription_model,
                       source_type,source_url,external_video_id,duration_seconds,{columns}
                FROM video_library_files WHERE owner_scope=? ORDER BY updated_at DESC, id""",
            (_video_scope(user_id),),
        ).fetchall()
    return {"clips": [_video_clip(row, summary=summary) for row in rows]}


@router.post("/api/learning/video-library/import-url", status_code=201)
async def import_video_url(payload: VideoUrlImport, response: Response, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    try:
        row, existing = await ai_engineer.import_talk(payload.url, user_id, payload.page_html)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if existing:
        response.status_code = 200
    return {**_video_clip(row), "existing": existing}


@router.get("/api/learning/video-library/{video_id}")
def get_video_library_clip(video_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        row = conn.execute("SELECT * FROM video_library_files WHERE id=? AND owner_scope=?", (video_id, _video_scope(user_id))).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="视频不存在")
    return _video_clip(row)


@router.post("/api/learning/video-library", status_code=201)
def upload_video_library(file: UploadFile = File(...), video_id: str | None = Form(None), user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    name = Path(file.filename or "video.mp4").name
    suffix = Path(name).suffix.lower()
    if suffix not in {".mp4", ".m4v", ".mov", ".webm"}:
        raise HTTPException(status_code=415, detail="请选择 MP4、M4V、MOV 或 WebM 视频")
    try:
        video_id = str(uuid4()) if video_id is None else str(UUID(video_id))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="视频编号无效") from exc
    directory = deps.VIDEO_LIBRARY_DIR / _video_scope(user_id)
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{video_id}{suffix}"
    with deps.connect() as conn:
        if conn.execute("SELECT 1 FROM video_library_files WHERE id=? AND owner_scope=?", (video_id, _video_scope(user_id))).fetchone():
            raise HTTPException(status_code=409, detail="这个视频已在共享视频库中")
    size = 0
    try:
        with target.open("wb") as output:
            while chunk := file.file.read(1024 * 1024):
                size += len(chunk)
                if size > 1024 * 1024 * 1024:
                    raise HTTPException(status_code=413, detail="视频不能超过 1 GB")
                output.write(chunk)
    except Exception:
        target.unlink(missing_ok=True)
        raise
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat()
    with deps.connect() as conn:
        conn.execute("INSERT INTO video_library_files(id,owner_scope,title,file_name,mime_type,size,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)", (video_id, _video_scope(user_id), Path(name).stem, name, file.content_type or "video/mp4", size, now, now))
    return {"id": video_id, "title": Path(name).stem, "fileName": name, "mimeType": file.content_type or "video/mp4", "size": size, "createdAt": now, "updatedAt": now, "sentences": [], "learnedWords": [], "transcriptionStatus": "idle", "transcriptionError": None, "transcriptionModel": None, "sourceType": "local", "sourceUrl": None, "externalVideoId": None, "durationSeconds": None}


def _require_local_video(video_id: str, user_id: str | None):
    with deps.connect() as conn:
        row = conn.execute("SELECT * FROM video_library_files WHERE id=? AND owner_scope=?", (video_id, _video_scope(user_id))).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="视频不存在")
    if row["source_type"] != "local":
        raise HTTPException(status_code=409, detail="这段演讲通过在线视频播放，没有本地视频文件")
    return row


@router.post("/api/learning/video-library/{video_id}/transcription", status_code=202)
def start_video_transcription(video_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    _require_local_video(video_id, user_id)
    try:
        return video_transcription_service.start(video_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="视频不存在") from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/api/learning/video-library/{video_id}/transcription")
def get_video_transcription_status(video_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    try:
        return video_transcription_service.status(video_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="视频不存在") from exc


@router.put("/api/learning/video-library/{video_id}/transcription/local-result")
def save_native_video_transcription(video_id: str, payload: NativeVideoResult, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    _require_local_video(video_id, user_id)
    try:
        video_transcription_service.save_local_result(video_id, user_id, payload.expected_sentences, [sentence.model_dump() for sentence in payload.sentences])
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="视频不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"video_id": video_id, "status": "completed", "model": "whisper.cpp-base.en", "error": None}


@router.get("/api/learning/video-library/{video_id}/file")
def get_video_library_file(video_id: str, user_id: str | None = Depends(auth.optional_user)) -> FileResponse:
    row = _require_local_video(video_id, user_id)
    path = deps.VIDEO_LIBRARY_DIR / _video_scope(user_id) / f"{video_id}{Path(row['file_name']).suffix.lower()}"
    return FileResponse(path, media_type=row["mime_type"], filename=row["file_name"])


@router.put("/api/learning/video-library/{video_id}")
def update_video_library(video_id: str, payload: VideoLibraryUpdate, user_id: str | None = Depends(auth.optional_user)) -> dict[str, bool]:
    from datetime import datetime, timezone
    with deps.connect() as conn:
        result = conn.execute("UPDATE video_library_files SET sentences_json=?,learned_words_json=?,transcription_status='completed',transcription_error=NULL,transcription_model=NULL,updated_at=? WHERE id=? AND owner_scope=?", (json.dumps(payload.sentences, ensure_ascii=False), json.dumps(payload.learned_words, ensure_ascii=False), datetime.now(timezone.utc).isoformat(), video_id, _video_scope(user_id)))
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="视频不存在")
    return {"ok": True}


@router.delete("/api/learning/video-library/{video_id}", status_code=204)
def delete_video_library(video_id: str, user_id: str | None = Depends(auth.optional_user)) -> Response:
    with deps.connect() as conn:
        row = conn.execute("SELECT file_name,source_type FROM video_library_files WHERE id=? AND owner_scope=?", (video_id, _video_scope(user_id))).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="视频不存在")
        conn.execute("DELETE FROM video_library_files WHERE id=? AND owner_scope=?", (video_id, _video_scope(user_id)))
    if row["source_type"] == "local":
        (deps.VIDEO_LIBRARY_DIR / _video_scope(user_id) / f"{video_id}{Path(row['file_name']).suffix.lower()}").unlink(missing_ok=True)
    return Response(status_code=204)


@router.post("/api/learning/batch", status_code=201)
def add_learning_batch(
    payload: LearningBatchInput,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        return learning_workflow_service.add_batch(conn, payload, user_id)


@router.get("/api/learning/sets")
def get_learning_sets(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        # Legacy word books are mirrored at startup and deck mutations; listing is read-only.
        learning_sets_service.ensure_personal_set(conn, user_id)
        return {"learning_sets": learning_sets_service.list_learning_sets(conn, user_id)}


@router.post("/api/learning/sets", status_code=201)
def create_learning_set(
    payload: LearningSetCreate,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        return learning_sets_service.create_learning_set(conn, payload.name, payload.entries, user_id)


@router.get("/api/learning/sets/{set_id}/entries")
def get_learning_set_entries(
    set_id: str,
    limit: int = Query(40, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        entries = learning_sets_service.learning_set_entries(conn, set_id, user_id, limit=limit, offset=offset)
        if entries is None:
            raise HTTPException(status_code=404, detail="学习集不存在")
        total = conn.execute("SELECT COUNT(*) FROM learning_set_entries WHERE learning_set_id = ?", (set_id,)).fetchone()[0]
        return {"learning_set_id": set_id, "entries": entries, "total": total, "limit": limit, "offset": offset}


class LearningSetEntryMove(BaseModel):
    text: str
    direction: Literal[-1, 1]
    expected_position: int | None = None


@router.patch("/api/learning/sets/{set_id}/entries/move")
def move_learning_set_entry(
    set_id: str,
    payload: LearningSetEntryMove,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, bool]:
    with deps.connect() as conn:
        try:
            learning_sets_service.move_learning_set_entry(conn, set_id, user_id, payload.text,
                                                          payload.direction, payload.expected_position)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="学习集或条目不存在") from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail="顺序已变化，请刷新后重试") from exc
    return {"ok": True}


@router.patch("/api/learning/sets/{set_id}/entries/order")
def reorder_learning_set(
    set_id: str,
    payload: LearningSetOrderUpdate,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            learning_sets_service.reorder_learning_set_entries(conn, set_id, payload.ordered_terms, user_id)
        except ValueError as exc:
            status_code = 404 if str(exc) == "learning set not found" else 422
            raise HTTPException(status_code=status_code, detail="学习集或其中的学习项不存在") from exc
        return next(item for item in learning_sets_service.list_learning_sets(conn, user_id) if item["id"] == set_id)


@router.post("/api/learning/videos/import", status_code=201)
def import_video_learning_items(
    payload: VideoLearningImport,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return learning_sets_service.import_video_batch(conn, payload, user_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail="视频学习集不存在") from exc


@router.delete("/api/learning/videos/{video_id}/local-copy", status_code=204)
def forget_local_video_copy(
    video_id: str,
    user_id: str | None = Depends(auth.optional_user),
) -> Response:
    with deps.connect() as conn:
        if not learning_sets_service.mark_local_copy_deleted(conn, video_id, user_id):
            raise HTTPException(status_code=404, detail="视频学习集不存在")
    return Response(status_code=204)


@router.get("/api/learning/queue")
def get_learning_queue(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        items = daily_plan_service.waiting_items(conn, user_id)
        return {"queued_count": len(items), "items": items}


@router.get("/api/learning/settings")
def get_learning_settings(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return daily_plan_service.get_settings(conn, user_id)


@router.put("/api/learning/settings")
def update_learning_settings(
    payload: LearningSettingsUpdate,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return daily_plan_service.update_settings(conn, payload, user_id)
        except ValueError as exc:
            if str(exc) != "word book not found":
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            raise HTTPException(status_code=404, detail="词书不存在") from exc


@router.get("/api/learning/plan")
def get_learning_plan(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return daily_plan_service.get_plan(conn, user_id, release_write_lock=True)


@router.put("/api/learning/plan")
def update_learning_plan(
    payload: LearningPlanSelection,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        try:
            return daily_plan_service.update_plan(conn, payload, user_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="学习计划中的条目无效或超过每日新学数量") from exc


@router.post("/api/learning/plan/add-unscheduled-reviews")
def add_unscheduled_due_reviews(
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        return daily_plan_service.add_unscheduled_due_reviews(conn, user_id)


@router.get("/api/learning/progress")
def get_learning_progress(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return daily_plan_service.get_progress(conn, user_id)
