from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

DEFAULT_TIME_ZONE = "Asia/Shanghai"
STUDY_DAY_START_HOUR = 4


def local_now(now: datetime | None = None, time_zone: str = DEFAULT_TIME_ZONE) -> datetime:
    value = now or datetime.now(timezone.utc)
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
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
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    if current.astimezone(timezone.utc) < value.astimezone(timezone.utc):
        return 0.5
    return 1.5 if overdue_study_days(due_at, current, time_zone) >= 3 else 1.0
