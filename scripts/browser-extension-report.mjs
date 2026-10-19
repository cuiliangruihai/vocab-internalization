#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const snapshotRoot = path.join(projectRoot, "work/task-snapshots/20261008-retro-five-qa/browser-extension");
const currentExtensionRoot = path.join(projectRoot, "browser-extension");
const maxOutputChars = 1400;

function parseRunRoot(args) {
  const index = args.indexOf("--run-root");
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write("Usage: node scripts/browser-extension-report.mjs [--run-root <directory>]\n");
    process.stdout.write("Writes one JSON report to work/browser-reading/extension-qa/<run-id>/report.json by default.\n");
    process.exit(0);
  }
  if (index < 0) {
    const runId = `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${process.pid}`;
    return path.join(projectRoot, "work/browser-reading/extension-qa", runId);
  }
  if (!args[index + 1] || args[index + 1].startsWith("--")) {
    throw new Error("--run-root requires a directory path");
  }
  if (args.filter((arg) => arg === "--run-root").length > 1 || args.length > index + 2) {
    throw new Error("Usage: --run-root <directory>");
  }
  return path.resolve(process.cwd(), args[index + 1]);
}

function listFiles(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))
      .flatMap((entry) => {
        const filePath = path.join(directory, entry.name);
        if (entry.isDirectory()) return listFiles(filePath);
        if (entry.isFile()) return [filePath];
        return [];
      });
  } catch {
    return [];
  }
}

