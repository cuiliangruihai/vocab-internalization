import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const playwrightCli = require.resolve("@playwright/test/cli");
const uiEvidence = require("./ui-evidence.cjs");

const RESERVED_PORTS = new Set([5513, 5514]);
const HEALTH_POLL_INTERVAL_MS = 100;
const SERVER_STARTUP_TIMEOUT_MS = 60_000;
const SERVER_SHUTDOWN_TIMEOUT_MS = 5_000;

export function parseRunnerArgs(argv = process.argv.slice(2)) {
  const first = argv[0];
  if (first === "--manual") {
    return { mode: "manual", extraArgs: argv.slice(1) };
  }
  if (first === "--pwa") {
    return { mode: "pwa", extraArgs: argv.slice(1) };
  }
  return { mode: "playwright", extraArgs: argv };
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error && error.code === "ESRCH") return false;
    // EPERM or other errors mean the process exists (owned by another user or restricted).
    return true;
  }
}

export async function isPortInUse(port, host = "127.0.0.1") {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") resolve(true);
      else reject(error);
    });
    server.listen(port, host, () => {
      server.close((error) => (error ? reject(error) : resolve(false)));
    });
  });
}

export async function tryReclaimStaleLease(
  leasePath,
  port,
  {
    checkPidAlive = isProcessAlive,
    checkPortInUse = isPortInUse,
    warn = console.warn,
  } = {},
) {
  let statBefore;
  let contents;
  try {
    statBefore = await lstat(leasePath);
    contents = await readFile(leasePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }

  let record;
  try {
    record = JSON.parse(contents);
  } catch {
    // Unparseable lease might be mid-write by a live process; leave it alone.
    return false;
  }

  const pid = record?.pid;
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (checkPidAlive(pid)) return false;
  if (await checkPortInUse(port)) return false;

  try {
    const statAfter = await lstat(leasePath);
    if (statAfter.dev !== statBefore.dev || statAfter.ino !== statBefore.ino) {
      return false;
    }
    await rm(leasePath, { force: true });
    warn(
      `UI QA reclaimed stale lease ${leasePath} for dead pid ${pid} on free port ${port}.`,
    );
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    return false;
  }
}

export function buildPlaywrightCommand({ mode, extraArgs, cliPath = playwrightCli }) {
  if (mode === "pwa") {
    return [cliPath, "test", "--config=playwright.pwa.config.ts", ...extraArgs];
  }
  return [cliPath, "test", ...extraArgs];
}

export function assertDistReadyForPwa(root = repoRoot) {
  const distDir = path.join(root, "dist");
  const distIndex = path.join(distDir, "index.html");
  if (!existsSync(distDir) || !existsSync(distIndex)) {
    throw new Error(
      `PWA QA requires a built client in ${distDir} (missing index.html). `
      + "Run `npm run build` before `npm run test:pwa`.",
    );
  }
}

export function shouldUseTwoStageUiRun(extraArgs, env = process.env) {
  if (env.UI_QA_SINGLE_STAGE === "1") return false;
  if (env.UI_QA_STAGE) return false;
  if (!extraArgs.length) return true;
  // When user passes explicit project/list/help/version/shard/workers/ui/debug flags,
  // defer directly to a single Playwright invocation.
  const passthroughFlags = new Set([
    "-h", "--help", "-v", "--version", "--list", "--ui", "--debug",
    "--project", "--shard", "--workers", "-j", "--last-failed", "--only-changed",
  ]);
  for (const arg of extraArgs) {
    if (passthroughFlags.has(arg)) return false;
    for (const prefix of ["--project=", "--shard=", "--workers=", "--config=", "-c"]) {
      if (arg === prefix || arg.startsWith(prefix)) return false;
    }
  }
  return true;
}

export function resolveSourceHash(root = repoRoot, env = process.env) {
  const existing = uiEvidence.normalizeSourceHash(env.UI_QA_SOURCE_HASH);
  if (existing) return existing;
  return uiEvidence.computeSourceHash(root);
}

async function getEphemeralPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return address.port;
}

