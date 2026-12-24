"""Public, invite-only entry point; the original local server is never published."""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from hosted.workers import CODE, Workspaces

READ = {'GET', 'HEAD'}
# No generic passthrough to the local server, sync, auth, dev diagnostics, or
# unrestricted URL fetch / paid service endpoints. Only reviewed learning groups.
FAMILIES = frozenset('audio phonetic-audio phonics-audio pronunciation-audio pronunciation settings items lookup practice stats decks wordbook wordbooks learning courses morphology reading exams exam-attempts'.split())
MAX_UPLOAD = 128 * 1024 * 1024
COOKIE = 'vocab_host_session'


def problem(message: str, code: int):
    return JSONResponse({'detail': message}, status_code=code)


class SitePolicy:
    def __init__(self, app, origin):
        self.app = app
        self.origin = origin

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        request = Request(scope)
        path = scope['path']
        async def protected_send(event):
            if event['type'] == 'http.response.start':
                raw = [(k, v) for k, v in event['headers'] if k.lower() not in
                       {b'cache-control', b'access-control-allow-origin', b'referrer-policy', b'x-content-type-options', b'x-frame-options'}]
                raw += [(b'cache-control', b'private, no-store'), (b'vary', b'Cookie'),
                        (b'referrer-policy', b'same-origin'), (b'x-content-type-options', b'nosniff'),
                        (b'x-frame-options', b'SAMEORIGIN')]
                if not any(k.lower() == b'content-security-policy' for k, _ in raw):
                    raw.append((b'content-security-policy', b"base-uri 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'self'"))
                event = {**event, 'headers': raw}
            await send(event)
        if request.method not in READ:
            if request.headers.get('origin') != self.origin:
                return await problem('只允许从本站提交', 403)(scope, receive, protected_send)
            cap = 16384 if path.startswith('/account') else MAX_UPLOAD
            length = request.headers.get('content-length', '')
            if length and (not length.isdecimal() or len(length) > 12 or int(length) > cap):
                return await problem('提交的内容过大', 413)(scope, receive, protected_send)
            if path.startswith('/account'):
                # Form fields are small. Bound even chunked forms before parsing.
                body = bytearray()
                while True:
                    packet = await receive()
                    if packet['type'] != 'http.request':
                        return
                    body.extend(packet.get('body', b''))
                    if len(body) > cap:
                        return await problem('表单过大', 413)(scope, receive, protected_send)
                    if not packet.get('more_body'): break
                original = receive
                delivered = False
                async def replay():
                    nonlocal delivered
                    if delivered: return await original()
                    delivered = True
                    return {'type':'http.request','body':bytes(body),'more_body':False}
                receive = replay
        return await self.app(scope, receive, protected_send)


def permitted(method, path):
    parts = path.split('/')
    if (not parts or parts[0] not in FAMILIES or
            any(not re.fullmatch(r'[A-Za-z0-9_:-]+(?:[.][A-Za-z0-9_:-]+)*', p) for p in parts)):
        return False
    if parts[0] == 'settings':
        return path == 'settings' and method in {'GET', 'PUT'}
    return path != 'reading/import-url'


