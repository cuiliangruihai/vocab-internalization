import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";

const repoRoot = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const playwrightCli = require.resolve("@playwright/test/cli");
const manualMode = process.argv[2] === "--manual";
const pwaMode = process.argv[2] === "--pwa";
const qaRoot = path.join(repoRoot, "work", "ui-qa");
const runsRoot = path.resolve(process.env.UI_QA_RUNS_DIR ?? path.join(qaRoot, "runs"));
const leasesRoot = path.resolve(process.env.UI_QA_LEASES_DIR ?? path.join(qaRoot, ".port-leases"));
const reservedPorts = new Set([5513, 5514]);

await mkdir(runsRoot, { recursive: true });
await mkdir(leasesRoot, { recursive: true });

const runId = `${new Date().toISOString().replaceAll(/[-:.]/g, "")}-${process.pid}-${randomUUID().slice(0, 8)}`;
const runDir = path.join(runsRoot, runId);
const paths = {
  data: path.join(runDir, "data"),
  results: path.join(runDir, "results"),
  report: path.join(runDir, "report"),
  cache: path.join(runDir, "cache"),
};

async function getEphemeralPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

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
        if (record.runId !== runId || record.pid !== process.pid || record.role !== lease.role || record.port !== lease.port) return;
      } catch {
        // The opened file identity still proves ownership if writing its record was interrupted.
      }
    }
    await rm(lease.path, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT") console.warn(`Could not release UI QA lease ${lease.path}: ${error.message}`);
  }
}

async function reservePort(role) {
  for (let attempt = 0; attempt < 256; attempt += 1) {
    const port = await getEphemeralPort();
    if (reservedPorts.has(port)) continue;

    const leasePath = path.join(leasesRoot, `${port}.json`);
    let handle;
    try {
      handle = await open(leasePath, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!notifiedLeases.has(leasePath)) {
        notifiedLeases.add(leasePath);
        console.warn(
          `UI QA skipped port ${port}; lease exists at ${leasePath}. ` +
          "If its run has ended, verify that before removing the stale lease.",
        );
      }
      reservedPorts.add(port);
      continue;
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

let apiPort;
let webPort;
await mkdir(runDir, { recursive: false });
async function preparePorts(attempt) {
  apiPort = await reservePort("api");
  webPort = await reservePort("web");
  const runMetadata = {
    runId,
    pid: process.pid,
    mode: manualMode ? "manual" : "playwright",
    attempt,
    apiPort,
    webPort,
    paths,
    startedAt: new Date().toISOString(),
  };
  await writeFile(path.join(runDir, "run.json"), `${JSON.stringify(runMetadata, null, 2)}\n`);
}

let child;
let forwardSignal;
let interruptedBy;
async function isPortInUse(port) {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") resolve(true);
      else reject(error);
    });
    server.listen(port, "127.0.0.1", () => {
      server.close((error) => error ? reject(error) : resolve(false));
    });
  });
}

try {
  const maxAttempts = manualMode ? 8 : 1;
  const command = manualMode
    ? [
        path.resolve(path.dirname(require.resolve("concurrently")), "dist", "bin", "concurrently.js"),
        "--kill-others-on-fail",
        "--names",
        "API,Web",
        "npm run qa:api",
        "npm run qa:web",
      ]
    : pwaMode
      ? [playwrightCli, "test", "--config=playwright.pwa.config.ts"]
      : [playwrightCli, "test", ...process.argv.slice(2)];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await preparePorts(attempt);
    console.log(`UI QA run: ${runDir}${attempt > 1 ? ` (port retry ${attempt}/${maxAttempts})` : ""}`);
    console.log(`UI QA API: http://127.0.0.1:${apiPort}`);
    console.log(`UI QA web: http://127.0.0.1:${webPort}/`);
    console.log(`UI QA data: ${paths.data}`);
    console.log(`UI QA results: ${paths.results}`);
    console.log(`UI QA report: ${paths.report}`);
    console.log(`UI QA Vite cache: ${paths.cache}`);

    child = spawn(process.execPath, command, {
      cwd: repoRoot,
      detached: manualMode && process.platform !== "win32",
      env: {
        ...process.env,
        UI_QA_API_PORT: String(apiPort),
        UI_QA_WEB_PORT: String(webPort),
        UI_QA_DATA_DIR: paths.data,
        UI_QA_RESULTS_DIR: paths.results,
        UI_QA_REPORT_DIR: paths.report,
        UI_QA_VITE_CACHE_DIR: paths.cache,
        UI_QA_PWA_MODE: pwaMode ? "true" : "false",
        UI_QA_API_TARGET: `http://127.0.0.1:${apiPort}`,
      },
      stdio: "inherit",
    });

    forwardSignal = (signal) => {
      interruptedBy ??= signal;
      child.kill(signal === "SIGINT" ? "SIGTERM" : signal);
    };
    process.on("SIGINT", forwardSignal);
    process.on("SIGTERM", forwardSignal);

    let result;
    try {
      result = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
    } finally {
      process.off("SIGINT", forwardSignal);
      process.off("SIGTERM", forwardSignal);
      forwardSignal = undefined;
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
    await Promise.all(ownLeases.splice(0).map(releaseLease));
  }
} catch (error) {
  console.error(`Could not start ${manualMode ? "manual QA services" : "Playwright"}; run artifacts are at ${runDir}: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (forwardSignal) {
    process.off("SIGINT", forwardSignal);
    process.off("SIGTERM", forwardSignal);
  }
  await Promise.all(ownLeases.map(releaseLease));
  if (interruptedBy) {
    console.log(`UI QA stopped. Ports released: API ${apiPort}, web ${webPort}. Data: ${paths.data}.`);
  } else if (process.exitCode !== 0) {
    console.error(`UI QA failed. Ports: API ${apiPort}, web ${webPort}. Results: ${paths.results}. Report: ${paths.report}. Data: ${paths.data}.`);
  }
}
