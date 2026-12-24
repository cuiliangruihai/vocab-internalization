from __future__ import annotations

import json
import mimetypes
import os
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from api.routers import auth
from api.schemas import ExamAnnotationCreate, ExamAnnotationPatch, ExamAnswerUpdate, ExamAttemptCreate, ExamAudioPlayRequest, ExamCompletionPatch, ExamLearningPatch, ExamQuestionPatch
from api.services import exams as exam_service


router = APIRouter()


@router.get("/api/exams")
def list_exams(include_vocab_progress: bool = True, user_id: str | None = Depends(auth.optional_user)):
    return {"papers": exam_service.list_papers(user_id, include_vocab_progress=include_vocab_progress)}


@router.get("/api/exams/vocab-progress")
def list_exam_vocab_progress(user_id: str | None = Depends(auth.optional_user)):
    return {"progress": exam_service.list_paper_vocab_progress(user_id)}


@router.post("/api/exams/import", status_code=202)
async def import_exam(
    file: UploadFile = File(...),
    title: str = Form(""),
    mobile_pages: str | None = Form(None),
    mobile_ocr: str = Form(""),
    user_id: str | None = Depends(auth.optional_user),
):
    original_name = Path(file.filename or "exam.pdf").name
    suffix = Path(original_name).suffix.lower()
    mime = (file.content_type or mimetypes.guess_type(original_name)[0] or "").lower()
    if suffix != ".pdf" and mime != "application/pdf":
        raise HTTPException(status_code=400, detail="试卷只支持 PDF 文件")
    payload = await file.read()
    if not payload:
        raise HTTPException(status_code=400, detail="PDF 文件为空")
    if len(payload) > exam_service.MAX_PAPER_BYTES:
        raise HTTPException(status_code=413, detail="PDF 文件不能超过 50 MB")
    if os.environ.get("VOCAB_MOBILE_RUNTIME") == "1":
        try:
            pages = json.loads(mobile_pages or "null")
        except (ValueError, TypeError):
            pages = None
        if (not isinstance(pages, list) or not pages or len(pages) > 1000
                or any(not isinstance(page, str) or not page.strip() for page in pages)
                or sum(len(page) for page in pages) > 20_000_000
                or b"%PDF-" not in payload[:1024]):
            raise HTTPException(status_code=400, detail="无法读取 PDF 的完整文字，请使用可选中文字的试卷")
        try:
            return exam_service.create_mobile_paper(user_id, title.strip(), original_name, payload, pages, scanned=mobile_ocr == "1")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return exam_service.create_paper(user_id, title.strip(), original_name, payload)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"试卷创建失败：{exc}") from exc


