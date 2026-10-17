from __future__ import annotations

import os
import plistlib
from types import SimpleNamespace

import pytest

from api.services import apple_translation as apple


@pytest.fixture
def bridge_files(tmp_path, monkeypatch):
    source = tmp_path / "bridge.swift"
    source.write_text("source")
    contents = tmp_path / "Bridge.app/Contents"
    binary = contents / "MacOS/Bridge"
    binary.parent.mkdir(parents=True)
    binary.write_text("compiled")
    info = contents / "Info.plist"
    info.write_bytes(plistlib.dumps({"LSMinimumSystemVersion": "26.0"}))
    os.utime(source, (100, 100))
    os.utime(binary, (200, 200))
    for name, value in {
        "_BRIDGE_SOURCE": source, "_RUNTIME_DIR": tmp_path,
        "_APP_BUNDLE": contents.parent, "_BRIDGE_BINARY": binary,
        "_BRIDGE_INFO": info, "_SOCKET_PATH": tmp_path / "bridge.sock",
        "_BRIDGE_PROCESS": None,
    }.items():
        monkeypatch.setattr(apple, name, value)
    monkeypatch.setattr(apple.platform, "mac_ver", lambda: ("27.0.1", (), ""))
    monkeypatch.setattr(apple.platform, "machine", lambda: "arm64")
    return source, binary, info


def test_running_background_bridge_is_reused_without_launching(bridge_files, monkeypatch):
    monkeypatch.setattr(apple, "_socket_request", lambda *_args, **_kwargs: {
        "ready": True, "bridge_version": 2,
    })
    def unexpected(*_args, **_kwargs):
        pytest.fail("healthy bridge must not be rebuilt or relaunched")
    monkeypatch.setattr(apple.subprocess, "run", unexpected)
    monkeypatch.setattr(apple.subprocess, "Popen", unexpected)
    apple._ensure_bridge_locked()


def test_rebuilding_replaces_running_bridge_and_launches_without_open(bridge_files, monkeypatch):
    source, binary, info = bridge_files
    os.utime(source, (300, 300))
    running = True
    events = []

    def compile_bridge(command, **_kwargs):
        events.append("compile")
        assert command[command.index("-target") + 1] == "arm64-apple-macos26.0"
        return SimpleNamespace(returncode=0)

    def socket_request(payload, **_kwargs):
        nonlocal running
        if not running:
            raise apple.AppleTranslationUnavailable("not running")
        if payload["type"] == "shutdown":
            events.append("shutdown")
            running = False
            return {"stopping": True}
        return {"ready": True, "bridge_version": 2}

    def launch(command, **_kwargs):
        nonlocal running
        events.append("launch")
        assert command == [str(binary), str(apple._SOCKET_PATH)]
        running = True
        return SimpleNamespace(poll=lambda: None)

    monkeypatch.setattr(apple.subprocess, "run", compile_bridge)
    monkeypatch.setattr(apple.subprocess, "Popen", launch)
    monkeypatch.setattr(apple, "_socket_request", socket_request)
    apple._ensure_bridge_locked()
    assert events == ["compile", "shutdown", "launch"]
    metadata = plistlib.loads(info.read_bytes())
    assert metadata["LSUIElement"] is True
    assert metadata["LSMinimumSystemVersion"] == "26.0"


def test_compile_failure_preserves_running_service(bridge_files, monkeypatch):
    source, _binary, _info = bridge_files
    os.utime(source, (300, 300))
    monkeypatch.setattr(apple.subprocess, "run", lambda *_args, **_kwargs: SimpleNamespace(
        returncode=1, stderr="compile failed",
    ))
    def unexpected(*_args, **_kwargs):
        pytest.fail("failed rebuild must not stop the existing service")
    monkeypatch.setattr(apple, "_socket_request", unexpected)
    with pytest.raises(apple.AppleTranslationUnavailable, match="compile failed"):
        apple._ensure_bridge_locked()


def test_unsupported_system_reports_requirement_before_starting(bridge_files, monkeypatch):
    monkeypatch.setattr(apple.platform, "mac_ver", lambda: ("15.7", (), ""))
    with pytest.raises(apple.AppleTranslationUnavailable, match="macOS 26"):
        apple._ensure_bridge_locked()
