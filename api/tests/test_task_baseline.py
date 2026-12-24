from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
from unittest.mock import patch

from scripts import task_baseline
from scripts.task_baseline import (
    compute_ui_qa_source_hash,
    create_snapshot,
    prune_test_artifacts,
    run_frozen_web_verification,
    verify_snapshot,
)


def test_snapshot_retains_authored_pdf_fixtures_and_excludes_private_materials(tmp_path):
    root = tmp_path / "project"
    fixtures = root / "mobile/tests/fixtures"
    fixtures.mkdir(parents=True)
    (root / "package.json").write_text('{"name":"snapshot-fixture"}')
    repository = Path(__file__).resolve().parents[2]
    names = ["exam-mobile.pdf", "exam-scanned.pdf", "exam-many.pdf", "answer-key.pdf"]
    for name in names:
        (fixtures / name).write_bytes((repository / "mobile/tests/fixtures" / name).read_bytes())
    (fixtures / "private.pdf").write_bytes(b"private material")
    (root / "exam-mobile.pdf").write_bytes(b"private exam with the same name")
    (root / ".env").write_text("SECRET=private")
    (root / "personal.sqlite").write_bytes(b"private database")
    (root / "work").mkdir()

    snapshot = create_snapshot(root, root / "work/task-snapshots", "fixture-test", False)
    verify_snapshot(snapshot, check_runtime=False)
    source = snapshot / "source"
    for name in names:
        assert (source / "mobile/tests/fixtures" / name).read_bytes() == (fixtures / name).read_bytes()
    for relative in ["mobile/tests/fixtures/private.pdf", "exam-mobile.pdf", ".env", "personal.sqlite"]:
        assert not (source / relative).exists()


def test_compute_ui_qa_source_hash_matches_ui_evidence_cjs(tmp_path):
    root = tmp_path / "repo"
    (root / "src").mkdir(parents=True)
    (root / "api").mkdir(parents=True)
    (root / "docs").mkdir(parents=True)
    (root / "work").mkdir(parents=True)
    (root / "package.json").write_text('{"name":"hash-parity"}\n', encoding="utf-8")
    (root / "src" / "app.ts").write_text("export const x = 1;\n", encoding="utf-8")
    (root / "api" / "main.py").write_text("app = object()\n", encoding="utf-8")
    # docs/ is NOT in SOURCE_HASH_PATHS and must not affect the hash.
    (root / "docs" / "notes.md").write_text("ignored by source hash\n", encoding="utf-8")

    snapshot = create_snapshot(root, root / "work/task-snapshots", "hash-check", False)
    assert snapshot is not None
    source, manifest = task_baseline._load_manifest(snapshot)
    py_hash = compute_ui_qa_source_hash(source, manifest)
    assert re.fullmatch(r"[0-9a-f]{64}", py_hash)

    # Prepare a local git index in the snapshot source copy just like run_baseline() does,
    # then compare against scripts/ui-evidence.cjs sourceHash() directly via Node.
    task_baseline._prepare_local_git_index(source)
    evidence_script = Path(__file__).resolve().parents[2] / "scripts" / "ui-evidence.cjs"
    completed = subprocess.run(
        [
            "node",
            "-e",
            "const { sourceHash } = require(process.argv[1]); console.log(sourceHash(process.argv[2]));",
            str(evidence_script),
            str(source),
        ],
        env={"PATH": subprocess.os.environ.get("PATH", "")},
        capture_output=True,
        text=True,
        check=True,
    )
    js_hash = completed.stdout.strip()
    assert py_hash == js_hash


