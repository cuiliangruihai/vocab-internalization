from __future__ import annotations

import json
import threading
from pathlib import Path
from uuid import uuid4

from api import deps
from api.services import asr as asr_service
from api.services import reading as reading_service
from api.utils import now_iso


MAX_AUDIO_BYTES = 80 * 1024 * 1024
_active_jobs: set[str] = set()
_active_lock = threading.Lock()


def _to_dict(row) -> dict:
    if not row:
        return {}
    return dict(row)


def _launch(article_id: str) -> None:
    with _active_lock:
        if article_id in _active_jobs:
            return
        _active_jobs.add(article_id)
    threading.Thread(
        target=_run,
        args=(article_id,),
        daemon=True,
        name=f"audio-transcribe-{article_id[:8]}",
    ).start()


def start(article_id: str) -> dict:
    now = now_iso()
    with deps.connect() as conn:
        article = conn.execute(
            "SELECT id,audio_name FROM reading_articles WHERE id=?", (article_id,)
        ).fetchone()
        if not article:
            raise LookupError(article_id)
        conn.execute(
            """
            INSERT INTO reading_transcription_jobs (article_id,status,provider,model,original_name,started_at,finished_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(article_id) DO UPDATE SET
              status='queued',provider=NULL,model=NULL,error=NULL,original_name=excluded.original_name,
              started_at=NULL,finished_at=NULL,updated_at=excluded.updated_at
            """,
            (article_id, "queued", "mimo", None, article["audio_name"], None, None, now),
        )
        job = _to_dict(conn.execute(
            "SELECT * FROM reading_transcription_jobs WHERE article_id=?", (article_id,)
        ).fetchone())
    _launch(article_id)
    return job


def status(article_id: str) -> dict:
    with deps.connect() as conn:
        article = conn.execute("SELECT id FROM reading_articles WHERE id=?", (article_id,)).fetchone()
        if not article:
            raise LookupError(article_id)
        job = conn.execute(
            "SELECT * FROM reading_transcription_jobs WHERE article_id=?", (article_id,)
        ).fetchone()
    if not job:
        return {
            "article_id": article_id,
            "status": "idle",
            "provider": None,
            "model": None,
            "original_name": None,
            "error": None,
            "started_at": None,
            "finished_at": None,
        }
    payload = _to_dict(job)
    if payload["status"] in {"queued", "running"}:
        _launch(article_id)
    return payload


def _run(article_id: str) -> None:
    try:
        with deps.connect() as conn:
            row = conn.execute(
                "SELECT audio_path,audio_mime,audio_name,user_id FROM reading_articles WHERE id=?",
                (article_id,),
            ).fetchone()
            if not row:
                raise LookupError(article_id)
            stored_path = Path(row["audio_path"] or "")
            source_root = (deps.AUDIO_DIR / "sources").resolve()
            audio_path = (source_root / stored_path.name).resolve()
            if audio_path.parent != source_root or not audio_path.exists():
                raise FileNotFoundError("音频文件不存在")
            conn.execute(
                "UPDATE reading_transcription_jobs SET status='running',started_at=?,updated_at=CURRENT_TIMESTAMP WHERE article_id=?",
                (now_iso(), article_id),
            )
            audio_bytes = audio_path.read_bytes()
            if len(audio_bytes) > MAX_AUDIO_BYTES:
                raise ValueError("音频文件不能超过 80 MB")
            mime_type = row["audio_mime"] or "audio/mpeg"
            filename = row["audio_name"] or audio_path.name
            user_id = row["user_id"]

        transcript, model = asr_service.transcribe_mimo_audio(
            audio_bytes, mime_type, filename, deps.load_env_file
        )
        with deps.connect() as conn:
            analysis = reading_service.analyze_article(conn, transcript, user_id)
            metrics = analysis["metrics"]
            conn.execute(
                """
                UPDATE reading_articles
                SET content=?,analysis_json=?,word_count=?,unique_word_count=?,known_percent=?,difficulty=?,status='reading',updated_at=CURRENT_TIMESTAMP
                WHERE id=?
                """,
                (
                    transcript,
                    json.dumps(analysis, ensure_ascii=False),
                    metrics["word_count"],
                    metrics["unique_word_count"],
                    metrics["known_percent"],
                    metrics["difficulty"],
                    article_id,
                ),
            )
            conn.execute(
                "UPDATE reading_transcription_jobs SET status='completed',provider='mimo',model=?,error=NULL,finished_at=?,updated_at=CURRENT_TIMESTAMP WHERE article_id=?",
                (model, now_iso(), article_id),
            )
    except Exception as exc:
        with deps.connect() as conn:
            conn.execute(
                "UPDATE reading_transcription_jobs SET status='failed',error=?,finished_at=?,updated_at=CURRENT_TIMESTAMP WHERE article_id=?",
                (str(exc)[:500], now_iso(), article_id),
            )
    finally:
        with _active_lock:
            _active_jobs.discard(article_id)
