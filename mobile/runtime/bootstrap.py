"""Run the existing learning API in a single local WebAssembly worker."""
from __future__ import annotations

import base64
import json
import os
import sys

os.environ["VOCAB_RESOURCE_DIR"] = "/application"
os.environ["VOCAB_DATA_DIR"] = "/profile"
os.environ["VOCAB_ENV_PATH"] = "/profile/settings.env"
os.environ["VOCAB_MOBILE_RUNTIME"] = "1"
sys.path.insert(0, "/application")

import anyio.to_thread
import httpx


async def _inline(function, *args, **_kwargs):
    # This worker serializes requests. WebAssembly has no Python worker threads.
    return function(*args)


anyio.to_thread.run_sync = _inline

try:
    import mobile_network
    network_request = mobile_network.request
    network_request_async = getattr(mobile_network, "request_async", None)
except ImportError:
    network_request = None  # The Node contract runner has no browser network.
    network_request_async = None


def _network_response(result):
    # Browser transports already decoded transfer/content encodings.
    headers = [
        (name.strip(), value.strip())
        for line in result["headers"].splitlines() if ":" in line
        for name, value in [line.split(":", 1)]
        if name.lower() not in {"content-encoding", "content-length", "transfer-encoding"}
    ]
    return httpx.Response(result["status"], headers=headers, content=base64.b64decode(result["body"]))


class BrowserTransport(httpx.BaseTransport):
    def handle_request(self, request):
        if network_request is None:
            raise httpx.ConnectError("Network unavailable", request=request)
        try:
            result = json.loads(network_request(
                request.method, str(request.url), json.dumps(dict(request.headers)),
                base64.b64encode(request.read()).decode("ascii"),
            ))
        except Exception as error:
            raise httpx.ConnectError("Network unavailable", request=request) from error
        return _network_response(result)


class BrowserAsyncTransport(httpx.AsyncBaseTransport):
    async def handle_async_request(self, request):
        if network_request_async is None:
            return BrowserTransport().handle_request(request)
        try:
            result = json.loads(await network_request_async(
                request.method, str(request.url), json.dumps(dict(request.headers)),
                base64.b64encode(await request.aread()).decode("ascii"),
            ))
        except Exception as error:
            raise httpx.ConnectError("Network unavailable", request=request) from error
        return _network_response(result)


class BrowserClient(httpx.Client):
    def __init__(self, *args, **kwargs):
        kwargs.setdefault("transport", BrowserTransport())
        super().__init__(*args, **kwargs)


class BrowserAsyncClient(httpx.AsyncClient):
    def __init__(self, *args, **kwargs):
        kwargs.setdefault("transport", BrowserAsyncTransport())
        super().__init__(*args, **kwargs)


httpx.Client = BrowserClient
httpx.AsyncClient = BrowserAsyncClient
import httpx._api
httpx._api.Client = BrowserClient

if "mobile_sync_config" in globals():
    cloud = json.loads(mobile_sync_config)
    if cloud.get("url") and cloud.get("key"):
        os.environ["SUPABASE_URL"] = cloud["url"]
        os.environ["SUPABASE_PUBLISHABLE_KEY"] = cloud["key"]

from api.init_db import init_db
from api.main import app

init_db()


async def mobile_request(request_json: str) -> str:
    request = json.loads(request_json)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as client:
        response = await client.request(
            request["method"], request["path"],
            headers=request.get("headers", {}),
            content=base64.b64decode(request.get("body", "")),
        )
    return json.dumps({
        "status": response.status_code,
        "headers": dict(response.headers),
        "body": base64.b64encode(response.content).decode("ascii"),
    })
