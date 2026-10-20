import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { verifyChromium } from "./check-web-verification-environment.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Chromium 预检通过注入的启动器检查可执行文件、启动和关闭", async () => {
  const events = [];
  const chromium = {
    executablePath: () => "/fake/chromium",
    launch: async options => {
      events.push(["launch", options]);
      return { close: async () => events.push(["close"]) };
    },
  };

  await verifyChromium(chromium, { exists: executablePath => executablePath === "/fake/chromium" });

  assert.deepEqual(events, [
    ["launch", { headless: true, timeout: 10_000 }],
    ["close"],
  ]);
});

test("缺少 Chromium 时提示安装命令且不尝试启动", async () => {
  let launchAttempted = false;
  const chromium = {
    executablePath: () => "/missing/chromium",
    launch: async () => { launchAttempted = true; },
  };

  await assert.rejects(
    verifyChromium(chromium, { exists: () => false }),
    /找不到 Playwright Chromium：\/missing\/chromium[\s\S]*npx playwright install chromium/,
  );
  assert.equal(launchAttempted, false);
});

test("Chromium 启动失败时给出浏览器和 Linux 依赖修复命令", async () => {
  const chromium = {
    executablePath: () => "/fake/chromium",
    launch: async () => { throw new Error("missing shared library"); },
  };

  await assert.rejects(
    verifyChromium(chromium, { exists: () => true }),
    /Playwright Chromium 启动失败：missing shared library[\s\S]*npx playwright install --with-deps chromium/,
  );
});

test("npm run verify:web 在构建脚本前执行 preverify:web", async () => {
  const rootPackage = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  assert.match(
    rootPackage.scripts["preverify:web"],
    /check-node-version\.mjs.*&&.*check-web-verification-environment\.mjs/,
  );

  const directory = await mkdtemp(path.join(os.tmpdir(), "verify-web-preflight-test-"));
  const scriptsDirectory = path.join(directory, "scripts");
  const buildMarker = path.join(directory, "build-ran");
  const preflightMarker = path.join(directory, "preflight-ran");
  const buildScript = path.join(scriptsDirectory, "build-marker.mjs");
  const failedPreflightScript = path.join(scriptsDirectory, "failed-preflight.mjs");
  const nodeVersionCheck = path.join(projectRoot, "scripts", "check-node-version.mjs");

  try {
    await mkdir(scriptsDirectory);
    await writeFile(buildScript, `import { writeFile } from "node:fs/promises"; await writeFile(${JSON.stringify(buildMarker)}, "built");\n`);
    await writeFile(
      failedPreflightScript,
      `import { writeFile } from "node:fs/promises"; await writeFile(${JSON.stringify(preflightMarker)}, "checked"); console.error("mock Chromium preflight failure"); process.exitCode = 1;\n`,
    );

    const scripts = {
      ...rootPackage.scripts,
      "preverify:web": `node ${JSON.stringify(nodeVersionCheck)} && node ${JSON.stringify(failedPreflightScript)}`,
      "build": `node ${JSON.stringify(buildScript)}`,
      "check:ui": "node -e \"process.exit(0)\"",
      "test:qa-tools": "node -e \"process.exit(0)\"",
      "test:ui": "node -e \"process.exit(0)\"",
    };
    await writeFile(
      path.join(directory, "package.json"),
      JSON.stringify({ name: "verify-web-preflight-test", private: true, scripts }, null, 2),
    );

    const command = process.env.npm_execpath ? process.execPath : "npm";
    const args = process.env.npm_execpath
      ? [process.env.npm_execpath, "--prefix", directory, "run", "verify:web"]
      : ["--prefix", directory, "run", "verify:web"];
    const result = await new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: projectRoot,
        env: { ...process.env },
      });
      let output = "";
      child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
      child.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; });
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal, output }));
    });

    assert.notEqual(result.code, 0, result.output);
    assert.equal(result.signal, null, result.output);
    assert.match(result.output, /Node\.js .* meets the minimum version/);
    assert.match(result.output, /npm .* supports package-lock\.json lockfileVersion 3/);
    assert.match(result.output, /mock Chromium preflight failure/);
    assert.equal(await readFile(preflightMarker, "utf8"), "checked");
    await assert.rejects(readFile(buildMarker), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
