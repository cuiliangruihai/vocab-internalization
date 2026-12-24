from __future__ import annotations

import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from api import deps
from api.db import connect
from api.utils import now_iso

# faster-whisper 1.2.x still passes metadata_errors to av.open; requirements
# keep PyAV below v19, where that argument was removed.
_active_jobs: set[str] = set()
_active_lock = threading.Lock()
_model_lock = threading.Lock()
_model: Any = None
_model_name: str | None = None
_executor: ThreadPoolExecutor | None = None


def _scope(user_id: str | None) -> str:
    return user_id or "anonymous"


def save_local_result(video_id: str, user_id: str | None, expected: list[dict], sentences: list[dict]) -> None:
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT sentences_json FROM video_library_files WHERE id=? AND owner_scope=?",
            (video_id, _scope(user_id)),
        ).fetchone()
        if not row:
            raise LookupError(video_id)
        if json.loads(row["sentences_json"]) != expected:
            raise ValueError("字幕已被替换，已保留当前字幕")
        result = conn.execute(
            """UPDATE video_library_files SET sentences_json=?,transcription_status='completed',
                      transcription_error=NULL,transcription_model='whisper.cpp-base.en',updated_at=?
               WHERE id=? AND owner_scope=? AND sentences_json=?""",
            (json.dumps(sentences, ensure_ascii=False), now_iso(), video_id, _scope(user_id), row["sentences_json"]),
        )
        if not result.rowcount:
            raise ValueError("视频或字幕已更改，请重新打开视频")


def _video_path(video_id: str, owner_scope: str, file_name: str, directory: Path | None = None) -> Path:
    root = ((directory or deps.VIDEO_LIBRARY_DIR) / owner_scope).resolve()
    path = (root / f"{video_id}{Path(file_name).suffix.lower()}").resolve()
    if path.parent != root or not path.is_file():
        raise FileNotFoundError("视频文件不存在")
    return path


def _load_model():
    global _model, _model_name
    model_name = os.environ.get("FASTER_WHISPER_MODEL", "small").strip() or "small"
    with _model_lock:
        if _model is not None and _model_name == model_name:
            return _model, model_name
        try:
            from faster_whisper import WhisperModel
        except ImportError as exc:
            raise RuntimeError("未安装 faster-whisper。请运行 python -m pip install -r requirements-dev.txt 后重启后端。") from exc
        _model = WhisperModel(model_name, device="cpu", compute_type="int8")
        _model_name = model_name
        return _model, model_name


def _launch(video_id: str, owner_scope: str) -> None:
    global _executor
    job_key = f"{owner_scope}:{video_id}"
    with _active_lock:
        if job_key in _active_jobs:
            return
        if _executor is None:
            _executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="video-transcribe")
        _active_jobs.add(job_key)
        try:
            _executor.submit(_run, video_id, owner_scope, deps.DB_PATH, deps.VIDEO_LIBRARY_DIR)
        except Exception:
            _active_jobs.discard(job_key)
            raise


def resume_jobs() -> None:
    with deps.connect() as conn:
        rows = conn.execute("SELECT id, owner_scope FROM video_library_files WHERE transcription_status IN ('queued', 'running') ORDER BY created_at, id").fetchall()
        conn.execute("UPDATE video_library_files SET transcription_status='queued' WHERE transcription_status='running'")
    for row in rows:
        _launch(row["id"], row["owner_scope"])


def start(video_id: str, user_id: str | None) -> dict[str, Any]:
    owner_scope = _scope(user_id)
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT id,file_name FROM video_library_files WHERE id=? AND owner_scope=?",
            (video_id, owner_scope),
        ).fetchone()
        if not row:
            raise LookupError(video_id)
        _video_path(video_id, owner_scope, row["file_name"])
        conn.execute(
            """UPDATE video_library_files SET transcription_status='queued',transcription_error=NULL,transcription_model=NULL
               WHERE id=? AND owner_scope=? AND transcription_status NOT IN ('queued', 'running')""",
            (video_id, owner_scope),
        )
    return status(video_id, user_id)


def status(video_id: str, user_id: str | None) -> dict[str, Any]:
    owner_scope = _scope(user_id)
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT transcription_status,transcription_error,transcription_model FROM video_library_files WHERE id=? AND owner_scope=?",
            (video_id, owner_scope),
        ).fetchone()
    if not row:
        raise LookupError(video_id)
    result = {
        "video_id": video_id,
        "status": row["transcription_status"],
        "error": row["transcription_error"],
        "model": row["transcription_model"],
    }
    if result["status"] == "queued":
        _launch(video_id, owner_scope)
    return result


def _run(video_id: str, owner_scope: str, db_path: Path, directory: Path) -> None:
    try:
        with connect(db_path) as conn:
            row = conn.execute(
                "SELECT owner_scope,file_name FROM video_library_files WHERE id=? AND owner_scope=?",
                (video_id, owner_scope),
            ).fetchone()
            if not row:
                return
            video_path = _video_path(video_id, row["owner_scope"], row["file_name"], directory)
            claimed = conn.execute(
                "UPDATE video_library_files SET transcription_status='running',transcription_error=NULL WHERE id=? AND owner_scope=? AND transcription_status='queued'",
                (video_id, owner_scope),
            )
            if not claimed.rowcount:
                return

        model, model_name = _load_model()
        segments, _info = model.transcribe(
            str(video_path),
            language=None,
            beam_size=5,
            vad_filter=True,
        )
        sentences = [
            {
                "id": f"whisper-{index + 1}",
                "text": segment.text.strip(),
                "start": max(0.0, float(segment.start)),
                "end": max(0.0, float(segment.end)),
            }
            for index, segment in enumerate(segments)
            if segment.text.strip() and float(segment.end) > float(segment.start)
        ]
        if not sentences:
            raise RuntimeError("没有识别到语音。可以尝试导入 SRT/VTT 字幕文件。")

        with connect(db_path) as conn:
            conn.execute(
                "UPDATE video_library_files SET sentences_json=?,transcription_status='completed',transcription_error=NULL,transcription_model=?,updated_at=? WHERE id=? AND owner_scope=? AND transcription_status='running'",
                (json.dumps(sentences, ensure_ascii=False), model_name, now_iso(), video_id, owner_scope),
            )
    except Exception as exc:
        with connect(db_path) as conn:
            conn.execute(
                "UPDATE video_library_files SET transcription_status='failed',transcription_error=?,updated_at=? WHERE id=? AND owner_scope=? AND transcription_status IN ('queued', 'running')",
                (str(exc)[:500], now_iso(), video_id, owner_scope),
            )
    finally:
        with _active_lock:
            _active_jobs.discard(f"{owner_scope}:{video_id}")
