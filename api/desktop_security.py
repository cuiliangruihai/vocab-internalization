from __future__ import annotations

import hmac
import os
from urllib.parse import urlsplit

from starlette.responses import JSONResponse


class DesktopAccessMiddleware:
    """Require the main process capability for the private desktop server."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        token = os.environ.get("VOCAB_DESKTOP_TOKEN")
        if token and scope["type"] == "http":
            headers = dict(scope.get("headers", []))
            origin = headers.get(b"origin", b"").decode("latin-1")
            allowed_origin = not origin or origin == "vocab://app" or urlsplit(origin).hostname in {"127.0.0.1", "localhost", "::1"}
            supplied = headers.get(b"x-vocab-desktop-token", b"").decode("latin-1")
            if not allowed_origin or not hmac.compare_digest(supplied, token):
                await JSONResponse({"detail": "桌面本地服务拒绝了此请求"}, status_code=403)(scope, receive, send)
                return
        await self.app(scope, receive, send)
