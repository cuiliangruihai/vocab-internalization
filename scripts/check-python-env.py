"""Preflight check for the repository Python test and lint environment.

Mirrors scripts/check-node-version.mjs for Python: verifies Python >= 3.12 and
confirms required packages import cleanly under isolated mode (-s and
PYTHONNOUSERSITE=1), catching the exact user-site failure mode hit by
hosted/workers.py when running outside the project virtual environment.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import subprocess
import sys
from typing import Any, Callable, Sequence

MINIMUM_PYTHON = (3, 12)
REQUIRED_MODULES = ("fastapi", "pytest", "ruff", "annotated_doc")

_PROBE_CODE = (
    "import importlib, json, sys\n"
    "modules = sys.argv[1:]\n"
    "ok, missing = [], {}\n"
    "for name in modules:\n"
    "    try:\n"
    "        importlib.import_module(name)\n"
    "        ok.append(name)\n"
    "    except Exception as exc:\n"
    "        missing[name] = f'{type(exc).__name__}: {exc}'\n"
    "print(json.dumps({'ok': ok, 'missing': missing}))\n"
)

ProbeRunner = Callable[[str, Sequence[str], bool], tuple[list[str], dict[str, str], str | None]]


@dataclass
class PythonEnvCheckResult:
    ok: bool
    executable: str
    version: str
    version_ok: bool
    minimum_version: str
    required_modules: list[str]
    isolated_ok: list[str] = field(default_factory=list)
    isolated_missing: dict[str, str] = field(default_factory=dict)
    user_site_only: list[str] = field(default_factory=list)
    probe_error: str | None = None
    venv_python: str | None = None
    using_project_venv: bool = False
    remediation: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "executable": self.executable,
            "version": self.version,
            "version_ok": self.version_ok,
            "minimum_version": self.minimum_version,
            "required_modules": self.required_modules,
            "isolated_ok": self.isolated_ok,
            "isolated_missing": self.isolated_missing,
            "user_site_only": self.user_site_only,
            "probe_error": self.probe_error,
            "venv_python": self.venv_python,
            "using_project_venv": self.using_project_venv,
            "remediation": self.remediation,
        }


def find_project_venv_python(repo_root: Path) -> Path | None:
    """Return the repository .venv Python executable if it exists."""
    candidates = (
        repo_root / ".venv" / "bin" / "python",
        repo_root / ".venv" / "bin" / "python3",
        repo_root / ".venv" / "Scripts" / "python.exe",
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _is_inside_venv(executable: str, repo_root: Path) -> bool:
    venv_dir = (repo_root / ".venv").resolve()
    raw_exec = Path(executable).expanduser().absolute()
    parent_resolved = raw_exec.parent.resolve() / raw_exec.name
    for candidate in (raw_exec, parent_resolved, raw_exec.resolve()):
        try:
            candidate.relative_to(venv_dir)
            return True
        except ValueError:
            continue
    return False


def _probe_imports_subprocess(
    executable: str,
    modules: Sequence[str],
    isolated: bool,
) -> tuple[list[str], dict[str, str], str | None]:
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    if isolated:
        env["PYTHONNOUSERSITE"] = "1"
        cmd = [executable, "-s", "-c", _PROBE_CODE, *modules]
    else:
        env.pop("PYTHONNOUSERSITE", None)
        cmd = [executable, "-c", _PROBE_CODE, *modules]

    try:
        completed = subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return [], {}, f"Failed to execute {executable!r}: {exc}"

    if completed.returncode != 0:
        detail = completed.stderr.strip() or completed.stdout.strip() or f"exit code {completed.returncode}"
        return [], {}, f"Import probe failed ({detail})"

    try:
        payload = json.loads(completed.stdout.strip())
    except json.JSONDecodeError as exc:
        return [], {}, f"Could not parse import probe output: {exc}"

    ok = [str(item) for item in payload.get("ok", [])]
    missing = {str(key): str(value) for key, value in payload.get("missing", {}).items()}
    return ok, missing, None


def _build_remediation(
    *,
    version_ok: bool,
    isolated_missing: dict[str, str],
    user_site_only: list[str],
    probe_error: str | None,
    venv_python: Path | None,
    using_project_venv: bool,
) -> list[str]:
    steps: list[str] = []
    if not version_ok:
        steps.append(
            f"Switch to Python {MINIMUM_PYTHON[0]}.{MINIMUM_PYTHON[1]} or newer "
            "(for example, create a project venv: python3.12 -m venv .venv)."
        )

    if isolated_missing or probe_error:
        if user_site_only:
            steps.append(
                "Detected user-site-only package(s): "
                + ", ".join(user_site_only)
                + ". hosted/workers.py launches isolated workers with PYTHONNOUSERSITE=1, "
                "so packages installed only in user site-packages fail at runtime and in tests."
            )
        if venv_python is not None and not using_project_venv:
            if os.name == "nt":
                steps.append(r"Activate the project virtual environment: .venv\Scripts\activate")
            else:
                steps.append("Activate the project virtual environment: source .venv/bin/activate")
            steps.append(
                f"Or invoke it directly and ensure dev dependencies are installed: "
                f"{venv_python} -m pip install -r requirements-dev.txt"
            )
        elif using_project_venv:
            steps.append("Install development dependencies into .venv: python -m pip install -r requirements-dev.txt")
        else:
            steps.append(
                "Create and use a dedicated project virtual environment: "
                "python3.12 -m venv .venv && source .venv/bin/activate && "
                "python -m pip install -r requirements-dev.txt"
            )
            if user_site_only:
                steps.append(
                    "Or install into the active environment without user site-packages: "
                    "python -m pip install --no-user -r requirements-dev.txt"
                )
    return steps


def check_python_environment(
    *,
    executable: str = sys.executable,
    version_info: tuple[int, int, int] | Sequence[int] | None = None,
    repo_root: Path | None = None,
    modules: Sequence[str] = REQUIRED_MODULES,
    probe_runner: ProbeRunner = _probe_imports_subprocess,
) -> PythonEnvCheckResult:
    resolved_root = (repo_root or Path(__file__).resolve().parents[1]).expanduser().resolve()
    if version_info is None:
        major, minor, micro = sys.version_info.major, sys.version_info.minor, sys.version_info.micro
    else:
        major, minor = int(version_info[0]), int(version_info[1])
        micro = int(version_info[2]) if len(version_info) > 2 else 0

    version_text = f"{major}.{minor}.{micro}"
    minimum_text = f"{MINIMUM_PYTHON[0]}.{MINIMUM_PYTHON[1]}"
    version_ok = (major, minor) >= MINIMUM_PYTHON

    venv_python = find_project_venv_python(resolved_root)
    using_project_venv = _is_inside_venv(executable, resolved_root)

    module_list = list(modules)
    isolated_ok, isolated_missing, probe_error = probe_runner(executable, module_list, True)

    user_site_only: list[str] = []
    if isolated_missing and probe_error is None:
        normal_ok, _normal_missing, normal_error = probe_runner(executable, list(isolated_missing), False)
        if normal_error is None:
            normal_ok_set = set(normal_ok)
            user_site_only = [name for name in isolated_missing if name in normal_ok_set]

    ok = version_ok and probe_error is None and not isolated_missing
    remediation = _build_remediation(
        version_ok=version_ok,
        isolated_missing=isolated_missing,
        user_site_only=user_site_only,
        probe_error=probe_error,
        venv_python=venv_python,
        using_project_venv=using_project_venv,
    )

    return PythonEnvCheckResult(
        ok=ok,
        executable=executable,
        version=version_text,
        version_ok=version_ok,
        minimum_version=minimum_text,
        required_modules=module_list,
        isolated_ok=isolated_ok,
        isolated_missing=isolated_missing,
        user_site_only=user_site_only,
        probe_error=probe_error,
        venv_python=str(venv_python) if venv_python else None,
        using_project_venv=using_project_venv,
        remediation=remediation,
    )


def format_report(result: PythonEnvCheckResult) -> str:
    lines: list[str] = []
    if result.version_ok:
        lines.append(
            f"Python {result.version} ({result.executable}) meets the minimum version {result.minimum_version}."
        )
    else:
        lines.append(
            f"ERROR: Python {result.minimum_version}+ is required; "
            f"found {result.version} ({result.executable})."
        )

    if result.probe_error:
        lines.append(f"ERROR: Isolated import check (-s / PYTHONNOUSERSITE=1) failed: {result.probe_error}")
    elif not result.isolated_missing:
        lines.append(
            "Isolated import check (-s / PYTHONNOUSERSITE=1) passed for: "
            + ", ".join(result.isolated_ok)
            + "."
        )
    else:
        lines.append("ERROR: Isolated import check (-s / PYTHONNOUSERSITE=1) failed:")
        for module_name, error_text in result.isolated_missing.items():
            tag = " [user-site only]" if module_name in result.user_site_only else ""
            lines.append(f"  - {module_name}{tag}: {error_text}")

    if result.remediation:
        lines.append("Remediation:")
        for step in result.remediation:
            lines.append(f"  * {step}")

    return "\n".join(lines)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify Python >= 3.12 and required test/lint packages under isolated mode (-s / PYTHONNOUSERSITE=1)."
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="emit structured JSON diagnostics",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="repository root used to detect a local .venv",
    )
    parser.add_argument(
        "--require",
        action="append",
        default=None,
        help="override or add required modules (repeatable)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    modules = tuple(args.require) if args.require else REQUIRED_MODULES
    result = check_python_environment(repo_root=args.repo_root, modules=modules)
    if args.json:
        print(json.dumps(result.to_dict(), ensure_ascii=False, indent=2))
    else:
        stream = sys.stdout if result.ok else sys.stderr
        print(format_report(result), file=stream)
    return 0 if result.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
