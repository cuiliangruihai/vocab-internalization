"""Run performance verification and archive evidence for each invocation.

The package command ``npm run verify:performance`` uses this wrapper so that
logs and reports stay together under ``work/performance/runs/``.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import time
from typing import Callable, Sequence


@dataclass(frozen=True)
class Stage:
    name: str
    command: tuple[str, ...]
    report: str | None = None


STAGES = (
    Stage("build", ("npm", "run", "build")),
    Stage("bundle", ("node", "scripts/check-performance-bundle.mjs"), "bundle.json"),
    Stage("api", (sys.executable, "-m", "scripts.performance_report"), "api.json"),
    Stage(
        "browser-card",
        (
            "npm",
            "run",
            "test:ui",
            "--",
            "tests/ui/performance.spec.ts",
            "--grep",
            "答题后词卡可见延迟",
        ),
        "browser.json",
    ),
)

Runner = Callable[[Sequence[str], Path, Path, Path, dict[str, str] | None], int]

_BUILD_OR_TEST_COMMAND = re.compile(
    r"(?:npm(?:\.cmd)?\s+(?:run\s+)?(?:build|test(?:[:\w-]+)?|verify(?:[:\w-]+)?)"
    r"|python\s+-m\s+pytest|\bpytest\b|\bplaywright\s+test\b"
    r"|python(?:\d+(?:\.\d+)*)?\s+-m\s+scripts\.(?:performance_run|performance_report)\b"
    r"|\bvite\s+build\b|\btsc\b)",
    re.IGNORECASE,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _default_runner(
    command: Sequence[str],
    root: Path,
    stdout_path: Path,
    stderr_path: Path,
    env: dict[str, str] | None,
) -> int:
    with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
        try:
            completed = subprocess.run(command, cwd=root, stdout=stdout, stderr=stderr, env=env, check=False)
        except OSError as exc:
            stderr.write(f"Could not start {command[0]!r}: {exc}\n".encode("utf-8", errors="replace"))
            return 127
    return completed.returncode


def _git_state(root: Path) -> dict[str, object]:
    try:
        head_result = subprocess.run(
            ["git", "rev-parse", "--short=12", "HEAD"],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        status_result = subprocess.run(
            ["git", "status", "--porcelain=v1", "--untracked-files=normal"],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
        )
        head = head_result.stdout.strip() if head_result.returncode == 0 else "unknown"
        if status_result.returncode == 0:
            status_lines = [line for line in status_result.stdout.splitlines() if line.strip()]
            return {
                "head": head or "unknown",
                "dirty": bool(status_lines),
                "status_entries": status_lines,
            }
        return {
            "head": head or "unknown",
            "dirty": None,
            "status_entries": [],
            "status_error": status_result.stderr.strip() or "git status failed",
        }
    except OSError as exc:
        return {"head": "unknown", "dirty": None, "status_entries": [], "git_error": str(exc)}


def _new_run_directory(runs_root: Path, head: str) -> Path:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    safe_head = re.sub(r"[^A-Za-z0-9._-]", "", head)[:12] or "unknown"
    stem = f"{timestamp}-{safe_head}"
    runs_root.mkdir(parents=True, exist_ok=True)
    for suffix in range(1000):
        name = stem if suffix == 0 else f"{stem}-{suffix:03d}"
        path = runs_root / name
        try:
            path.mkdir()
            return path
        except FileExistsError:
            continue
    raise RuntimeError("Could not allocate a unique performance run directory")


ProcessEntry = tuple[int, int, str]
ProcessDetector = Callable[[], list[dict[str, object]]]


def _process_lineage(processes: Sequence[ProcessEntry], current_pid: int) -> set[int]:
    """Return this process and every parent PID present in the snapshot."""
    parent_by_pid = {pid: parent_pid for pid, parent_pid, _ in processes}
    excluded = {current_pid}
    cursor = current_pid
    while cursor in parent_by_pid:
        parent_pid = parent_by_pid[cursor]
        if parent_pid <= 0 or parent_pid in excluded:
            break
        excluded.add(parent_pid)
        cursor = parent_pid
    return excluded


def _read_process_table() -> list[ProcessEntry]:
    try:
        result = subprocess.run(
            ["ps", "-axo", "pid=,ppid=,command="],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return []
    if result.returncode != 0:
        return []

    processes = []
    for line in result.stdout.splitlines():
        fields = line.strip().split(None, 2)
        if len(fields) != 3:
            continue
        try:
            pid, parent_pid = int(fields[0]), int(fields[1])
        except ValueError:
            continue
        processes.append((pid, parent_pid, fields[2]))
    return processes


def _detect_build_or_test_processes(
    process_table: Sequence[ProcessEntry] | None = None,
    *,
    current_pid: int | None = None,
) -> list[dict[str, object]]:
    """Snapshot unrelated build/test commands, excluding this process lineage.

    ``process_table`` and ``current_pid`` are injectable for deterministic
    checks without relying on the host process list.
    """
    if process_table is None:
        if platform.system() == "Windows" or shutil.which("ps") is None:
            return []
        process_table = _read_process_table()
    current_pid = os.getpid() if current_pid is None else current_pid
    excluded_pids = _process_lineage(process_table, current_pid)
    processes: list[dict[str, object]] = []
    for pid, _parent_pid, command in process_table:
        if pid in excluded_pids or not _BUILD_OR_TEST_COMMAND.search(command):
            continue
        processes.append({"pid": pid, "command": command[:500]})
    return processes


def _write_metadata(directory: Path, metadata: dict[str, object]) -> None:
    temporary = directory / "metadata.json.tmp"
    temporary.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(directory / "metadata.json")


def run_performance(
    root: Path,
    *,
    skip_build: bool = False,
    runner: Runner = _default_runner,
    process_detector: ProcessDetector = _detect_build_or_test_processes,
) -> tuple[int, Path, dict[str, object]]:
    """Execute the stages and return ``(exit_code, archive_dir, metadata)``.

    ``runner`` is injectable so orchestration and output isolation can be
    checked without invoking npm, Vite, or the API benchmark.
    """
    root = root.resolve()
    reports_root = root / "work" / "performance" / "runs"
    git_state = _git_state(root)
    started_at = _utc_now()
    archive_dir = _new_run_directory(reports_root, str(git_state["head"]))
    metadata: dict[str, object] = {
        "started_at": started_at,
        "ended_at": None,
        "head": git_state["head"],
        "working_tree_dirty": git_state["dirty"],
        "working_tree_status": git_state["status_entries"],
        "git_error": git_state.get("git_error") or git_state.get("status_error"),
        "platform": platform.platform(),
        "python": sys.version.split()[0],
        "skip_build": skip_build,
        "concurrent_process_checks": [],
        "concurrent_contention": [],
        "stages": [],
        "result": "running",
    }
    _write_metadata(archive_dir, metadata)

    stages: list[dict[str, object]] = []
    failure_seen = False
    contention_events: list[dict[str, object]] = []
    orchestration_error: str | None = None
    try:
        for stage_index, stage in enumerate(STAGES):
            stage_record: dict[str, object] = {
                "name": stage.name,
                "command": list(stage.command),
                "status": "pending",
            }
            stages.append(stage_record)
            metadata["stages"] = stages

            if stage.name == "build" and skip_build:
                stage_record.update({"status": "skipped", "reason": "--skip-build"})
                _write_metadata(archive_dir, metadata)
                continue
            if failure_seen:
                stage_record.update({"status": "skipped", "reason": "previous stage failed"})
                _write_metadata(archive_dir, metadata)
                continue

            log_stem = f"{stage_index + 1:02d}-{stage.name}"
            stdout_path = archive_dir / f"{log_stem}.stdout.log"
            stderr_path = archive_dir / f"{log_stem}.stderr.log"
            stage_started_at = _utc_now()
            monotonic_started = time.monotonic()
            running_before = process_detector()
            checks = metadata["concurrent_process_checks"]
            assert isinstance(checks, list)
            checks.append({"stage": stage.name, "when": "before", "processes": running_before})
            if running_before:
                contention_events.append({"stage": stage.name, "when": "before", "processes": running_before})
                metadata["concurrent_contention"] = contention_events
            stage_record.update({
                "status": "running",
                "started_at": stage_started_at,
                "concurrent_processes_before": running_before,
                "stdout_log": stdout_path.name,
                "stderr_log": stderr_path.name,
            })
            _write_metadata(archive_dir, metadata)

            try:
                stage_env = None
                if stage.report:
                    stage_env = os.environ.copy()
                    stage_env["LEARN_ENGLISH_PERFORMANCE_OUTPUT_DIR"] = str(archive_dir)
                return_code = runner(stage.command, root, stdout_path, stderr_path, stage_env)
            except Exception as exc:  # keep a useful archive even if an injected runner fails
                return_code = 127
                stderr_path.write_text(f"Runner error: {type(exc).__name__}: {exc}\n", encoding="utf-8")
            stage_ended_at = _utc_now()
            running_after = process_detector()
            checks.append({"stage": stage.name, "when": "after", "processes": running_after})
            if running_after:
                contention_events.append({"stage": stage.name, "when": "after", "processes": running_after})
                metadata["concurrent_contention"] = contention_events
            stage_record.update({
                "status": "passed" if return_code == 0 else "failed",
                "exit_code": return_code,
                "ended_at": stage_ended_at,
                "duration_seconds": round(time.monotonic() - monotonic_started, 3),
                "concurrent_processes_after": running_after,
            })

            if stage.report:
                report_path = archive_dir / stage.report
                if report_path.is_file():
                    stage_record["report_archive"] = stage.report
                    try:
                        report_data = json.loads(report_path.read_text(encoding="utf-8"))
                        if stage.name == "api":
                            scenario = report_data.get("concurrent_practice_submission", {})
                            stage_record["performance_summary"] = {
                                "submit_response_p95_ms": scenario.get("submit_response_p95_ms"),
                                "word_card_data_ready_p95_ms": scenario.get("word_card_data_ready_p95_ms"),
                                "translation_cpu_overlap_min_ms": scenario.get("translation", {}).get("cpu_overlap_min_ms"),
                            }
                        elif stage.name == "browser-card":
                            stage_record["performance_summary"] = {
                                "answer_to_word_card_visible_p95_ms": report_data.get("answer_to_word_card_visible_p95_ms"),
                                "samples": report_data.get("samples"),
                            }
                    except (OSError, json.JSONDecodeError):
                        stage_record["performance_summary_error"] = "could not parse archived JSON report"
                else:
                    stage_record["report_archive"] = None
                    if return_code == 0:
                        stage_record["report_archive_error"] = (
                            f"expected report was not generated at {report_path}"
                        )
                        return_code = 1
                        stage_record.update({"status": "failed", "exit_code": return_code})

            if return_code != 0:
                failure_seen = True
            _write_metadata(archive_dir, metadata)

    except Exception as exc:
        failure_seen = True
        orchestration_error = f"{type(exc).__name__}: {exc}"
        metadata["orchestration_error"] = orchestration_error
        if stages and stages[-1].get("status") == "running":
            stages[-1].update({"status": "failed", "orchestration_error": orchestration_error})
    finally:
        metadata["ended_at"] = _utc_now()
        metadata["verification_failed"] = failure_seen
        metadata["result"] = (
            "inconclusive" if contention_events else "failed" if failure_seen else "passed"
        )
        _write_metadata(archive_dir, metadata)

    exit_code = 2 if contention_events else 1 if failure_seen else 0
    return exit_code, archive_dir, metadata


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run performance checks sequentially and archive logs and reports per invocation."
    )
    parser.add_argument(
        "--skip-build",
        action="store_true",
        help="skip npm run build and reuse the existing dist/ output",
    )
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parent.parent
    exit_code, archive_dir, metadata = run_performance(root, skip_build=args.skip_build)
    print(f"Performance run {metadata['result']}: {archive_dir}")
    for stage in metadata["stages"]:
        print(f"  {stage['name']}: {stage['status']}" + (
            f" (exit {stage['exit_code']})" if "exit_code" in stage else ""
        ))
        summary = stage.get("performance_summary")
        if isinstance(summary, dict):
            for name, value in summary.items():
                if value is not None:
                    print(f"    {name}: {value}")
    if metadata["result"] == "inconclusive":
        print(
            "INCONCLUSIVE: concurrent build/test work was active at a stage boundary. "
            "Measurements and logs are retained, but do not treat this run as a clean performance result.",
            file=sys.stderr,
        )
        for event in metadata["concurrent_contention"]:
            commands = "; ".join(str(process["command"]) for process in event["processes"])
            print(f"  {event['stage']} {event['when']} boundary: {commands}", file=sys.stderr)
    if metadata.get("verification_failed"):
        failed = [stage["name"] for stage in metadata["stages"] if stage["status"] == "failed"]
        print(
            f"Failed stage(s): {', '.join(failed) or 'orchestration'}; logs and available reports are preserved in {archive_dir}.",
            file=sys.stderr,
        )
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
