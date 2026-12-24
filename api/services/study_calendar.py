from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
from collections.abc import Iterator
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

DEFAULT_TIME_ZONE = "Asia/Shanghai"
STUDY_DAY_START_HOUR = 4

# Coarse lookup key only: study_day(timestamp) remains the authority. Basic/week
# ISO dates and offsets unsupported by SQLite go in the empty fallback bucket.
# Keep the index writable by ordinary SQLite clients (no Python UDF required).
REVIEW_UTC_DATE_BUCKET = (
    "CASE WHEN next_review_at GLOB '????-??-??*' "
    "THEN coalesce(date(next_review_at), '') ELSE '' END"
)


_OPERATION_TIME: ContextVar[datetime | None] = ContextVar("learning_operation_time", default=None)


def utc_now() -> datetime:
    """Clock adapter. Tests replace this source, rather than individual callers."""
    return datetime.now(timezone.utc)


def current_time(now: datetime | None = None) -> datetime:
    value = now if now is not None else _OPERATION_TIME.get()
    if value is None:
        value = utc_now()
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


@contextmanager
def study_operation(now: datetime | None = None) -> Iterator[datetime]:
    """Use one instant throughout an operation, including nested SQLite reads.

    Nested operations reuse the outer instant. ContextVar keeps concurrent
    learners isolated; resetting in finally also covers failed submissions.
    """
    if _OPERATION_TIME.get() is not None and now is None:
        yield current_time()
        return
    instant = current_time(now)
    token = _OPERATION_TIME.set(instant)
    try:
        yield instant
    finally:
        _OPERATION_TIME.reset(token)


def register_study_calendar(conn: sqlite3.Connection) -> None:
    """SQLite adapter for the same study-day rules used by Python callers."""
    def day_for_timestamp(value: str | None) -> str | None:
        if not value:
            return None
        try:
            return study_day(datetime.fromisoformat(value.replace("Z", "+00:00"))).isoformat()
        except ValueError:
            return None

    conn.create_function("study_day", 0, lambda: study_day().isoformat())
    conn.create_function("study_day", 1, day_for_timestamp, deterministic=True)


def local_now(now: datetime | None = None, time_zone: str = DEFAULT_TIME_ZONE) -> datetime:
    value = current_time(now)
    return value.astimezone(ZoneInfo(time_zone))


def study_day(now: datetime | None = None, time_zone: str = DEFAULT_TIME_ZONE) -> date:
    return (local_now(now, time_zone) - timedelta(hours=STUDY_DAY_START_HOUR)).date()


def study_day_start(day: date, time_zone: str = DEFAULT_TIME_ZONE) -> datetime:
    local_start = datetime.combine(day, time.min).replace(
        hour=STUDY_DAY_START_HOUR,
        tzinfo=ZoneInfo(time_zone),
    )
    return local_start.astimezone(timezone.utc)


def study_day_range(day: date | str | None = None) -> tuple[str, str]:
    selected = date.fromisoformat(day) if isinstance(day, str) else day or study_day()
    return study_day_start(selected).isoformat(), study_day_start(selected + timedelta(days=1)).isoformat()


def next_study_day_at(days: int = 1, now: datetime | None = None, time_zone: str = DEFAULT_TIME_ZONE) -> str:
    due_day = study_day(now, time_zone) + timedelta(days=days)
    return study_day_start(due_day, time_zone).isoformat()


def overdue_study_days(due_at: str | None, now: datetime | None = None, time_zone: str = DEFAULT_TIME_ZONE) -> int:
    if not due_at:
        return 0
    value = datetime.fromisoformat(due_at.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    due_day = study_day(value, time_zone)
    return max(0, (study_day(now, time_zone) - due_day).days)


def result_time_multiplier(due_at: str | None, now: datetime | None = None, time_zone: str = DEFAULT_TIME_ZONE) -> float:
    if not due_at:
        return 1.0
    value = datetime.fromisoformat(due_at.replace("Z", "+00:00"))
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    current = current_time(now)
    if current.astimezone(timezone.utc) < value.astimezone(timezone.utc):
        return 0.5
    return 1.5 if overdue_study_days(due_at, current, time_zone) >= 3 else 1.0