function sha256(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function hashInventory(root, files = listFiles(root)) {
  return files.map((filePath) => ({
    path: path.relative(projectRoot, filePath).split(path.sep).join("/"),
    sha256: sha256(filePath),
  }));
}

function shortOutput(stdout, stderr) {
  const output = [stdout, stderr].filter(Boolean).join("\n").trim();
  if (!output) return "(no output)";
  const tail = output.split("\n").slice(-12).join("\n");
  return tail.length > maxOutputChars ? `${tail.slice(-maxOutputChars)}\n… (truncated)` : tail;
}

function run(label, commandArgs, commandPaths = commandArgs) {
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, commandArgs, {
    cwd: projectRoot,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  const exitCode = typeof result.status === "number" ? result.status : 1;
  const output = shortOutput(result.stdout ?? "", result.stderr ?? "");
  const testMatch = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.match(/^# tests (\d+)\s*\n# suites \d+\s*\n# pass (\d+)\s*\n# fail (\d+)/m);
  return {
    label,
    command: ["node", ...commandPaths],
    exitCode,
    signal: result.signal ?? null,
    durationMs: Date.now() - startedAt,
    output,
    ...(testMatch ? {
      tests: Number(testMatch[1]),
      passed: Number(testMatch[2]),
      failed: Number(testMatch[3]),
    } : {}),
    ...(result.error ? { spawnError: result.error.message } : {}),
  };
}

function testFiles(root) {
  return listFiles(path.join(root, "tests")).filter((filePath) => filePath.endsWith(".test.cjs"));
}

function auditSnapshotReferences(files, root) {
  const references = [];
  for (const testFile of files) {
    const source = readFileSync(testFile, "utf8");
    for (const match of source.matchAll(/\.\.\/([\w.-]+\.(?:js|json))/g)) {
      const resolved = path.resolve(path.dirname(testFile), "..", match[1]);
      references.push({
        test: path.relative(projectRoot, testFile).split(path.sep).join("/"),
        reference: match[1],
        resolvesTo: path.relative(projectRoot, resolved).split(path.sep).join("/"),
        exists: statSyncOrFalse(resolved),
        insideSnapshot: resolved.startsWith(`${root}${path.sep}`),
      });
    }
  }
  const allResolveInsideSnapshot = references.length > 0 && references.every((entry) => entry.exists && entry.insideSnapshot);
  return { references, allResolveInsideSnapshot };
}

function statSyncOrFalse(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function currentChecks(extensionRoot) {
  const sources = ["content.js", "background.js", "popup.js"];
  return sources.map((source) => {
    const absolutePath = path.join(extensionRoot, source);
    return run(`syntax:${source}`, ["--check", absolutePath], ["--check", path.relative(projectRoot, absolutePath)]);
  });
}

function testPhase(root, label) {
  const files = testFiles(root);
  if (files.length === 0) {
    return {
      files,
      result: {
        label,
        command: ["node", "--test", "(no test files found)"],
        exitCode: 1,
        signal: null,
        durationMs: 0,
        output: `No .test.cjs files found under ${path.relative(projectRoot, root) || "."}/tests.`,
      },
    };
  }
  const relativeFiles = files.map((filePath) => path.relative(projectRoot, filePath).split(path.sep).join("/"));
  return {
    files,
    result: run(`${label}:tests`, ["--test", "--test-reporter=tap", ...files], ["--test", "--test-reporter=tap", ...relativeFiles]),
  };
}

function sumTestCounts(results) {
  const testRuns = results.filter((result) => result.tests !== undefined);
  return testRuns.reduce((summary, result) => ({
    tests: summary.tests + result.tests,
    passed: summary.passed + result.passed,
    failed: summary.failed + result.failed,
  }), { tests: 0, passed: 0, failed: 0 });
}

function main() {
  const runRoot = parseRunRoot(process.argv.slice(2));
  mkdirSync(runRoot, { recursive: true });
  const reportPath = path.join(runRoot, "report.json");
  try {
    statSync(reportPath);
    throw new Error(`Refusing to overwrite existing report: ${reportPath}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const startedAt = new Date().toISOString();
  const currentSyntax = currentChecks(currentExtensionRoot);
  const currentTests = testPhase(currentExtensionRoot, "current");
  const currentResults = [...currentSyntax, currentTests.result];

  const snapshotTests = testFiles(snapshotRoot);
  const snapshotAudit = auditSnapshotReferences(snapshotTests, snapshotRoot);
  let snapshotResults;
  let baselineStatus;
  if (snapshotTests.length > 0 && snapshotAudit.allResolveInsideSnapshot) {
    snapshotResults = [
      ...currentChecks(snapshotRoot),
      testPhase(snapshotRoot, "task-start-snapshot").result,
    ];
    baselineStatus = snapshotResults.every((result) => result.exitCode === 0) ? "passed" : "failed";
  } else {
    snapshotResults = [];
    baselineStatus = "snapshot-hashes-only";
  }

  const currentHashInventory = hashInventory(currentExtensionRoot);
  const snapshotHashInventory = hashInventory(snapshotRoot);
  const currentCounts = sumTestCounts(currentResults);
  const snapshotCounts = sumTestCounts(snapshotResults);
  const currentStatus = currentResults.every((result) => result.exitCode === 0) ? "passed" : "failed";
  let head = null;
  try {
    head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: projectRoot, encoding: "utf8" }).trim();
  } catch {
    // Keep the report useful in source archives without Git metadata.
  }
  const report = {
    schemaVersion: 1,
    startedAt,
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - Date.parse(startedAt),
    nodeVersion: process.version,
    repository: {
      head,
    },
    runRoot: path.relative(projectRoot, runRoot).split(path.sep).join("/"),
    reportFile: path.relative(projectRoot, reportPath).split(path.sep).join("/"),
    current: {
      status: currentStatus,
      totals: currentCounts,
      commands: currentResults,
      sha256: currentHashInventory,
    },
    taskStartSnapshot: {
      status: baselineStatus,
      path: path.relative(projectRoot, snapshotRoot).split(path.sep).join("/"),
      testSourceResolution: snapshotAudit,
      totals: snapshotCounts,
      commands: snapshotResults,
      sha256: snapshotHashInventory,
    },
    safety: {
      includesEnvironmentVariables: false,
      includesPageContent: false,
    },
  };
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(`${reportPath}\n`);
  process.stdout.write(`Current: ${currentStatus}; ${currentCounts.passed}/${currentCounts.tests} tests passed, ${currentCounts.failed} failed.\n`);
  process.stdout.write(`Task-start snapshot: ${baselineStatus}; ${snapshotCounts.passed}/${snapshotCounts.tests} tests passed, ${snapshotCounts.failed} failed.\n`);
  if (currentStatus !== "passed") process.exitCode = 1;
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 1;
}
