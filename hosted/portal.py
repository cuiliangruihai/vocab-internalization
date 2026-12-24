import base64
import hashlib
from html import escape
from urllib.parse import parse_qsl, urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from starlette.concurrency import run_in_threadpool

from hosted.accounts import SESSION_AGE, SESSION_COOKIE, AccountError, Accounts, HashBusy, Learner, token_digest

FORM_LIMIT = 8192
LOGIN = "/account/login"
REGISTER = "/account/register"
CENTER = "/account"

_STYLE = """
:root{color-scheme:light;font:16px/1.55 system-ui,sans-serif;color:#202020;background:#f9f9f9}
*{box-sizing:border-box}body{margin:0;padding:clamp(1rem,7vw,4rem) 1rem}
main{max-width:27rem;margin:auto;background:#fff;border:.5px solid #d9d9d9;border-radius:12px;padding:clamp(1rem,5vw,2rem)}
h1{font-size:1.5rem;margin:0 0 1rem}h2{font-size:1rem;margin:0 0 .75rem}
p,form{margin:0 0 1rem}main>:last-child,form>:last-child{margin-bottom:0}
label{display:block;margin-bottom:.25rem}input,button{font:inherit;border-radius:6px;padding:.55rem .75rem}
input{width:100%;border:.5px solid #bbbbbb;color:inherit;background:#fff;margin-bottom:1rem}
button{cursor:pointer;color:#fff;background:#0d74ce;border:.5px solid #0d74ce}
button.secondary{background:#fff;color:#202020;border-color:#bbbbbb}
a{color:#0d74ce}a:hover{text-decoration-thickness:2px}a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #0d74ce;outline-offset:2px}
section{border-top:.5px solid #d9d9d9;padding-top:1rem;margin-top:1rem}
.error{color:#ce2c31}.muted{color:#646464}.identity{overflow-wrap:anywhere}
"""
_INVITE_SCRIPT = """
const fragment = new URLSearchParams(location.hash.slice(1));
const invite = fragment.get('invite');
if (invite && /^[A-Za-z0-9_-]{43}$/.test(invite)) {
  document.querySelector('input[name="invite"]').value = invite;
}
const field = document.querySelector('input[name="invite"]');
if (!field.value) {
  document.getElementById('invite-hint').hidden = false;
  document.querySelector('button[type="submit"]').disabled = true;
}
"""


def _csp_hash(text: str) -> str:
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode() + "'"


_HEADERS = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": (
        "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; "
        f"style-src {_csp_hash(_STYLE)}; script-src {_csp_hash(_INVITE_SCRIPT)}"
    ),
}


def normalize_origin(public_origin: str) -> str:
    error = "站点地址必须是 HTTPS 源地址；本机开发仅允许 http://127.0.0.1（可带端口）。"
    if any(char.isspace() or ord(char) < 32 or char in "\\%?#" for char in public_origin):
        raise ValueError(error)
    try:
        parsed = urlsplit(public_origin)
        host, port = parsed.hostname, parsed.port
    except ValueError:
        raise ValueError(error) from None
    if (
        not host or parsed.username is not None or parsed.path not in ("", "/")
        or parsed.scheme not in ("http", "https")
        or (parsed.scheme == "http" and host != "127.0.0.1")
        or port == 0
    ):
        raise ValueError(error)
    host = f"[{host}]" if ":" in host else host.encode("idna").decode("ascii")
    default_port = 443 if parsed.scheme == "https" else 80
    authority = f"{host}:{port}" if port is not None and port != default_port else host
    return f"{parsed.scheme}://{authority}"


def invite_url(origin: str, token: str) -> str:
    return f"{origin}{REGISTER}#invite={token}"


def _page(title: str, content: str, *, status: int = 200, script: str = "", headers=None) -> HTMLResponse:
    return HTMLResponse(
        f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        f'<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<title>{title}</title><style>{_STYLE}</style></head>'
        f'<body><main><h1>{title}</h1>{content}</main>{script}</body></html>',
        status_code=status, headers={**_HEADERS, **(headers or {})},
    )


def _auth_page(*, register: bool, error: str = "", invite: str = "", status: int = 200, headers=None):
    action, title = (REGISTER, "注册账号") if register else (LOGIN, "登录")
    message = f'<p class="error" role="alert">{escape(error)}</p>' if error else ""
    extra = (
        f'<input type="hidden" name="invite" value="{escape(invite)}">'
        '<p class="muted" id="invite-hint" hidden>请从站主发给你的邀请链接打开此页。</p>'
        '<noscript><p>请启用 JavaScript，再打开邀请链接。</p></noscript>'
    ) if register else ""
    footer = '<a href="/account/login">已有账号？登录</a>' if register else '<p class="muted">新账号须凭邀请链接注册。</p>'
    password_autocomplete = "new-password" if register else "current-password"
    min_length = ' minlength="12"' if register else ""
    return _page(
        title,
        f'{message}<form action="{action}" method="post">{extra}'
        '<label for="email">邮箱</label><input id="email" name="email" type="email" '
        'autocomplete="username" maxlength="254" required>'
        f'<label for="password">密码</label><input id="password" name="password" type="password" '
        f'autocomplete="{password_autocomplete}" maxlength="128"{min_length} required>'
        f'<button type="submit">{title}</button></form>{footer}',
        status=status, headers=headers, script=f"<script>{_INVITE_SCRIPT}</script>" if register else "",
    )


