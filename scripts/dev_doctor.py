"""Inspect local development services and make one timed readiness request."""
from __future__ import annotations

import platform
import re
import shutil
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import Request, urlopen
from uuid import uuid4


PORTS = (5173, 5174)
LAUNCHD_LABEL = "com.learn-english.dev"


def listening_processes(port: int) -> list[str]:
    lsof = shutil.which("lsof")
    if not lsof:
        return []
    result = subprocess.run(
        [lsof, "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-Fncp"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode not in (0, 1):
        return [f"lsof failed: {result.stderr.strip() or result.returncode}"]
    entries: list[str] = []
    current_name = "process"
    current_pid = ""
    for line in result.stdout.splitlines():
        if line.startswith("c"):
            current_name = line[1:]
        elif line.startswith("p"):
            if current_pid:
                entries.append(f"{current_name} pid={current_pid}")
            current_pid = line[1:]
            current_name = "process"
    if current_pid:
        entries.append(f"{current_name} pid={current_pid}")
    return entries


def launchd_status() -> str:
    launchctl = shutil.which("launchctl")
    if not launchctl or sys.platform != "darwin":
        return "unavailable on this platform"
    result = subprocess.run(
        [launchctl, "list", LAUNCHD_LABEL], capture_output=True, text=True, check=False
    )
    if result.returncode:
        detail = result.stderr.strip() or "not loaded"
        return detail.splitlines()[0]
    state = re.search(r'"PID"\s*=\s*(\d+)', result.stdout)
    return f"loaded pid={state.group(1)}" if state else "loaded, no process PID reported"


def probe(url: str) -> tuple[bool, str]:
    request_id = str(uuid4())
    request = Request(url, headers={"X-Request-ID": request_id})
    started = time.perf_counter()
    try:
        with urlopen(request, timeout=5) as response:
            elapsed_ms = (time.perf_counter() - started) * 1000
            returned_id = response.headers.get("X-Request-ID", "missing")
            return response.status == 200, (
                f"status={response.status} elapsed_ms={elapsed_ms:.1f} "
                f"request_id={returned_id}"
            )
    except (OSError, URLError) as error:
        elapsed_ms = (time.perf_counter() - started) * 1000
        return False, (
            f"failed elapsed_ms={elapsed_ms:.1f} request_id={request_id} error={error}"
        )


def main() -> int:
    print(f"python={platform.python_version()} node={node_version()}")
    print(f"launchd {LAUNCHD_LABEL}: {launchd_status()}")
    for port in PORTS:
        owners = listening_processes(port)
        print(f"port {port}: {', '.join(owners) if owners else 'no listener'}")

    ok, detail = probe("http://127.0.0.1:5173/api/health")
    print(f"web-to-api health: {detail}")
    return 0 if ok else 1


def node_version() -> str:
    node = shutil.which("node")
    if not node:
        return "not installed"
    result = subprocess.run([node, "--version"], capture_output=True, text=True, check=False)
    return result.stdout.strip() or "version unavailable"


if __name__ == "__main__":
    raise SystemExit(main())
