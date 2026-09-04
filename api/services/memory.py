from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from api.config import SKILLS
from api.schemas import Skill
from api.utils import parse_iso


def task_type_for_skill(skill: Skill) -> str:
    return {
        "reading": "reading_choice",
        "listening": "listening_choice",
        "spelling": "spelling_input",
        "speaking": "speaking_self_check",
        "usage": "usage_self_check",
    }[skill]


def next_review_at(ease_level: int, stability_level: int = 0) -> str:
    if ease_level == 0:
        return (datetime.now(timezone.utc) + timedelta(hours=4)).isoformat()
    base_days = round(1.5 ** ease_level)
    stability_multiplier = 1 + 0.5 * stability_level
    days = max(1, round(base_days * stability_multiplier))
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()


def mistake_type_for_task(task_type: str) -> str:
    return {
        "reading_choice": "meaning_error",
        "listening_choice": "listening_error",
        "spelling_input": "spelling_error",
        "speaking_self_check": "speaking_failed",
        "usage_self_check": "usage_failed",
    }[task_type]


def focus_for_mistake(mistake_type: str) -> str:
    return {
        "meaning_error": "reading",
        "listening_error": "listening",
        "spelling_error": "spelling",
        "speaking_failed": "speaking",
        "usage_failed": "usage",
    }.get(mistake_type, "reading")


def actual_interval_days(state: dict[str, Any]) -> float:
    last_reviewed = parse_iso(state.get("last_reviewed_at"))
    if not last_reviewed:
        return 0
    delta = datetime.now(timezone.utc) - last_reviewed
    return max(0, round(delta.total_seconds() / 86400, 3))


def is_interval_qualified(state: dict[str, Any]) -> bool:
    if (state.get("review_count") or 0) <= 0:
        return False
    due_at = parse_iso(state.get("next_review_at"))
    return bool(due_at and datetime.now(timezone.utc) >= due_at)


def early_review_ratio(state: dict[str, Any]) -> float:
    """Return how far along we are toward the due time (0.0 to 1.0+).
    1.0 means on time or late, < 1.0 means early.
    Returns 0.0 for first review (no interval history yet)."""
    if (state.get("review_count") or 0) <= 0:
        return 0.0
    last_reviewed = parse_iso(state.get("last_reviewed_at"))
    due_at = parse_iso(state.get("next_review_at"))
    if not last_reviewed or not due_at:
        return 1.0
    now = datetime.now(timezone.utc)
    if now >= due_at:
        return 1.0
    total_interval = (due_at - last_reviewed).total_seconds()
    if total_interval <= 0:
        return 1.0
    elapsed = (now - last_reviewed).total_seconds()
    return max(0.0, elapsed / total_interval)


def item_status(scores: dict[str, int], stabilities: dict[str, int], priority: str = "core") -> str:
    reading = scores.get("reading", 0)
    listening = scores.get("listening", 0)
    if priority == "recognize":
        if reading >= 85 and listening >= 80 and min(stabilities.get(s, 0) for s in ("reading", "listening")) >= 3:
            return "mastered"
        if reading >= 70 and listening >= 60 and min(stabilities.get(s, 0) for s in ("reading", "listening")) >= 2:
            return "familiar"
        if reading >= 60 and listening >= 50 and min(stabilities.get(s, 0) for s in ("reading", "listening")) >= 1:
            return "recognized"
        return "learning"
    spelling = scores.get("spelling", 0)
    speaking = scores.get("speaking", 0)
    usage = scores.get("usage", 0)
    if (
        reading >= 85
        and listening >= 80
        and spelling >= 80
        and speaking >= 75
        and usage >= 75
        and min(stabilities.get(skill, 0) for skill in SKILLS) >= 3
    ):
        return "internalized"
    if (
        reading >= 70
        and listening >= 60
        and spelling >= 70
        and speaking >= 60
        and usage >= 50
        and min(stabilities.get(skill, 0) for skill in ("reading", "spelling", "speaking")) >= 2
    ):
        return "active"
    if reading >= 60 and listening >= 50 and min(stabilities.get(skill, 0) for skill in ("reading", "listening")) >= 1:
        return "recognized"
    return "learning"
