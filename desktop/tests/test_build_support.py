from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

import pytest

from desktop.build_support import StageCache, check_frozen_backend, input_signature, path_signature


def test_cache_requires_matching_source_content_and_outputs(tmp_path):
    source = tmp_path / "module.py"
    source.write_text("old")
    output = tmp_path / "bundle"
    output.mkdir()
    executable = output / "backend"
    cache = StageCache(tmp_path / "stages")
    inputs = lambda: input_signature(tmp_path, [source], {"python": "test"})
    builds = []

    def action():
        builds.append(1)
        executable.write_text(source.read_text())

    assert cache.run("backend", inputs, [output], action)
    assert not cache.run("backend", inputs, [output], action)
    saved_stat = source.stat()
    source.write_text("new")
    os.utime(source, ns=(saved_stat.st_atime_ns, saved_stat.st_mtime_ns))
    assert cache.run("backend", inputs, [output], action)
    executable.write_text("modified output")
    assert cache.run("backend", inputs, [output], action)
    executable.unlink()
    assert cache.run("backend", inputs, [output], action)
    assert len(builds) == 4


def test_cache_invalidates_added_removed_modules_and_toolchain(tmp_path):
    source = tmp_path / "api"
    source.mkdir()
    (source / "one.py").write_text("one")
    output = tmp_path / "binary"
    metadata = {"compiler": "version 1", "architecture": "arm64"}
    inputs = lambda: input_signature(tmp_path, list(source.rglob("*.py")), metadata)
    cache = StageCache(tmp_path / "stages")
    action = lambda: output.write_text("binary")
    assert cache.run("backend", inputs, [output], action)
    assert not cache.run("backend", inputs, [output], action)
    (source / "two.py").write_text("two")
    assert cache.run("backend", inputs, [output], action)
    (source / "one.py").unlink()
    assert cache.run("backend", inputs, [output], action)
    metadata["compiler"] = "version 2"
    assert cache.run("backend", inputs, [output], action)
    metadata["architecture"] = "other"
    assert cache.run("backend", inputs, [output], action)


def test_cache_clean_and_corrupt_marker_force_rebuild(tmp_path):
    output = tmp_path / "binary"
    action = lambda: output.write_text("binary")
    cache = StageCache(tmp_path / "stages")
    assert cache.run("backend", lambda: "same", [output], action)
    assert StageCache(tmp_path / "stages", clean=True).run("backend", lambda: "same", [output], action)
    (tmp_path / "stages/backend.json").write_text("invalid")
    assert cache.run("backend", lambda: "same", [output], action)


def test_cache_never_saves_failed_or_mixed_source_builds(tmp_path):
    output = tmp_path / "binary"
    cache = StageCache(tmp_path / "stages")
    inputs = ["before"]

    def action():
        output.write_text("binary")
        inputs[0] = "after"

    with pytest.raises(RuntimeError, match="输入发生变化"):
        cache.run("backend", lambda: inputs[0], [output], action)
    assert not (tmp_path / "stages/backend.json").exists()
    with pytest.raises(RuntimeError, match="未生成"):
        cache.run("missing", lambda: "input", [tmp_path / "missing"], lambda: None)
    cache.run("backend", lambda: "valid", [output], lambda: output.write_text("valid"))

    def fail():
        raise RuntimeError("build failed")

    with pytest.raises(RuntimeError, match="build failed"):
        cache.run("backend", lambda: "changed", [output], fail)
    assert not (tmp_path / "stages/backend.json").exists()


def test_cache_fingerprints_executable_modes_and_symlink_targets(tmp_path):
    source = tmp_path / "source"
    source.write_text("before")
    link = tmp_path / "link"
    link.symlink_to(source)
    before = path_signature(link)
    source.write_text("after")
    assert path_signature(link) != before
    before = path_signature(source)
    source.chmod(0o700)
    assert path_signature(source) != before


def make_backend(tmp_path: Path, *, check_token: bool = True) -> Path:
    executable = tmp_path / "backend"
    executable.write_text(f"""#!{sys.executable}
import json, os, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
assert 'SENSENOVA_API_KEY' not in os.environ
assert 'HTTP_PROXY' not in os.environ
assert os.path.dirname(sys.argv[sys.argv.index('--root') + 1]) == os.environ['HOME']
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        denied = {check_token!r} and self.headers.get('X-Vocab-Desktop-Token') != os.environ['VOCAB_DESKTOP_TOKEN']
        self.send_response(403 if denied else 200)
        self.end_headers()
        self.wfile.write(json.dumps({{'ok': True}}).encode())
    def log_message(self, *args):
        pass
server = HTTPServer(('127.0.0.1', 0), Handler)
print(json.dumps({{'port': server.server_port}}), flush=True)
server.serve_forever()
""")
    executable.chmod(0o700)
    return executable


def test_frozen_check_uses_and_removes_temporary_profile(tmp_path, monkeypatch):
    executable = make_backend(tmp_path)
    monkeypatch.setenv("SENSENOVA_API_KEY", "test-only-key")
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
    created = []
    original = tempfile.TemporaryDirectory

    def temporary(**kwargs):
        directory = original(dir=tmp_path, **kwargs)
        created.append(Path(directory.name))
        return directory

    with patch("desktop.build_support.tempfile.TemporaryDirectory", side_effect=temporary):
        check_frozen_backend(executable, tmp_path, timeout=3)
    assert created and all(not path.exists() for path in created)


def test_frozen_check_rejects_missing_capability_guard(tmp_path):
    with pytest.raises(RuntimeError, match="未拒绝"):
        check_frozen_backend(make_backend(tmp_path, check_token=False), tmp_path, timeout=3)


def test_frozen_check_reports_missing_binary_and_startup_failure(tmp_path):
    with pytest.raises(RuntimeError, match="找不到冻结后端"):
        check_frozen_backend(tmp_path / "missing", tmp_path)
    broken = tmp_path / "broken"
    broken.write_text(f"#!{sys.executable}\nimport sys\nprint('entry missing', file=sys.stderr)\nsys.exit(17)\n")
    broken.chmod(0o700)
    with pytest.raises(RuntimeError, match="entry missing"):
        check_frozen_backend(broken, tmp_path, timeout=3)


def test_frozen_check_times_out_and_removes_profile(tmp_path):
    stalled = tmp_path / "stalled"
    stalled.write_text(f"#!{sys.executable}\nimport time\nprint('not-json', flush=True)\ntime.sleep(30)\n")
    stalled.chmod(0o700)
    with pytest.raises(RuntimeError, match="未在 0.2 秒内就绪"):
        check_frozen_backend(stalled, tmp_path, timeout=0.2)
