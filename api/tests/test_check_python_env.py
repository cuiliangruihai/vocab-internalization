from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import subprocess
import sys

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "check-python-env.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("check_python_env_script", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


check_python_env = _load_module()


def test_passes_when_version_and_isolated_imports_succeed(tmp_path: Path):
    def fake_probe(_executable, modules, isolated):
        assert isolated is True
        return list(modules), {}, None

    result = check_python_env.check_python_environment(
        executable=str(tmp_path / ".venv" / "bin" / "python"),
        version_info=(3, 12, 7),
        repo_root=tmp_path,
        probe_runner=fake_probe,
    )

    assert result.ok is True
    assert result.version_ok is True
    assert result.isolated_missing == {}
    assert result.remediation == []
    report = check_python_env.format_report(result)
    assert "meets the minimum version 3.12" in report
    assert "Isolated import check (-s / PYTHONNOUSERSITE=1) passed" in report


def test_fails_when_python_version_is_below_312(tmp_path: Path):
    def fake_probe(_executable, modules, _isolated):
        return list(modules), {}, None

    result = check_python_env.check_python_environment(
        executable="/usr/bin/python3",
        version_info=(3, 11, 9),
        repo_root=tmp_path,
        probe_runner=fake_probe,
    )

    assert result.ok is False
    assert result.version_ok is False
    report = check_python_env.format_report(result)
    assert "Python 3.12+ is required" in report
    assert "3.11.9" in report


def test_detects_user_site_only_dependency_and_points_to_project_venv(tmp_path: Path):
    venv_python = tmp_path / ".venv" / "bin" / "python"
    venv_python.parent.mkdir(parents=True)
    venv_python.write_text("#!/bin/sh\n", encoding="utf-8")

    calls: list[tuple[list[str], bool]] = []

    def fake_probe(_executable, modules, isolated):
        calls.append((list(modules), isolated))
        if isolated:
            return (
                ["pytest", "ruff"],
                {
                    "fastapi": "ModuleNotFoundError: No module named 'annotated_doc'",
                    "annotated_doc": "ModuleNotFoundError: No module named 'annotated_doc'",
                },
                None,
            )
        return ["fastapi", "annotated_doc"], {}, None

    result = check_python_env.check_python_environment(
        executable="/opt/anaconda3/bin/python",
        version_info=(3, 12, 7),
        repo_root=tmp_path,
        probe_runner=fake_probe,
    )

    assert result.ok is False
    assert result.using_project_venv is False
    assert result.venv_python == str(venv_python)
    assert result.user_site_only == ["fastapi", "annotated_doc"]
    assert calls[0][1] is True
    assert calls[1][1] is False

    report = check_python_env.format_report(result)
    assert "[user-site only]" in report
    assert "hosted/workers.py" in report
    assert "source .venv/bin/activate" in report
    assert str(venv_python) in report


def test_guides_pip_install_when_missing_inside_project_venv(tmp_path: Path):
    venv_python = tmp_path / ".venv" / "bin" / "python"
    venv_python.parent.mkdir(parents=True)
    venv_python.write_text("#!/bin/sh\n", encoding="utf-8")

    def fake_probe(_executable, _modules, _isolated):
        return (
            ["fastapi", "pytest", "annotated_doc"],
            {"ruff": "ModuleNotFoundError: No module named 'ruff'"},
            None,
        )

    result = check_python_env.check_python_environment(
        executable=str(venv_python),
        version_info=(3, 12, 7),
        repo_root=tmp_path,
        probe_runner=fake_probe,
    )

    assert result.ok is False
    assert result.using_project_venv is True
    assert result.user_site_only == []
    report = check_python_env.format_report(result)
    assert "Install development dependencies into .venv" in report
    assert "requirements-dev.txt" in report


def test_real_subprocess_probe_enforces_isolated_flag_and_clears_pythonpath(tmp_path: Path):
    fake_pkg = tmp_path / "only_in_pythonpath_pkg.py"
    fake_pkg.write_text("VALUE = 1\n", encoding="utf-8")

    # Even if PYTHONPATH points to tmp_path, the isolated probe must NOT import from it.
    completed = subprocess.run(
        [
            sys.executable,
            str(SCRIPT_PATH),
            "--json",
            "--repo-root",
            str(tmp_path),
            "--require",
            "json",
            "--require",
            "only_in_pythonpath_pkg",
        ],
        env={**{"PATH": "/usr/bin:/bin"}, "PYTHONPATH": str(tmp_path)},
        capture_output=True,
        text=True,
        check=False,
    )

    assert completed.returncode == 1
    payload = json.loads(completed.stdout)
    assert payload["ok"] is False
    assert "json" in payload["isolated_ok"]
    assert "only_in_pythonpath_pkg" in payload["isolated_missing"]


def test_cli_json_pass_for_stdlib_modules(tmp_path: Path):
    completed = subprocess.run(
        [
            sys.executable,
            str(SCRIPT_PATH),
            "--json",
            "--repo-root",
            str(tmp_path),
            "--require",
            "json",
            "--require",
            "pathlib",
        ],
        capture_output=True,
        text=True,
        check=False,
    )

    assert completed.returncode == 0
    payload = json.loads(completed.stdout)
    assert payload["ok"] is True
    assert payload["isolated_ok"] == ["json", "pathlib"]
    assert payload["isolated_missing"] == {}
