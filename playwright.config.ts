import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const apiPort = Number(process.env.UI_QA_API_PORT ?? 5514);
const webPort = Number(process.env.UI_QA_WEB_PORT ?? 5513);
const resultsDir = process.env.UI_QA_RESULTS_DIR ?? "work/ui-qa/results";
const reportDir = process.env.UI_QA_REPORT_DIR ?? "work/ui-qa/report";
const stage = process.env.UI_QA_STAGE; // "parallel" | "serial" | undefined (direct invocation)
const blobDir = process.env.UI_QA_BLOB_DIR;
const blobFileName = process.env.UI_QA_BLOB_FILE;
const reuseManagedServer = process.env.UI_QA_REUSE_SERVER === "1";

function resolvePythonCommand() {
  if (process.env.VOCAB_PYTHON) return process.env.VOCAB_PYTHON;
  const venvPython = path.resolve(process.cwd(), ".venv", "bin", "python");
  return existsSync(venvPython) ? venvPython : "python";
}

/**
 * Specs that MUST run with workers=1 and zero concurrent browser/API load:
 * - Global server `.env` mutations (`PUT /api/settings` writes shared settings.env):
 *   settings-save.spec.ts, cross-skill-scoring.spec.ts, practice-completion.spec.ts, word-card-other-origin.spec.ts
 * - CPU/frame timing-sensitive specs where concurrent workers distort measurements:
 *   performance.spec.ts, motion-lifecycle.spec.ts
 * - Endpoints using SQLite SAVEPOINT inside deferred transactions (`SQLiteIntakePersistence(connection=conn)`
 *   on `/api/learning/videos/import`, `/api/learning/batch`, `/api/learning/sets`), which raise immediate
 *   SQLITE_BUSY on read->write lock upgrade if any other worker writes concurrently:
 *   video-learning-intake.spec.ts, inflection-intake.spec.ts, learning-plan.spec.ts, learning-progress.spec.ts
 */
export const SERIAL_SPEC_PATTERNS = [
  "**/settings-save.spec.ts",
  "**/cross-skill-scoring.spec.ts",
  "**/practice-completion.spec.ts",
  "**/word-card-other-origin.spec.ts",
  "**/performance.spec.ts",
  "**/motion-lifecycle.spec.ts",
  "**/video-learning-intake.spec.ts",
  "**/inflection-intake.spec.ts",
  "**/learning-plan.spec.ts",
  "**/learning-progress.spec.ts",
];

function resolveParallelWorkers() {
  const raw = process.env.UI_QA_WORKERS;
  if (raw !== undefined && raw !== "") {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 16) return parsed;
    throw new Error(`Invalid UI_QA_WORKERS value: ${raw}. Expected an integer between 1 and 16.`);
  }
  const cpuCount = typeof os.availableParallelism === "function"
    ? os.availableParallelism()
    : os.cpus().length;
  const maxDefault = process.env.CI ? 3 : 4;
  return Math.max(1, Math.min(maxDefault, Math.floor(cpuCount / 2) || 1));
}

const isSerialStage = stage === "serial";
const isParallelStage = stage === "parallel";
const workers = isSerialStage ? 1 : resolveParallelWorkers();

const projects = isSerialStage
  ? [{ name: "serial", testMatch: SERIAL_SPEC_PATTERNS }]
  : isParallelStage
    ? [{ name: "parallel", testIgnore: SERIAL_SPEC_PATTERNS }]
    : [
        { name: "parallel", testIgnore: SERIAL_SPEC_PATTERNS },
        { name: "serial", testMatch: SERIAL_SPEC_PATTERNS },
      ];

const reporter = blobDir
  ? [
      ["list"] as const,
      ["blob", { outputDir: blobDir, ...(blobFileName ? { fileName: blobFileName } : {}) }] as const,
    ]
  : [["list"] as const, ["html", { outputFolder: reportDir, open: "never" }] as const];

export default defineConfig({
  testDir: "./tests/ui",
  // Run distinct spec files in parallel across workers (file-level parallelism)
  // rather than bursting 12 tests inside one file against Vite/SQLite simultaneously,
  // while still letting heavy 4-width files opt into parallel test execution.
  fullyParallel: false,
  workers,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 30_000,
  outputDir: resultsDir,
  reporter: reporter as unknown as [["list"], ["html", { outputFolder: string; open: "never" }]],
  projects,
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  ...(reuseManagedServer
    ? {}
    : {
        webServer: [
          {
            command: `${resolvePythonCommand()} -m scripts.ui_qa`,
            url: `http://127.0.0.1:${apiPort}/api/health`,
            reuseExistingServer: false,
            gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          },
          {
            command: "node scripts/ui-qa-web.mjs",
            url: `http://127.0.0.1:${webPort}`,
            reuseExistingServer: false,
            gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          },
        ],
      }),
});
