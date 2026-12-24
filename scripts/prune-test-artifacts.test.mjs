import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  formatSummaryText,
  parseArgs,
  parseTimestampedDirName,
  pruneTestArtifacts,
} from "./prune-test-artifacts.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(projectRoot, "scripts", "prune-test-artifacts.mjs");

async function createRunDir(parentDir, name, files = { "log.txt": "x".repeat(128) }) {
  const dir = path.join(parentDir, name);
  await mkdir(dir, { recursive: true });
  for (const [relativeFile, content] of Object.entries(files)) {
    const target = path.join(dir, relativeFile);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return dir;
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], { cwd: projectRoot });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test("parseTimestampedDirName validates real UTC run/snapshot timestamps and rejects arbitrary names", () => {
  assert.ok(parseTimestampedDirName("20261224T051422165Z-57060-ec3ed85d") !== null);
  assert.ok(parseTimestampedDirName("20261224T051553Z-verify-web") !== null);
  assert.ok(parseTimestampedDirName("20261224T051356Z-016a2266a089") !== null);
  assert.equal(parseTimestampedDirName("vocab_mvp.sqlite"), null);
  assert.equal(parseTimestampedDirName("manual-backup"), null);
  assert.equal(parseTimestampedDirName(".20261224T051553Z-verify-web.tmp-123"), null);
  assert.equal(parseTimestampedDirName("20260230T000000Z-impossible-date"), null);
  assert.equal(parseTimestampedDirName("20261301T000000Z-bad-month"), null);
});

