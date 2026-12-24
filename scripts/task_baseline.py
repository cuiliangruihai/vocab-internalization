"""Capture and replay a working-tree baseline without copying local runtime data."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import errno
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any, Callable, Sequence


SCHEMA_VERSION = 1
MANIFEST_NAME = "task-baseline.json"
SOURCE_DIR_NAME = "source"
DEFAULT_PRUNE_KEEP = 3

# Must stay aligned with SOURCE_HASH_PATHS in scripts/ui-evidence.cjs.
UI_QA_SOURCE_HASH_PATHS = (
    "src",
    "api",
    "tests/ui",
    "scripts",
    "package.json",
    "package-lock.json",
    "playwright.config.ts",
    "index.html",
    "tailwind.config.js",
    "vite.config.ts",
    "mobile/runtime",
    "mobile/tests",
    "mobile/main.ts",
    "mobile/index.html",
    "mobile/startup.css",
    "mobile/prepare-runtime.mjs",
    "mobile/copy-runtime.mjs",
    "vite.mobile.config.ts",
    "capacitor.config.ts",
    "playwright.mobile.config.ts",
)

PRUNE_ALLOWLISTED_TARGETS = (
    ("ui-qa-runs", Path("work") / "ui-qa" / "runs"),
    ("ui-qa-frozen-runs", Path("work") / "ui-qa" / "frozen-runs"),
    ("task-snapshots", Path("work") / "task-snapshots"),
    ("performance-runs", Path("work") / "performance" / "runs"),
)
_TIMESTAMPED_DIR_RE = re.compile(
    r"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})?Z(?:-[A-Za-z0-9._-]+)?$"
)

_EXCLUDED_DIR_REASONS = {
    ".git": "Git internals",
    ".hg": "version-control internals",
    ".svn": "version-control internals",
    ".venv": "Python environment",
    "venv": "Python environment",
    "virtualenv": "Python environment",
    "node_modules": "installed Node dependencies",
    "bower_components": "installed Bower dependencies",
    ".pnpm-store": "pnpm package cache",
    ".npm": "npm package cache",
    "cache": "tool cache",
    "__pycache__": "Python bytecode cache",
    ".pytest_cache": "pytest cache",
    ".mypy_cache": "type-check cache",
    ".ruff_cache": "lint cache",
    ".cache": "tool cache",
    ".vite": "Vite cache",
    ".turbo": "build cache",
    ".next": "build cache",
    ".parcel-cache": "build cache",
    ".nox": "test environment cache",
    ".tox": "test environment cache",
    "coverage": "coverage output",
    "dist": "build output",
    "build": "build output",
    "release": "release output",
    "output": "generated output",
    "outputs": "generated output",
    "tmp": "temporary files",
    "work": "local runtime data and task artifacts",
    "test-results": "Playwright output",
    "playwright-report": "Playwright output",
    "xcuserdata": "local Xcode state",
    ".workbuddy": "local agent memory",
    "_archive": "local archive",
    "mvp-v0-2-1-web-text": "legacy generated project",
}

_DEPENDENCY_DIR_KINDS = {
    "node_modules": "node dependencies",
    ".venv": "Python virtual environment",
    "venv": "Python virtual environment",
    "virtualenv": "Python virtual environment",
    "vendor": "vendored dependencies",
    "bower_components": "Bower dependencies",
    ".pnpm-store": "pnpm package store",
    ".npm": "npm cache",
}

_SECRET_FILE_SUFFIXES = {
    ".crt",
    ".der",
    ".jks",
    ".key",
    ".keystore",
    ".p12",
    ".p7b",
    ".p7c",
    ".pem",
    ".pfx",
}
_SECRET_FILENAMES = {
    ".envrc",
    ".git-credentials",
    ".netrc",
    ".npmrc",
    ".pypirc",
    "credentials.json",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "id_rsa",
    "service-account.json",
}
_DATABASE_SUFFIXES = {
    ".db",
    ".sqlite",
    ".sqlite3",
    ".db-shm",
    ".db-wal",
    ".sqlite-shm",
    ".sqlite-wal",
    ".sqlite3-shm",
    ".sqlite3-wal",
}
_SAFE_ENV_EXAMPLES = {".env.example", ".env.sample", ".env.template"}
_SAFE_TEST_PDFS = {
    "mobile/tests/fixtures/exam-mobile.pdf",
    "mobile/tests/fixtures/exam-scanned.pdf",
    "mobile/tests/fixtures/exam-many.pdf",
    "mobile/tests/fixtures/answer-key.pdf",
}


class BaselineError(RuntimeError):
    """An invalid snapshot, source tree, or runtime environment."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_relative_path(value: str) -> PurePosixPath:
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise BaselineError(f"Snapshot contains an unsafe path: {value!r}")
    return path


def _path_is_within(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _node_version() -> dict[str, Any] | None:
    executable = shutil.which("node")
    if executable is None:
        return None
    try:
        result = subprocess.run(
            [executable, "--version"],
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    version = result.stdout.strip()
    if result.returncode != 0 or not _parse_version(version):
        return None
    return {"version": version.removeprefix("v"), "executable": str(Path(executable).resolve())}


def _parse_version(value: str) -> tuple[int, int, int] | None:
    match = re.match(r"^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$", value.strip())
    if not match:
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3) or 0)