export async function createLeaseManager({
  leasesRoot,
  runId,
  runDir,
  getPort = getEphemeralPort,
  checkPidAlive = isProcessAlive,
  checkPortInUse = isPortInUse,
  warn = console.warn,
}) {
  const reservedPorts = new Set(RESERVED_PORTS);
  const ownLeases = [];
  const notifiedLeases = new Set();

  async function releaseLease(lease) {
    try {
      const currentStat = await lstat(lease.path);
      if (currentStat.dev !== lease.dev || currentStat.ino !== lease.ino) return;
      const contents = await readFile(lease.path, "utf8");
      if (contents) {
        try {
          const record = JSON.parse(contents);
          if (
            record.runId !== runId
            || record.pid !== process.pid
            || record.role !== lease.role
            || record.port !== lease.port
          ) {
            return;
          }
        } catch {
          // The opened file identity still proves ownership if writing its record was interrupted.
        }
      }
      await rm(lease.path, { force: true });
    } catch (error) {
      if (error.code !== "ENOENT") warn(`Could not release UI QA lease ${lease.path}: ${error.message}`);
    }
  }

  async function reservePort(role) {
    for (let attempt = 0; attempt < 256; attempt += 1) {
      const port = await getPort();
      if (reservedPorts.has(port)) continue;

      const leasePath = path.join(leasesRoot, `${port}.json`);
      let handle;
      try {
        handle = await open(leasePath, "wx", 0o600);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const reclaimed = await tryReclaimStaleLease(leasePath, port, {
          checkPidAlive,
          checkPortInUse,
          warn,
        });
        if (reclaimed) {
          try {
            handle = await open(leasePath, "wx", 0o600);
          } catch (retryError) {
            if (retryError.code !== "EEXIST") throw retryError;
          }
        }
        if (!handle) {
          if (!notifiedLeases.has(leasePath)) {
            notifiedLeases.add(leasePath);
            warn(
              `UI QA skipped port ${port}; lease exists at ${leasePath}. `
              + "If its run has ended, verify that before removing the stale lease.",
            );
          }
          reservedPorts.add(port);
          continue;
        }
      }

      const lease = { path: leasePath, role, port, dev: undefined, ino: undefined };
      try {
        const stat = await handle.stat();
        lease.dev = stat.dev;
        lease.ino = stat.ino;
        ownLeases.push(lease);
        await handle.writeFile(JSON.stringify({ runId, pid: process.pid, role, port, runDir }));
        await handle.close();
      } catch (error) {
        await handle.close().catch(() => {});
        if (lease.dev !== undefined) await releaseLease(lease);
        throw error;
      }

      reservedPorts.add(port);
      return port;
    }
    throw new Error(`Could not reserve a distinct ${role} port after 256 attempts.`);
  }

  async function releaseAll() {
    await Promise.all(ownLeases.splice(0).map(releaseLease));
  }

  return { reservePort, releaseLease, releaseAll, ownLeases };
}

export function resolvePythonExecutable(root = repoRoot, env = process.env) {
  if (env.VOCAB_PYTHON) return env.VOCAB_PYTHON;
  const venvPython = path.join(root, ".venv", "bin", "python");
  if (existsSync(venvPython)) return venvPython;
  return "python";
}

async function waitForHttpReady(url, childProcess, label, timeoutMs = SERVER_STARTUP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
      throw new Error(
        `${label} exited before becoming ready (code=${childProcess.exitCode}, signal=${childProcess.signalCode}).`,
      );
    }
    try {
      const response = await fetch(url);
      if (response.ok || response.status < 500) return;
    } catch {
      // Server still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_INTERVAL_MS));
  }
  throw new Error(`${label} did not become ready at ${url} within ${timeoutMs}ms.`);
}

async function stopProcess(proc, timeoutMs = SERVER_SHUTDOWN_TIMEOUT_MS) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const closed = new Promise((resolve) => proc.once("close", resolve));
  proc.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  }, timeoutMs);
  await closed;
  clearTimeout(timer);
}

async function runNodeChild(commandArgs, { cwd, env, detached = false, onSignal }) {
  const child = spawn(process.execPath, commandArgs, {
    cwd,
    detached,
    env,
    stdio: "inherit",
  });
  const forwardSignal = (signal) => {
    onSignal?.(signal);
    child.kill(signal === "SIGINT" ? "SIGTERM" : signal);
  };
  process.on("SIGINT", forwardSignal);
  process.on("SIGTERM", forwardSignal);
  try {
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
  } finally {
    process.off("SIGINT", forwardSignal);
    process.off("SIGTERM", forwardSignal);
  }
}

