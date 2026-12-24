import hashlib
import hmac
import os
import re
import secrets
import sqlite3
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from threading import BoundedSemaphore
from time import time
from uuid import uuid4

SESSION_COOKIE = "vocab_host_session"
SESSION_AGE = 7 * 24 * 60 * 60
INVITE_AGE = 24 * 60 * 60
RATE_WINDOW = 60
PEER_LIMIT = 15
SITE_LIMIT = 120

_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
_EMAIL = re.compile(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z0-9]+(?:-[a-z0-9]+)*")
_HASH_SLOTS = BoundedSemaphore(4)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS learners (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    salt BLOB NOT NULL,
    password_hash BLOB NOT NULL,
    owner INTEGER NOT NULL CHECK (owner IN (0, 1))
);
CREATE UNIQUE INDEX IF NOT EXISTS single_owner ON learners(owner) WHERE owner = 1;
CREATE TABLE IF NOT EXISTS invites (
    digest BLOB PRIMARY KEY,
    owner INTEGER NOT NULL CHECK (owner IN (0, 1)),
    expires INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS single_owner_invite ON invites(owner) WHERE owner = 1;
CREATE INDEX IF NOT EXISTS invite_expiry ON invites(expires);
CREATE TABLE IF NOT EXISTS sessions (
    digest BLOB PRIMARY KEY,
    learner_id TEXT NOT NULL REFERENCES learners(id),
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS rate_limits (
    scope TEXT PRIMARY KEY,
    expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_expiry ON rate_limits(expires);
"""


@dataclass(frozen=True, slots=True)
class Learner:
    id: str
    email: str
    owner: bool


class AccountError(Exception):
    pass


class HashBusy(Exception):
    pass


def token_digest(value: str | None) -> bytes | None:
    if value is None or not _TOKEN.fullmatch(value):
        return None
    return hashlib.sha256(value.encode("ascii")).digest()


def _email(value: str) -> str | None:
    value = value.strip().lower()
    if len(value) > 254 or not _EMAIL.fullmatch(value):
        return None
    local = value.split("@", 1)[0]
    if len(local) > 64 or local.startswith(".") or local.endswith(".") or ".." in local:
        return None
    return value


def _password_hash(password: str, salt: bytes) -> bytes:
    if not _HASH_SLOTS.acquire(blocking=False):
        raise HashBusy
    try:
        return hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=2**15, r=8, p=3,
            dklen=32, maxmem=64 * 1024 * 1024,
        )
    finally:
        _HASH_SLOTS.release()


class Accounts:
    def __init__(self, root: Path):
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = root / "accounts.sqlite3"
        try:
            descriptor = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            pass
        else:
            os.close(descriptor)
        with self._connect() as db:
            db.executescript(_SCHEMA)

    @contextmanager
    def _connect(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("PRAGMA foreign_keys = ON")
            db.row_factory = sqlite3.Row
            yield db

    def learner(self, session_cookie_value: str | None) -> Learner | None:
        digest = token_digest(session_cookie_value)
        if digest is None:
            return None
        with self._connect() as db:
            row = db.execute(
                """SELECT learners.id, learners.email, learners.owner
                   FROM sessions JOIN learners ON learners.id = sessions.learner_id
                   WHERE sessions.digest = ? AND sessions.expires > ?""",
                (digest, int(time())),
            ).fetchone()
        return Learner(row["id"], row["email"], bool(row["owner"])) if row else None

    def invite(self, *, owner: bool = False) -> str:
        token = secrets.token_urlsafe(32)
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            db.execute("DELETE FROM invites WHERE expires <= ?", (now,))
            if owner:
                if db.execute("SELECT 1 FROM learners WHERE owner = 1").fetchone():
                    raise AccountError("已存在站主账号。")
                if db.execute("SELECT 1 FROM invites WHERE owner = 1").fetchone():
                    raise AccountError("已有有效的站主邀请，请使用原链接或等它过期。")
            db.execute("INSERT INTO invites VALUES (?, ?, ?)", (token_digest(token), owner, now + INVITE_AGE))
        return token

    def register(self, email: str, password: str, invite: str, previous: str | None) -> str:
        email = _email(email)
        if email is None:
            raise AccountError("请输入有效的邮箱地址。")
        if not 12 <= len(password) <= 128:
            raise AccountError("密码需为 12 至 128 个字符。")
        digest = token_digest(invite)
        if digest is None:
            raise AccountError("请打开有效的邀请链接。")
        with self._connect() as db:
            if not db.execute(
                "SELECT 1 FROM invites WHERE digest = ? AND expires > ?", (digest, int(time())),
            ).fetchone():
                raise AccountError("邀请已使用或过期，请联系站主获取新链接。")
        salt = secrets.token_bytes(16)
        password_hash = _password_hash(password, salt)
        learner_id = uuid4().hex
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            row = db.execute(
                "SELECT owner FROM invites WHERE digest = ? AND expires > ?", (digest, now),
            ).fetchone()
            if row is None:
                raise AccountError("邀请已使用或过期，请联系站主获取新链接。")
            if db.execute("SELECT 1 FROM learners WHERE email = ?", (email,)).fetchone():
                raise AccountError("此邮箱已注册，请登录或换一个邮箱。")
            db.execute("INSERT INTO learners VALUES (?, ?, ?, ?, ?)", (learner_id, email, salt, password_hash, row["owner"]))
            db.execute("DELETE FROM invites WHERE digest = ?", (digest,))
            return self._new_session(db, learner_id, previous, now)

    def login(self, email: str, password: str, previous: str | None) -> str:
        normalized = _email(email)
        if normalized is None or not 12 <= len(password) <= 128:
            raise AccountError("邮箱或密码不正确。")
        with self._connect() as db:
            row = db.execute("SELECT * FROM learners WHERE email = ?", (normalized,)).fetchone()
        computed = _password_hash(password, row["salt"] if row else secrets.token_bytes(16))
        if row is None or not hmac.compare_digest(computed, row["password_hash"]):
            raise AccountError("邮箱或密码不正确。")
        with self._connect() as db:
            return self._new_session(db, row["id"], previous, int(time()))

    def logout(self, value: str | None) -> None:
        digest = token_digest(value)
        if digest is not None:
            with self._connect() as db:
                db.execute("DELETE FROM sessions WHERE digest = ?", (digest,))

    @staticmethod
    def _new_session(db: sqlite3.Connection, learner_id: str, previous: str | None, now: int) -> str:
        token = secrets.token_urlsafe(32)
        db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
        digest = token_digest(previous)
        if digest is not None:
            db.execute("DELETE FROM sessions WHERE digest = ?", (digest,))
        db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (token_digest(token), learner_id, now + SESSION_AGE))
        return token

    def retry_after(self, peer: str) -> int | None:
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            db.execute("DELETE FROM rate_limits WHERE expires <= ?", (now,))
            scopes = ((f"peer:{peer}", PEER_LIMIT), ("site", SITE_LIMIT))
            waits = []
            for scope, limit in scopes:
                row = db.execute("SELECT expires, attempts FROM rate_limits WHERE scope = ?", (scope,)).fetchone()
                if row and row["attempts"] >= limit:
                    waits.append(row["expires"] - now)
            if waits:
                return max(waits)
            for scope, _ in scopes:
                db.execute(
                    """INSERT INTO rate_limits VALUES (?, ?, 1)
                       ON CONFLICT(scope) DO UPDATE SET attempts = attempts + 1""",
                    (scope, now + RATE_WINDOW),
                )
        return None
