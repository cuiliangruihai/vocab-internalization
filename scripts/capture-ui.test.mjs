import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import uiEvidence from "./ui-evidence.cjs";

const {
  assertViewport,
  clearSourceHashCache,
  computeSourceHash,
  createEvidenceMetadata,
  sourceHash,
} = uiEvidence;

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(projectRoot, "scripts", "capture-ui.mjs");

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

test("截图工具在元数据和错误中脱敏敏感查询值", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><html><head><title>Capture test</title></head><body><script>document.title = location.href</script>Ready</body></html>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const directory = await mkdtemp(path.join(os.tmpdir(), "capture-ui-test-"));
  const secret = "retro-[private]-value";
  const baseUrl = `http://127.0.0.1:${address.port}/?next=${encodeURIComponent(encodeURIComponent(`/return?%74oken=${secret}`))}`;
  const selector = `:is(body):not([data-query="?next=/return?%61ccess_token=${secret}"])`;
  const output = path.join(directory, "capture.png");

  try {
    const capture = await runCli([
      `${baseUrl}?%74oken=${secret}`,
      "--wait-for",
      selector,
      "--width",
      "384",
      "--height",
      "640",
      "--output",
      output,
    ]);
    assert.equal(capture.code, 0);
    const metadataPath = output.replace(/\.png$/i, ".json");
    const metadataText = await readFile(metadataPath, "utf8");
    const metadata = JSON.parse(metadataText);
    assert.equal(metadata.waitForSelector, selector.replace(secret, "[REDACTED]"));
    assert.equal(metadataText.includes(secret), false);
    assert.equal(metadata.requestedUrl.includes(secret), false);
    assert.equal(metadata.title.includes(secret), false);
    assert.equal(metadata.schemaVersion, 1);
    assert.equal(metadata.viewportCss.width, 384);
    assert.equal(metadata.viewportCss.height, 640);
    assert.equal(metadata.viewport.innerWidth, 384);
    assert.equal(metadata.viewport.innerHeight, 640);
    assert.equal(metadata.screenshot.widthPx, 384);
    assert.equal(metadata.screenshot.heightPx, 640);
    assert.equal(metadata.screenshot.metadataFile, metadataPath);
    assert.equal(metadata.screenshot.file, output);
    assert.equal(metadata.fullPage, false);
    assert.equal(metadata.timeoutMs, 15_000);
    assert.ok(metadata.elapsedMs >= 0);
    const nestedUrl = new URL(metadata.requestedUrl).searchParams.get("next");
    assert.equal(nestedUrl.includes("%3F"), true);
    assert.equal(nestedUrl.includes("[REDACTED]"), true);
    assert.equal(metadata.sourceHash.length, 64);

    const failedSelector = await runCli([
      baseUrl,
      "--wait-for",
      `#missing?next=/return?access_token=${secret}`,
      "--timeout",
      "500",
      "--output",
      path.join(directory, "failed.png"),
    ]);
    assert.notEqual(failedSelector.code, 0);
    assert.equal(`${failedSelector.stdout}${failedSelector.stderr}`.includes(secret), false);

    const invalidWidth = await runCli([
      "--width",
      `https%3A%2F%2Flocalhost%2F%3F%2574oken%3D${secret}`,
    ]);
    assert.notEqual(invalidWidth.code, 0);
    assert.equal(`${invalidWidth.stdout}${invalidWidth.stderr}`.includes(secret), false);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(directory, { recursive: true, force: true });
  }
});

test("共享交互证据元数据遵守视口、源码哈希和脱敏契约", () => {
  const secret = "interactive-private-value";
  const pageInfo = {
    viewport: {
      innerWidth: 375,
      innerHeight: 812,
      clientWidth: 375,
      clientHeight: 812,
      visualWidth: 375,
      visualHeight: 812,
      devicePixelRatio: 1,
    },
    document: { width: 375, height: 1200 },
  };
  const image = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image, 0);
  image.writeUInt32BE(375, 16);
  image.writeUInt32BE(260, 20);

  assertViewport(pageInfo, { width: 375, height: 812 });
  assert.throws(
    () => assertViewport(pageInfo, { width: 320, height: 812 }),
    /视口与请求尺寸不符/,
  );

  const metadata = createEvidenceMetadata({
    startedAt: new Date("2026-10-18T10:00:00.000Z"),
    capturedAt: new Date("2026-10-18T10:00:00.125Z"),
    revisionHash: "a".repeat(64),
    requestedUrl: `http://127.0.0.1:5173/?access_token=${secret}`,
    finalUrl: `http://127.0.0.1:5173/?access_token=${secret}`,
    title: `Interactive ?access_token=${secret}`,
    pageInfo,
    waitForSelector: `[data-state="?password=${secret}"]`,
    screenshotPath: "/tmp/interactive.png",
    metadataPath: "/tmp/interactive.json",
    image,
  });
  const serialized = JSON.stringify(metadata);
  assert.equal(serialized.includes(secret), false);
  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.sourceHash, "a".repeat(64));
  assert.equal(metadata.elapsedMs, 125);
  assert.deepEqual(metadata.viewportCss, { width: 375, height: 812 });
  assert.equal(metadata.screenshot.widthPx, 375);
  assert.equal(metadata.screenshot.heightPx, 260);
  assert.equal(metadata.screenshot.byteLength, image.length);
  assert.equal(metadata.waitForSelector.includes("[REDACTED]"), true);
  assert.throws(
    () => createEvidenceMetadata({
      startedAt: new Date(),
      revisionHash: "invalid",
      requestedUrl: "http://127.0.0.1/",
      finalUrl: "http://127.0.0.1/",
      title: "test",
      pageInfo,
      screenshotPath: "/tmp/invalid.png",
      image,
    }),
    /有效的 SHA-256/,
  );
});

test("sourceHash 支持 UI_QA_SOURCE_HASH 覆盖、进程内缓存与 forceRefresh 强制重算", () => {
  const realHash = computeSourceHash(projectRoot);
  assert.match(realHash, /^[0-9a-f]{64}$/);

  clearSourceHashCache();
  try {
    // Valid 64-hex UI_QA_SOURCE_HASH overrides default root and normalizes to lowercase.
    const upperOverride = "A1B2C3D4".repeat(8);
    assert.equal(
      sourceHash(projectRoot, { env: { UI_QA_SOURCE_HASH: upperOverride } }),
      upperOverride.toLowerCase(),
    );

    // Invalid env values are ignored and fall back to computing the real hash.
    assert.equal(
      sourceHash(projectRoot, { env: { UI_QA_SOURCE_HASH: "not-a-valid-sha256" } }),
      realHash,
    );

    // forceRefresh bypasses both env override and memo cache.
    assert.equal(
      sourceHash(projectRoot, { forceRefresh: true, env: { UI_QA_SOURCE_HASH: upperOverride } }),
      realHash,
    );

    // In-process memo cache returns the computed hash when env override is absent.
    assert.equal(sourceHash(projectRoot, { env: {} }), realHash);
  } finally {
    clearSourceHashCache();
  }
});
