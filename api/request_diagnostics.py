from __future__ import annotations

import logging
import os
import re
import time
from contextvars import ContextVar
from contextlib import contextmanager
from dataclasses import dataclass
from collections.abc import Iterator
from uuid import uuid4


_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_logger = logging.getLogger("uvicorn.error")
_REQUEST_ID: ContextVar[str | None] = ContextVar("request_id", default=None)
_DEFAULT_SLOW_REQUEST_THRESHOLD_MS = 500


@dataclass
class RequestMetrics:
    sql_queries: int = 0


@dataclass
class RequestPhaseCollector:
    operation: str
    threshold_ms: float
    started_at: float
    durations_ms: dict[str, float]


_REQUEST_METRICS: ContextVar[RequestMetrics | None] = ContextVar("request_metrics", default=None)
_REQUEST_PHASES: ContextVar[RequestPhaseCollector | None] = ContextVar("request_phases", default=None)


def request_metrics() -> RequestMetrics | None:
    return _REQUEST_METRICS.get()


def current_request_id() -> str | None:
    """Return the request ID for the current execution context, if available."""

    return _REQUEST_ID.get()


def log_slow_request_phases(
    operation: str,
    phase_durations_ms: dict[str, float],
    elapsed_ms: float,
    *,
    threshold_ms: float = _DEFAULT_SLOW_REQUEST_THRESHOLD_MS,
) -> None:
    """Log fixed phase names for a slow operation without including request data."""

    if elapsed_ms < threshold_ms:
        return
    phases = ",".join(
        f"{phase}={duration:.1f}" for phase, duration in phase_durations_ms.items()
    )
    _logger.info(
        "request_phase_timing request_id=%s operation=%s elapsed_ms=%.1f phases_ms=%s",
        current_request_id() or "-",
        operation,
        elapsed_ms,
        phases,
    )


@contextmanager
def collect_request_phases(
    operation: str,
    *,
    threshold_ms: float = _DEFAULT_SLOW_REQUEST_THRESHOLD_MS,
) -> Iterator[RequestPhaseCollector]:
    """Collect named phases for one request and log them when it is slow."""

    parent = _REQUEST_PHASES.get()
    if parent is not None:
        yield parent
        return

    collector = RequestPhaseCollector(operation, threshold_ms, time.perf_counter(), {})
    token = _REQUEST_PHASES.set(collector)
    try:
        yield collector
    finally:
        elapsed_ms = (time.perf_counter() - collector.started_at) * 1000
        _REQUEST_PHASES.reset(token)
        log_slow_request_phases(
            collector.operation,
            collector.durations_ms,
            elapsed_ms,
            threshold_ms=collector.threshold_ms,
        )


@contextmanager
def measure_request_phase(name: str) -> Iterator[None]:
    """Add elapsed time to the active request phase collector, if present."""

    collector = _REQUEST_PHASES.get()
    if collector is None:
        yield
        return

    started = time.perf_counter()
    try:
        yield
    finally:
        elapsed_ms = (time.perf_counter() - started) * 1000
        collector.durations_ms[name] = collector.durations_ms.get(name, 0.0) + elapsed_ms


class RequestDiagnosticsMiddleware:
    """Add a request ID and duration log to each HTTP request."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", []))
        supplied_id = headers.get(b"x-request-id", b"").decode("ascii", errors="ignore")
        request_id = supplied_id if _REQUEST_ID_PATTERN.fullmatch(supplied_id) else str(uuid4())
        started = time.perf_counter()
        status_code = 500
        response_bytes = 0
        metrics = RequestMetrics() if os.environ.get("LEARN_ENGLISH_PROFILE_SQL") == "true" else None
        metrics_token = _REQUEST_METRICS.set(metrics)
        context_token = _REQUEST_ID.set(request_id)

        async def send_with_request_id(message):
            nonlocal status_code, response_bytes
            if message["type"] == "http.response.start":
                status_code = message["status"]
                response_headers = list(message.get("headers", []))
                response_headers.append((b"x-request-id", request_id.encode("ascii")))
                duration = (time.perf_counter() - started) * 1000
                response_headers.append((b"server-timing", f"app;dur={duration:.1f}".encode("ascii")))
                if metrics is not None:
                    response_headers.append((b"x-sql-queries", str(metrics.sql_queries).encode("ascii")))
                message = {**message, "headers": response_headers}
            elif message["type"] == "http.response.body":
                response_bytes += len(message.get("body", b""))
            await send(message)

        try:
            await self.app(scope, receive, send_with_request_id)
        except Exception:
            elapsed_ms = (time.perf_counter() - started) * 1000
            _logger.exception(
                "request_failed request_id=%s method=%s path=%s elapsed_ms=%.1f",
                request_id,
                scope.get("method", ""),
                scope.get("path", ""),
                elapsed_ms,
            )
            raise
        finally:
            _REQUEST_ID.reset(context_token)
            _REQUEST_METRICS.reset(metrics_token)

        elapsed_ms = (time.perf_counter() - started) * 1000
        _logger.info(
            "request_complete request_id=%s method=%s path=%s status=%d elapsed_ms=%.1f response_bytes=%d sql_queries=%s",
            request_id,
            scope.get("method", ""),
            scope.get("path", ""),
            status_code,
            elapsed_ms,
            response_bytes,
            metrics.sql_queries if metrics is not None else "disabled",
        )
