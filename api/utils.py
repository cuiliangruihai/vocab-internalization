from __future__ import annotations

import json

import sqlite3
from datetime import datetime, timezone
from typing import Any


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        try:
            parsed = datetime.strptime(value, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row else None


def normalize_answer(answer: str | None) -> str:
    return " ".join((answer or "").strip().lower().split())


def normalize_term(text: str | None) -> str:
    return " ".join((text or "").strip().lower().replace("’", "'").split())


def clamp_score(score: int) -> int:
    return max(0, min(100, score))


def parse_phonetic_parts(value: str | None) -> list[dict[str, str]] | None:
    if not value:
        return None
    try:
        parts = json.loads(value)
        if isinstance(parts, list) and all(isinstance(p, dict) and "syllable" in p and "phonetic" in p for p in parts):
            return parts
    except (json.JSONDecodeError, TypeError):
        pass
    return None


def parse_item_phonetic_parts(item: dict) -> dict:
    if item and "phonetic_parts" in item:
        item["phonetic_parts"] = parse_phonetic_parts(item["phonetic_parts"])
    return item
