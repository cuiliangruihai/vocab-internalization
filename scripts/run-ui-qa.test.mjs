import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertDistReadyForPwa,
  buildPlaywrightCommand,
  createLeaseManager,
  isProcessAlive,
  parseRunnerArgs,
  resolveSourceHash,
  shouldUseTwoStageUiRun,
  tryReclaimStaleLease,
} from "./run-ui-qa.mjs";
import {
  computeViteCacheKey,
  publishViteCacheToWarm,
  seedViteCacheFromWarm,
} from "./ui-qa-web.mjs";

async function bindEphemeralServer() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    port: address.port,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

test("parseRunnerArgs 与 buildPlaywrightCommand 保留 --pwa 附加参数", () => {
  const pwa = parseRunnerArgs(["--pwa", "tests/pwa/pwa-offline.spec.ts", "-g", "离线"]);
  assert.equal(pwa.mode, "pwa");
  assert.deepEqual(pwa.extraArgs, ["tests/pwa/pwa-offline.spec.ts", "-g", "离线"]);

  const cmd = buildPlaywrightCommand({
    mode: pwa.mode,
    extraArgs: pwa.extraArgs,
    cliPath: "/fake/playwright/cli.js",
  });
  assert.deepEqual(cmd, [
    "/fake/playwright/cli.js",
    "test",
    "--config=playwright.pwa.config.ts",
    "tests/pwa/pwa-offline.spec.ts",
    "-g",
    "离线",
  ]);

  const manual = parseRunnerArgs(["--manual"]);
  assert.equal(manual.mode, "manual");
  assert.deepEqual(manual.extraArgs, []);

  const normal = parseRunnerArgs(["tests/ui/empty.spec.ts", "--grep", "空账户"]);
  assert.equal(normal.mode, "playwright");
  assert.deepEqual(normal.extraArgs, ["tests/ui/empty.spec.ts", "--grep", "空账户"]);
});

test("assertDistReadyForPwa 在缺少 dist/index.html 时给出明确构建提示", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "run-ui-qa-dist-"));
  try {
    assert.throws(
      () => assertDistReadyForPwa(tempRoot),
      /PWA QA requires a built client.*npm run build/s,
    );
    await mkdir(path.join(tempRoot, "dist"), { recursive: true });
    assert.throws(
      () => assertDistReadyForPwa(tempRoot),
      /missing index\.html/,
    );
    await writeFile(path.join(tempRoot, "dist", "index.html"), "<!doctype html><html></html>");
    assert.doesNotThrow(() => assertDistReadyForPwa(tempRoot));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("tryReclaimStaleLease 仅回收进程已退出的空闲端口租约，不碰存活租约或已占用端口", async () => {
  const leasesDir = await mkdtemp(path.join(os.tmpdir(), "run-ui-qa-leases-"));
  const warnings = [];
  const warn = (msg) => warnings.push(msg);

  try {
    // 1. Live PID lease is NEVER reclaimed.
    const livePath = path.join(leasesDir, "41001.json");
    await writeFile(livePath, JSON.stringify({ runId: "live-run", pid: process.pid, role: "api", port: 41001 }));
    const liveReclaimed = await tryReclaimStaleLease(livePath, 41001, {
      checkPidAlive: () => true,
      checkPortInUse: async () => false,
      warn,
    });
    assert.equal(liveReclaimed, false);
    assert.equal(JSON.parse(await readFile(livePath, "utf8")).runId, "live-run");

    // 2. Dead PID but port is STILL bound in OS -> NEVER reclaimed.
    const busyServer = await bindEphemeralServer();
    try {
      const boundPath = path.join(leasesDir, `${busyServer.port}.json`);
      await writeFile(boundPath, JSON.stringify({ runId: "orphan-child", pid: 999_999, role: "api", port: busyServer.port }));
      const boundReclaimed = await tryReclaimStaleLease(boundPath, busyServer.port, {
        checkPidAlive: () => false,
        warn,
      });
      assert.equal(boundReclaimed, false);
      assert.equal(JSON.parse(await readFile(boundPath, "utf8")).runId, "orphan-child");
    } finally {
      await busyServer.close();
    }

    // 3. Corrupt / mid-write lease file -> NEVER reclaimed.
    const corruptPath = path.join(leasesDir, "41002.json");
    await writeFile(corruptPath, "{incomplete");
    assert.equal(
      await tryReclaimStaleLease(corruptPath, 41002, {
        checkPidAlive: () => false,
        checkPortInUse: async () => false,
        warn,
      }),
      false,
    );

    // 4. Dead PID AND free port -> safely reclaimed.
    const stalePath = path.join(leasesDir, "41003.json");
    await writeFile(stalePath, JSON.stringify({ runId: "dead-run", pid: 999_998, role: "web", port: 41003 }));
    const staleReclaimed = await tryReclaimStaleLease(stalePath, 41003, {
      checkPidAlive: () => false,
      checkPortInUse: async () => false,
      warn,
    });
    assert.equal(staleReclaimed, true);
    await assert.rejects(readFile(stalePath), { code: "ENOENT" });
    assert.ok(warnings.some((message) => message.includes("reclaimed stale lease") && message.includes("999998")));
  } finally {
    await rm(leasesDir, { recursive: true, force: true });
  }
});

test("createLeaseManager 自动回收僵死租约并跳过存活租约", async () => {
  const leasesDir = await mkdtemp(path.join(os.tmpdir(), "run-ui-qa-mgr-"));
  const warnings = [];
  const warn = (msg) => warnings.push(msg);

  try {
    const livePort = 42001;
    const stalePort = 42002;
    await writeFile(
      path.join(leasesDir, `${livePort}.json`),
      JSON.stringify({ runId: "other-live", pid: process.pid, role: "api", port: livePort }),
    );
    await writeFile(
      path.join(leasesDir, `${stalePort}.json`),
      JSON.stringify({ runId: "other-dead", pid: 999_997, role: "api", port: stalePort }),
    );

    const candidates = [livePort, stalePort];
    let index = 0;
    const manager = await createLeaseManager({
      leasesRoot: leasesDir,
      runId: "current-run",
      runDir: "/tmp/current-run",
      getPort: async () => candidates[index++],
      checkPidAlive: (pid) => pid === process.pid,
      checkPortInUse: async () => false,
      warn,
    });

    const allocated = await manager.reservePort("api");
    assert.equal(allocated, stalePort);

    // Live lease untouched, stale lease now owned by current-run.
    assert.equal(JSON.parse(await readFile(path.join(leasesDir, `${livePort}.json`), "utf8")).runId, "other-live");
    assert.equal(JSON.parse(await readFile(path.join(leasesDir, `${stalePort}.json`), "utf8")).runId, "current-run");

    await manager.releaseAll();
    await assert.rejects(readFile(path.join(leasesDir, `${stalePort}.json`)), { code: "ENOENT" });
    assert.equal(JSON.parse(await readFile(path.join(leasesDir, `${livePort}.json`), "utf8")).runId, "other-live");
  } finally {
    await rm(leasesDir, { recursive: true, force: true });
  }
});

test("isProcessAlive 识别当前进程存活且拒绝非法 PID", () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(0), false);
  assert.equal(isProcessAlive(-1), false);
  assert.equal(isProcessAlive(Number.NaN), false);
});

