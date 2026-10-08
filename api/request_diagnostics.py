from __future__ import annotations

import logging
import re
import time
from contextvars import ContextVar
from uuid import uuid4


_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_logger = logging.getLogger("uvicorn.error")
_REQUEST_ID: ContextVar[str | None] = ContextVar("request_id", default=None)


def current_request_id() -> str | None:
    """Return the request ID for the current execution context, if available."""

    return _REQUEST_ID.get()


def log_slow_request_phases(
    operation: str,
    phase_durations_ms: dict[str, float],
    elapsed_ms: float,
    *,
    threshold_ms: float = 1000,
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
        context_token = _REQUEST_ID.set(request_id)

        async def send_with_request_id(message):
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
                response_headers = list(message.get("headers", []))
                response_headers.append((b"x-request-id", request_id.encode("ascii")))
                message = {**message, "headers": response_headers}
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

        elapsed_ms = (time.perf_counter() - started) * 1000
        _logger.info(
            "request_complete request_id=%s method=%s path=%s status=%d elapsed_ms=%.1f",
            request_id,
            scope.get("method", ""),
            scope.get("path", ""),
            status_code,
            elapsed_ms,
        )
