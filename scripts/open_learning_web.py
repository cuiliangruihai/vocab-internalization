"""One-click, loopback-only browser entry for a built learning site."""
from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import sys
import webbrowser

from scripts.local_web import ROOT, configure_profile

HOST = "127.0.0.1"
PORT = 8173
PORTABLE_PORT = 8175
TITLE = "<title>词汇内化 · 英语学习工作台</title>".encode()


def is_learning_site(port: int, edition: str, profile: str, *, allow_dev: bool = False) -> bool:
    # Never follow redirects or silently share a port with an unrelated server.
    conn = http.client.HTTPConnection(HOST, port, timeout=1)
    try:
        conn.request("GET", "/api/health")
        health = conn.getresponse()
        marker = health.getheader("X-Vocab-Local-Edition")
        if not (allow_dev and marker is None):
            if marker != edition or health.getheader("X-Vocab-Local-Profile") != profile:
                return False
        if health.status != 200 or json.loads(health.read(4096)) != {"ok": True}:
            return False
        conn.request("GET", "/")
        page = conn.getresponse()
        return page.status == 200 and TITLE in page.read(16384)
    except (OSError, http.client.HTTPException, ValueError):
        return False
    finally:
        conn.close()


def show_site(port: int, open_browser: bool) -> None:
    url = f"http://{HOST}:{port}/"
    print(f"词汇内化已就绪：{url}", flush=True)
    if open_browser and not webbrowser.open(url):
        print("请点击上面的网址打开学习页面。", flush=True)


class LocalBrowserOrigin:
    """Personal local edition: don't grant other sites access to its APIs."""
    def __init__(self, app, port: int, edition: str, profile: str):
        self.app = app
        self.markers = [(b"x-vocab-local-edition", edition.encode()), (b"x-vocab-local-profile", profile.encode())]
        self.host = f"{HOST}:{port}".encode()
        self.origin = b"http://" + self.host

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        if (headers.get(b"host") != self.host or headers.get(b"origin", self.origin) != self.origin
                or (scope["path"].startswith("/api/") and headers.get(b"sec-fetch-site") == b"cross-site")):
            from starlette.responses import PlainTextResponse
            return await PlainTextResponse("仅允许本机学习页面访问", status_code=403)(scope, receive, send)

        if scope["path"] != "/api/health":
            return await self.app(scope, receive, send)

        async def send_local(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message["headers"], *self.markers]
            await send(message)

        return await self.app(scope, receive, send_local)


def run_site(port: int | None, open_browser: bool, *, bundled: bool = False) -> int:
    # Only the ordinary checkout shortcut may reuse an unmarked Vite server.
    allow_dev = not bundled and not any(key in os.environ for key in ("VOCAB_DATA_DIR", "VOCAB_LOCAL_PROFILE"))
    if not bundled:
        try:
            os.environ.update(configure_profile(ROOT, os.environ))
        except (OSError, ValueError) as exc:
            print(f"无法打开学习资料：{exc}", file=sys.stderr)
            return 1
    # Distinguish two profiles even if their launchers happen to use the same port.
    data = Path(os.environ.get("VOCAB_DATA_DIR", ROOT / "work")).resolve()
    profile = hashlib.sha256(os.fsencode(data)).hexdigest()
    edition = "portable" if bundled else "source"
    default_port = PORTABLE_PORT if bundled else PORT
    candidates = (5173, default_port) if allow_dev else (default_port,)
    for probe in (candidates if port is None else (port,)):
        if probe and is_learning_site(probe, edition, profile, allow_dev=allow_dev and probe == 5173):
            show_site(probe, open_browser)
            return 0
    resources = Path(os.environ.get("VOCAB_RESOURCE_DIR", ROOT)).resolve()
    if not (resources / "dist/index.html").is_file():
        print("缺少已构建的学习页面，请重新解压完整的软件包。源码版请先运行 npm run build。", file=sys.stderr)
        return 1
    # Import after configuring the data root: the API binds its database on import.
    import uvicorn
    from api.main import app

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind((HOST, default_port if port is None else port))
        except OSError as exc:
            print(f"无法使用本机端口；没有停止或接管其他服务：{exc}", file=sys.stderr)
            return 1
        listen_port = listener.getsockname()[1]
        print("正在打开本机学习资料。使用期间保留此窗口；按 Control+C 可退出。", flush=True)

        class BrowserServer(uvicorn.Server):
            async def startup(self, sockets=None):
                await super().startup(sockets=sockets)
                if self.started:
                    show_site(listen_port, open_browser)

        local_app = LocalBrowserOrigin(app, listen_port, edition, profile)
        server = BrowserServer(uvicorn.Config(local_app, proxy_headers=False, access_log=False))
        # Finder's Terminal sends HUP on window close; there's no detached service.
        prior = {sig: signal.signal(sig, server.handle_exit) for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
        try:
            server.run(sockets=[listener])
        finally:
            for sig, handler in prior.items():
                signal.signal(sig, handler)
        return 0 if server.started else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-browser", action="store_true", help="仅打印网址，不打开浏览器")
    parser.add_argument("--port", type=int, help="指定本机端口；0 表示分配空闲端口")
    args = parser.parse_args()
    if args.port is not None and not 0 <= args.port <= 65535:
        parser.error("端口必须是 0 到 65535 之间的整数")
    return run_site(args.port, not args.no_browser)


if __name__ == "__main__":
    raise SystemExit(main())
