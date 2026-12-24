"""Supabase transport configuration, separate from applying learning changes."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Mapping
from urllib.parse import urlsplit

import httpx

from api import config, deps


class SyncCloudError(ValueError):
    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class SyncCloudConfig:
    url: str
    publishable_key: str = field(repr=False)

    @classmethod
    def from_values(cls, values: Mapping[str, str]) -> SyncCloudConfig:
        url = values.get("SUPABASE_URL", "").strip().rstrip("/")
        key = values.get("SUPABASE_PUBLISHABLE_KEY", "").strip()
        if not url or not key:
            raise SyncCloudError("请配置 SUPABASE_URL 和 SUPABASE_PUBLISHABLE_KEY")
        try:
            parsed = urlsplit(url)
            _ = parsed.port
        except ValueError:
            raise SyncCloudError("SUPABASE_URL 格式无效") from None
        local = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
        if (parsed.scheme != "https" and not (local and parsed.scheme == "http")) or (
            not parsed.hostname or parsed.username or parsed.password
            or parsed.path or parsed.query or parsed.fragment
        ):
            raise SyncCloudError("SUPABASE_URL 必须是 HTTPS 项目地址，本机开发可用 HTTP")
        if not re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key):
            raise SyncCloudError("请使用 sb_publishable_ 开头的公开密钥，不使用 secret 或 service_role")
        return cls(url=url, publishable_key=key)


def load_cloud_config() -> SyncCloudConfig:
    return SyncCloudConfig.from_values({
        name: config.setting_value(name, path_provider=deps.env_path)
        for name in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY")
    })


def _response_json(response: httpx.Response, label: str) -> Any:
    if response.status_code >= 300:
        raise SyncCloudError(
            f"Supabase {label} 请求失败，HTTP {response.status_code}",
            status_code=response.status_code,
        )
    if response.status_code == 204:
        return {}
    try:
        return response.json()
    except ValueError:
        raise SyncCloudError("Supabase 返回了无效响应") from None


class SyncCloudClient:
    def __init__(self, settings: SyncCloudConfig, client: httpx.Client):
        self.settings = settings
        self.client = client

    def _rpc(self, name: str, payload: dict[str, Any], access_token: str | None = None) -> Any:
        headers = {"apikey": self.settings.publishable_key}
        if access_token:
            headers["Authorization"] = f"Bearer {access_token}"
        try:
            response = self.client.post(
                f"{self.settings.url}/rest/v1/rpc/{name}", json=payload,
                headers=headers, timeout=15, follow_redirects=False,
            )
        except httpx.HTTPError:
            raise SyncCloudError("无法连接 Supabase，请检查项目状态和网络") from None
        return _response_json(response, name)

    def _auth_request(
        self,
        path: str,
        payload: dict[str, Any] | None = None,
        access_token: str | None = None,
        method: str = "POST",
    ) -> Any:
        headers = {"apikey": self.settings.publishable_key}
        if access_token:
            headers["Authorization"] = f"Bearer {access_token}"
        try:
            response = self.client.request(
                method,
                f"{self.settings.url}/auth/v1/{path}",
                json=payload,
                headers=headers,
                timeout=15,
                follow_redirects=False,
            )
        except httpx.HTTPError:
            raise SyncCloudError("无法连接 Supabase，请检查项目状态和网络") from None
        return _response_json(response, "Auth")

    def sign_up(self, email: str, password: str) -> dict[str, Any]:
        return self._auth_request("signup", {"email": email, "password": password})

    def sign_in(self, email: str, password: str) -> dict[str, Any]:
        return self._auth_request("token?grant_type=password", {"email": email, "password": password})

    def refresh_session(self, refresh_token: str) -> dict[str, Any]:
        return self._auth_request("token?grant_type=refresh_token", {"refresh_token": refresh_token})

    def sign_out(self, access_token: str) -> None:
        self._auth_request("logout", access_token=access_token)

    def current_user(self, access_token: str) -> dict[str, Any]:
        result = self._auth_request("user", access_token=access_token, method="GET")
        if not isinstance(result, dict) or not result.get("id"):
            raise SyncCloudError("Supabase 登录状态无效", status_code=401)
        return result

    def protocol(self) -> dict[str, Any]:
        result = self._rpc("learning_sync_protocol", {})
        if not isinstance(result, dict) or result.get("protocol") != 1:
            raise SyncCloudError("同步数据库版本不匹配，请先执行迁移")
        return result

    def push(self, events: list[dict[str, Any]], access_token: str) -> dict[str, Any]:
        if not access_token.strip():
            raise SyncCloudError("同步前请先登录云端账户")
        return self._rpc("learning_sync_push", {"events": events}, access_token)

    def pull(self, cursor: str, access_token: str, page_size: int = 100) -> dict[str, Any]:
        if not access_token.strip():
            raise SyncCloudError("同步前请先登录云端账户")
        return self._rpc("learning_sync_pull", {
            "after_sequence": cursor, "page_size": page_size,
        }, access_token)


class AsyncSyncCloudClient:
    """The same wire protocol using an awaitable transport in HTTP clients."""

    def __init__(self, settings: SyncCloudConfig, client: httpx.AsyncClient):
        self.settings = settings
        self.client = client

    async def _request(self, path: str, payload=None, access_token=None, method="POST", label="Auth"):
        headers = {"apikey": self.settings.publishable_key}
        if access_token:
            headers["Authorization"] = f"Bearer {access_token}"
        try:
            response = await self.client.request(
                method, f"{self.settings.url}/{path}", json=payload,
                headers=headers, timeout=15, follow_redirects=False,
            )
        except httpx.HTTPError:
            raise SyncCloudError("无法连接 Supabase，请检查项目状态和网络") from None
        return _response_json(response, label)

    async def sign_up(self, email: str, password: str) -> dict[str, Any]:
        return await self._request("auth/v1/signup", {"email": email, "password": password})

    async def sign_in(self, email: str, password: str) -> dict[str, Any]:
        return await self._request("auth/v1/token?grant_type=password", {"email": email, "password": password})

    async def refresh_session(self, refresh_token: str) -> dict[str, Any]:
        return await self._request("auth/v1/token?grant_type=refresh_token", {"refresh_token": refresh_token})

    async def sign_out(self, access_token: str) -> None:
        await self._request("auth/v1/logout", access_token=access_token)

    async def current_user(self, access_token: str) -> dict[str, Any]:
        result = await self._request("auth/v1/user", access_token=access_token, method="GET")
        if not isinstance(result, dict) or not result.get("id"):
            raise SyncCloudError("Supabase 登录状态无效", status_code=401)
        return result

    async def _rpc(self, name: str, payload: dict[str, Any], access_token: str) -> dict[str, Any]:
        if not access_token.strip():
            raise SyncCloudError("同步前请先登录云端账户")
        return await self._request(f"rest/v1/rpc/{name}", payload, access_token, label=name)

    async def push(self, events: list[dict[str, Any]], access_token: str) -> dict[str, Any]:
        return await self._rpc("learning_sync_push", {"events": events}, access_token)

    async def pull(self, cursor: str, access_token: str, page_size: int = 100) -> dict[str, Any]:
        return await self._rpc("learning_sync_pull", {"after_sequence": cursor, "page_size": page_size}, access_token)
