from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


@contextmanager
def connect(db_path: Path) -> Iterator[sqlite3.Connection]:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=30)
    conn.row_factory = sqlite3.Row
    from api.services.study_calendar import register_study_calendar

    register_study_calendar(conn)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 30000")
    from api.request_diagnostics import measure_request_phase, request_metrics

    metrics = request_metrics()
    if metrics is not None:
        def count_query(_statement: str) -> None:
            metrics.sql_queries += 1
        conn.set_trace_callback(count_query)
    try:
        yield conn
        if conn.total_changes:
            with measure_request_phase("db_commit"):
                conn.commit()
        else:
            conn.commit()
    finally:
        conn.close()


def ensure_columns(conn: sqlite3.Connection, table: str, columns: dict[str, str]) -> None:
    existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
    for name, definition in columns.items():
        if name not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")
