import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_KEEP = 3;

export const ALLOWLISTED_TARGETS = Object.freeze([
  Object.freeze({ id: "ui-qa-runs", relativePath: path.join("work", "ui-qa", "runs") }),
  Object.freeze({ id: "ui-qa-frozen-runs", relativePath: path.join("work", "ui-qa", "frozen-runs") }),
  Object.freeze({ id: "task-snapshots", relativePath: path.join("work", "task-snapshots") }),
  Object.freeze({ id: "performance-runs", relativePath: path.join("work", "performance", "runs") }),
]);

const TARGET_IDS = new Set(ALLOWLISTED_TARGETS.map((target) => target.id));
const TIMESTAMPED_DIR_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})?Z(?:-[A-Za-z0-9._-]+)?$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseTimestampedDirName(name) {
  const match = TIMESTAMPED_DIR_RE.exec(name);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millisecond = match[7] ? Number(match[7]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const timestampMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const check = new Date(timestampMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }
  return timestampMs;
}

export function defaultIsProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error && error.code === "EPERM") return true;
    if (error && error.code === "ESRCH") return false;
    return true;
  }
}

function isPathWithinOrEqual(candidate, target) {
  const relative = path.relative(target, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function isStrictlyWithin(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function safeRealpath(targetPath) {
  try {
    return await realpath(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export async function inspectActiveLeases(
  repoRoot,
  {
    leasesDir = path.join(repoRoot, "work", "ui-qa", ".port-leases"),
    isProcessAlive = defaultIsProcessAlive,
  } = {},
) {
  const resolvedLeasesDir = path.resolve(leasesDir);
  const activeLeases = [];
  const staleLeases = [];
  const protectedPaths = new Set();
  const protectedRunIds = new Set();
  const warnings = [];
  let protectAllUiQa = false;

  let entries;
  try {
    entries = await readdir(resolvedLeasesDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { activeLeases, staleLeases, protectedPaths, protectedRunIds, protectAllUiQa, warnings };
    }
    throw error;
  }

  const frozenRunsRoot = await safeRealpath(path.join(repoRoot, "work", "ui-qa", "frozen-runs"));
  const snapshotsRoot = await safeRealpath(path.join(repoRoot, "work", "task-snapshots"));

  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    const leasePath = path.join(resolvedLeasesDir, entry.name);
    let record;
    try {
      const raw = await readFile(leasePath, "utf8");
      record = JSON.parse(raw);
    } catch (error) {
      protectAllUiQa = true;
      warnings.push(`Unreadable lease ${leasePath} (${error.message}); protecting UI QA runs for safety.`);
      continue;
    }

    const pid = record?.pid;
    if (!Number.isInteger(pid) || pid <= 0) {
      protectAllUiQa = true;
      warnings.push(`Lease ${leasePath} has invalid pid ${JSON.stringify(pid)}; protecting UI QA runs for safety.`);
      continue;
    }

    const alive = Boolean(await isProcessAlive(pid));
    const leaseInfo = {
      leaseFile: leasePath,
      pid,
      port: record.port ?? null,
      role: record.role ?? null,
      runId: typeof record.runId === "string" ? record.runId : null,
      runDir: typeof record.runDir === "string" ? record.runDir : null,
    };

    if (!alive) {
      staleLeases.push(leaseInfo);
      continue;
    }

    activeLeases.push(leaseInfo);
    if (leaseInfo.runId) {
      protectedRunIds.add(leaseInfo.runId);
    }
    if (leaseInfo.runDir) {
      const resolvedRunDir = await safeRealpath(path.resolve(repoRoot, leaseInfo.runDir));
      protectedPaths.add(resolvedRunDir);
      // If a live lease points inside work/ui-qa/frozen-runs/<snapshot>/<runId>,
      // protect both the frozen-runs/<snapshot> container and task-snapshots/<snapshot>.
      const relToFrozen = path.relative(frozenRunsRoot, resolvedRunDir);
      if (relToFrozen && !relToFrozen.startsWith("..") && !path.isAbsolute(relToFrozen)) {
        const snapshotName = relToFrozen.split(path.sep)[0];
        if (snapshotName) {
          protectedPaths.add(path.join(frozenRunsRoot, snapshotName));
          protectedPaths.add(path.join(snapshotsRoot, snapshotName));
        }
      }
    } else {
      protectAllUiQa = true;
      warnings.push(`Active lease ${leasePath} (pid ${pid}) is missing runDir; protecting UI QA runs for safety.`);
    }
  }

  return { activeLeases, staleLeases, protectedPaths, protectedRunIds, protectAllUiQa, warnings };
}

function isProtectedByLease(targetId, entryName, realEntryPath, leaseState) {
  if (leaseState.protectAllUiQa && (targetId === "ui-qa-runs" || targetId === "ui-qa-frozen-runs")) {
    return "unverified-lease";
  }
  if (leaseState.protectedRunIds.has(entryName)) {
    return "active-lease";
  }
  for (const protectedPath of leaseState.protectedPaths) {
    if (isPathWithinOrEqual(protectedPath, realEntryPath) || isPathWithinOrEqual(realEntryPath, protectedPath)) {
      return "active-lease";
    }
  }
  return null;
}

async function measureDirectoryTree(dirPath) {
  let bytes = 0;
  let fileCount = 0;
  const stack = [dirPath];

  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "EACCES")) continue;
      throw error;
    }
    for (const entry of entries) {
      const childPath = path.join(current, entry.name);
      let stats;
      try {
        stats = await lstat(childPath);
      } catch (error) {
        if (error && error.code === "ENOENT") continue;
        throw error;
      }
      if (stats.isSymbolicLink()) {
        bytes += stats.size;
        fileCount += 1;
      } else if (stats.isDirectory()) {
        stack.push(childPath);
      } else {
        bytes += stats.size;
        fileCount += 1;
      }
    }
  }

  return { bytes, fileCount };
}

export async function pruneTestArtifacts({
  repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  dryRun = false,
  keep = DEFAULT_KEEP,
  maxAgeDays = null,
  targets = null,
  leasesDir = undefined,
  isProcessAlive = defaultIsProcessAlive,
  nowMs = Date.now(),
} = {}) {
  if (!Number.isInteger(keep) || keep < 0) {
    throw new Error(`Invalid --keep value: ${keep}. Expected a non-negative integer.`);
  }
  if (maxAgeDays !== null && (!Number.isFinite(maxAgeDays) || maxAgeDays < 0)) {
    throw new Error(`Invalid --max-age-days value: ${maxAgeDays}. Expected a non-negative number.`);
  }

  const selectedTargets = targets && targets.length > 0
    ? ALLOWLISTED_TARGETS.filter((target) => targets.includes(target.id))
    : ALLOWLISTED_TARGETS;

  if (targets && targets.length > 0) {
    const unknown = targets.filter((id) => !TARGET_IDS.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown target(s): ${unknown.join(", ")}. Allowed targets: ${ALLOWLISTED_TARGETS.map((t) => t.id).join(", ")}.`,
      );
    }
  }

  const resolvedRoot = await safeRealpath(path.resolve(repoRoot));
  const resolvedWorkRoot = await safeRealpath(path.join(resolvedRoot, "work"));
  const leaseState = await inspectActiveLeases(resolvedRoot, {
    leasesDir: leasesDir ?? path.join(resolvedRoot, "work", "ui-qa", ".port-leases"),
    isProcessAlive,
  });

  const targetSummaries = [];
  let totalPrunedCount = 0;
  let totalKeptCount = 0;
  let totalProtectedCount = 0;
  let totalSkippedCount = 0;
  let totalReclaimedBytes = 0;
  let totalKeptBytes = 0;

  for (const target of selectedTargets) {
    const targetPath = path.join(resolvedRoot, target.relativePath);
    const summary = {
      id: target.id,
      relativePath: target.relativePath,
      path: targetPath,
      exists: false,
      kept: [],
      pruned: [],
      skipped: [],
      reclaimedBytes: 0,
      keptBytes: 0,
    };

    let targetStat;
    try {
      targetStat = await lstat(targetPath);
    } catch (error) {
      if (error && error.code === "ENOENT") {
        targetSummaries.push(summary);
        continue;
      }
      throw error;
    }

    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      summary.skipped.push({
        name: path.basename(targetPath),
        path: targetPath,
        reason: targetStat.isSymbolicLink() ? "target-is-symlink" : "target-not-directory",
      });
      totalSkippedCount += 1;
      targetSummaries.push(summary);
      continue;
    }

    const realTargetPath = await safeRealpath(targetPath);
    if (!isStrictlyWithin(realTargetPath, resolvedWorkRoot)) {
      throw new Error(`Refusing to prune outside work/: ${targetPath} resolved to ${realTargetPath}`);
    }

    summary.exists = true;
    const dirEntries = await readdir(targetPath, { withFileTypes: true });
    const candidates = [];

    for (const entry of dirEntries) {
      const entryPath = path.join(targetPath, entry.name);
      let entryStat;
      try {
        entryStat = await lstat(entryPath);
      } catch (error) {
        if (error && error.code === "ENOENT") continue;
        throw error;
      }

      if (entryStat.isSymbolicLink()) {
        summary.skipped.push({ name: entry.name, path: entryPath, reason: "symlink" });
        totalSkippedCount += 1;
        continue;
      }
      if (!entryStat.isDirectory()) {
        summary.skipped.push({ name: entry.name, path: entryPath, reason: "not-a-directory" });
        totalSkippedCount += 1;
        continue;
      }

      const timestampMs = parseTimestampedDirName(entry.name);
      if (timestampMs === null) {
        summary.skipped.push({ name: entry.name, path: entryPath, reason: "non-timestamped-name" });
        totalSkippedCount += 1;
        continue;
      }

      const realEntryPath = await safeRealpath(entryPath);
      if (!isStrictlyWithin(realEntryPath, realTargetPath)) {
        summary.skipped.push({ name: entry.name, path: entryPath, reason: "outside-target-root" });
        totalSkippedCount += 1;
        continue;
      }

      const { bytes, fileCount } = await measureDirectoryTree(entryPath);
      const ageDays = Math.max(0, (nowMs - timestampMs) / DAY_MS);
      candidates.push({
        name: entry.name,
        path: entryPath,
        realPath: realEntryPath,
        timestampMs,
        createdAt: new Date(timestampMs).toISOString(),
        ageDays: Number(ageDays.toFixed(3)),
        bytes,
        fileCount,
      });
    }

    // Sort newest first; deterministic tie-break by name descending.
    candidates.sort((left, right) => {
      if (right.timestampMs !== left.timestampMs) return right.timestampMs - left.timestampMs;
      return right.name.localeCompare(left.name);
    });

    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      const leaseProtection = isProtectedByLease(target.id, candidate.name, candidate.realPath, leaseState);
      const item = {
        name: candidate.name,
        path: candidate.path,
        createdAt: candidate.createdAt,
        ageDays: candidate.ageDays,
        bytes: candidate.bytes,
        fileCount: candidate.fileCount,
      };

      if (leaseProtection) {
        summary.kept.push({ ...item, reason: leaseProtection });
        summary.keptBytes += candidate.bytes;
        totalKeptCount += 1;
        totalProtectedCount += 1;
        totalKeptBytes += candidate.bytes;
        continue;
      }

      if (index < keep) {
        summary.kept.push({ ...item, reason: "within-keep-window" });
        summary.keptBytes += candidate.bytes;
        totalKeptCount += 1;
        totalKeptBytes += candidate.bytes;
        continue;
      }

      if (maxAgeDays !== null && candidate.ageDays <= maxAgeDays) {
        summary.kept.push({ ...item, reason: "within-max-age" });
        summary.keptBytes += candidate.bytes;
        totalKeptCount += 1;
        totalKeptBytes += candidate.bytes;
        continue;
      }

      const pruneReason = maxAgeDays !== null ? "exceeds-keep-and-max-age" : "exceeds-keep-window";
      if (!dryRun) {
        // Re-verify non-symlink containment right before deletion.
        const finalStat = await lstat(candidate.path);
        const finalReal = await safeRealpath(candidate.path);
        if (finalStat.isSymbolicLink() || !finalStat.isDirectory() || !isStrictlyWithin(finalReal, realTargetPath)) {
          summary.skipped.push({ name: candidate.name, path: candidate.path, reason: "safety-recheck-failed" });
          totalSkippedCount += 1;
          continue;
        }
        await rm(candidate.path, { recursive: true, force: true });
      }

      summary.pruned.push({ ...item, reason: pruneReason });
      summary.reclaimedBytes += candidate.bytes;
      totalPrunedCount += 1;
      totalReclaimedBytes += candidate.bytes;
    }

    targetSummaries.push(summary);
  }

  return {
    repoRoot: resolvedRoot,
    dryRun,
    keep,
    maxAgeDays,
    activeLeases: leaseState.activeLeases,
    staleLeaseCount: leaseState.staleLeases.length,
    warnings: leaseState.warnings,
    targets: targetSummaries,
    totals: {
      prunedCount: totalPrunedCount,
      keptCount: totalKeptCount,
      protectedCount: totalProtectedCount,
      skippedCount: totalSkippedCount,
      reclaimedBytes: totalReclaimedBytes,
      keptBytes: totalKeptBytes,
    },
  };
}

export function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatSummaryText(report) {
  const lines = [];
  const modeLabel = report.dryRun ? "DRY RUN (no files deleted)" : "PRUNE COMPLETE";
  const ageLabel = report.maxAgeDays === null ? "any age" : `older than ${report.maxAgeDays} day(s)`;
  lines.push(`Test artifact pruning — ${modeLabel}`);
  lines.push(`Policy: keep newest ${report.keep} per target, prune entries of ${ageLabel}`);
  if (report.activeLeases.length > 0) {
    lines.push(`Active UI QA leases protected: ${report.activeLeases.length}`);
  }
  for (const warning of report.warnings) {
    lines.push(`WARNING: ${warning}`);
  }
  lines.push("");

  for (const target of report.targets) {
    if (!target.exists) {
      lines.push(`- ${target.relativePath}: (not present)`);
      continue;
    }
    const actionWord = report.dryRun ? "would prune" : "pruned";
    lines.push(
      `- ${target.relativePath}: keep ${target.kept.length} (${formatBytes(target.keptBytes)}), ` +
      `${actionWord} ${target.pruned.length} (${formatBytes(target.reclaimedBytes)})` +
      (target.skipped.length > 0 ? `, skipped ${target.skipped.length} non-run item(s)` : ""),
    );
    for (const item of target.pruned) {
      lines.push(`    [${report.dryRun ? "would delete" : "deleted"}] ${item.name} (${formatBytes(item.bytes)}, ${item.reason})`);
    }
    for (const item of target.kept) {
      if (item.reason === "active-lease" || item.reason === "unverified-lease") {
        lines.push(`    [protected] ${item.name} (${formatBytes(item.bytes)}, ${item.reason})`);
      }
    }
  }

  lines.push("");
  const reclaimVerb = report.dryRun ? "Would reclaim" : "Reclaimed";
  lines.push(
    `Summary: ${reclaimVerb} ${formatBytes(report.totals.reclaimedBytes)} across ${report.totals.prunedCount} run(s); ` +
    `kept ${report.totals.keptCount} run(s) (${formatBytes(report.totals.keptBytes)})` +
    (report.totals.protectedCount > 0 ? `, protected ${report.totals.protectedCount} active run(s)` : "") +
    (report.totals.skippedCount > 0 ? `, ignored ${report.totals.skippedCount} non-run entry(ies)` : "") +
    ".",
  );
  return lines.join("\n");
}

function usageText() {
  return [
    "Usage: node scripts/prune-test-artifacts.mjs [options]",
    "",
    "Safely prune old timestamped test/QA run directories under:",
    "  - work/ui-qa/runs",
    "  - work/ui-qa/frozen-runs",
    "  - work/task-snapshots",
    "  - work/performance/runs",
    "",
    "Never touches user databases, dictionary/pronunciation caches, local-profile.json,",
    "non-timestamped files/folders, symlinks, or runs referenced by a live .port-leases PID.",
    "",
    "Options:",
    `  --dry-run                Show what would be pruned without deleting anything`,
    `  --keep <N>               Keep the newest N timestamped directories per target (default: ${DEFAULT_KEEP})`,
    "  --max-age-days <D>       Only prune entries beyond --keep whose UTC timestamp is older than D days",
    "  --target <id>            Limit pruning to a specific target (repeatable):",
    "                           ui-qa-runs | ui-qa-frozen-runs | task-snapshots | performance-runs",
    "  --json                   Print machine-readable JSON summary",
    "  --root <dir>             Repository root override (default: repository root)",
    "  -h, --help               Show this help message",
  ].join("\n");
}

export function parseArgs(argv) {
  const options = {
    dryRun: false,
    keep: DEFAULT_KEEP,
    maxAgeDays: null,
    targets: [],
    json: false,
    repoRoot: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "--keep") {
      const value = argv[++i];
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new Error(`--keep requires a non-negative integer; got ${JSON.stringify(value)}`);
      }
      options.keep = Number(value);
    } else if (arg.startsWith("--keep=")) {
      const value = arg.slice("--keep=".length);
      if (!/^\d+$/.test(value)) {
        throw new Error(`--keep requires a non-negative integer; got ${JSON.stringify(value)}`);
      }
      options.keep = Number(value);
    } else if (arg === "--max-age-days") {
      const value = argv[++i];
      const parsed = Number(value);
      if (value === undefined || value.trim() === "" || !Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`--max-age-days requires a non-negative number; got ${JSON.stringify(value)}`);
      }
      options.maxAgeDays = parsed;
    } else if (arg.startsWith("--max-age-days=")) {
      const value = arg.slice("--max-age-days=".length);
      const parsed = Number(value);
      if (value.trim() === "" || !Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`--max-age-days requires a non-negative number; got ${JSON.stringify(value)}`);
      }
      options.maxAgeDays = parsed;
    } else if (arg === "--target") {
      const value = argv[++i];
      if (!value) throw new Error("--target requires a value");
      options.targets.push(...value.split(",").map((part) => part.trim()).filter(Boolean));
    } else if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length);
      options.targets.push(...value.split(",").map((part) => part.trim()).filter(Boolean));
    } else if (arg === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      options.repoRoot = path.resolve(value);
    } else if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length);
      if (!value) throw new Error("--root requires a directory path");
      options.repoRoot = path.resolve(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usageText());
    return;
  }

  const report = await pruneTestArtifacts({
    repoRoot: options.repoRoot,
    dryRun: options.dryRun,
    keep: options.keep,
    maxAgeDays: options.maxAgeDays,
    targets: options.targets.length > 0 ? options.targets : null,
  });

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatSummaryText(report));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`prune-test-artifacts: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
