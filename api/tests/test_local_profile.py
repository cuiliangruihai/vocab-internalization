from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

import pytest

from api.local_profile import exclusive_profile
from scripts.local_web import configure_profile

PROJECT = Path(__file__).resolve().parents[2]


def test_web_profile_is_opt_in_and_explicit_test_data_stays_isolated(tmp_path):
    project = tmp_path / "project"
    (project / "work").mkdir(parents=True)
    profile = tmp_path / "profile"
    (profile / "work").mkdir(parents=True)
    (profile / "work/vocab_mvp.sqlite").touch()
    assert configure_profile(project, {}) == {}
    marker = project / "work/local-profile.json"
    marker.write_text(json.dumps({"version": 1, "profile": str(profile)}))
    configured = configure_profile(project, {})
    assert configured["VOCAB_DATA_DIR"] == str(profile / "work")
    assert configured["VOCAB_ENV_PATH"] == str(profile / ".env")
    assert configured["VOCAB_LOCAL_PROFILE"] == str(profile)
    isolated = {"VOCAB_DATA_DIR": str(tmp_path / "test-data")}
    assert configure_profile(project, isolated) == isolated
    marker.write_text('{"version":1,"profile":"relative"}')
    with pytest.raises(ValueError, match="绝对路径"):
        configure_profile(project, {})
    marker.write_text('{"version":2,"profile":"invalid"}')
    with pytest.raises(ValueError, match="配置无效"):
        configure_profile(project, {})


def _request(port, path, *, token=None, method="GET", body=None, raw=False, authorization=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["X-Vocab-Desktop-Token"] = token
    if authorization:
        headers["Authorization"] = authorization
    request = Request(f"http://127.0.0.1:{port}/api{path}", method=method, headers=headers,
                      data=json.dumps(body).encode() if body is not None else None)
    with build_opener(ProxyHandler({})).open(request, timeout=5) as response:
        if raw:
            return response.read()
        return json.load(response) if response.status != 204 else None


@contextmanager
def _server(tmp_path, profile, *, desktop):
    empty = tmp_path / "empty.txt"
    empty.write_text("")
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("VOCAB_", "SENSENOVA_", "MIMO_"))}
    env.update({"VOCAB_LOCAL_PROFILE": str(profile), "VOCAB_DATA_DIR": str(profile / "work"),
                "VOCAB_ENV_PATH": str(profile / ".env"), "SENSENOVA_AGENT_ENABLED": "false"})
    for key in ("CET_WORD_LIST_PATH", "CET4_WORD_LIST_PATH", "CET6_WORD_LIST_PATH", "KAOYAN_WORD_LIST_PATH", "IELTS_WORD_LIST_PATH"):
        env[key] = str(empty)
    token = "shared-profile-test-capability" if desktop else None
    if token:
        env["VOCAB_DESKTOP_TOKEN"] = token
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        if desktop:
            command = [sys.executable, "-m", "desktop.backend", "--root", str(profile), "serve", "--port", str(port)]
            listener.close()
            passed = ()
        else:
            command = [sys.executable, "-m", "scripts.local_web", "--fd", str(listener.fileno())]
            passed = (listener.fileno(),)
        with (tmp_path / f"{'desktop' if desktop else 'web'}.log").open("w+") as log:
            process = subprocess.Popen(command, cwd=PROJECT, env=env, stdout=log, stderr=log, pass_fds=passed)
            try:
                deadline = time.monotonic() + 30
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        log.seek(0)
                        pytest.fail(log.read())
                    try:
                        if _request(port, "/health", token=token) == {"ok": True}:
                            break
                    except (URLError, TimeoutError):
                        time.sleep(0.1)
                else:
                    pytest.fail("local learning service did not become ready")
                yield port, token
            finally:
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


def test_desktop_and_web_share_writes_progress_materials_and_run_independently(tmp_path):
    profile = tmp_path / "profile"
    with _server(tmp_path, profile, desktop=True) as (desktop, token):
        item = _request(desktop, "/items", token=token, method="POST",
                        body={"text": "canvas", "item_type": "word", "meaning_zh": "画布"})
        with _server(tmp_path, profile, desktop=False) as (web, _):
            assert _request(web, f"/items/{item['id']}", authorization="Bearer stale-local-token")["meaning_zh"] == "画布"
            _request(web, f"/items/{item['id']}", method="PUT", body={"meaning_zh": "帆布"})
            assert _request(desktop, f"/items/{item['id']}", token=token)["meaning_zh"] == "帆布"
            boosted = _request(web, f"/items/{item['id']}/skills/reading/boost", method="POST")
            assert boosted["skill_states"] == _request(desktop, f"/items/{item['id']}", token=token)["skill_states"]
            assert next(state for state in boosted["skill_states"] if state["skill"] == "reading")["score"] > 0
            audio = profile / "work/pronunciation-audio/1234567890abcdef.wav"
            audio.parent.mkdir(exist_ok=True)
            audio.write_bytes(b"synthetic-shared-audio")
            for port, capability in ((web, None), (desktop, token)):
                assert _request(port, "/pronunciation-audio/1234567890abcdef.wav", token=capability, raw=True) == audio.read_bytes()
            # Local shared mode always uses the same identity, including stale browser headers.
            with pytest.raises(HTTPError) as denied:
                _request(web, "/auth/me")
            assert denied.value.code == 404
            with pytest.raises(ValueError, match="另一端"):
                with exclusive_profile(profile):
                    pytest.fail("a live shared profile must not be replaced")
            denied_backup = subprocess.run([sys.executable, "-m", "desktop.backend", "--root", str(profile), "backup", str(tmp_path / "blocked.vocab-backup")], cwd=PROJECT, capture_output=True, text=True)
            assert denied_backup.returncode != 0
            assert "另一端" in denied_backup.stderr
            assert not (tmp_path / "blocked.vocab-backup").exists()
        assert _request(desktop, f"/items/{item['id']}", token=token)["text"] == "canvas"
    # Web can start and write with the desktop process completely stopped.
    with _server(tmp_path, profile, desktop=False) as (web, _):
        assert _request(web, f"/items/{item['id']}")["meaning_zh"] == "帆布"
        _request(web, "/items", method="POST", body={"text": "project", "item_type": "word", "meaning_zh": "项目"})
    # OS process exit releases the lease, permitting backup and restore again.
    with exclusive_profile(profile):
        assert (profile / "work/vocab_mvp.sqlite").is_file()
    completed_backup = subprocess.run([sys.executable, "-m", "desktop.backend", "--root", str(profile), "backup", str(tmp_path / "shared.vocab-backup")], cwd=PROJECT, capture_output=True, text=True)
    assert completed_backup.returncode == 0, completed_backup.stderr
    assert (tmp_path / "shared.vocab-backup").is_file()