test("resolveSourceHash 复用合法 UI_QA_SOURCE_HASH 环境变量并在未设置时计算真实哈希", () => {
  const customHash = "0123456789abcdef".repeat(4);
  assert.equal(resolveSourceHash(undefined, { UI_QA_SOURCE_HASH: customHash.toUpperCase() }), customHash);
  const computed = resolveSourceHash(undefined, {});
  assert.match(computed, /^[0-9a-f]{64}$/);
  assert.notEqual(computed, customHash);
});

test("shouldUseTwoStageUiRun 对默认与单文件模式启用阶段感知，对显式项目/帮助参数直接透传", () => {
  assert.equal(shouldUseTwoStageUiRun([], {}), true);
  assert.equal(shouldUseTwoStageUiRun(["tests/ui/empty.spec.ts"], {}), true);
  assert.equal(shouldUseTwoStageUiRun(["-g", "词卡"], {}), true);
  assert.equal(shouldUseTwoStageUiRun(["--help"], {}), false);
  assert.equal(shouldUseTwoStageUiRun(["--list"], {}), false);
  assert.equal(shouldUseTwoStageUiRun(["--project=serial"], {}), false);
  assert.equal(shouldUseTwoStageUiRun(["--workers", "2"], {}), false);
  assert.equal(shouldUseTwoStageUiRun([], { UI_QA_STAGE: "serial" }), false);
  assert.equal(shouldUseTwoStageUiRun([], { UI_QA_SINGLE_STAGE: "1" }), false);
});

test("Vite 预热缓存按依赖哈希发布与复制，彼此运行目录隔离无冲突", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "ui-qa-vite-cache-"));
  try {
    const key = computeViteCacheKey();
    assert.match(key, /^[0-9a-f]{16}$/);

    const run1Cache = path.join(tempRoot, "run-1", "cache");
    const run2Cache = path.join(tempRoot, "run-2", "cache");
    const warmDir = path.join(tempRoot, "warm", key);

    // Cold warm cache returns false on seed.
    assert.equal(await seedViteCacheFromWarm({ runCacheDir: run1Cache, warmCacheDir: warmDir }), false);

    // Simulate run 1 producing deps/_metadata.json + a chunk, then publishing.
    await mkdir(path.join(run1Cache, "deps"), { recursive: true });
    await writeFile(path.join(run1Cache, "deps", "_metadata.json"), '{"hash":"abc"}\n');
    await writeFile(path.join(run1Cache, "deps", "react.js"), "export default {};\n");
    assert.equal(await publishViteCacheToWarm({ runCacheDir: run1Cache, warmCacheDir: warmDir }), true);

    // Second publish is a no-op (warm cache already exists).
    assert.equal(await publishViteCacheToWarm({ runCacheDir: run1Cache, warmCacheDir: warmDir }), false);

    // Run 2 seeds into its own isolated cache directory without sharing writable state.
    assert.equal(await seedViteCacheFromWarm({ runCacheDir: run2Cache, warmCacheDir: warmDir }), true);
    assert.equal(await readFile(path.join(run2Cache, "deps", "_metadata.json"), "utf8"), '{"hash":"abc"}\n');
    assert.equal(await readFile(path.join(run2Cache, "deps", "react.js"), "utf8"), "export default {};\n");

    // Mutating run 2's cache does not mutate the warm cache.
    await writeFile(path.join(run2Cache, "deps", "react.js"), "mutated\n");
    assert.equal(await readFile(path.join(warmDir, "deps", "react.js"), "utf8"), "export default {};\n");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
