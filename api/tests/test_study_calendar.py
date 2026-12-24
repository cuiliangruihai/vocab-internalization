from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from threading import Barrier

import pytest

from api.db import connect
from api.services import study_calendar


def test_concurrent_operations_share_their_day_with_sqlite_without_sharing_each_others_clock(tmp_path):
    barrier = Barrier(2)
    instants = [
        datetime(2030, 1, 1, 19, 59, tzinfo=timezone.utc),
        datetime(2030, 1, 1, 20, 0, tzinfo=timezone.utc),
    ]

    def inspect(index):
        with study_calendar.study_operation(instants[index]):
            with connect(tmp_path / f"calendar-{index}.sqlite") as conn:
                barrier.wait(timeout=5)
                return (
                    study_calendar.study_day().isoformat(),
                    conn.execute("SELECT study_day()").fetchone()[0],
                    study_calendar.study_day_range(),
                )

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(inspect, range(2)))
    assert results == [
        ("2030-01-01", "2030-01-01", ("2029-12-31T20:00:00+00:00", "2030-01-01T20:00:00+00:00")),
        ("2030-01-02", "2030-01-02", ("2030-01-01T20:00:00+00:00", "2030-01-02T20:00:00+00:00")),
    ]


def test_failed_nested_operation_restores_the_outer_clock_and_then_the_live_clock(tmp_path, monkeypatch):
    live = datetime(2030, 1, 3, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(study_calendar, "utc_now", lambda: live)
    with connect(tmp_path / "calendar.sqlite") as conn:
        with study_calendar.study_operation(datetime(2030, 1, 1, 0, 0, tzinfo=timezone.utc)):
            with pytest.raises(ValueError):
                with study_calendar.study_operation(datetime(2030, 1, 2, 0, 0, tzinfo=timezone.utc)):
                    raise ValueError("aborted")
            assert conn.execute("SELECT study_day()").fetchone()[0] == "2030-01-01"
        assert conn.execute("SELECT study_day()").fetchone()[0] == "2030-01-03"
        assert [conn.execute("SELECT study_day(?)", (value,)).fetchone()[0] for value in (
            "2030-01-01T19:59:00Z", "2030-01-01 20:00:00", "2030-01-02T04:00:00+08:00", None, "invalid",
        )] == ["2030-01-01", "2030-01-02", "2030-01-02", None, None]