def _version_requirement(root: Path) -> tuple[int, int, int] | None:
    nvmrc = root / ".nvmrc"
    if nvmrc.is_file():
        parsed = _parse_version(nvmrc.read_text(encoding="utf-8").strip())
        if parsed:
            return parsed

    package_json = root / "package.json"
    if package_json.is_file():
        try:
            package = json.loads(package_json.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        engines = package.get("engines", {})
        requirement = engines.get("node", "") if isinstance(engines, dict) else ""
        match = re.search(r">=\s*v?(\d+)\.(\d+)(?:\.(\d+))?", str(requirement))
        if match:
            return int(match.group(1)), int(match.group(2)), int(match.group(3) or 0)
    return None


def _minimum_version_text(root: Path) -> str | None:
    requirement = _version_requirement(root)
    return ".".join(map(str, requirement)) if requirement else None


def _excluded_directory_reason(
    absolute: Path,
    output_directory: Path,
) -> str | None:
    if _path_is_within(absolute.resolve(), output_directory):
        return "snapshot output directory"
    if absolute.parent.name == ".yarn" and absolute.name in {"cache", "unplugged"}:
        return "Yarn dependency cache"
    if absolute.name in _EXCLUDED_DIR_REASONS:
        return _EXCLUDED_DIR_REASONS[absolute.name]
    if absolute.name in {".aws", ".azure", ".ssh", "credentials", "private_keys", "secrets"}:
        return "private credentials"
    return None


def _excluded_file_reason(path: PurePosixPath) -> str | None:
    name = path.name.lower()
    suffix = path.suffix.lower()
    if name == ".ds_store":
        return "operating-system metadata"
    if name in _SECRET_FILENAMES:
        return "credential or private-key file"
    if name == ".env" or (name.startswith(".env.") and name not in _SAFE_ENV_EXAMPLES):
        return "environment secrets"
    if suffix in _SECRET_FILE_SUFFIXES:
        return "private key or certificate material"
    if suffix == ".pdf" and path.as_posix() not in _SAFE_TEST_PDFS:
        return "downloaded document or exam material"
    if suffix in _DATABASE_SUFFIXES or name.endswith(("-wal", "-shm", "-journal")):
        return "local runtime database"
    if suffix in {".pyc", ".pyo", ".log", ".tsbuildinfo"} or name == ".eslintcache":
        return "generated cache or log"
    return None


def _git_head(root: Path) -> str | None:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def _inventory_source(
    root: Path,
    output_directory: Path,
) -> tuple[list[dict[str, Any]], list[str], list[dict[str, str]], list[dict[str, Any]]]:
    files: list[dict[str, Any]] = []
    directories: list[str] = []
    exclusions: list[dict[str, str]] = []
    dependency_directories: list[dict[str, Any]] = []

    for current, names, filenames in os.walk(root, topdown=True, followlinks=False):
        current_path = Path(current)
        names.sort()
        filenames.sort()
        kept_names: list[str] = []

        for name in names:
            path = current_path / name
            relative = PurePosixPath(path.relative_to(root).as_posix())
            kind = _DEPENDENCY_DIR_KINDS.get(name)
            if kind is None and path.parent.name == ".yarn" and name in {"cache", "unplugged"}:
                kind = "Yarn dependencies"
            reason = _excluded_directory_reason(path, output_directory)
            is_link = path.is_symlink()
            if kind:
                dependency_directories.append(
                    {
                        "path": relative.as_posix(),
                        "kind": kind,
                        "included": reason is None and not is_link,
                        "symlink": is_link,
                        "reason": reason or ("symbolic link is not copied" if is_link else None),
                    }
                )

            if is_link:
                exclusions.append({"path": relative.as_posix(), "reason": "symbolic link"})
                continue
            if reason:
                exclusions.append({"path": relative.as_posix(), "reason": reason})
                continue
            kept_names.append(name)
            directories.append(relative.as_posix())

        names[:] = kept_names

        for name in filenames:
            path = current_path / name
            relative = PurePosixPath(path.relative_to(root).as_posix())
            reason = _excluded_file_reason(relative)
            if path.is_symlink():
                reason = "symbolic link"
            if reason:
                exclusions.append({"path": relative.as_posix(), "reason": reason})
                continue
            if not path.is_file():
                exclusions.append({"path": relative.as_posix(), "reason": "not a regular file"})
                continue
            try:
                info = path.stat()
                digest = _sha256(path)
            except OSError as exc:
                raise BaselineError(f"Could not read {relative.as_posix()}: {exc}") from exc
            files.append(
                {
                    "path": relative.as_posix(),
                    "sha256": digest,
                    "size": info.st_size,
                    "mode": stat.S_IMODE(info.st_mode),
                }
            )

    files.sort(key=lambda item: item["path"])
    directories.sort()
    exclusions.sort(key=lambda item: (item["path"], item["reason"]))
    dependency_directories.sort(key=lambda item: item["path"])
    return files, directories, exclusions, dependency_directories


def _runtime_metadata(root: Path) -> dict[str, Any]:
    node = _node_version()
    return {
        "python": {
            "version": platform.python_version(),
            "major_minor": f"{sys.version_info.major}.{sys.version_info.minor}",
            "executable": str(Path(sys.executable).resolve()),
        },
        "node": node,
        "node_minimum": _minimum_version_text(root),
    }


def _validate_runtime(manifest: dict[str, Any]) -> None:
    runtime = manifest.get("runtime", {})
    python_info = runtime.get("python", {})
    expected_python = python_info.get("major_minor")
    actual_python = f"{sys.version_info.major}.{sys.version_info.minor}"
    if expected_python and actual_python != expected_python:
        raise BaselineError(
            f"Python mismatch: snapshot used {expected_python}, current interpreter is {actual_python} "
            f"({sys.executable}). Run this command with Python {expected_python}."
        )

    expected_node = runtime.get("node")
    actual_node = _node_version()
    if expected_node and actual_node is None:
        raise BaselineError("Node.js was recorded in the snapshot, but no working `node` executable is on PATH.")
    if expected_node and actual_node:
        expected_version = _parse_version(str(expected_node.get("version", "")))
        actual_version = _parse_version(str(actual_node.get("version", "")))
        if expected_version and actual_version and expected_version[0] != actual_version[0]:
            raise BaselineError(
                f"Node.js major version mismatch: snapshot used {expected_node['version']}, "
                f"current executable is {actual_node['version']} ({actual_node['executable']})."
            )

    minimum_text = runtime.get("node_minimum")
    minimum = _parse_version(str(minimum_text)) if minimum_text else None
    if minimum and actual_node is None:
        raise BaselineError(f"This project requires Node.js {minimum_text} or newer, but Node.js was not found.")
    if minimum and actual_node:
        actual_version = _parse_version(str(actual_node["version"]))
        if actual_version and actual_version < minimum:
            raise BaselineError(
                f"Node.js {minimum_text} or newer is required; current version is {actual_node['version']} "
                f"({actual_node['executable']}). Switch to the project runtime and retry."
            )


def _load_manifest(snapshot: Path) -> tuple[Path, dict[str, Any]]:
    snapshot = snapshot.expanduser().resolve()
    manifest_path = snapshot / MANIFEST_NAME
    if not manifest_path.is_file():
        raise BaselineError(f"No {MANIFEST_NAME} found in snapshot directory {snapshot}")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BaselineError(f"Could not read snapshot manifest: {exc}") from exc
    if not isinstance(manifest, dict):
        raise BaselineError("Snapshot manifest must contain a JSON object")
    if manifest.get("schema_version") != SCHEMA_VERSION:
        raise BaselineError(
            f"Unsupported snapshot schema {manifest.get('schema_version')!r}; expected {SCHEMA_VERSION}"
        )
    runtime = manifest.get("runtime")
    if not isinstance(runtime, dict) or not isinstance(runtime.get("python"), dict):
        raise BaselineError("Snapshot manifest has a malformed runtime inventory")
    dependency_entries = manifest.get("dependency_directories", [])
    if not isinstance(dependency_entries, list):
        raise BaselineError("Snapshot manifest has a malformed dependency inventory")
    for entry in dependency_entries:
        if (
            not isinstance(entry, dict)
            or not isinstance(entry.get("path"), str)
            or not isinstance(entry.get("included"), bool)
        ):
            raise BaselineError("Snapshot manifest has a malformed dependency inventory")
        _safe_relative_path(entry["path"])
    source = snapshot / SOURCE_DIR_NAME
    if not source.is_dir() or source.is_symlink():
        raise BaselineError(f"Snapshot source directory is missing or unsafe: {source}")
    return source, manifest


def _snapshot_paths(manifest: dict[str, Any]) -> tuple[set[str], set[str]]:
    files: set[str] = set()
    directories: set[str] = set()
    file_entries = manifest.get("files", [])
    directory_entries = manifest.get("directories", [])
    dependency_entries = manifest.get("dependency_directories", [])
    if not isinstance(file_entries, list) or not isinstance(directory_entries, list):
        raise BaselineError("Snapshot manifest has malformed source inventories")
    if not isinstance(dependency_entries, list):
        raise BaselineError("Snapshot manifest has a malformed dependency inventory")
    for entry in file_entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
            raise BaselineError("Snapshot manifest has a malformed file inventory")
        if not isinstance(entry.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", entry["sha256"]):
            raise BaselineError(f"Snapshot manifest has an invalid SHA-256 for {entry['path']!r}")
        if not isinstance(entry.get("mode"), int) or not isinstance(entry.get("size"), int):
            raise BaselineError(f"Snapshot manifest has invalid file metadata for {entry['path']!r}")
        relative = _safe_relative_path(entry["path"]).as_posix()
        if relative in files:
            raise BaselineError(f"Snapshot manifest lists {relative!r} more than once")
        files.add(relative)
    for value in manifest.get("directories", []):
        if not isinstance(value, str):
            raise BaselineError("Snapshot manifest has a malformed directory inventory")
        relative = _safe_relative_path(value).as_posix()
        if relative in directories:
            raise BaselineError(f"Snapshot manifest lists directory {relative!r} more than once")
        directories.add(relative)
    return files, directories


def _actual_inventory(source: Path) -> tuple[set[str], set[str], list[str]]:
    files: set[str] = set()
    directories: set[str] = set()
    unsafe: list[str] = []
    for current, names, filenames in os.walk(source, topdown=True, followlinks=False):
        current_path = Path(current)
        kept_names: list[str] = []
        for name in names:
            path = current_path / name
            relative = path.relative_to(source).as_posix()
            if path.is_symlink():
                unsafe.append(relative)
                continue
            directories.add(relative)
            kept_names.append(name)
        names[:] = kept_names
        for name in filenames:
            path = current_path / name
            relative = path.relative_to(source).as_posix()
            if path.is_symlink() or not path.is_file():
                unsafe.append(relative)
            else:
                files.add(relative)
    return files, directories, unsafe


def verify_snapshot(snapshot: Path, *, check_runtime: bool = True) -> dict[str, Any]:
    source, manifest = _load_manifest(snapshot)
    expected_files, expected_directories = _snapshot_paths(manifest)
    actual_files, actual_directories, unsafe = _actual_inventory(source)
    errors: list[str] = []
    if unsafe:
        errors.extend(f"unsafe symbolic or special file: {path}" for path in sorted(unsafe))
    for path in sorted(expected_files - actual_files):
        errors.append(f"missing source file: {path}")
    for path in sorted(actual_files - expected_files):
        errors.append(f"unexpected source file: {path}")
    for path in sorted(expected_directories - actual_directories):
        errors.append(f"missing source directory: {path}")
    for path in sorted(actual_directories - expected_directories):
        errors.append(f"unexpected source directory: {path}")

    file_entries = {entry["path"]: entry for entry in manifest["files"]}
    for path in sorted(expected_files & actual_files):
        entry = file_entries[path]
        target = source.joinpath(*_safe_relative_path(path).parts)
        try:
            actual_hash = _sha256(target)
            actual_mode = stat.S_IMODE(target.stat().st_mode)
        except OSError as exc:
            errors.append(f"could not read {path}: {exc}")
            continue
        if actual_hash != entry.get("sha256"):
            errors.append(f"source hash changed: {path}")
        if actual_mode != entry.get("mode"):
            errors.append(f"source file mode changed: {path}")

    for entry in manifest.get("dependency_directories", []):
        if entry.get("included"):
            relative = _safe_relative_path(str(entry.get("path", "")))
            if relative.as_posix() not in actual_directories:
                errors.append(f"dependency directory missing from snapshot: {relative.as_posix()}")
        else:
            relative = _safe_relative_path(str(entry.get("path", "")))
            if relative.as_posix() in actual_directories:
                errors.append(f"excluded dependency directory copied into snapshot: {relative.as_posix()}")

    if check_runtime:
        try:
            _validate_runtime(manifest)
        except BaselineError as exc:
            errors.append(str(exc))
    if errors:
        raise BaselineError("Snapshot verification failed:\n- " + "\n- ".join(errors[:80]))
    return {
        "snapshot": str(Path(snapshot).expanduser().resolve()),
        "file_count": len(expected_files),
        "directory_count": len(expected_directories),
        "dependency_directories": manifest.get("dependency_directories", []),
        "runtime": manifest.get("runtime", {}),
    }


def _copy_snapshot_to_workspace(source: Path, workspace: Path, manifest: dict[str, Any]) -> None:
    expected_files, directories = _snapshot_paths(manifest)
    for relative in sorted(directories, key=lambda value: (value.count("/"), value)):
        target = workspace.joinpath(*_safe_relative_path(relative).parts)
        target.mkdir(parents=True, exist_ok=True)
    entries = {entry["path"]: entry for entry in manifest["files"]}
    for relative in sorted(expected_files):
        rel_path = _safe_relative_path(relative)
        source_file = source.joinpath(*rel_path.parts)
        expected_hash = entries[relative]["sha256"]
        if _sha256(source_file) != expected_hash:
            raise BaselineError(f"Snapshot changed while preparing the run: {relative}")
        destination_file = workspace.joinpath(*rel_path.parts)
        destination_file.parent.mkdir(parents=True, exist_ok=True)
        # A temporary run needs fresh timestamps. Preserving old source mtimes
        # lets age-based temporary-directory cleanup remove files mid-run.
        shutil.copy(source_file, destination_file)
        if _sha256(destination_file) != expected_hash:
            raise BaselineError(f"Could not make a verified run copy of {relative}")
        destination_info = destination_file.stat()
        if (
            destination_info.st_size != entries[relative]["size"]
            or stat.S_IMODE(destination_info.st_mode) != entries[relative]["mode"]
        ):
            raise BaselineError(f"Snapshot file metadata changed while preparing the run: {relative}")


def _maybe_link_node_modules(manifest: dict[str, Any], workspace: Path) -> str | None:
    node_entry = next(
        (
            entry
            for entry in manifest.get("dependency_directories", [])
            if entry.get("kind") == "node dependencies" and not entry.get("included")
        ),
        None,
    )
    if not node_entry or node_entry.get("symlink"):
        return None
    source_root = Path(str(manifest.get("source_root", ""))).expanduser()
    if not source_root.is_absolute():
        return None
    host_dependencies = source_root / Path(*_safe_relative_path(str(node_entry["path"])).parts)
    if not host_dependencies.is_dir() or host_dependencies.is_symlink():
        return None

    files = {entry["path"]: entry for entry in manifest.get("files", [])}
    for lock_name in ("package.json", "package-lock.json"):
        source_entry = files.get(lock_name)
        host_file = source_root / lock_name
        if not source_entry or not host_file.is_file() or _sha256(host_file) != source_entry.get("sha256"):
            return None

    destination = workspace.joinpath(*_safe_relative_path(str(node_entry["path"])).parts)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.symlink_to(host_dependencies, target_is_directory=True)
    return str(host_dependencies)


def _command_installs_node_dependencies(command: Sequence[str]) -> bool:
    text = " ".join(command)
    return bool(re.search(r"\b(?:npm\s+(?:ci|install)|pnpm\s+install|yarn\s+install)\b", text))


def _git_environment() -> dict[str, str]:
    environment = os.environ.copy()
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"):
        environment.pop(name, None)
    environment["GIT_CONFIG_NOSYSTEM"] = "1"
    environment["GIT_CONFIG_GLOBAL"] = os.devnull
    return environment


def _prepare_local_git_index(workspace: Path) -> bool:
    executable = shutil.which("git")
    if not executable:
        return False
    for command in (
        [executable, "init", "--quiet"],
        [executable, "add", "--all", "--force"],
    ):
        try:
            result = subprocess.run(
                command,
                cwd=workspace,
                env=_git_environment(),
                capture_output=True,
                text=True,
                check=False,
                timeout=120,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise BaselineError(f"Could not prepare the temporary Git index: {exc}") from exc
        if result.returncode != 0:
            detail = result.stderr.strip() or result.stdout.strip() or "unknown Git error"
            raise BaselineError(f"Could not prepare the temporary Git index: {detail}")
    return True


def _run_command(
    command: Sequence[str],
    cwd: Path,
    log_path: Path,
    *,
    node_path: str | None,
    extra_environment: dict[str, str] | None = None,
) -> int:
    environment = os.environ.copy()
    environment.pop("PYTHONPATH", None)
    environment.pop("PYTHONHOME", None)
    environment.pop("NODE_PATH", None)
    environment.pop("NODE_OPTIONS", None)
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"):
        environment.pop(name, None)
    environment["GIT_CONFIG_NOSYSTEM"] = "1"
    environment["GIT_CONFIG_GLOBAL"] = os.devnull
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    environment["npm_config_cache"] = str(cwd.parent / ".npm-cache")
    path_parts = []
    if node_path:
        path_parts.append(str(Path(node_path).resolve().parent))
    # Resolve parent directory symlinks without dereferencing a venv python binary symlink.
    path_parts.append(str(Path(sys.executable).parent.resolve()))
    path_parts.append(environment.get("PATH", ""))
    environment["PATH"] = os.pathsep.join(part for part in path_parts if part)
    if extra_environment:
        environment.update(extra_environment)

    with log_path.open("w", encoding="utf-8", errors="replace") as log:
        try:
            process = subprocess.Popen(
                list(command),
                cwd=cwd,
                env=environment,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
        except OSError as exc:
            log.write(f"Could not start {command[0]!r}: {exc}\n")
            return 127
        assert process.stdout is not None
        for line in process.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            log.write(line)
        return process.wait()


def _snapshot_name(name: str | None) -> str:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", name or "working-tree").strip("-._")[:48]
    return f"{timestamp}-{slug or 'working-tree'}"


def create_snapshot(root: Path, destination: Path, name: str | None, dry_run: bool) -> Path | None:
    root = root.expanduser().resolve()
    destination = destination.expanduser()
    if not destination.is_absolute():
        destination = root / destination
    destination = destination.resolve()
    if not root.is_dir():
        raise BaselineError(f"Repository root does not exist: {root}")
    if root == destination or _path_is_within(root, destination):
        raise BaselineError("Snapshot output must be a separate directory inside or outside the repository.")
    if not (root / "package.json").is_file():
        raise BaselineError(f"Expected package.json at repository root: {root}")

    runtime = _runtime_metadata(root)
    minimum = _parse_version(str(runtime.get("node_minimum") or ""))
    node = runtime.get("node")
    if minimum and node:
        actual = _parse_version(str(node["version"]))
        if actual and actual < minimum:
            raise BaselineError(
                f"Snapshot runtime is too old: project requires Node.js {runtime['node_minimum']} or newer, "
                f"but PATH resolved {node['version']} at {node['executable']}."
            )
    elif minimum and not node:
        raise BaselineError(f"Project requires Node.js {runtime['node_minimum']} or newer, but `node` was not found.")

    files, directories, exclusions, dependency_directories = _inventory_source(root, destination)
    final_path = destination / _snapshot_name(name)
    print(f"Source: {root}")
    print(f"Output: {final_path}")
    print(f"Files: {len(files)}; directories: {len(directories)}; excluded paths: {len(exclusions)}")
    print("Dependency directories:")
    if dependency_directories:
        for entry in dependency_directories:
            state = "copied" if entry["included"] else f"excluded ({entry['reason']})"
            print(f"  {entry['path']}: {entry['kind']}, {state}")
    else:
        print("  none found")
    print(f"Runtime: Python {runtime['python']['version']}; Node.js {node['version'] if node else 'not found'}")
    if dry_run:
        print("Dry run: no files were created.")
        return None
    if final_path.exists():
        raise BaselineError(f"Snapshot path already exists, refusing to overwrite: {final_path}")

    destination.mkdir(parents=True, exist_ok=True)
    staging = destination / f".{final_path.name}.tmp-{os.getpid()}-{time.time_ns()}"
    staging.mkdir()
    source_copy = staging / SOURCE_DIR_NAME
    try:
        source_copy.mkdir()
        for relative in directories:
            source_copy.joinpath(*_safe_relative_path(relative).parts).mkdir(parents=True, exist_ok=True)
        for entry in files:
            relative = _safe_relative_path(entry["path"])
            source_file = root.joinpath(*relative.parts)
            destination_file = source_copy.joinpath(*relative.parts)
            destination_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_file, destination_file)
            source_hash_after = _sha256(source_file)
            destination_hash = _sha256(destination_file)
            copied_info = destination_file.stat()
            if (
                source_hash_after != entry["sha256"]
                or destination_hash != entry["sha256"]
                or copied_info.st_size != entry["size"]
                or stat.S_IMODE(copied_info.st_mode) != entry["mode"]
            ):
                raise BaselineError(
                    f"Source changed while taking the snapshot; retry after the file stops changing: {entry['path']}"
                )

        current_files, current_directories, current_exclusions, current_dependencies = _inventory_source(root, destination)
        if (current_files != files or current_directories != directories
                or current_exclusions != exclusions or current_dependencies != dependency_directories):
            raise BaselineError("Source tree changed while taking the snapshot; retry after edits stop.")

        manifest: dict[str, Any] = {
            "schema_version": SCHEMA_VERSION,
            "created_at": _utc_now(),
            "source_root": str(root),
            "git_head": _git_head(root),
            "runtime": runtime,
            "source_directory": SOURCE_DIR_NAME,
            "files": files,
            "directories": directories,
            "excluded_paths": exclusions,
            "dependency_directories": dependency_directories,
        }
        manifest_path = staging / MANIFEST_NAME
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        staging.rename(final_path)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise

    print(f"Snapshot saved: {final_path}")
    return final_path


def run_baseline(
    snapshot: Path,
    command: Sequence[str],
    *,
    extra_environment: dict[str, str] | None = None,
) -> int:
    if not command:
        raise BaselineError("Provide a command after `--`, for example: run SNAPSHOT -- npm test")
    summary = verify_snapshot(snapshot, check_runtime=True)
    source, manifest = _load_manifest(Path(summary["snapshot"]))
    snapshot_root = Path(summary["snapshot"])
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + f"-{os.getpid()}"
    run_directory = snapshot_root / "runs" / run_id
    run_directory.mkdir(parents=True, exist_ok=False)
    log_path = run_directory / "output.log"
    metadata_path = run_directory / "run.json"
    started_at = _utc_now()
    return_code: int | None = None
    linked_node_modules: str | None = None

    actual_node = _node_version()
    with tempfile.TemporaryDirectory(prefix="learn-english-baseline-") as temporary:
        workspace = Path(temporary) / SOURCE_DIR_NAME
        workspace.mkdir()
        _copy_snapshot_to_workspace(source, workspace, manifest)
        git_index_ready = _prepare_local_git_index(workspace)
        if git_index_ready:
            print("Prepared an isolated Git index for commands that inspect tracked files.")
        if not _command_installs_node_dependencies(command):
            linked_node_modules = _maybe_link_node_modules(manifest, workspace)
        if linked_node_modules:
            print(f"Using recorded Node dependencies from: {linked_node_modules}")
        elif _command_installs_node_dependencies(command):
            print("Dependency installation will run in the temporary workspace.")
        print(f"Running in a temporary copy with Python {platform.python_version()} and "
              f"Node.js {actual_node['version'] if actual_node else 'not found'}:")
        print("  " + " ".join(command))
        return_code = _run_command(
            command,
            workspace,
            log_path,
            node_path=str(Path(str(actual_node["executable"]))) if actual_node else None,
            extra_environment=extra_environment,
        )

    metadata = {
        "started_at": started_at,
        "ended_at": _utc_now(),
        "command": list(command),
        "exit_code": return_code,
        "python": platform.python_version(),
        "node": actual_node,
        "node_dependencies": linked_node_modules,
        "local_git_index": git_index_ready,
        "working_directory": "temporary copy of snapshot source",
        "output_log": "output.log",
    }
    metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Exit code: {return_code}. Output saved to {log_path}")
    return int(return_code)


def _matches_ui_qa_source_path(relative_posix: str) -> bool:
    for entry in UI_QA_SOURCE_HASH_PATHS:
        if relative_posix == entry or relative_posix.startswith(f"{entry}/"):
            return True
    return False


def compute_ui_qa_source_hash(source: Path, manifest: dict[str, Any]) -> str:
    """Compute the UI_QA_SOURCE_HASH matching scripts/ui-evidence.cjs."""
    matched_paths = sorted(
        _safe_relative_path(entry["path"]).as_posix()
        for entry in manifest.get("files", [])
        if isinstance(entry, dict)
        and isinstance(entry.get("path"), str)
        and _matches_ui_qa_source_path(_safe_relative_path(entry["path"]).as_posix())
    )
    digest = hashlib.sha256()
    for relative_posix in matched_paths:
        digest.update(relative_posix.encode("utf-8"))
        file_path = source.joinpath(*PurePosixPath(relative_posix).parts)
        if file_path.is_file():
            with file_path.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(chunk)
        else:
            digest.update(b"<deleted>")
    return digest.hexdigest()


def _parse_timestamped_dir_name(name: str) -> float | None:
    match = _TIMESTAMPED_DIR_RE.match(name)
    if not match:
        return None
    year, month, day, hour, minute, second = (int(match.group(i)) for i in range(1, 7))
    millisecond = int(match.group(7)) if match.group(7) else 0
    try:
        dt = datetime(year, month, day, hour, minute, second, millisecond * 1000, tzinfo=timezone.utc)
    except ValueError:
        return None
    return dt.timestamp()


def _default_is_process_alive(pid: int) -> bool:
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError as exc:
        if exc.errno == errno.ESRCH:
            return False
        return True


def _is_strictly_within(candidate: Path, parent: Path) -> bool:
    try:
        relative = candidate.relative_to(parent)
    except ValueError:
        return False
    return bool(relative.parts)


def _measure_directory_tree(directory: Path) -> tuple[int, int]:
    total_bytes = 0
    file_count = 0
    for current, names, filenames in os.walk(directory, topdown=True, followlinks=False):
        current_path = Path(current)
        kept_names: list[str] = []
        for name in names:
            child = current_path / name
            try:
                info = child.lstat()
            except OSError:
                continue
            if stat.S_ISLNK(info.st_mode):
                total_bytes += info.st_size
                file_count += 1
            else:
                kept_names.append(name)
        names[:] = kept_names
        for name in filenames:
            child = current_path / name
            try:
                info = child.lstat()
            except OSError:
                continue
            total_bytes += info.st_size
            file_count += 1
    return total_bytes, file_count


def _inspect_active_leases(
    repo_root: Path,
    *,
    leases_dir: Path | None = None,
    is_process_alive: Callable[[int], bool] = _default_is_process_alive,
) -> dict[str, Any]:
    resolved_leases = (leases_dir or (repo_root / "work" / "ui-qa" / ".port-leases")).resolve()
    active_leases: list[dict[str, Any]] = []
    stale_leases: list[dict[str, Any]] = []
    protected_paths: set[Path] = set()
    protected_run_ids: set[str] = set()
    warnings: list[str] = []
    protect_all_ui_qa = False

    if not resolved_leases.is_dir():
        return {
            "active_leases": active_leases,
            "stale_leases": stale_leases,
            "protected_paths": protected_paths,
            "protected_run_ids": protected_run_ids,
            "protect_all_ui_qa": protect_all_ui_qa,
            "warnings": warnings,
        }

    frozen_runs_root = (repo_root / "work" / "ui-qa" / "frozen-runs").resolve()
    snapshots_root = (repo_root / "work" / "task-snapshots").resolve()

    for lease_path in sorted(resolved_leases.iterdir()):
        if lease_path.suffix != ".json":
            continue
        try:
            record = json.loads(lease_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            protect_all_ui_qa = True
            warnings.append(f"Unreadable lease {lease_path} ({exc}); protecting UI QA runs for safety.")
            continue

        pid = record.get("pid") if isinstance(record, dict) else None
        if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
            protect_all_ui_qa = True
            warnings.append(f"Lease {lease_path} has invalid pid {pid!r}; protecting UI QA runs for safety.")
            continue

        lease_info = {
            "leaseFile": str(lease_path),
            "pid": pid,
            "port": record.get("port"),
            "role": record.get("role"),
            "runId": record.get("runId") if isinstance(record.get("runId"), str) else None,
            "runDir": record.get("runDir") if isinstance(record.get("runDir"), str) else None,
        }
        if not is_process_alive(pid):
            stale_leases.append(lease_info)
            continue

        active_leases.append(lease_info)
        if lease_info["runId"]:
            protected_run_ids.add(lease_info["runId"])
        if lease_info["runDir"]:
            run_dir = Path(lease_info["runDir"])
            if not run_dir.is_absolute():
                run_dir = repo_root / run_dir
            resolved_run_dir = run_dir.resolve()
            protected_paths.add(resolved_run_dir)
            if _is_strictly_within(resolved_run_dir, frozen_runs_root):
                snapshot_name = resolved_run_dir.relative_to(frozen_runs_root).parts[0]
                protected_paths.add(frozen_runs_root / snapshot_name)
                protected_paths.add(snapshots_root / snapshot_name)
        else:
            protect_all_ui_qa = True
            warnings.append(f"Active lease {lease_path} (pid {pid}) is missing runDir; protecting UI QA runs for safety.")

    return {
        "active_leases": active_leases,
        "stale_leases": stale_leases,
        "protected_paths": protected_paths,
        "protected_run_ids": protected_run_ids,
        "protect_all_ui_qa": protect_all_ui_qa,
        "warnings": warnings,
    }


def _lease_protection_reason(
    target_id: str,
    entry_name: str,
    real_entry_path: Path,
    lease_state: dict[str, Any],
) -> str | None:
    if lease_state["protect_all_ui_qa"] and target_id in {"ui-qa-runs", "ui-qa-frozen-runs"}:
        return "unverified-lease"
    if entry_name in lease_state["protected_run_ids"]:
        return "active-lease"
    for protected_path in lease_state["protected_paths"]:
        if (
            real_entry_path == protected_path
            or _path_is_within(protected_path, real_entry_path)
            or _path_is_within(real_entry_path, protected_path)
        ):
            return "active-lease"
    return None


def prune_test_artifacts(
    root: Path,
    *,
    dry_run: bool = False,
    keep: int = DEFAULT_PRUNE_KEEP,
    max_age_days: float | None = None,
    targets: Sequence[str] | None = None,
    leases_dir: Path | None = None,
    is_process_alive: Callable[[int], bool] = _default_is_process_alive,
    now_ts: float | None = None,
) -> dict[str, Any]:
    """Safely prune old timestamped run/snapshot directories under allowlisted work/ subtrees."""
    if not isinstance(keep, int) or isinstance(keep, bool) or keep < 0:
        raise BaselineError(f"Invalid --keep value: {keep!r}. Expected a non-negative integer.")
    if max_age_days is not None and (not math.isfinite(max_age_days) or max_age_days < 0):
        raise BaselineError(f"Invalid --max-age-days value: {max_age_days!r}. Expected a non-negative number.")

    allowed_ids = {target_id for target_id, _ in PRUNE_ALLOWLISTED_TARGETS}
    if targets:
        unknown = [target_id for target_id in targets if target_id not in allowed_ids]
        if unknown:
            raise BaselineError(
                f"Unknown target(s): {', '.join(unknown)}. Allowed targets: {', '.join(sorted(allowed_ids))}."
            )
        selected = [(tid, rel) for tid, rel in PRUNE_ALLOWLISTED_TARGETS if tid in targets]
    else:
        selected = list(PRUNE_ALLOWLISTED_TARGETS)

    resolved_root = root.expanduser().resolve()
    resolved_work = (resolved_root / "work").resolve()
    now_seconds = time.time() if now_ts is None else now_ts
    lease_state = _inspect_active_leases(
        resolved_root,
        leases_dir=leases_dir,
        is_process_alive=is_process_alive,
    )

    target_summaries: list[dict[str, Any]] = []
    totals = {
        "prunedCount": 0,
        "keptCount": 0,
        "protectedCount": 0,
        "skippedCount": 0,
        "reclaimedBytes": 0,
        "keptBytes": 0,
    }

    for target_id, relative_path in selected:
        target_path = resolved_root / relative_path
        summary: dict[str, Any] = {
            "id": target_id,
            "relativePath": relative_path.as_posix(),
            "path": str(target_path),
            "exists": False,
            "kept": [],
            "pruned": [],
            "skipped": [],
            "reclaimedBytes": 0,
            "keptBytes": 0,
        }
        if not target_path.exists() and not target_path.is_symlink():
            target_summaries.append(summary)
            continue
        if target_path.is_symlink() or not target_path.is_dir():
            summary["skipped"].append({
                "name": target_path.name,
                "path": str(target_path),
                "reason": "target-is-symlink" if target_path.is_symlink() else "target-not-directory",
            })
            totals["skippedCount"] += 1
            target_summaries.append(summary)
            continue

        real_target_path = target_path.resolve()
        if not _is_strictly_within(real_target_path, resolved_work):
            raise BaselineError(f"Refusing to prune outside work/: {target_path} resolved to {real_target_path}")

        summary["exists"] = True
        candidates: list[dict[str, Any]] = []
        for entry in sorted(target_path.iterdir(), key=lambda p: p.name):
            if entry.is_symlink():
                summary["skipped"].append({"name": entry.name, "path": str(entry), "reason": "symlink"})
                totals["skippedCount"] += 1
                continue
            if not entry.is_dir():
                summary["skipped"].append({"name": entry.name, "path": str(entry), "reason": "not-a-directory"})
                totals["skippedCount"] += 1
                continue

            ts = _parse_timestamped_dir_name(entry.name)
            if ts is None:
                summary["skipped"].append({"name": entry.name, "path": str(entry), "reason": "non-timestamped-name"})
                totals["skippedCount"] += 1
                continue

            real_entry = entry.resolve()
            if not _is_strictly_within(real_entry, real_target_path):
                summary["skipped"].append({"name": entry.name, "path": str(entry), "reason": "outside-target-root"})
                totals["skippedCount"] += 1
                continue

            size_bytes, file_count = _measure_directory_tree(entry)
            age_days = max(0.0, (now_seconds - ts) / 86400.0)
            candidates.append({
                "name": entry.name,
                "path": entry,
                "real_path": real_entry,
                "timestamp": ts,
                "createdAt": datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
                "ageDays": round(age_days, 3),
                "bytes": size_bytes,
                "fileCount": file_count,
            })

        candidates.sort(key=lambda item: (item["timestamp"], item["name"]), reverse=True)

        for index, candidate in enumerate(candidates):
            item = {
                "name": candidate["name"],
                "path": str(candidate["path"]),
                "createdAt": candidate["createdAt"],
                "ageDays": candidate["ageDays"],
                "bytes": candidate["bytes"],
                "fileCount": candidate["fileCount"],
            }
            protection = _lease_protection_reason(target_id, candidate["name"], candidate["real_path"], lease_state)
            if protection:
                summary["kept"].append({**item, "reason": protection})
                summary["keptBytes"] += candidate["bytes"]
                totals["keptCount"] += 1
                totals["protectedCount"] += 1
                totals["keptBytes"] += candidate["bytes"]
                continue

            if index < keep:
                summary["kept"].append({**item, "reason": "within-keep-window"})
                summary["keptBytes"] += candidate["bytes"]
                totals["keptCount"] += 1
                totals["keptBytes"] += candidate["bytes"]
                continue

            if max_age_days is not None and candidate["ageDays"] <= max_age_days:
                summary["kept"].append({**item, "reason": "within-max-age"})
                summary["keptBytes"] += candidate["bytes"]
                totals["keptCount"] += 1
                totals["keptBytes"] += candidate["bytes"]
                continue

            prune_reason = "exceeds-keep-and-max-age" if max_age_days is not None else "exceeds-keep-window"
            if not dry_run:
                entry_path: Path = candidate["path"]
                if entry_path.is_symlink() or not entry_path.is_dir() or not _is_strictly_within(entry_path.resolve(), real_target_path):
                    summary["skipped"].append({"name": candidate["name"], "path": str(entry_path), "reason": "safety-recheck-failed"})
                    totals["skippedCount"] += 1
                    continue
                shutil.rmtree(entry_path)

            summary["pruned"].append({**item, "reason": prune_reason})
            summary["reclaimedBytes"] += candidate["bytes"]
            totals["prunedCount"] += 1
            totals["reclaimedBytes"] += candidate["bytes"]

        target_summaries.append(summary)

    return {
        "repoRoot": str(resolved_root),
        "dryRun": dry_run,
        "keep": keep,
        "maxAgeDays": max_age_days,
        "activeLeases": lease_state["active_leases"],
        "staleLeaseCount": len(lease_state["stale_leases"]),
        "warnings": lease_state["warnings"],
        "targets": target_summaries,
        "totals": totals,
    }


def _format_bytes(size_bytes: int) -> str:
    if size_bytes == 0:
        return "0 B"
    units = ("B", "KB", "MB", "GB", "TB")
    value = float(size_bytes)
    unit_index = 0
    while value >= 1024 and unit_index < len(units) - 1:
        value /= 1024
        unit_index += 1
    if unit_index == 0:
        return f"{int(value)} B"
    decimals = 0 if value >= 100 else 1 if value >= 10 else 2
    return f"{value:.{decimals}f} {units[unit_index]}"


def _format_prune_summary(report: dict[str, Any]) -> str:
    lines: list[str] = []
    mode_label = "DRY RUN (no files deleted)" if report["dryRun"] else "PRUNE COMPLETE"
    age_label = "any age" if report["maxAgeDays"] is None else f"older than {report['maxAgeDays']} day(s)"
    lines.append(f"Test artifact pruning — {mode_label}")
    lines.append(f"Policy: keep newest {report['keep']} per target, prune entries of {age_label}")
    if report["activeLeases"]:
        lines.append(f"Active UI QA leases protected: {len(report['activeLeases'])}")
    for warning in report["warnings"]:
        lines.append(f"WARNING: {warning}")
    lines.append("")

    for target in report["targets"]:
        if not target["exists"]:
            lines.append(f"- {target['relativePath']}: (not present)")
            continue
        action_word = "would prune" if report["dryRun"] else "pruned"
        extra = f", skipped {len(target['skipped'])} non-run item(s)" if target["skipped"] else ""
        lines.append(
            f"- {target['relativePath']}: keep {len(target['kept'])} ({_format_bytes(target['keptBytes'])}), "
            f"{action_word} {len(target['pruned'])} ({_format_bytes(target['reclaimedBytes'])}){extra}"
        )
        for item in target["pruned"]:
            verb = "would delete" if report["dryRun"] else "deleted"
            lines.append(f"    [{verb}] {item['name']} ({_format_bytes(item['bytes'])}, {item['reason']})")
        for item in target["kept"]:
            if item["reason"] in {"active-lease", "unverified-lease"}:
                lines.append(f"    [protected] {item['name']} ({_format_bytes(item['bytes'])}, {item['reason']})")

    totals = report["totals"]
    reclaim_verb = "Would reclaim" if report["dryRun"] else "Reclaimed"
    summary_line = (
        f"Summary: {reclaim_verb} {_format_bytes(totals['reclaimedBytes'])} across {totals['prunedCount']} run(s); "
        f"kept {totals['keptCount']} run(s) ({_format_bytes(totals['keptBytes'])})"
    )
    if totals["protectedCount"]:
        summary_line += f", protected {totals['protectedCount']} active run(s)"
    if totals["skippedCount"]:
        summary_line += f", ignored {totals['skippedCount']} non-run entry(ies)"
    lines.append("")
    lines.append(summary_line + ".")
    return "\n".join(lines)


def run_frozen_web_verification(root: Path, destination: Path, name: str, artifacts: Path) -> int:
    root = root.expanduser().resolve()
    snapshot_parent = destination.expanduser()
    if not snapshot_parent.is_absolute():
        snapshot_parent = root / snapshot_parent
    snapshot = create_snapshot(root, snapshot_parent, name, dry_run=False)
    if snapshot is None:
        raise BaselineError("Could not create a source snapshot for web verification.")

    source, manifest = _load_manifest(snapshot)
    ui_qa_source_hash = compute_ui_qa_source_hash(source, manifest)

    artifact_root = artifacts.expanduser()
    if not artifact_root.is_absolute():
        artifact_root = root / artifact_root
    artifact_root = artifact_root.resolve() / snapshot.name
    artifact_root.mkdir(parents=True, exist_ok=False)
    print(f"Frozen web QA artifacts: {artifact_root}")
    print(f"Frozen web QA source hash: {ui_qa_source_hash}")
    return run_baseline(
        snapshot,
        ["npm", "run", "verify:web"],
        extra_environment={
            "UI_QA_RUNS_DIR": str(artifact_root),
            "UI_QA_LEASES_DIR": str((root / "work/ui-qa/.port-leases").resolve()),
            "UI_QA_SOURCE_HASH": ui_qa_source_hash,
        },
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Capture a complete working-tree baseline and verify it before replaying commands."
    )
    subparsers = parser.add_subparsers(dest="action", required=True)

    snapshot_parser = subparsers.add_parser("snapshot", help="capture the current working tree")
    snapshot_parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    snapshot_parser.add_argument("--destination", type=Path, default=Path("work/task-snapshots"))
    snapshot_parser.add_argument("--name", help="short label appended to a UTC timestamp")
    snapshot_parser.add_argument("--dry-run", action="store_true", help="show the inventory without copying files")

    verify_parser = subparsers.add_parser("verify", help="check source hashes and runtime versions")
    verify_parser.add_argument("snapshot", type=Path)

    run_parser = subparsers.add_parser("run", help="verify a snapshot, then run a command in a temporary copy")
    run_parser.add_argument("snapshot", type=Path)
    run_parser.add_argument("command", nargs=argparse.REMAINDER, help="command and arguments after --")

    frozen_parser = subparsers.add_parser(
        "verify-web", help="run the complete web verification against a stable source snapshot"
    )
    frozen_parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    frozen_parser.add_argument("--destination", type=Path, default=Path("work/task-snapshots"))
    frozen_parser.add_argument("--name", default="verify-web", help="short label for the source snapshot")
    frozen_parser.add_argument("--artifacts", type=Path, default=Path("work/ui-qa/frozen-runs"))

    prune_parser = subparsers.add_parser(
        "prune", help="safely prune old timestamped test/QA runs and task snapshots under work/"
    )
    prune_parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    prune_parser.add_argument("--keep", type=int, default=DEFAULT_PRUNE_KEEP, help="newest runs to keep per target")
    prune_parser.add_argument("--max-age-days", type=float, default=None, help="only prune runs older than D days")
    prune_parser.add_argument(
        "--target",
        action="append",
        dest="targets",
        choices=[target_id for target_id, _ in PRUNE_ALLOWLISTED_TARGETS],
        help="limit pruning to specific allowlisted target(s)",
    )
    prune_parser.add_argument("--dry-run", action="store_true", help="preview without deleting anything")
    prune_parser.add_argument("--json", action="store_true", help="print machine-readable JSON summary")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    try:
        if args.action == "snapshot":
            create_snapshot(args.root, args.destination, args.name, args.dry_run)
            return 0
        if args.action == "verify":
            summary = verify_snapshot(args.snapshot)
            print(
                f"Snapshot verified: {summary['file_count']} files, {summary['directory_count']} directories; "
                f"Python {summary['runtime']['python']['version']}; "
                f"Node.js {summary['runtime']['node']['version'] if summary['runtime']['node'] else 'not found'}."
            )
            return 0
        if args.action == "run":
            command = list(args.command)
            if command and command[0] == "--":
                command.pop(0)
            return run_baseline(args.snapshot, command)
        if args.action == "verify-web":
            return run_frozen_web_verification(args.root, args.destination, args.name, args.artifacts)
        if args.action == "prune":
            report = prune_test_artifacts(
                args.root,
                dry_run=args.dry_run,
                keep=args.keep,
                max_age_days=args.max_age_days,
                targets=args.targets,
            )
            if args.json:
                print(json.dumps(report, ensure_ascii=False, indent=2))
            else:
                print(_format_prune_summary(report))
            return 0
        parser.error(f"Unknown action: {args.action}")
    except (BaselineError, OSError, json.JSONDecodeError) as exc:
        print(f"task-baseline: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