def _center(learner: Learner, link: str = "") -> HTMLResponse:
    owner_content = ""
    if learner.owner:
        result = (
            f'<label for="invite-link">注册链接（24 小时内可使用一次）</label>'
            f'<input id="invite-link" readonly value="{escape(link)}">'
        ) if link else ""
        owner_content = (
            f'<section><h2>邀请学习者</h2>{result}'
            '<form action="/account/invite" method="post"><button type="submit">创建邀请链接</button></form></section>'
        )
    return _page(
        "账号中心",
        f'<p class="identity">{escape(learner.email)}</p><p><a href="/">返回学习</a></p>'
        '<form action="/account/logout" method="post">'
        f'<button type="submit" class="secondary">退出登录</button></form>{owner_content}',
    )


def _reject(status: int, message: str, *, retry_after: int | None = None):
    headers = dict(_HEADERS)
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
    raise HTTPException(status, message, headers=headers)


async def _read_form(request: Request, *, fields: set[str]) -> dict[str, str]:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > FORM_LIMIT:
            _reject(413, "表单内容过长。")
        body.extend(chunk)
    if not fields and not body:
        return {}
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/x-www-form-urlencoded":
        _reject(415, "不支持此表单格式。")
    try:
        pairs = parse_qsl(body.decode(), keep_blank_values=True, errors="strict", max_num_fields=len(fields))
    except ValueError:
        _reject(400, "表单格式不正确。")
    values = dict(pairs)
    if set(values) != fields or len(pairs) != len(values):
        _reject(400, "表单字段不完整或不正确。")
    return values


def router_for(accounts: Accounts, public_origin: str) -> APIRouter:
    origin = normalize_origin(public_origin)
    cookie_options = {"httponly": True, "samesite": "strict", "secure": origin.startswith("https:"), "path": "/"}
    router = APIRouter(include_in_schema=False)

    def check_origin(request: Request):
        if request.headers.getlist("origin") != [origin]:
            _reject(403, "请从本站提交表单。")

    async def limit(request: Request):
        peer = request.client.host if request.client else "unknown"
        wait = await run_in_threadpool(accounts.retry_after, peer)
        if wait is not None:
            _reject(429, "请求过于频繁，请稍后再试。", retry_after=wait)

    @router.get(LOGIN)
    def login_page():
        return _auth_page(register=False)

    @router.get(REGISTER)
    def register_page():
        return _auth_page(register=True)

    async def authenticate(request: Request, *, register: bool):
        check_origin(request)
        await limit(request)
        fields = {"email", "password", "invite"} if register else {"email", "password"}
        form = await _read_form(request, fields=fields)
        invite = form.get("invite", "")
        previous = request.cookies.get(SESSION_COOKIE)
        try:
            if register:
                token = await run_in_threadpool(accounts.register, form["email"], form["password"], invite, previous)
            else:
                token = await run_in_threadpool(accounts.login, form["email"], form["password"], previous)
        except AccountError as exc:
            return _auth_page(
                register=register, error=str(exc), invite=invite if token_digest(invite) else "",
                status=400 if register else 401,
            )
        except HashBusy:
            return _auth_page(
                register=register, error="请求较多，请稍后再试。", invite=invite if token_digest(invite) else "",
                status=503, headers={"Retry-After": "2"},
            )
        response = RedirectResponse("/", status_code=303, headers=_HEADERS)
        response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_AGE, **cookie_options)
        return response

    @router.post(LOGIN)
    async def login(request: Request):
        return await authenticate(request, register=False)

    @router.post(REGISTER)
    async def register(request: Request):
        return await authenticate(request, register=True)

    @router.get(CENTER)
    def account_page(request: Request):
        learner = accounts.learner(request.cookies.get(SESSION_COOKIE))
        return _center(learner) if learner else RedirectResponse(LOGIN, status_code=303, headers=_HEADERS)

    @router.post("/account/invite")
    async def create_invite(request: Request):
        check_origin(request)
        learner = await run_in_threadpool(accounts.learner, request.cookies.get(SESSION_COOKIE))
        if not learner or not learner.owner:
            _reject(403, "只有站主可以创建邀请。")
        await limit(request)
        await _read_form(request, fields=set())
        token = await run_in_threadpool(accounts.invite)
        return _center(learner, invite_url(origin, token))

    @router.post("/account/logout")
    async def logout(request: Request):
        check_origin(request)
        await _read_form(request, fields=set())
        await run_in_threadpool(accounts.logout, request.cookies.get(SESSION_COOKIE))
        response = RedirectResponse(LOGIN, status_code=303, headers=_HEADERS)
        response.delete_cookie(SESSION_COOKIE, **cookie_options)
        return response

    return router
