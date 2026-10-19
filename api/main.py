from __future__ import annotations

import logging
import os
import pathlib
import time

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from api import deps  # noqa: F401 — re-export for test compat
from api.deps import DB_PATH, AUDIO_DIR, connect, env_path, load_env_file, generate_mimo_tts  # noqa: F401
from api.init_db import init_db  # noqa: F401
from api.request_diagnostics import RequestDiagnosticsMiddleware
from api.desktop_security import DesktopAccessMiddleware
from api.local_profile import ProfileService, local_profile_root
from api.routers import agent, audio, auth, browser_reading, courses, decks, dev_diagnostics, exams, items, learning, morphology, practice, reading, settings, stats, sync, wordbook
from api.services import exams as exam_service
from api.services import video_transcription as video_transcription_service

_logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    profile = local_profile_root()
    service = ProfileService(profile) if profile else None
    started = time.perf_counter()
    _logger.info("startup_phase_started phase=database_init")
    try:
        if service and service.first:
            from desktop.data import recover_pending, repair_local_learning_sets

            recover_pending(profile)
            repair_local_learning_sets(profile)
        init_db()
    except Exception:
        if service:
            service.close()
        _logger.exception(
            "startup_phase_failed phase=database_init elapsed_ms=%.1f",
            (time.perf_counter() - started) * 1000,
        )
        raise
    _logger.info("startup_phase_complete phase=database_init elapsed_ms=%.1f", (time.perf_counter() - started) * 1000)
    if service:
        service.ready()
    if service is None or service.first:
        exam_service.resume_jobs()
        video_transcription_service.resume_jobs()
    yield


app = FastAPI(title="词汇内化 · 英语学习工作台", lifespan=lifespan)
app.add_middleware(RequestDiagnosticsMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[] if os.environ.get("VOCAB_DESKTOP_TOKEN") else ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(DesktopAccessMiddleware)

app.include_router(settings.router)
app.include_router(dev_diagnostics.router)
app.include_router(sync.router)
if not os.environ.get("VOCAB_DESKTOP_TOKEN") and not local_profile_root():
    app.include_router(auth.router)
app.include_router(browser_reading.router)
app.include_router(items.router)
app.include_router(morphology.router)
app.include_router(learning.router)
app.include_router(courses.router)
app.include_router(practice.router)
app.include_router(agent.router)
app.include_router(wordbook.router)
app.include_router(decks.router)
app.include_router(stats.router)
app.include_router(audio.router)
app.include_router(reading.router)
app.include_router(exams.router)


@app.get("/api/health")
def health() -> dict[str, bool]:
    return {"ok": True}


# Serve frontend static files (dist/) when available
_dist = pathlib.Path(os.environ.get("VOCAB_RESOURCE_DIR", str(pathlib.Path(__file__).resolve().parent.parent))) / "dist"
if _dist.is_dir():
    app.mount("/", StaticFiles(directory=str(_dist), html=True), name="static")


# Load env on module import (same as before)
deps.load_env_file()
