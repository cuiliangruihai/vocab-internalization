"""Summarize recent slow API requests from the local development logs."""
from __future__ import annotations

import argparse
import re
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable


DEFAULT_LOGS = (
    Path("work/logs/launchd-dev.log"),
    Path("work/logs/launchd-dev-error.log"),
)
_REQUEST_COMPLETE = re.compile(
    r"request_complete request_id=(?P<request_id>\S+) method=(?P<method>\S+) "
    r"path=(?P<path>\S+) status=(?P<status>\d+) "
    r"elapsed_ms=(?P<elapsed_ms>\d+(?:\.\d+)?) "
    r"response_bytes=(?P<response_bytes>\d+) sql_queries=(?P<sql_queries>\S+)"
)
_REQUEST_FAILED = re.compile(
    r"request_failed request_id=(?P<request_id>\S+) method=(?P<method>\S+) "
    r"path=(?P<path>\S+) elapsed_ms=(?P<elapsed_ms>\d+(?:\.\d+)?)"
)
_PHASE_TIMING = re.compile(
    r"request_phase_timing request_id=(?P<request_id>\S+) "
    r"operation=(?P<operation>\S+) elapsed_ms=(?P<elapsed_ms>\d+(?:\.\d+)?) "
    r"phases_ms=(?P<phases>.*)"
)


@dataclass
class SlowRequest:
    request_id: str
    method: str
    path: str
    status: str
    elapsed_ms: float
    response_bytes: int | None = None
    sql_queries: str = "unavailable"
    phase_timings: list[tuple[str, str]] = field(default_factory=list)


def _open_lines(path: Path) -> Iterable[str]:
    with path.open(encoding="utf-8", errors="replace") as log_file:
        yield from log_file


def recent_slow_requests(
    paths: Iterable[Path],
    *,
    threshold_ms: float = 500,
    limit: int = 10,
) -> list[SlowRequest]:
    """Return the latest requests above the threshold, joined with phase logs.

    The two streaming passes keep memory use bounded even when the development
    log has grown large: the first pass retains only the requested number of
    slow requests, and the second only reads their phase entries.
    """

    if threshold_ms < 0:
        raise ValueError("threshold_ms must be nonnegative")
    if limit < 1:
        raise ValueError("limit must be positive")

    log_paths = tuple(paths)
    latest: deque[SlowRequest] = deque(maxlen=limit)
    for path in log_paths:
        for line in _open_lines(path):
            match = _REQUEST_COMPLETE.search(line)
            if match:
                elapsed_ms = float(match.group("elapsed_ms"))
                if elapsed_ms >= threshold_ms:
                    latest.append(
                        SlowRequest(
                            request_id=match.group("request_id"),
                            method=match.group("method"),
                            path=match.group("path"),
                            status=match.group("status"),
                            elapsed_ms=elapsed_ms,
                            response_bytes=int(match.group("response_bytes")),
                            sql_queries=match.group("sql_queries"),
                        )
                    )
                continue

            match = _REQUEST_FAILED.search(line)
            if match and float(match.group("elapsed_ms")) >= threshold_ms:
                latest.append(
                    SlowRequest(
                        request_id=match.group("request_id"),
                        method=match.group("method"),
                        path=match.group("path"),
                        status="error",
                        elapsed_ms=float(match.group("elapsed_ms")),
                    )
                )

    requests = list(latest)
    by_id = {request.request_id: request for request in requests}
    if not by_id:
        return requests

    for path in log_paths:
        for line in _open_lines(path):
            match = _PHASE_TIMING.search(line)
            if match and match.group("request_id") in by_id:
                request = by_id[match.group("request_id")]
                details = match.group("phases") or "no phase details"
                request.phase_timings.append((match.group("operation"), details))
    return requests


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("logs", nargs="*", type=Path, help="log files to inspect")
    parser.add_argument("--threshold-ms", type=float, default=500, help="minimum request time (default: 500)")
    parser.add_argument("--limit", type=int, default=10, help="number of recent slow requests to show")
    args = parser.parse_args(argv)
    paths = args.logs or DEFAULT_LOGS
    existing_paths = [path for path in paths if path.is_file()]
    if not existing_paths:
        print("No development log files found. Pass a log path as an argument.")
        return 1

    requests = recent_slow_requests(
        existing_paths,
        threshold_ms=args.threshold_ms,
        limit=args.limit,
    )
    if not requests:
        print(f"No requests at or above {args.threshold_ms:g} ms in {len(existing_paths)} log file(s).")
        return 0

    print(f"Recent requests >= {args.threshold_ms:g} ms (newest last):")
    for request in requests:
        details = (
            f"{request.request_id} {request.method} {request.path} "
            f"{request.elapsed_ms:.1f} ms status={request.status}"
        )
        if request.response_bytes is not None:
            details += f" bytes={request.response_bytes} sql={request.sql_queries}"
        print(details)
        for operation, phases in request.phase_timings:
            print(f"  {operation}: {phases}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