@router.get("/api/exams/{paper_id}")
def get_exam(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.serialize_paper(paper_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.get("/api/exams/{paper_id}/audio")
def get_exam_audio(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.get_audio(paper_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.post("/api/exams/{paper_id}/audio/sync", status_code=202)
def sync_exam_audio(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.sync_audio(paper_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/exams/{paper_id}/audio/import")
async def import_exam_audio(paper_id: str, file: UploadFile = File(...), duration_ms: int = Form(...),
                            user_id: str | None = Depends(auth.optional_user)):
    if os.environ.get("VOCAB_MOBILE_RUNTIME") != "1":
        raise HTTPException(status_code=400, detail="此入口用于手机本机音频")
    payload = await file.read(50 * 1024 * 1024 + 1)
    try:
        return exam_service.exam_audio.import_local_audio(paper_id, user_id, file.filename or "", payload, duration_ms)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/exams/{paper_id}/audio/{asset_id}")
def serve_exam_audio(paper_id: str, asset_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        path, mime_type = exam_service.exam_audio.audio_asset_path(paper_id, asset_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="听力音频不存在或尚未就绪") from exc
    return FileResponse(
        path,
        media_type=mime_type,
        headers={"Content-Disposition": f'inline; filename="{path.name}"', "Accept-Ranges": "bytes"},
    )


@router.get("/api/exams/{paper_id}/job")
def get_exam_job(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.latest_job(paper_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.post("/api/exams/{paper_id}/retry")
def retry_exam(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.retry_paper(paper_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.post("/api/exams/{paper_id}/answer-key", status_code=202)
async def import_answer_key(
    paper_id: str,
    file: UploadFile | None = File(None),
    text: str = Form(""),
    user_id: str | None = Depends(auth.optional_user),
):
    if not file and not text.strip():
        raise HTTPException(status_code=400, detail="请上传答案文件或粘贴答案文本")
    if os.environ.get("VOCAB_MOBILE_RUNTIME") == "1" and not text.strip():
        raise HTTPException(status_code=400, detail="手机版需要先提取答案文字")
    payload = None
    original_name = "answer-key.txt"
    if file:
        original_name = Path(file.filename or "answer-key").name
        suffix = Path(original_name).suffix.lower()
        if suffix not in {".pdf", ".png", ".jpg", ".jpeg", ".txt", ".md"}:
            raise HTTPException(status_code=400, detail="答案支持 PDF、PNG、JPG、TXT 或 MD")
        payload = await file.read()
        if not payload:
            raise HTTPException(status_code=400, detail="答案文件为空")
        if len(payload) > exam_service.MAX_ANSWER_BYTES:
            raise HTTPException(status_code=413, detail="答案文件不能超过 20 MB")
    try:
        return exam_service.create_answer_source(paper_id, user_id, original_name, payload, text.strip() or None)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"答案导入失败：{exc}") from exc


@router.patch("/api/exams/{paper_id}/questions/{question_id}")
def patch_exam_question(
    paper_id: str,
    question_id: str,
    payload: ExamQuestionPatch,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.update_question(paper_id, question_id, user_id, payload.model_dump(exclude_none=True))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="题目不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/api/exams/{paper_id}/completion")
def patch_exam_completion(
    paper_id: str,
    payload: ExamCompletionPatch,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.set_completion(paper_id, user_id, payload.completed)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.patch("/api/exams/{paper_id}/learning")
def patch_exam_learning(
    paper_id: str,
    payload: ExamLearningPatch,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.set_learning(paper_id, user_id, payload.started)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.post("/api/exams/{paper_id}/attempts")
def start_exam_attempt(
    paper_id: str,
    payload: ExamAttemptCreate,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.start_attempt(paper_id, user_id, payload.mode, payload.duration_seconds, payload.fresh)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/api/exams/{paper_id}/annotations")
def list_exam_annotations(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return {"annotations": exam_service.list_annotations(paper_id, user_id)}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc


@router.post("/api/exams/{paper_id}/annotations", status_code=201)
def create_exam_annotation(
    paper_id: str,
    payload: ExamAnnotationCreate,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.create_annotation(paper_id, user_id, payload.model_dump())
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷、材料或题目不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/api/exams/{paper_id}/annotations/{annotation_id}")
def update_exam_annotation(
    paper_id: str,
    annotation_id: str,
    payload: ExamAnnotationPatch,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.update_annotation(paper_id, annotation_id, user_id, payload.model_dump(exclude_unset=True))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="批注不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/api/exams/{paper_id}/annotations/{annotation_id}", status_code=204)
def delete_exam_annotation(paper_id: str, annotation_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        exam_service.delete_annotation(paper_id, annotation_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="批注不存在") from exc


@router.get("/api/exam-attempts/{attempt_id}")
def get_exam_attempt(attempt_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.get_attempt(attempt_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="答卷不存在") from exc


@router.put("/api/exam-attempts/{attempt_id}/answers/{question_id}")
def save_exam_answer(
    attempt_id: str,
    question_id: str,
    payload: ExamAnswerUpdate,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.save_answer(attempt_id, question_id, user_id, payload.answer)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="答卷或题目不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/api/exam-attempts/{attempt_id}/audio/{asset_id}/plays")
def record_exam_audio_play(
    attempt_id: str,
    asset_id: str,
    payload: ExamAudioPlayRequest,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.record_audio_play(attempt_id, asset_id, user_id, payload.scope_key)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="答卷或听力音频不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/api/exam-attempts/{attempt_id}/sections/{section_id}/submit")
def submit_exam_section(
    attempt_id: str,
    section_id: str,
    user_id: str | None = Depends(auth.optional_user),
):
    try:
        return exam_service.submit_section(attempt_id, section_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="答卷不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/api/exam-attempts/{attempt_id}/submit")
def submit_exam_attempt(attempt_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.submit_attempt(attempt_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="答卷不存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/api/exam-attempts/{attempt_id}/results")
def get_exam_results(attempt_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        return exam_service.attempt_results(attempt_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="答卷不存在") from exc


@router.get("/api/exams/{paper_id}/source")
def exam_source(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        paper = exam_service.get_paper_row(paper_id, user_id)
        if not paper:
            raise LookupError(paper_id)
        path = Path(paper["original_path"])
        if not path.exists():
            raise LookupError(paper_id)
        return FileResponse(
            path,
            media_type="application/pdf",
            filename=paper["original_name"],
            content_disposition_type="inline",
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="原始 PDF 不存在") from exc


@router.get("/api/exams/{paper_id}/pages/{page_number}")
def exam_page(paper_id: str, page_number: int, user_id: str | None = Depends(auth.optional_user)):
    if page_number < 1:
        raise HTTPException(status_code=400, detail="页码无效")
    try:
        return FileResponse(exam_service.page_preview_path(paper_id, user_id, page_number), media_type="image/png")
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="原页预览不存在") from exc


@router.get("/api/exams/{paper_id}/assets/{asset_name}")
def exam_asset(paper_id: str, asset_name: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        directory = exam_service.paper_dir(paper_id, user_id).resolve()
        exam_service.get_paper_row(paper_id, user_id)
        candidates = [path for path in directory.rglob(Path(asset_name).name) if path.is_file()]
        if not candidates:
            raise LookupError(asset_name)
        return FileResponse(candidates[0], media_type=mimetypes.guess_type(candidates[0].name)[0] or "application/octet-stream")
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试题资源不存在") from exc


@router.delete("/api/exams/{paper_id}", status_code=204)
def delete_exam(paper_id: str, user_id: str | None = Depends(auth.optional_user)):
    try:
        exam_service.delete_paper(paper_id, user_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="试卷不存在") from exc