test("dry-run previews reclaimable runs and bytes without deleting anything", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "prune-dry-run-"));
  try {
    const runsDir = path.join(tmpRoot, "work", "ui-qa", "runs");
    const runNames = [
      "20261220T010000000Z-100-aaaaaaaa",
      "20261221T010000000Z-101-bbbbbbbb",
      "20261222T010000000Z-102-cccccccc",
      "20261223T010000000Z-103-dddddddd",
      "20261224T010000000Z-104-eeeeeeee",
    ];
    for (const name of runNames) {
      await createRunDir(runsDir, name, { "report/index.html": "a".repeat(200) });
    }

    const report = await pruneTestArtifacts({
      repoRoot: tmpRoot,
      dryRun: true,
      keep: 2,
      isProcessAlive: () => false,
    });

    assert.equal(report.dryRun, true);
    assert.equal(report.totals.keptCount, 2);
    assert.equal(report.totals.prunedCount, 3);
    assert.equal(report.totals.reclaimedBytes, 600);
    assert.equal(report.totals.keptBytes, 400);

    // Every directory must still exist after dry-run.
    for (const name of runNames) {
      assert.equal(existsSync(path.join(runsDir, name)), true);
    }

    const text = formatSummaryText(report);
    assert.match(text, /DRY RUN/);
    assert.match(text, /Would reclaim 600 B/);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test("keep-newest-N and max-age-days retain newest runs and young runs while deleting older overflow", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "prune-keep-age-"));
  try {
    const perfDir = path.join(tmpRoot, "work", "performance", "runs");
    const runs = [
      "20261201T000000Z-oldest",
      "20261210T000000Z-old",
      "20261222T000000Z-recent-1",
      "20261223T000000Z-recent-2",
      "20261224T000000Z-newest",
    ];
    for (const name of runs) {
      await createRunDir(perfDir, name, { "metadata.json": "m".repeat(100) });
    }

    const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
    const report = await pruneTestArtifacts({
      repoRoot: tmpRoot,
      dryRun: false,
      keep: 2,
      maxAgeDays: 5,
      nowMs,
      isProcessAlive: () => false,
    });

    const perfTarget = report.targets.find((target) => target.id === "performance-runs");
    assert.ok(perfTarget);
    // Newest 2 kept by keep window, Dec 22 kept by max-age-days (2.5 <= 5), Dec 10 and Dec 1 pruned.
    assert.deepEqual(
      perfTarget.kept.map((item) => item.name),
      ["20261224T000000Z-newest", "20261223T000000Z-recent-2", "20261222T000000Z-recent-1"],
    );
    assert.deepEqual(
      perfTarget.pruned.map((item) => item.name),
      ["20261210T000000Z-old", "20261201T000000Z-oldest"],
    );
    assert.equal(existsSync(path.join(perfDir, "20261224T000000Z-newest")), true);
    assert.equal(existsSync(path.join(perfDir, "20261223T000000Z-recent-2")), true);
    assert.equal(existsSync(path.join(perfDir, "20261222T000000Z-recent-1")), true);
    assert.equal(existsSync(path.join(perfDir, "20261210T000000Z-old")), false);
    assert.equal(existsSync(path.join(perfDir, "20261201T000000Z-oldest")), false);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test("protects active port-lease runs, frozen-run parents, and matching snapshots while pruning dead-PID runs", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "prune-leases-"));
  try {
    const uiRunsDir = path.join(tmpRoot, "work", "ui-qa", "runs");
    const frozenDir = path.join(tmpRoot, "work", "ui-qa", "frozen-runs");
    const snapshotsDir = path.join(tmpRoot, "work", "task-snapshots");
    const leasesDir = path.join(tmpRoot, "work", "ui-qa", ".port-leases");
    await mkdir(leasesDir, { recursive: true });

    const activeRunDir = await createRunDir(uiRunsDir, "20261201T000000000Z-4242-live1111");
    const staleRunDir = await createRunDir(uiRunsDir, "20261202T000000000Z-9999-dead2222");
    await createRunDir(uiRunsDir, "20261224T000000000Z-5555-new33333");

    const frozenSnapName = "20261201T010000Z-verify-web";
    const activeFrozenChild = await createRunDir(
      path.join(frozenDir, frozenSnapName),
      "20261201T010005000Z-7777-froz4444",
    );
    await createRunDir(frozenDir, "20261224T010000Z-verify-web");
    await createRunDir(snapshotsDir, frozenSnapName);
    await createRunDir(snapshotsDir, "20261202T010000Z-old-snapshot");
    await createRunDir(snapshotsDir, "20261224T010000Z-newest-snapshot");

    // Live lease for direct UI run (pid 4242)
    await writeFile(
      path.join(leasesDir, "55001.json"),
      JSON.stringify({ runId: "20261201T000000000Z-4242-live1111", pid: 4242, role: "api", port: 55001, runDir: activeRunDir }),
    );
    // Dead lease (pid 9999)
    await writeFile(
      path.join(leasesDir, "55002.json"),
      JSON.stringify({ runId: "20261202T000000000Z-9999-dead2222", pid: 9999, role: "web", port: 55002, runDir: staleRunDir }),
    );
    // Live lease for nested frozen run (pid 7777)
    await writeFile(
      path.join(leasesDir, "55003.json"),
      JSON.stringify({ runId: "20261201T010005000Z-7777-froz4444", pid: 7777, role: "api", port: 55003, runDir: activeFrozenChild }),
    );

    const alivePids = new Set([4242, 7777]);
    const report = await pruneTestArtifacts({
      repoRoot: tmpRoot,
      dryRun: false,
      keep: 1,
      isProcessAlive: (pid) => alivePids.has(pid),
    });

    assert.equal(report.activeLeases.length, 2);
    assert.equal(report.staleLeaseCount, 1);
    assert.equal(report.totals.protectedCount, 3);

    // Active direct run, active frozen-run container, and its backing snapshot MUST survive.
    assert.equal(existsSync(activeRunDir), true);
    assert.equal(existsSync(path.join(frozenDir, frozenSnapName)), true);
    assert.equal(existsSync(path.join(snapshotsDir, frozenSnapName)), true);

    // Stale-PID run and old unreferenced snapshot MUST be pruned.
    assert.equal(existsSync(staleRunDir), false);
    assert.equal(existsSync(path.join(snapshotsDir, "20261202T010000Z-old-snapshot")), false);

    // Lease files themselves are never deleted by the pruner.
    assert.equal(existsSync(path.join(leasesDir, "55002.json")), true);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test("fails safe when a port-lease file is unreadable or corrupt", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "prune-corrupt-lease-"));
  try {
    const uiRunsDir = path.join(tmpRoot, "work", "ui-qa", "runs");
    const leasesDir = path.join(tmpRoot, "work", "ui-qa", ".port-leases");
    await mkdir(leasesDir, { recursive: true });
    const oldRun = await createRunDir(uiRunsDir, "20261201T000000000Z-100-old11111");
    await createRunDir(uiRunsDir, "20261224T000000000Z-101-new22222");
    await writeFile(path.join(leasesDir, "56000.json"), "{truncated");

    const report = await pruneTestArtifacts({
      repoRoot: tmpRoot,
      dryRun: false,
      keep: 0,
      isProcessAlive: () => false,
    });

    assert.equal(report.warnings.length, 1);
    assert.equal(existsSync(oldRun), true);
    assert.equal(report.totals.prunedCount, 0);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test("never touches user databases, caches, profile files, non-timestamped folders, or symlinks", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "prune-safety-"));
  const externalDir = await mkdtemp(path.join(os.tmpdir(), "prune-external-"));
  try {
    const workDir = path.join(tmpRoot, "work");
    const runsDir = path.join(workDir, "ui-qa", "runs");
    const perfDir = path.join(workDir, "performance");
    const mobileDir = path.join(workDir, "mobile");
    const pronDir = path.join(workDir, "pronunciation-audio");
    await mkdir(runsDir, { recursive: true });
    await mkdir(perfDir, { recursive: true });
    await mkdir(mobileDir, { recursive: true });
    await mkdir(pronDir, { recursive: true });

    // Critical user data & caches directly inside work/
    const protectedFiles = [
      path.join(workDir, "vocab_mvp.sqlite"),
      path.join(workDir, "kaikki_wiktextract.jsonl.gz"),
      path.join(workDir, "local-profile.json"),
      path.join(pronDir, "sample.mp3"),
      path.join(perfDir, "api.json"),
      path.join(mobileDir, "runtime.bin"),
      // Non-timestamped items inside an allowlisted directory
      path.join(runsDir, "README.txt"),
      path.join(runsDir, "manual-keep", "important.txt"),
      path.join(runsDir, ".20261201T000000Z-staging.tmp-123", "partial.txt"),
      path.join(externalDir, "secret.txt"),
    ];
    for (const filePath of protectedFiles) {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, "precious");
    }

    // Symlink disguised with a valid timestamped directory name pointing outside work/
    const evilSymlink = path.join(runsDir, "20200101T000000Z-symlink-escape");
    await symlink(externalDir, evilSymlink);

    // One genuine old run to prune
    const prunableRun = await createRunDir(runsDir, "20200102T000000Z-old-run");

    const report = await pruneTestArtifacts({
      repoRoot: tmpRoot,
      dryRun: false,
      keep: 0,
      isProcessAlive: () => false,
    });

    assert.equal(report.totals.prunedCount, 1);
    assert.equal(existsSync(prunableRun), false);
    assert.equal(existsSync(evilSymlink), true);
    for (const filePath of protectedFiles) {
      assert.equal(existsSync(filePath), true, `Expected protected file to remain: ${filePath}`);
    }
    const uiTarget = report.targets.find((target) => target.id === "ui-qa-runs");
    assert.ok(uiTarget);
    assert.ok(uiTarget.skipped.some((entry) => entry.name === "20200101T000000Z-symlink-escape" && entry.reason === "symlink"));
    assert.ok(uiTarget.skipped.some((entry) => entry.name === "README.txt" && entry.reason === "not-a-directory"));
    assert.ok(uiTarget.skipped.some((entry) => entry.name === "manual-keep" && entry.reason === "non-timestamped-name"));
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
    await rm(externalDir, { recursive: true, force: true });
  }
});

test("CLI supports --root, --dry-run, --keep, and --json output and rejects invalid arguments", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "prune-cli-"));
  try {
    const snapshotsDir = path.join(tmpRoot, "work", "task-snapshots");
    await createRunDir(snapshotsDir, "20261220T000000Z-a");
    await createRunDir(snapshotsDir, "20261221T000000Z-b");
    await createRunDir(snapshotsDir, "20261222T000000Z-c");

    const result = await runCli(["--root", tmpRoot, "--dry-run", "--keep", "1", "--json"]);
    assert.equal(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.keep, 1);
    assert.equal(parsed.totals.prunedCount, 2);
    assert.equal(parsed.totals.keptCount, 1);

    const invalid = await runCli(["--keep", "-1"]);
    assert.notEqual(invalid.code, 0);
    assert.throws(() => parseArgs(["--max-age-days", "nope"]), /--max-age-days/);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