def test_run_frozen_web_verification_injects_precomputed_ui_qa_source_hash(tmp_path):
    root = tmp_path / "repo"
    (root / "src").mkdir(parents=True)
    (root / "work").mkdir(parents=True)
    (root / "package.json").write_text('{"name":"frozen-hash"}\n', encoding="utf-8")
    (root / "src" / "index.ts").write_text("export const ok = true;\n", encoding="utf-8")

    captured: dict[str, object] = {}

    def fake_run_baseline(snapshot, command, *, extra_environment=None):
        captured["snapshot"] = snapshot
        captured["command"] = list(command)
        captured["extra_environment"] = dict(extra_environment or {})
        return 0

    with patch.object(task_baseline, "run_baseline", side_effect=fake_run_baseline):
        exit_code = run_frozen_web_verification(
            root,
            Path("work/task-snapshots"),
            "verify-web",
            Path("work/ui-qa/frozen-runs"),
        )

    assert exit_code == 0
    assert captured["command"] == ["npm", "run", "verify:web"]
    env = captured["extra_environment"]
    assert isinstance(env, dict)
    assert re.fullmatch(r"[0-9a-f]{64}", env["UI_QA_SOURCE_HASH"])
    source, manifest = task_baseline._load_manifest(captured["snapshot"])
    assert env["UI_QA_SOURCE_HASH"] == compute_ui_qa_source_hash(source, manifest)


def test_prune_subcommand_and_api_protect_active_leases_and_user_data(tmp_path, capsys):
    root = tmp_path / "repo"
    work = root / "work"
    runs = work / "ui-qa" / "runs"
    snapshots = work / "task-snapshots"
    leases = work / "ui-qa" / ".port-leases"
    for folder in (runs, snapshots, leases):
        folder.mkdir(parents=True)

    (work / "vocab_mvp.sqlite").write_bytes(b"user-db")
    (work / "local-profile.json").write_text("{}", encoding="utf-8")
    (runs / "keep-notes.txt").write_text("do not delete", encoding="utf-8")

    active_run = runs / "20261201T000000000Z-1234-live0001"
    stale_run = runs / "20261202T000000000Z-5678-dead0002"
    newest_run = runs / "20261224T000000000Z-9999-new00003"
    for run_dir in (active_run, stale_run, newest_run):
        run_dir.mkdir()
        (run_dir / "data.bin").write_bytes(b"x" * 256)

    (leases / "55100.json").write_text(
        json.dumps({"runId": active_run.name, "pid": 1234, "role": "api", "port": 55100, "runDir": str(active_run)}),
        encoding="utf-8",
    )

    for snap_name in ("20261201T000000Z-old", "20261223T000000Z-recent", "20261224T000000Z-newest"):
        snap_dir = snapshots / snap_name
        snap_dir.mkdir()
        (snap_dir / "task-baseline.json").write_text("{}\n", encoding="utf-8")

    now_ts = datetime(2026, 12, 24, 12, 0, 0, tzinfo=timezone.utc).timestamp()

    # Dry-run leaves everything intact.
    dry_report = prune_test_artifacts(
        root,
        dry_run=True,
        keep=1,
        max_age_days=5,
        is_process_alive=lambda pid: pid == 1234,
        now_ts=now_ts,
    )
    assert dry_report["totals"]["prunedCount"] == 2
    assert dry_report["totals"]["protectedCount"] == 1
    assert stale_run.exists()
    assert (snapshots / "20261201T000000Z-old").exists()

    # Real prune removes only old unreferenced runs while protecting active lease, young runs, and user data.
    real_report = prune_test_artifacts(
        root,
        dry_run=False,
        keep=1,
        max_age_days=5,
        is_process_alive=lambda pid: pid == 1234,
        now_ts=now_ts,
    )
    assert real_report["totals"]["prunedCount"] == 2
    assert active_run.exists()
    assert newest_run.exists()
    assert not stale_run.exists()
    assert (snapshots / "20261224T000000Z-newest").exists()
    assert (snapshots / "20261223T000000Z-recent").exists()
    assert not (snapshots / "20261201T000000Z-old").exists()
    assert (work / "vocab_mvp.sqlite").exists()
    assert (work / "local-profile.json").exists()
    assert (runs / "keep-notes.txt").exists()

    # CLI JSON subcommand works end-to-end.
    rc = task_baseline.main(["prune", "--root", str(root), "--dry-run", "--keep", "1", "--json"])
    assert rc == 0
    cli_payload = json.loads(capsys.readouterr().out)
    assert cli_payload["dryRun"] is True
    assert cli_payload["keep"] == 1
