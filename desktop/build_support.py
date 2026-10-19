from __future__ import annotations

import hashlib
import json
import os
import queue
import secrets
import shutil
import stat
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def file_digest(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def path_signature(path: Path, ancestors: frozenset[Path] = frozenset()) -> object:
    """Fingerprint content, executable permissions, additions and removed files."""
    if not path.exists() and not path.is_symlink():
        return {"missing": True}
    mode = stat.S_IMODE(path.lstat().st_mode)
    if path.is_symlink():
        target = path.resolve()
        return {"link": os.readlink(path), "mode": mode,
                "target": "cycle" if target in ancestors else path_signature(target, ancestors | {target})}
    if path.is_file():
        return {"sha256": file_digest(path), "mode": mode}
    return {"mode": mode, "children": {
        child.name: path_signature(child, ancestors | {path.resolve()})
        for child in sorted(path.iterdir())
    }}


def input_signature(root: Path, paths: list[Path], metadata: object) -> str:
    return digest({"metadata": metadata, "files": {
        str(path.relative_to(root)): path_signature(path) for path in sorted(set(paths))
    }})


class StageCache:
    """A stage is reusable only when both its inputs and every output still match."""

    def __init__(self, directory: Path, *, clean: bool = False):
        self.directory = directory
        self.clean = clean
        directory.mkdir(parents=True, exist_ok=True)

    def run(self, name: str, inputs: Callable[[], str], outputs: list[Path], action: Callable[[], None]) -> bool:
        marker = self.directory / f"{name}.json"
        before = inputs()
        try:
            saved = json.loads(marker.read_text())
        except (OSError, ValueError):
            saved = {}
        if not isinstance(saved, dict):
            saved = {}
        if (not self.clean and saved.get("version") == 1 and saved.get("inputs") == before
                and all(path.exists() for path in outputs)
                and saved.get("outputs") == digest([path_signature(path) for path in outputs])):
            print(f"[desktop-build] {name}: cached", flush=True)
            return False
        marker.unlink(missing_ok=True)
        print(f"[desktop-build] {name}: building", flush=True)
        started = time.monotonic()
        action()
        if inputs() != before:
            raise RuntimeError(f"{name} 构建期间输入发生变化，请保存源码后重新构建")
        if not all(path.exists() for path in outputs):
            raise RuntimeError(f"{name} 构建未生成所需产物")
        saved = {"version": 1, "inputs": before, "outputs": digest([path_signature(path) for path in outputs])}
        temporary = marker.with_suffix(".tmp")
        temporary.write_text(json.dumps(saved, sort_keys=True) + "\n")
        temporary.replace(marker)
        print(f"[desktop-build] {name}: ready ({time.monotonic() - started:.1f}s)", flush=True)
        return True


def remove_path(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def check_frozen_backend(executable: Path, resources: Path, *, timeout: float = 90) -> None:
    """Start the frozen executable against a disposable profile and a private port."""
    if not executable.is_file():
        raise RuntimeError(f"找不到冻结后端：{executable}，请先运行 desktop:build:backend")
    if timeout <= 0:
        raise ValueError("健康检查超时必须大于 0")
    executable = executable.resolve()
    resources = resources.resolve()
    with tempfile.TemporaryDirectory(prefix="vocab-frozen-check-") as temporary:
        root = Path(temporary)
        token = secrets.token_hex(32)
        # Use a fresh HOME and no inherited service keys or proxy settings.
        env = {name: os.environ[name] for name in ("PATH", "LANG", "LC_ALL", "SYSTEMROOT") if name in os.environ}
        env.update({"HOME": str(root), "TMPDIR": str(root), "HF_HOME": str(root / "models"),
                    "VOCAB_RESOURCE_DIR": str(resources), "VOCAB_DESKTOP_TOKEN": token,
                    "PYTHONUNBUFFERED": "1"})
        lines: queue.Queue[str] = queue.Queue()
        with (root / "stderr.log").open("w+") as errors:
            process = subprocess.Popen([str(executable), "--root", str(root / "profile"), "serve", "--port", "0"],
                                       cwd=root, env=env, stdout=subprocess.PIPE, stderr=errors, text=True)

            def collect_stdout() -> None:
                if process.stdout is not None:
                    for line in process.stdout:
                        lines.put(line)

            reader = threading.Thread(target=collect_stdout, daemon=True)
            reader.start()
            opener = build_opener(ProxyHandler({}))
            deadline = time.monotonic() + timeout
            port = 0
            try:
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        errors.seek(0)
                        detail = errors.read()[-4000:]
                        raise RuntimeError(f"冻结后端提前退出（{process.returncode}）：\n{detail}")
                    while True:
                        try:
                            message = json.loads(lines.get_nowait())
                        except queue.Empty:
                            break
                        except ValueError:
                            continue
                        candidate = message.get("port") if isinstance(message, dict) else None
                        if type(candidate) is int and 0 < candidate < 65536:
                            port = candidate
                    if port:
                        url = f"http://127.0.0.1:{port}/api/health"
                        try:
                            request = Request(url, headers={"X-Vocab-Desktop-Token": token})
                            with opener.open(request, timeout=min(1, max(0.01, deadline - time.monotonic()))) as response:
                                if response.status == 200 and json.load(response) == {"ok": True}:
                                    try:
                                        opener.open(url, timeout=1).close()
                                    except HTTPError as denied:
                                        if denied.code == 403:
                                            print("[desktop-check] frozen backend: healthy; token required; temporary profile removed", flush=True)
                                            return
                                    raise RuntimeError("冻结后端未拒绝缺少桌面令牌的请求")
                        except (URLError, TimeoutError, json.JSONDecodeError):
                            pass
                    time.sleep(0.1)
                errors.seek(0)
                raise RuntimeError(f"冻结后端未在 {timeout:g} 秒内就绪：\n{errors.read()[-4000:]}")
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)
                reader.join(timeout=1)
                if process.stdout is not None:
                    process.stdout.close()
