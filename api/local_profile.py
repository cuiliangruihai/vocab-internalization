"""Coordinate services and file replacement for one local learning profile."""
from __future__ import annotations

import os
from contextlib import contextmanager
from pathlib import Path

_service_locks: list = []


def local_profile_root() -> Path | None:
    value = os.environ.get("VOCAB_LOCAL_PROFILE")
    return Path(value).expanduser().resolve() if value else None


def _open_lock(root: Path):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(root / ".learning-data.lock", os.O_RDWR | os.O_CREAT, 0o600)
    return os.fdopen(fd, "r+")


class ProfileService:
    def __init__(self, root: Path):
        import fcntl

        self.file = _open_lock(root)
        try:
            fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.first = True
        except BlockingIOError:
            fcntl.flock(self.file, fcntl.LOCK_SH)
            self.first = False

    def ready(self) -> None:
        import fcntl

        fcntl.flock(self.file, fcntl.LOCK_SH)
        # Keep the lease until process exit, including background worker shutdown.
        _service_locks.append(self.file)

    def close(self) -> None:
        self.file.close()


@contextmanager
def exclusive_profile(root: Path):
    import fcntl

    with _open_lock(root) as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("另一端学习服务正在使用这份资料。请先关闭桌面应用并停止本地 Web 服务，再导入、备份或恢复。") from error
        yield