def create_site(root: Path, origin: str, dist: Path):
    from hosted.accounts import Accounts
    from hosted.portal import router_for
    origin = origin.rstrip('/')
    url = urlsplit(origin)
    if (not url.hostname or url.username or url.password or url.query or url.fragment or url.path or
            not (url.scheme == 'https' or url.scheme == 'http' and url.hostname in {'localhost', '127.0.0.1', '::1'})):
        raise ValueError('VOCAB_PUBLIC_ORIGIN 必须是独立的 HTTPS 来源（开发时可以用本机 HTTP）')
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    accounts = Accounts(root)
    spaces = Workspaces(root)
    @asynccontextmanager
    async def lifespan(_):
        import fcntl
        with (root / 'site.lock').open('a+b') as lease:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
            async with spaces:
                yield
    site = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    site.add_middleware(SitePolicy, origin=origin)
    if os.environ.get('VOCAB_BIND_ORIGIN') == '1':
        from hosted.origin_guard import OriginSessions
        site.add_middleware(OriginSessions)

    def identity(request):
        return accounts.learner(request.cookies.get(COOKIE))

    @site.get('/healthz')
    def health():
        return {'ok': (dist / 'index.html').is_file()}

    @site.get('/account/identity')
    def account_identity(request: Request):
        user = identity(request)
        if not user: return problem('请先登录', 401)
        return {'id': user.id, 'email': user.email, 'owner': bool(user.owner)}

    site.include_router(router_for(accounts, origin))

    @site.get('/')
    @site.get('/index.html')
    def home(request: Request):
        user = identity(request)
        if not user: return RedirectResponse('/account/login', status_code=303)
        index = dist / 'index.html'
        if not index.is_file(): return problem('学习页面尚未构建', 503)
        public = json.dumps({'learnerId':user.id, 'email':user.email, 'owner':bool(user.owner)}, ensure_ascii=True).replace('<', chr(92) + 'u003c')
        return HTMLResponse(index.read_text(encoding='utf8').replace('<head>', '<head><script>window.__VOCAB_HOSTED__='+public+';</script>', 1))

    @site.api_route('/api/{path:path}', methods=['GET','HEAD','POST','PUT','PATCH','DELETE'])
    async def learning(path: str, request: Request):
        user = identity(request)
        if not user: return problem('请先登录', 401)
        method = request.method
        bound = request.headers.get('x-vocab-learner')
        if (bound is not None or method not in READ) and bound != user.id:
            return problem('登录账号已变化，请刷新学习页面', 409)
        if not permitted(method, path): return problem('此功能未在托管学习站开放', 403)
        headers = {h:v for h,v in request.headers.items() if h in {'accept','content-type','content-length','range','if-range'}}
        headers['accept-encoding'] = 'identity'
        async def limited():
            size = 0
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD: raise HTTPException(413, '上传超过限制')
                yield chunk
        if method not in READ and shutil.disk_usage(root).free < 256 * 1024 * 1024:
            return problem('服务器空间不足，暂时无法保存；请联系站主', 507)
        content = None if method in READ else limited()
        if path == 'settings' and method == 'PUT':
            try:
                data = bytearray()
                async for chunk in limited():
                    data.extend(chunk)
                    if len(data) > 32768: return problem('设置内容过大', 413)
                doc = json.loads(data)
                if not isinstance(doc, dict) or set(doc) != {'practice'} or not isinstance(doc['practice'],dict):
                    return problem('只能修改自己的学习偏好', 403)
                content = json.dumps({'practice':doc['practice'], 'agent':{'enabled':False}, 'tts':{'enabled':False,'provider':'gemini'}}).encode()
                headers.update({'content-type':'application/json', 'content-length':str(len(content))})
            except (ValueError, UnicodeError):
                return problem('无效的学习偏好', 422)
        workspace = spaces.use(user.id)
        try:
            client = await workspace.__aenter__()
        except (OSError, RuntimeError):
            return problem('学习空间暂时无法启动，请稍后重试', 503)
        try:
            url = httpx.URL('http://workspace/api/'+path).copy_with(query=request.scope['query_string'])
            upstream = await client.send(client.build_request(method,url,headers=headers,content=content), stream=True)
        except BaseException as exc:
            await workspace.__aexit__(None,None,None)
            if isinstance(exc, httpx.TransportError): return problem('学习服务暂时不可用，请重试', 503)
            raise
        allowed = {'content-type','content-length','content-disposition','content-range','accept-ranges'}
        out = {k:v for k,v in upstream.headers.items() if k in allowed}
        media = out.get('content-type','').split(';')[0].lower()
        if media not in {'application/json','text/plain','application/pdf','application/octet-stream', 'image/png','image/jpeg','image/webp', 'audio/wav','audio/x-wav','audio/mpeg','audio/mp4','audio/webm','audio/ogg','audio/aac','audio/flac','video/mp4','video/quicktime','video/webm'}:
            out['content-type'] = 'application/octet-stream'
            out['content-disposition'] = 'attachment'
        if not media.startswith('application/json'):
            out['content-security-policy'] = "sandbox; default-src 'none'; frame-ancestors 'self'"
        released = False
        async def release():
            nonlocal released
            if not released:
                released = True
                try: await upstream.aclose()
                finally: await workspace.__aexit__(None,None,None)
        async def chunks():
            try:
                async for chunk in upstream.aiter_raw(): yield chunk
            finally: await release()
        return StreamingResponse(chunks(),status_code=upstream.status_code,headers=out,background=BackgroundTask(release))

    # No generic dist mount: never deliver the non-hosted HTML, service worker or offline manifest.
    for folder in ('assets','pwa','licenses','fonts'):
        if (dist / folder).is_dir():
            site.mount('/'+folder, StaticFiles(directory=dist/folder),name=folder)
    return site


# Lazy so importing the factory in tests cannot touch local learning data.
async def app(scope, receive, send):
    global _configured
    if _configured is None:
        _configured = create_site(Path(os.environ['VOCAB_HOST_ROOT']), os.environ['VOCAB_PUBLIC_ORIGIN'], CODE / 'dist')
    await _configured(scope, receive, send)

_configured = None