async function listStageTests(stage, extraArgs, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [playwrightCli, "test", "--list", "--reporter=json", ...extraArgs],
      { cwd, env: { ...env, UI_QA_STAGE: stage }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      try {
        const parsed = JSON.parse(stdout);
        const countSpecs = (suite) =>
          (suite.specs?.length ?? 0)
          + (suite.suites ?? []).reduce((sum, sub) => sum + countSpecs(sub), 0);
        const total = (parsed.suites ?? []).reduce((sum, suite) => sum + countSpecs(suite), 0);
        resolve({ count: total, code, stderr });
      } catch {
        // If --list fails with "No tests found", count is 0.
        if (/No tests found/i.test(`${stdout}${stderr}`)) {
          resolve({ count: 0, code, stderr });
        } else {
          // Unknown error (e.g. invalid CLI flag or syntax error): let main run surface it.
          resolve({ count: -1, code, stderr });
        }
      }
    });
  });
}

async function runTwoStageUiSuite({
  extraArgs,
  baseEnv,
  apiPort,
  webPort,
  paths,
  onSignal,
}) {
  let runParallel = true;
  let runSerial = true;
  let parallelLabel = "parallel suite";
  let serialLabel = "serial suite";

  if (extraArgs.length > 0) {
    const [parallelProbe, serialProbe] = await Promise.all([
      listStageTests("parallel", extraArgs, { cwd: repoRoot, env: baseEnv }),
      listStageTests("serial", extraArgs, { cwd: repoRoot, env: baseEnv }),
    ]);

    if (parallelProbe.count < 0 || serialProbe.count < 0) {
      // Surface CLI/config errors through the normal single Playwright command.
      return runNodeChild(buildPlaywrightCommand({ mode: "playwright", extraArgs }), {
        cwd: repoRoot,
        env: baseEnv,
        onSignal,
      });
    }

    runParallel = parallelProbe.count > 0;
    runSerial = serialProbe.count > 0;
    parallelLabel = `${parallelProbe.count} spec(s)`;
    serialLabel = `${serialProbe.count} spec(s)`;

    if (!runParallel && !runSerial) {
      return runNodeChild(buildPlaywrightCommand({ mode: "playwright", extraArgs }), {
        cwd: repoRoot,
        env: baseEnv,
        onSignal,
      });
    }

    // If only one stage matched (e.g. single-file invocation like `npm run test:ui -- tests/ui/empty.spec.ts`
    // or `npm run test:ui -- tests/ui/performance.spec.ts`), run that single stage directly with its
    // Playwright-managed webServer and direct HTML reporter — zero merge overhead!
    if (runParallel !== runSerial) {
      const onlyStage = runSerial ? "serial" : "parallel";
      console.log(`UI QA single-stage (${onlyStage}): ${onlyStage === "serial" ? serialLabel : parallelLabel}`);
      return runNodeChild(buildPlaywrightCommand({ mode: "playwright", extraArgs }), {
        cwd: repoRoot,
        env: { ...baseEnv, UI_QA_STAGE: onlyStage },
        onSignal,
      });
    }
  }

  // Both parallel and serial specs matched: start ONE shared QA API + Vite web server,
  // run the parallel stage with multiple workers, then run the serial stage with workers=1
  // and zero CPU contention, then merge both blob reports into ONE HTML report.
  const blobDir = path.join(paths.runDir, "blob-reports");
  await mkdir(blobDir, { recursive: true });

  const pythonExe = resolvePythonExecutable(repoRoot, baseEnv);
  const apiProcess = spawn(pythonExe, ["-m", "scripts.ui_qa"], {
    cwd: repoRoot,
    env: baseEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  apiProcess.stdout.pipe(process.stdout);
  apiProcess.stderr.pipe(process.stderr);

  const webProcess = spawn(process.execPath, [path.join(repoRoot, "scripts", "ui-qa-web.mjs")], {
    cwd: repoRoot,
    env: baseEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  webProcess.stdout.pipe(process.stdout);
  webProcess.stderr.pipe(process.stderr);

  let interrupted = false;
  const handleSignal = (signal) => {
    interrupted = true;
    onSignal?.(signal);
  };

  try {
    await Promise.all([
      waitForHttpReady(`http://127.0.0.1:${apiPort}/api/health`, apiProcess, "UI QA API"),
      waitForHttpReady(`http://127.0.0.1:${webPort}`, webProcess, "UI QA Web"),
    ]);

    const stageEnvBase = {
      ...baseEnv,
      UI_QA_REUSE_SERVER: "1",
      UI_QA_BLOB_DIR: blobDir,
      PWTEST_BLOB_DO_NOT_REMOVE: "1",
    };

    console.log(`UI QA stage 1/2 (parallel): ${parallelLabel}`);
    const parallelResult = await runNodeChild(
      buildPlaywrightCommand({ mode: "playwright", extraArgs }),
      {
        cwd: repoRoot,
        env: {
          ...stageEnvBase,
          UI_QA_STAGE: "parallel",
          UI_QA_RESULTS_DIR: path.join(paths.results, "parallel"),
          UI_QA_BLOB_FILE: "stage-1-parallel.zip",
        },
        onSignal: handleSignal,
      },
    );

    let serialResult = { code: 0, signal: null };
    if (!interrupted) {
      console.log(`UI QA stage 2/2 (serial, workers=1): ${serialLabel}`);
      serialResult = await runNodeChild(
        buildPlaywrightCommand({ mode: "playwright", extraArgs }),
        {
          cwd: repoRoot,
          env: {
            ...stageEnvBase,
            UI_QA_STAGE: "serial",
            UI_QA_RESULTS_DIR: path.join(paths.results, "serial"),
            UI_QA_BLOB_FILE: "stage-2-serial.zip",
          },
          onSignal: handleSignal,
        },
      );
    }

    // Merge both blob reports into the single HTML report under paths.report.
    const mergeResult = await runNodeChild(
      [playwrightCli, "merge-reports", "--reporter=html", blobDir],
      {
        cwd: repoRoot,
        env: {
          ...baseEnv,
          PLAYWRIGHT_HTML_OUTPUT_DIR: paths.report,
          PLAYWRIGHT_HTML_OPEN: "never",
        },
      },
    );
    if (mergeResult.code !== 0) {
      console.warn(`UI QA warning: merge-reports exited with code ${mergeResult.code}`);
    }
    await rm(blobDir, { recursive: true, force: true }).catch(() => {});

    if (parallelResult.signal) return parallelResult;
    if (serialResult.signal) return serialResult;
    const exitCode = (parallelResult.code ?? 1) !== 0
      ? (parallelResult.code ?? 1)
      : (serialResult.code ?? 1);
    return { code: exitCode, signal: null };
  } finally {
    await Promise.all([stopProcess(webProcess), stopProcess(apiProcess)]);
  }
}

async function main() {
  const { mode, extraArgs } = parseRunnerArgs(process.argv.slice(2));
  const manualMode = mode === "manual";
  const pwaMode = mode === "pwa";

  if (pwaMode) {
    assertDistReadyForPwa(repoRoot);
  }

  const qaRoot = path.join(repoRoot, "work", "ui-qa");
  const runsRoot = path.resolve(process.env.UI_QA_RUNS_DIR ?? path.join(qaRoot, "runs"));
  const leasesRoot = path.resolve(process.env.UI_QA_LEASES_DIR ?? path.join(qaRoot, ".port-leases"));

  await mkdir(runsRoot, { recursive: true });
  await mkdir(leasesRoot, { recursive: true });

  const runId = `${new Date().toISOString().replaceAll(/[-:.]/g, "")}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const runDir = path.join(runsRoot, runId);
  const paths = {
    runDir,
    data: path.join(runDir, "data"),
    results: path.join(runDir, "results"),
    report: path.join(runDir, "report"),
    cache: path.join(runDir, "cache"),
  };

  await mkdir(runDir, { recursive: false });
  const leaseManager = await createLeaseManager({ leasesRoot, runId, runDir });

  let apiPort;
  let webPort;
  let interruptedBy;
  let sourceHashValue;

  async function preparePorts(attempt) {
    apiPort = await leaseManager.reservePort("api");
    webPort = await leaseManager.reservePort("web");
    const runMetadata = {
      runId,
      pid: process.pid,
      mode: manualMode ? "manual" : pwaMode ? "pwa" : "playwright",
      attempt,
      apiPort,
      webPort,
      paths: {
        data: paths.data,
        results: paths.results,
        report: paths.report,
        cache: paths.cache,
      },
      startedAt: new Date().toISOString(),
    };
    await writeFile(path.join(runDir, "run.json"), `${JSON.stringify(runMetadata, null, 2)}\n`);
  }

  try {
    if (!manualMode) {
      sourceHashValue = resolveSourceHash(repoRoot, process.env);
    }

    const maxAttempts = manualMode ? 8 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      await preparePorts(attempt);
      console.log(`UI QA run: ${runDir}${attempt > 1 ? ` (port retry ${attempt}/${maxAttempts})` : ""}`);
      console.log(`UI QA API: http://127.0.0.1:${apiPort}`);
      console.log(`UI QA web: http://127.0.0.1:${webPort}/`);
      console.log(`UI QA data: ${paths.data}`);
      console.log(`UI QA results: ${paths.results}`);
      console.log(`UI QA report: ${paths.report}`);
      console.log(`UI QA Vite cache: ${paths.cache}`);

      const baseEnv = {
        ...process.env,
        UI_QA_API_PORT: String(apiPort),
        UI_QA_WEB_PORT: String(webPort),
        UI_QA_DATA_DIR: paths.data,
        UI_QA_RESULTS_DIR: paths.results,
        UI_QA_REPORT_DIR: paths.report,
        UI_QA_VITE_CACHE_DIR: paths.cache,
        UI_QA_PWA_MODE: pwaMode ? "true" : "false",
        UI_QA_MANUAL_MODE: manualMode ? "true" : "false",
        UI_QA_API_TARGET: `http://127.0.0.1:${apiPort}`,
        ...(sourceHashValue ? { UI_QA_SOURCE_HASH: sourceHashValue } : {}),
      };

      let result;
      if (manualMode) {
        const command = [
          path.resolve(path.dirname(require.resolve("concurrently")), "dist", "bin", "concurrently.js"),
          "--kill-others-on-fail",
          "--names",
          "API,Web",
          "npm run qa:api",
          "npm run qa:web",
        ];
        result = await runNodeChild(command, {
          cwd: repoRoot,
          env: baseEnv,
          detached: process.platform !== "win32",
          onSignal: (signal) => { interruptedBy ??= signal; },
        });
      } else if (pwaMode || !shouldUseTwoStageUiRun(extraArgs, process.env)) {
        const command = buildPlaywrightCommand({ mode, extraArgs });
        result = await runNodeChild(command, {
          cwd: repoRoot,
          env: baseEnv,
          onSignal: (signal) => { interruptedBy ??= signal; },
        });
      } else {
        result = await runTwoStageUiSuite({
          extraArgs,
          baseEnv,
          apiPort,
          webPort,
          paths,
          onSignal: (signal) => { interruptedBy ??= signal; },
        });
      }

      if (interruptedBy) {
        process.exitCode = interruptedBy === "SIGINT" ? 130 : 1;
        break;
      }
      process.exitCode = result.signal ? (result.signal === "SIGINT" ? 130 : 1) : result.code ?? 1;
      if (process.exitCode === 0 || !manualMode || attempt === maxAttempts) break;

      const busyPorts = [];
      for (const port of [apiPort, webPort]) {
        if (await isPortInUse(port)) busyPorts.push(port);
      }
      if (busyPorts.length === 0) break;

      console.warn(`UI QA port ${busyPorts.join(", ")} was claimed during startup; retrying with fresh ports.`);
      await rm(paths.data, { recursive: true, force: true });
      await leaseManager.releaseAll();
    }
  } catch (error) {
    console.error(`Could not start ${manualMode ? "manual QA services" : "Playwright"}; run artifacts are at ${runDir}: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await leaseManager.releaseAll();
    if (interruptedBy) {
      console.log(`UI QA stopped. Ports released: API ${apiPort}, web ${webPort}. Data: ${paths.data}.`);
    } else if (process.exitCode !== 0) {
      console.error(`UI QA failed. Ports: API ${apiPort}, web ${webPort}. Results: ${paths.results}. Report: ${paths.report}. Data: ${paths.data}.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
