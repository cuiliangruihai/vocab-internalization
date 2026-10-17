import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
    response.end("<!doctype html><html><head><title>Capture test</title></head><body>Ready</body></html>");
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
