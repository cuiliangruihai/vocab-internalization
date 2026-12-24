"""One local-learning runtime per active learner. No globally switched DB paths.

Existing background parsers, SQLite connections, media files and module constants
all see the same private directory for the entire lifetime of their worker.
Workers listen on private Unix sockets, never on the network.
"""
from __future__ import annotations

import asyncio
import os
import re
import sys
import tempfile
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

import httpx

CODE = Path(__file__).resolve().parents[1]
_WORD_LIST_ENV_KEYS = frozenset((
    'CET_WORD_LIST_PATH',
    'CET4_WORD_LIST_PATH',
    'CET6_WORD_LIST_PATH',
    'KAOYAN_WORD_LIST_PATH',
    'IELTS_WORD_LIST_PATH',
))


@dataclass
class Worker:
    process: asyncio.subprocess.Process
    client: httpx.AsyncClient
    socket: Path
    users: int = 0
    last_used: float = 0.0

    async def close(self):
        await self.client.aclose()
        if self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), 8)
            except asyncio.TimeoutError:
                self.process.kill()
                await self.process.wait()
        self.socket.unlink(missing_ok=True)


class Workspaces:
    def __init__(
        self,
        root: Path,
        max_active: int = 6,
        *,
        python_executable: str | None = None,
        word_list_env: dict[str, str] | None = None,
    ):
        self.root = root.resolve() / 'learners'
        self.max_active = max_active
        self.python_executable = python_executable or sys.executable
        self.word_list_env = {
            k: str(v) for k, v in (word_list_env or {}).items() if k in _WORD_LIST_ENV_KEYS
        }
        self.lock = asyncio.Lock()
        self.workers: dict[str, Worker] = {}

    async def __aenter__(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Darwin has very short sockaddr_un paths. Use a private 0700 directory.
        self.sockets = tempfile.TemporaryDirectory(prefix='vocab-w-', dir='/tmp')
        return self

    async def __aexit__(self, *_):
        await asyncio.gather(*(w.close() for w in self.workers.values()))
        self.workers.clear()
        self.sockets.cleanup()

    async def _start(self, key: str) -> Worker:
        profile = self.root / key
        profile.mkdir(mode=0o700, exist_ok=True)
        if (profile / '.data-replacement.json').exists():
            from desktop.data import recover_pending
            recover_pending(profile)
        data = profile / 'work'
        data.mkdir(mode=0o700, exist_ok=True)
        socket = Path(self.sockets.name) / (key + '.sock')
        # Do not inherit host keys, sync credentials, desktop profile, HOME or
        # shell-specific external tools. All process-local caches belong here.
        env = {k: os.environ[k] for k in ('PATH', 'LANG', 'LC_ALL', 'SSL_CERT_FILE') if k in os.environ}
        env.update(HOME=str(profile), PYTHONPATH=str(CODE), PYTHONNOUSERSITE='1',
                   PYTHONDONTWRITEBYTECODE='1', VOCAB_RESOURCE_DIR=str(CODE),
                   VOCAB_HOSTED_WORKER='1', VOCAB_DATA_DIR=str(data), VOCAB_ENV_PATH=str(profile / 'preferences.env'),
                   OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1', **self.word_list_env)
        process = await asyncio.create_subprocess_exec(
            self.python_executable, '-m', 'uvicorn', 'api.main:app', '--uds', str(socket),
            '--no-access-log', '--no-proxy-headers', '--log-level', 'warning',
            env=env, cwd=profile, stdin=asyncio.subprocess.DEVNULL,  # inherits the gateway’s 0077 umask
        )
        client = httpx.AsyncClient(transport=httpx.AsyncHTTPTransport(uds=str(socket)),
                                   base_url='http://workspace', timeout=httpx.Timeout(120, connect=5),
                                   trust_env=False)
        worker = Worker(process, client, socket)
        try:
            deadline = time.monotonic() + 100
            while time.monotonic() < deadline:
                if process.returncode is not None:
                    raise RuntimeError('学习空间启动失败')
                if socket.exists():
                    try:
                        health = await client.get('/api/health', timeout=2)
                        if health.is_success and health.json().get('ok'):
                            return worker
                    except httpx.TransportError:
                        pass
                await asyncio.sleep(0.05)
            raise RuntimeError('学习空间启动超时')
        except BaseException:
            await worker.close()
            raise

    @asynccontextmanager
    async def use(self, learner_id: str):
        if not re.fullmatch(r'[a-f0-9]{32}', learner_id):
            raise ValueError('invalid learner identity')
        async with self.lock:
            worker = self.workers.get(learner_id)
            if worker and worker.process.returncode is not None:
                self.workers.pop(learner_id)
                await worker.close()
                worker = None
            if worker is None:
                if len(self.workers) >= self.max_active:
                    idle = [k for k, w in self.workers.items() if not w.users]
                    if not idle:
                        raise RuntimeError('学习站正在处理其他作答，请稍后重试')
                    oldest = min(idle, key=lambda k: self.workers[k].last_used)
                    await self.workers.pop(oldest).close()
                worker = self.workers[learner_id] = await self._start(learner_id)
            worker.users += 1
        try:
            yield worker.client
        finally:
            worker.users -= 1
            worker.last_used = time.monotonic()
