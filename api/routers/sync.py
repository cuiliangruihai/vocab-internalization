from __future__ import annotations

from typing import Any

import httpx
from fastapi import APIRouter, Header, HTTPException

from api import deps
from api.schemas import AuthRequest, SyncRefreshRequest
from api.services import learning_sync
from api.services.sync_cloud import AsyncSyncCloudClient, SyncCloudConfig, SyncCloudError, load_cloud_config

router = APIRouter(prefix="/api/sync")


def _client() -> tuple[SyncCloudConfig, httpx.AsyncClient]:
    return load_cloud_config(), httpx.AsyncClient()


def _raise_cloud_error(error: SyncCloudError, *, auth_request: bool = False) -> None:
    if auth_request and error.status_code in {400, 401}:
        detail = "邮箱或密码不正确，或邮箱尚未确认"
        status_code = 401
    elif error.status_code in {401, 403}:
        detail, status_code = "同步账户登录已过期，请重新登录", 401
    else:
        detail, status_code = str(error), 502
    raise HTTPException(status_code=status_code, detail=detail) from error


def _safe_session(value: dict[str, Any]) -> dict[str, Any]:
    user = value.get("user")
    return {
        "access_token": value.get("access_token"),
        "refresh_token": value.get("refresh_token"),
        "expires_in": value.get("expires_in"),
        "token_type": value.get("token_type"),
        "user": {"id": user.get("id"), "email": user.get("email")} if isinstance(user, dict) else None,
    }


@router.get("/status")
def sync_status() -> dict[str, Any]:
    try:
        load_cloud_config()
        configured = True
    except SyncCloudError:
        configured = False
    with deps.connect() as conn:
        state = learning_sync.local_state(conn)
        counts = learning_sync.preview(conn)
        return {
            "configured": configured,
            "account_id": state.get("account_id"),
            "bootstrapped": bool(state.get("bootstrapped")),
            "cursor": str(state.get("cursor") or "0"),
            "device_id": state["device_id"],
            "preview": counts,
        }


@router.post("/signup")
async def sync_signup(payload: AuthRequest) -> dict[str, Any]:
    try:
        settings, http = _client()
        async with http:
            result = await AsyncSyncCloudClient(settings, http).sign_up(payload.email.strip().lower(), payload.password)
        return _safe_session(result)
    except SyncCloudError as error:
        _raise_cloud_error(error, auth_request=True)


@router.post("/login")
async def sync_login(payload: AuthRequest) -> dict[str, Any]:
    try:
        settings, http = _client()
        async with http:
            result = await AsyncSyncCloudClient(settings, http).sign_in(payload.email.strip().lower(), payload.password)
        return _safe_session(result)
    except SyncCloudError as error:
        _raise_cloud_error(error, auth_request=True)


@router.post("/refresh")
async def sync_refresh(payload: SyncRefreshRequest) -> dict[str, Any]:
    try:
        settings, http = _client()
        async with http:
            result = await AsyncSyncCloudClient(settings, http).refresh_session(payload.refresh_token)
        return _safe_session(result)
    except SyncCloudError as error:
        _raise_cloud_error(error)


@router.get("/me")
async def sync_me(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    token = _bearer(authorization)
    try:
        settings, http = _client()
        async with http:
            user = await AsyncSyncCloudClient(settings, http).current_user(token)
        return {"id": user["id"], "email": user.get("email")}
    except SyncCloudError as error:
        _raise_cloud_error(error)


@router.post("/logout", status_code=204, response_model=None)
async def sync_logout(authorization: str | None = Header(default=None)) -> None:
    token = _bearer(authorization)
    try:
        settings, http = _client()
        async with http:
            await AsyncSyncCloudClient(settings, http).sign_out(token)
    except SyncCloudError as error:
        if error.status_code not in {401, 403}:
            _raise_cloud_error(error)


@router.get("/preview")
def sync_preview() -> dict[str, int]:
    with deps.connect() as conn:
        return learning_sync.preview(conn)


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="请先登录同步账户")
    token = authorization[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="请先登录同步账户")
    return token


@router.post("/run")
async def run_sync(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    token = _bearer(authorization)
    try:
        settings, http = _client()
        async with http:
            cloud = AsyncSyncCloudClient(settings, http)
            user = await cloud.current_user(token)
            with deps.connect() as conn:
                return await learning_sync.run_sync_async(conn, cloud, token, str(user["id"]))
    except learning_sync.SyncAccountMismatch as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except SyncCloudError as error:
        _raise_cloud_error(error)
    except ValueError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
