import assert from "node:assert/strict";
import { _electron as electron, expect } from "@playwright/test";
import { mkdirSync, writeFileSync, createWriteStream, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";

const root = fileURLToPath(new URL("../..", import.meta.url));
const run = join(root, "work/desktop-qa", `${Date.now()}-shared-profile`);
const profile = join(run, "profile");
mkdirSync(run, { recursive: true });
const empty = join(run, "empty.txt");
writeFileSync(empty, "");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VOCAB_|SENSENOVA_|MIMO_)/.test(key)));
Object.assign(env, { VOCAB_DESKTOP_ROOT: profile, VOCAB_LOCAL_PROFILE: profile, VOCAB_DISABLE_DISCOVERY: "1",
  VOCAB_DESKTOP_TEST: "1", SENSENOVA_AGENT_ENABLED: "false" });
delete env.ELECTRON_RUN_AS_NODE;
for (const name of ["CET_WORD_LIST_PATH", "CET4_WORD_LIST_PATH", "CET6_WORD_LIST_PATH", "KAOYAN_WORD_LIST_PATH", "IELTS_WORD_LIST_PATH"]) env[name] = empty;
const options = { executablePath: join(root, "release/desktop/mac-arm64/词汇内化.app/Contents/MacOS/词汇内化"), env, cwd: root, timeout: 60000 };
let app;
let web;
const webLog = createWriteStream(join(run, "web.log"));
async function launch() {
  app = await electron.launch(options);
  const page = await app.firstWindow({ timeout: 60000 });
  await expect(page.getByRole("button", { name: "设置", exact: true })).toBeVisible({ timeout: 60000 });
  return page;
}
try {
  let page = await launch();
  const item = await page.evaluate(async () => (await fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "canvas", item_type: "word", meaning_zh: "画布" }) })).json());
  assert.ok(item.id);
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  web = spawn(process.env.VOCAB_PYTHON || "python", ["-m", "scripts.local_web", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  web.stdout.pipe(webLog, { end: false });
  web.stderr.pipe(webLog, { end: false });
  const api = async (path, init) => {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, { ...init, signal: AbortSignal.timeout(5000) });
    assert.ok(response.ok, `${path}: ${response.status}`);
    return response.json();
  };
  await expect.poll(async () => {
    assert.equal(web.exitCode, null, "Web service exited");
    try { return (await api("/health")).ok; } catch { return false; }
  }, { timeout: 60000 }).toBe(true);
  assert.equal((await api(`/items/${item.id}`)).meaning_zh, "画布");
  await api(`/items/${item.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ meaning_zh: "帆布" }) });
  assert.equal(await page.evaluate(async id => (await (await fetch(`/api/items/${id}`)).json()).meaning_zh, item.id), "帆布");
  const boosted = await api(`/items/${item.id}/skills/reading/boost`, { method: "POST" });
  assert.deepEqual(await page.evaluate(async id => (await (await fetch(`/api/items/${id}`)).json()).skill_states, item.id), boosted.skill_states);
  await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, join(run, "blocked.vocab-backup"));
  const blocked = await page.evaluate(async () => { try { await window.vocabDesktop.exportBackup(); return "unexpected success"; } catch (error) { return error.message; } });
  assert.ok(blocked.includes("另一端"), blocked);
  assert.equal(existsSync(join(run, "blocked.vocab-backup")), false);
  assert.equal(await page.evaluate(async id => (await (await fetch(`/api/items/${id}`)).json()).meaning_zh, item.id), "帆布");
  await app.close();
  app = undefined;
  const second = await api("/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "project", item_type: "word", meaning_zh: "项目" }) });
  page = await launch();
  assert.equal(await page.evaluate(async id => (await (await fetch(`/api/items/${id}`)).json()).text, second.id), "project");
  const webExited = once(web, "exit");
  web.kill("SIGTERM");
  await webExited;
  web = undefined;
  assert.equal(await page.evaluate(async id => (await (await fetch(`/api/items/${id}`)).json()).meaning_zh, item.id), "帆布");
  await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, join(run, "shared.vocab-backup"));
  await page.evaluate(() => window.vocabDesktop.exportBackup());
  assert.ok(existsSync(join(run, "shared.vocab-backup")));
  console.log(JSON.stringify({ result: "passed", mode: "packaged-shared-profile", evidence: run }));
} finally {
  await app?.close();
  if (web && web.exitCode === null) { const exited = once(web, "exit"); web.kill("SIGTERM"); await exited; }
  webLog.end();
}
