"""An HTTP cookie alone cannot identify an origin: cookies ignore TCP ports.
Bind the random session cookie to a non-exported-by-HTTP browser device key.
The account service never sends its underlying session token over the wire.
"""
import base64
import re
from http.cookies import SimpleCookie
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response
from hosted.accounts import SESSION_COOKIE

WORKER = '/hosted-session-worker.js'
BOOT = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>词汇内化</title><main style="font:18px system-ui;max-width:32rem;margin:12vh auto;padding:1rem"><h1>词汇内化</h1><p id="status" role="status">正在打开你的安全学习空间…</p><noscript>请启用 JavaScript 后重新载入。</noscript></main><script>
(async()=>{try{if(!navigator.serviceWorker)throw Error();await navigator.serviceWorker.register('/hosted-session-worker.js',{scope:'/',updateViaCache:'none'});await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise((r,j)=>{const t=setTimeout(j,12000);navigator.serviceWorker.addEventListener('controllerchange',()=>{clearTimeout(t);r()},{once:true})});location.reload()}catch{document.getElementById('status').textContent='请用支持安全存储的浏览器打开，或开启本站存储权限后重新载入。'}})();
</script></html>'''


class OriginSessions:
    def __init__(self, app):
        self.app = app
        self.script = Path(__file__).with_name('origin_session.js').read_bytes()

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http': return await self.app(scope, receive, send)
        request = Request(scope)
        path = scope['path']
        if path == WORKER and request.method == 'GET':
            return await Response(self.script, media_type='text/javascript', headers={'Service-Worker-Allowed':'/', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'})(scope,receive,send)
        if path == '/healthz' or path.startswith(('/assets/', '/pwa/', '/licenses/', '/fonts/')):
            return await self.app(scope,receive,send)
        key = request.headers.get('x-vocab-browser-key', '')
        if not re.fullmatch('[a-f0-9]{64}', key):
            if request.method == 'GET' and (path in ('/','/index.html','/account') or path.startswith('/account/')):
                response = HTMLResponse(BOOT, headers={'cache-control':'no-store','x-frame-options':'DENY','referrer-policy':'no-referrer'})
            else: response = JSONResponse({'detail':'请在本站重新登录'},401,headers={'cache-control':'no-store'})
            return await response(scope,receive,send)
        cipher = Fernet(base64.urlsafe_b64encode(bytes.fromhex(key)))
        hdrs = [(k,v) for k,v in scope['headers'] if k.lower() not in {b'cookie', b'x-vocab-browser-key'}]
        wrapped = request.cookies.get(SESSION_COOKIE,'')
        if wrapped and len(wrapped) < 512:
            try:
                token = cipher.decrypt(wrapped.encode('ascii')).decode('ascii')
                if re.fullmatch('[A-Za-z0-9_-]{43}',token):
                    hdrs.append((b'cookie',(SESSION_COOKIE+'='+token).encode('ascii')))
            except (InvalidToken, ValueError, UnicodeError): pass
        async def reply(event):
            if event['type'] == 'http.response.start':
                headers=[]
                for name,value in event['headers']:
                    if name.lower()==b'set-cookie':
                        cookie=SimpleCookie(); cookie.load(value.decode('latin1'))
                        if SESSION_COOKIE in cookie and cookie[SESSION_COOKIE].value:
                            cookie[SESSION_COOKIE]=cipher.encrypt(cookie[SESSION_COOKIE].value.encode('ascii')).decode('ascii')
                            value=cookie[SESSION_COOKIE].OutputString().encode('latin1')
                    headers.append((name,value))
                event={**event,'headers':headers}
            await send(event)
        await self.app({**scope,'headers':hdrs},receive,reply)
