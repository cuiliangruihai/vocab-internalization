from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException

from api import deps
from api.local_profile import local_profile_root
from api.schemas import AuthRequest, SyncPush

router = APIRouter(prefix="/api")
TOKEN_SECRET = os.environ.get("APP_TOKEN_SECRET", "development-only-change-me").encode()


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 180_000).hex()
    return f"{salt}${digest}"


def check_password(password: str, encoded: str) -> bool:
    salt, expected = encoded.split("$", 1)
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 180_000).hex()
    return hmac.compare_digest(actual, expected)


def make_token(user_id: str) -> str:
    payload = {"sub": user_id, "exp": int((datetime.now(timezone.utc) + timedelta(days=30)).timestamp())}
    raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")
    signature = hmac.new(TOKEN_SECRET, raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{signature}"


def current_user(authorization: str | None) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="请先登录")
    try:
        raw, signature = authorization[7:].split(".", 1)
        expected = hmac.new(TOKEN_SECRET, raw.encode(), hashlib.sha256).hexdigest()
        payload = json.loads(base64.urlsafe_b64decode(raw + "=="))
        if not hmac.compare_digest(signature, expected) or payload["exp"] < datetime.now(timezone.utc).timestamp():
            raise ValueError
        return payload["sub"]
    except (ValueError, KeyError, json.JSONDecodeError):
        raise HTTPException(status_code=401, detail="登录已过期")


def optional_user(authorization: str | None = Header(default=None)) -> str | None:
    """Return the authenticated tenant while keeping the legacy local web UI usable."""
    if local_profile_root() or authorization is None:
        return None
    return current_user(authorization)


@router.post("/auth/register")
def register(payload: AuthRequest):
    email = payload.email.strip().lower()
    with deps.connect() as conn:
        if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="邮箱已注册")
        user_id = str(uuid4())
        conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)", (user_id, email, hash_password(payload.password)))
    return {"user": {"id": user_id, "email": email}, "access_token": make_token(user_id)}


@router.post("/auth/login")
def login(payload: AuthRequest):
    with deps.connect() as conn:
        user = conn.execute("SELECT id, email, password_hash FROM users WHERE email = ?", (payload.email.strip().lower(),)).fetchone()
    if not user or not check_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="邮箱或密码错误")
    return {"user": {"id": user["id"], "email": user["email"]}, "access_token": make_token(user["id"])}


@router.get("/auth/me")
def me(authorization: str | None = Header(default=None)):
    user_id = current_user(authorization)
    with deps.connect() as conn:
        user = conn.execute("SELECT id, email FROM users WHERE id = ?", (user_id,)).fetchone()
    if not user:
        raise HTTPException(status_code=401, detail="用户不存在")
    return {"user": dict(user)}


@router.post("/sync/push")
def sync_push(payload: SyncPush, authorization: str | None = Header(default=None)):
    user_id = current_user(authorization)
    with deps.connect() as conn:
        for change in payload.changes:
            conn.execute("""INSERT OR IGNORE INTO sync_changes (user_id, entity_type, entity_id, operation, payload, updated_at) VALUES (?, ?, ?, ?, ?, ?)""", (user_id, change.entity_type, change.entity_id, change.operation, json.dumps(change.payload, ensure_ascii=False), change.updated_at))
        rows = conn.execute("SELECT id, entity_type, entity_id, operation, payload, updated_at FROM sync_changes WHERE user_id = ? AND id > ? ORDER BY id LIMIT 500", (user_id, int(payload.cursor or 0))).fetchall()
    return {"changes": [{**dict(row), "payload": json.loads(row["payload"])} for row in rows], "cursor": str(rows[-1]["id"] if rows else int(payload.cursor or 0))}
