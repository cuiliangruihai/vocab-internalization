from __future__ import annotations

import html
import json
import re
from pathlib import Path
from typing import Any
from api import config, deps
import threading

PARSER_VERSION = "exam-v1"

MAX_PAPER_BYTES = 50 * 1024 * 1024

MAX_ANSWER_BYTES = 20 * 1024 * 1024

_active_jobs: set[str] = set()

_jobs_lock = threading.Lock()

_EXAM_VOCAB_TARGETS = {
    "cet4": (config.CET4_WORD_BOOK_ID, "CET4"),
    "cet6": (config.CET6_WORD_BOOK_ID, "CET6"),
    "kaoyan": (config.KAOYAN_WORD_BOOK_ID, "考研"),
    "ielts": (config.IELTS_WORD_BOOK_ID, "雅思"),
}

_ENGLISH_WORD_PATTERN = re.compile(r"[A-Za-z]+(?:['’-][A-Za-z]+)*")


def _json(value: Any, fallback: Any) -> Any:
    if value in (None, ""):
        return fallback
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return fallback


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _parse_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _clean_line(value: str) -> str:
    value = re.sub(r"\s+", " ", html.unescape(value or "")).strip()
    value = re.sub(r"^[-*]\s+", "", value)
    return value


def paper_dir(paper_id: str, user_id: str | None = None) -> Path:
    owner = re.sub(r"[^A-Za-z0-9_.-]", "_", user_id or "local")
    return deps.EXAM_DIR / owner / paper_id


def get_paper_row(paper_id: str, user_id: str | None = None):
    with deps.connect() as conn:
        return conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS ?", (paper_id, user_id)).fetchone()


def _job_row(conn, job_id: str):
    return conn.execute("SELECT * FROM exam_jobs WHERE id=?", (job_id,)).fetchone()
