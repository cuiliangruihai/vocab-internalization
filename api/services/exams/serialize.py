from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any
from uuid import uuid4
from api import deps
from api.services import exam_audio
from api.utils import now_iso
from tools.pdf_to_markdown import native_document

from .common import _dump, _json, get_paper_row, paper_dir
from .vocab import _batch_paper_vocab_progress, paper_vocab_progress

def _serialize_question(row) -> dict[str, Any]:
    return {
        "id": row["id"], "number": row["number"], "question_type": row["question_type"], "prompt": row["prompt"],
        "options": _json(row["options_json"], []), "correct_answer": row["correct_answer"], "answer_source": row["answer_source"], "reference_answer": row["reference_answer"],
        "points": row["points"], "source_page": row["source_page"], "source_bbox": _json(row["source_bbox"], None),
        "confidence": row["confidence"], "issue_codes": _json(row["issue_codes"], []), "section_id": row["section_id"],
        "content_block_id": row["content_block_id"], "option_group_id": row["option_group_id"],
    }


def _audio_fields(conn, paper_id: str, *, include_assets: bool = False) -> dict[str, Any]:
    status = exam_audio.refresh_audio_status(conn, paper_id)
    summary = exam_audio.audio_summary(conn, paper_id)
    current_status = conn.execute("SELECT status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()["status"]
    fields: dict[str, Any] = {
        "status": current_status,
        "audio_status": status,
        "audio_required": summary["required"],
        "audio_required_count": summary["required_count"],
        "audio_ready_count": summary["ready_count"],
    }
    if include_assets:
        fields["audio_assets"] = summary["assets"]
    return fields


def paper_summary(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        audio_fields = _audio_fields(conn, paper_id)
        vocab_progress = paper_vocab_progress(conn, paper_id, user_id)
        latest_job = conn.execute("SELECT * FROM exam_jobs WHERE paper_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (paper_id,)).fetchone()
        latest_attempt = conn.execute("SELECT id,mode,status,started_at,submitted_at,score,correct_count,graded_count FROM exam_attempts WHERE paper_id=? AND user_id IS ? ORDER BY created_at DESC LIMIT 1", (paper_id, user_id)).fetchone()
        return {**dict(paper), "is_learning": bool(paper["is_learning"]), **audio_fields, "original_path": None, "question_count": paper["total_questions"], "latest_job": dict(latest_job) if latest_job else None, "latest_attempt": dict(latest_attempt) if latest_attempt else None, "vocab_progress": vocab_progress}


def serialize_paper(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        audio_fields = _audio_fields(conn, paper_id, include_assets=True)
        vocab_progress = paper_vocab_progress(conn, paper_id, user_id)
        sections = [dict(row) for row in conn.execute("SELECT * FROM exam_sections WHERE paper_id=? ORDER BY position", (paper_id,))]
        blocks = [dict(row) for row in conn.execute("SELECT * FROM exam_content_blocks WHERE paper_id=? ORDER BY position", (paper_id,))]
        for block in blocks:
            block["source_bbox"] = _json(block.get("source_bbox"), None)
            if block.get("image_path"):
                block["image_url"] = f"/api/exams/{paper_id}/assets/{Path(block['image_path']).name}"
        groups = [dict(row) for row in conn.execute("SELECT * FROM exam_option_groups WHERE paper_id=?", (paper_id,))]
        for group in groups:
            group["options"] = _json(group.pop("options_json"), [])
        questions = [_serialize_question(row) for row in conn.execute("SELECT * FROM exam_questions WHERE paper_id=? ORDER BY position", (paper_id,))]
        persisted_assets = {Path(block["image_path"]).name for block in blocks if block.get("image_path")}
        manifest_path = Path(paper["original_path"]).parent / "content_list.json" if paper["original_path"] else None
        if manifest_path and manifest_path.exists():
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                manifest = []
            for entry in (manifest if isinstance(manifest, list) else []):
                image_path = entry.get("img_path") if isinstance(entry, dict) and entry.get("type") == "image" else None
                if not image_path or Path(image_path).name in persisted_assets:
                    continue
                image_page = int(entry.get("page_idx") or 0) + 1
                writing_questions = [question for question in questions if question["question_type"] == "long_text"]
                writing_question = next(
                    (question for question in reversed(writing_questions) if question.get("source_page") in {image_page, image_page - 1}),
                    writing_questions[-1] if writing_questions else None,
                )
                blocks.append({
                    "id": f"manifest-image-{Path(image_path).name}",
                    "paper_id": paper_id,
                    "section_id": writing_question.get("section_id") if writing_question else None,
                    "block_type": "image",
                    "title": "写作题配图",
                    "content": "",
                    "image_path": image_path,
                    "image_url": f"/api/exams/{paper_id}/assets/{Path(image_path).name}",
                    "source_page": image_page,
                    "source_bbox": entry.get("bbox") if isinstance(entry.get("bbox"), list) else None,
                    "position": len(blocks),
                    "created_at": None,
                })
        supplemental_writing_images = sorted(
            path for path in (manifest_path.parent.glob("writing-chart-*") if manifest_path else [])
            if path.is_file() and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
        )
        if supplemental_writing_images:
            writing_questions = [question for question in questions if question["question_type"] == "long_text"]
            if writing_questions:
                writing_question = writing_questions[-1]
                for image_path in supplemental_writing_images:
                    if image_path.name in persisted_assets or any(block.get("image_path") == image_path.name for block in blocks):
                        continue
                    blocks.append({
                        "id": f"supplemental-image-{image_path.name}",
                        "paper_id": paper_id,
                        "section_id": writing_question.get("section_id"),
                        "block_type": "image",
                        "title": "写作题配图",
                        "content": "",
                        "image_path": image_path.name,
                        "image_url": f"/api/exams/{paper_id}/assets/{image_path.name}",
                        "source_page": writing_question.get("source_page"),
                        "source_bbox": None,
                        "position": len(blocks),
                        "created_at": None,
                    })
        jobs = [dict(row) for row in conn.execute("SELECT * FROM exam_jobs WHERE paper_id=? ORDER BY created_at DESC, rowid DESC LIMIT 5", (paper_id,))]
        latest_attempt = conn.execute("SELECT id,mode,status,started_at,submitted_at,score,correct_count,graded_count FROM exam_attempts WHERE paper_id=? AND user_id IS ? ORDER BY created_at DESC LIMIT 1", (paper_id, user_id)).fetchone()
        issues = _json(paper["last_error"], []) if paper["status"] == "needs_review" else []
        return {
            **dict(paper), "is_learning": bool(paper["is_learning"]), **audio_fields, "original_path": None, "original_url": f"/api/exams/{paper_id}/source", "sections": sections,
            "blocks": blocks, "option_groups": groups, "questions": questions, "jobs": jobs, "issues": issues,
            "latest_job": jobs[0] if jobs else None, "latest_attempt": dict(latest_attempt) if latest_attempt else None,
            "vocab_progress": vocab_progress,
        }


def list_papers(user_id: str | None = None, include_vocab_progress: bool = True) -> list[dict[str, Any]]:
    with deps.connect() as conn:
        papers = conn.execute(
            "SELECT * FROM exam_papers WHERE user_id IS ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        if not papers:
            return []

        paper_ids = [paper["id"] for paper in papers]
        for paper_id in paper_ids:
            exam_audio.refresh_audio_status(conn, paper_id)
        audio_by_paper = exam_audio.required_audio_statuses(conn, paper_ids)
        placeholders = ",".join("?" for _ in paper_ids)
        progress_by_paper = _batch_paper_vocab_progress(conn, paper_ids, user_id) if include_vocab_progress else {}
        latest_jobs: dict[str, dict[str, Any]] = {}
        for row in conn.execute(
            f"SELECT * FROM exam_jobs WHERE paper_id IN ({placeholders}) ORDER BY created_at DESC,rowid DESC",
            paper_ids,
        ):
            latest_jobs.setdefault(row["paper_id"], dict(row))
        latest_attempts: dict[str, dict[str, Any]] = {}
        for row in conn.execute(
            f"""SELECT id,paper_id,mode,status,started_at,submitted_at,score,correct_count,graded_count
                FROM exam_attempts
                WHERE paper_id IN ({placeholders}) AND user_id IS ?
                ORDER BY created_at DESC,rowid DESC""",
            [*paper_ids, user_id],
        ):
            latest_attempts.setdefault(row["paper_id"], dict(row))

        summaries: list[dict[str, Any]] = []
        for paper in papers:
            paper_id = paper["id"]
            summary = {
                **dict(paper),
                "is_learning": bool(paper["is_learning"]),
                "status": conn.execute("SELECT status FROM exam_papers WHERE id=?", (paper_id,)).fetchone()["status"],
                "audio_status": audio_by_paper[paper_id]["status"],
                "audio_required": bool(audio_by_paper[paper_id]["required_count"]),
                "audio_required_count": audio_by_paper[paper_id]["required_count"],
                "audio_ready_count": audio_by_paper[paper_id]["ready_count"],
                "original_path": None,
                "question_count": paper["total_questions"],
                "latest_job": latest_jobs.get(paper_id),
                "latest_attempt": latest_attempts.get(paper_id),
            }
            if include_vocab_progress:
                summary["vocab_progress"] = progress_by_paper[paper_id]
            summaries.append(summary)
        return summaries


def set_completion(paper_id: str, user_id: str | None, completed: bool) -> dict[str, Any]:
    """Set the user's explicit completion marker for a paper."""

    if not get_paper_row(paper_id, user_id):
        raise LookupError(paper_id)
    status = "completed" if completed else "not_started"
    with deps.connect() as conn:
        conn.execute(
            "UPDATE exam_papers SET completion_status=?,completed_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id IS ?",
            (status, now_iso() if completed else None, paper_id, user_id),
        )
    return paper_summary(paper_id, user_id)


def set_learning(paper_id: str, user_id: str | None, started: bool) -> dict[str, Any]:
    """Set the user's explicit learning-scope marker for a paper."""

    if not get_paper_row(paper_id, user_id):
        raise LookupError(paper_id)
    with deps.connect() as conn:
        conn.execute(
            "UPDATE exam_papers SET is_learning=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id IS ?",
            (1 if started else 0, paper_id, user_id),
        )
    return paper_summary(paper_id, user_id)


def page_preview_path(paper_id: str, user_id: str | None, page_number: int) -> Path:
    """Return a cached preview, rendering just one page when needed."""

    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id)
    pages_dir = directory / "pages"
    candidates = list(pages_dir.glob(f"page-{page_number}.*")) + list(pages_dir.glob(f"page-{page_number:03d}.*"))
    if candidates:
        return candidates[0]
    if paper["total_pages"] and page_number > int(paper["total_pages"]):
        raise LookupError(page_number)
    source = Path(paper["original_path"])
    if not source.exists():
        raise LookupError(page_number)
    pages_dir.mkdir(parents=True, exist_ok=True)
    target = pages_dir / f"page-{page_number}.png"
    if native_document("render", source, str(page_number), target) is not None:
        return target
    if not shutil.which("pdftoppm"):
        raise LookupError(page_number)
    subprocess.run(
        ["pdftoppm", "-f", str(page_number), "-l", str(page_number), "-png", "-r", "120", "-singlefile", str(source), str(target.with_suffix(""))],
        check=True,
        capture_output=True,
    )
    if not target.exists():
        raise LookupError(page_number)
    return target


def asset_path(paper_id: str, name: str, user_id: str | None = None) -> Path:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id).resolve()
    candidate = (directory / Path(name).name).resolve()
    if candidate.parent != directory or not candidate.exists():
        raise LookupError(name)
    return candidate


def _annotation_row(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "user_id": row["user_id"],
        "section_id": row["section_id"],
        "content_block_id": row["content_block_id"],
        "question_id": row["question_id"],
        "start_offset": row["start_offset"],
        "end_offset": row["end_offset"],
        "selected_text": row["selected_text"],
        "color": row["color"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_annotations(paper_id: str, user_id: str | None = None) -> list[dict[str, Any]]:
    with deps.connect() as conn:
        paper = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        if not paper:
            raise LookupError(paper_id)
        rows = conn.execute(
            "SELECT * FROM exam_annotations WHERE paper_id=? AND user_id IS ? ORDER BY created_at, rowid",
            (paper_id, user_id),
        ).fetchall()
        return [_annotation_row(row) for row in rows]


def create_annotation(paper_id: str, user_id: str | None, values: dict[str, Any]) -> dict[str, Any]:
    if values["end_offset"] <= values["start_offset"]:
        raise ValueError("批注范围无效")
    selected_text = values["selected_text"].strip()
    if not selected_text:
        raise ValueError("批注内容不能为空")
    question_id = values.get("question_id") or None
    with deps.connect() as conn:
        paper = conn.execute("SELECT id FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()
        block = conn.execute(
            "SELECT id,section_id FROM exam_content_blocks WHERE id=? AND paper_id=?",
            (values["content_block_id"], paper_id),
        ).fetchone()
        if not paper or not block:
            raise LookupError(paper_id)
        if question_id:
            question = conn.execute("SELECT id FROM exam_questions WHERE id=? AND paper_id=?", (question_id, paper_id)).fetchone()
            if not question:
                raise LookupError(question_id)
        annotation_id = str(uuid4())
        conn.execute(
            """
            INSERT INTO exam_annotations
              (id,paper_id,user_id,section_id,content_block_id,question_id,start_offset,end_offset,selected_text,color)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            """,
            (
                annotation_id,
                paper_id,
                user_id,
                values.get("section_id") or block["section_id"],
                values["content_block_id"],
                question_id,
                values["start_offset"],
                values["end_offset"],
                selected_text,
                values.get("color") or "yellow",
            ),
        )
        return _annotation_row(conn.execute("SELECT * FROM exam_annotations WHERE id=?", (annotation_id,)).fetchone())


def update_annotation(paper_id: str, annotation_id: str, user_id: str | None, values: dict[str, Any]) -> dict[str, Any]:
    values = {**values}
    if "question_id" in values:
        values["question_id"] = values["question_id"] or None
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT * FROM exam_annotations WHERE id=? AND paper_id=? AND user_id IS ?",
            (annotation_id, paper_id, user_id),
        ).fetchone()
        if not row:
            raise LookupError(annotation_id)
        if "question_id" in values and values["question_id"]:
            question = conn.execute("SELECT id FROM exam_questions WHERE id=? AND paper_id=?", (values["question_id"], paper_id)).fetchone()
            if not question:
                raise LookupError(values["question_id"])
        if not values:
            return _annotation_row(row)
        assignments = ",".join(f"{key}=?" for key in values)
        conn.execute(
            f"UPDATE exam_annotations SET {assignments},updated_at=CURRENT_TIMESTAMP WHERE id=? AND paper_id=? AND user_id IS ?",
            (*values.values(), annotation_id, paper_id, user_id),
        )
        return _annotation_row(conn.execute("SELECT * FROM exam_annotations WHERE id=?", (annotation_id,)).fetchone())


def delete_annotation(paper_id: str, annotation_id: str, user_id: str | None = None) -> None:
    with deps.connect() as conn:
        result = conn.execute(
            "DELETE FROM exam_annotations WHERE id=? AND paper_id=? AND user_id IS ?",
            (annotation_id, paper_id, user_id),
        )
        if result.rowcount == 0:
            raise LookupError(annotation_id)


def update_question(paper_id: str, question_id: str, user_id: str | None, patch: dict[str, Any]) -> dict[str, Any]:
    get_paper_row(paper_id, user_id)
    allowed = {"prompt", "question_type", "options_json", "correct_answer", "reference_answer", "points", "issue_codes"}
    values = {key: value for key, value in patch.items() if key in allowed}
    if "options" in patch:
        values["options_json"] = _dump(patch["options"])
    if "correct_answer" in patch:
        values["answer_source"] = "manual" if patch["correct_answer"] else "none"
    if "issue_codes" in patch:
        values["issue_codes"] = _dump(patch["issue_codes"])
        if not patch["issue_codes"]:
            values["confidence"] = 1
    if not values:
        raise ValueError("没有可更新的题目字段")
    with deps.connect() as conn:
        result = conn.execute("UPDATE exam_questions SET " + ",".join(f"{key}=?" for key in values) + " WHERE id=? AND paper_id=?", (*values.values(), question_id, paper_id))
        if result.rowcount != 1:
            raise LookupError(question_id)
        remaining = conn.execute("SELECT COUNT(*) FROM exam_questions WHERE paper_id=? AND issue_codes NOT IN ('[]','')", (paper_id,)).fetchone()[0]
        if remaining == 0:
            conn.execute("UPDATE exam_papers SET status='ready',last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?", (paper_id,))
        exam_audio.refresh_audio_status(conn, paper_id)
    return serialize_paper(paper_id, user_id)


def latest_job(paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    get_paper_row(paper_id, user_id)
    with deps.connect() as conn:
        row = conn.execute("SELECT * FROM exam_jobs WHERE paper_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (paper_id,)).fetchone()
        if not row:
            return {"paper_id": paper_id, "status": "idle", "progress": 100, "stage": "无任务"}
        return dict(row) | {"paper_id": paper_id}


def delete_paper(paper_id: str, user_id: str | None = None) -> None:
    paper = get_paper_row(paper_id, user_id)
    if not paper:
        raise LookupError(paper_id)
    directory = paper_dir(paper_id, user_id)
    with deps.connect() as conn:
        conn.execute("DELETE FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id))
    shutil.rmtree(directory, ignore_errors=True)
