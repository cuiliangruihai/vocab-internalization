import assert from "node:assert/strict";
import { _electron as electron, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../..", import.meta.url));
const packaged = process.argv.includes("--packaged");
const run = join(root, "work", "desktop-qa", `${Date.now()}-${packaged ? "packaged" : "dev"}`);
const legacy = join(run, "legacy");
const profile = join(run, "profile");
const backup = join(run, "learning.vocab-backup");
mkdirSync(run, { recursive: true });
const python = process.env.VOCAB_PYTHON || "python";
execFileSync(python, ["-m", "desktop.tests.seed", legacy], { cwd: root, stdio: "pipe" });
const env = { ...process.env, VOCAB_DESKTOP_ROOT: profile, VOCAB_LEGACY_PROJECT_DIR: legacy,
  VOCAB_DISABLE_DISCOVERY: "1", VOCAB_DESKTOP_TEST: "1", VOCAB_PYTHON: python };
delete env.ELECTRON_RUN_AS_NODE;
const options = {
  executablePath: packaged ? join(root, "release/desktop/mac-arm64/词汇内化.app/Contents/MacOS/词汇内化") : require("electron"),
  args: packaged ? [] : [join(root, "desktop/main.cjs")], cwd: root, env, timeout: 120_000,
};
if (packaged) {
  const entries = require("@electron/asar").listPackage(join(root, "release/desktop/mac-arm64/词汇内化.app/Contents/Resources/app.asar"));
  assert.equal(entries.filter(entry => /^\/node_modules\/(?:@capacitor(?:-community)?|pyodide)(?:\/|$)/.test(entry)).length, 0,
    "Mac package must exclude phone runtimes and their generated native build caches");
}
let application;
try {
  application = await electron.launch(options);
  application.process().stderr?.on("data", chunk => { if (chunk.toString().includes("Desktop")) process.stderr.write(chunk); });
  let page = await application.firstWindow({ timeout: 120_000 });
  page.setDefaultTimeout(30_000);
  await expect(page.getByRole("dialog", { name: "发现现有学习数据" })).toBeVisible({ timeout: 120_000 });
  assert.equal(await page.evaluate(async () => (await window.vocabDesktop.status()).configCopied), true);
  await page.screenshot({ path: join(run, "first-import.png") });
  await page.getByRole("button", { name: "导入现有学习数据", exact: true }).click();
  let importStatus;
  try {
    await expect.poll(async () => {
      try {
        importStatus = await page.evaluate(async () => window.vocabDesktop.status());
        return importStatus.onboarding;
      } catch { return true; }
    }, { timeout: 120_000 }).toBe(false);
  } catch (error) {
    writeFileSync(join(run, "import-status.json"), JSON.stringify(importStatus ?? null, null, 2));
    await page.screenshot({ path: join(run, "import-failed.png") }).catch(() => {});
    writeFileSync(join(run, "import-alerts.json"), JSON.stringify(await page.getByRole("alert").allTextContents().catch(() => [])));
    throw error;
  }
  const count = async () => page.evaluate(async () => {
    const response = await fetch("/api/items");
    const data = await response.json();
    return Array.isArray(data) ? data.length : data.items.length;
  });
  await expect.poll(count).toBe(2);
  if (packaged) {
    const tts = await page.evaluate(async () => {
      const configured = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: { enabled: false }, tts: { provider: "gemini", enabled: true } }) });
      const settings = await configured.json();
      if (settings.tts?.api_key?.configured) throw new Error("Packaged TTS smoke requires a key-free QA profile");
      const response = await fetch("/api/settings/tts/preview", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Have a wonderful day!" }) });
      return { configured: configured.status, status: response.status, detail: await response.text() };
    });
    writeFileSync(join(run, "tts-preview.json"), JSON.stringify(tts, null, 2));
    assert.equal(tts.configured, 200);
    assert.equal(tts.status, 409, JSON.stringify(tts));
    assert.ok(tts.detail.includes("API Key"), JSON.stringify(tts));
    const offlineWord = await page.evaluate(async () => {
      const response = await fetch("/api/items", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "journey", meaning_zh: "旅行", item_type: "word", primary_skill: "reading" }),
      });
      const item = await response.json();
      if (!response.ok) throw new Error(`Packaged word intake failed with ${response.status}`);
      const removed = await fetch(`/api/items/${item.id}`, { method: "DELETE" });
      if (!removed.ok) throw new Error("Packaged QA word cleanup failed");
      return item;
    });
    assert.equal(offlineWord.text, "journey");
    assert.equal(offlineWord.inflection_review, null, "Packaged offline dictionary must recognize an independent base word");
  }
  assert.ok(existsSync(join(profile, "work/pronunciation-audio/1234567890abcdef.wav")));
  assert.equal(await page.evaluate(async () => (await fetch("/api/auth/me")).status), 404);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "桌面版与本地数据" })).toBeVisible();
  if (!packaged) {
    const css = join(root, "src/components/desktop/desktop.css");
    const originalCss = readFileSync(css, "utf8");
    try {
      writeFileSync(css, originalCss + "\n.desktop-settings { --desktop-hmr-probe: saved; }\n");
      await expect.poll(() => page.locator(".desktop-settings").evaluate(element => getComputedStyle(element).getPropertyValue("--desktop-hmr-probe").trim())).toBe("saved");
    } finally { writeFileSync(css, originalCss); }
    const pythonFile = join(root, "api/desktop_security.py");
    const originalPython = readFileSync(pythonFile, "utf8");
    let started = await page.evaluate(() => performance.timeOrigin);
    try {
      writeFileSync(pythonFile, originalPython + "\n# desktop reload smoke probe\n");
      await page.waitForFunction(value => performance.timeOrigin > value, started);
      started = await page.evaluate(() => performance.timeOrigin);
    } finally { writeFileSync(pythonFile, originalPython); }
    await page.waitForFunction(value => performance.timeOrigin > value, started);
    await expect.poll(count).toBe(2);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.getByRole("heading", { name: "桌面版与本地数据" })).toBeVisible();
  }
  await page.screenshot({ path: join(run, "desktop-settings.png"), fullPage: true });
  await application.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }); }, backup);
  await page.getByRole("button", { name: "导出备份", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "学习数据和关联材料已导出备份" })).toBeVisible({ timeout: 120_000 });
  assert.ok(existsSync(backup));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    window.dispatchEvent(new Event("offline"));
  });
  await expect(page.getByText("离线 · 本地学习可用", { exact: true })).toBeVisible();
  assert.equal(await page.evaluate(async () => (await fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "battery", item_type: "word", meaning_zh: "电池" }) })).status), 201);
  assert.equal(await count(), 3);
  if (packaged) {
    const native = join(root, "release/desktop/mac-arm64/词汇内化.app/Contents/Resources/native/vocab-document");
    const recognized = JSON.parse(execFileSync(native, ["ocr", join(legacy, "sample.pdf")], { encoding: "utf8" }));
    assert.ok(recognized.join(" ").toLowerCase().includes("retain progress offline"));
    const result = await page.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), letter => letter.charCodeAt(0));
      const form = new FormData();
      form.append("file", new File([bytes], "sample.pdf", { type: "application/pdf" }));
      const response = await fetch("/api/reading/pdf-import", { method: "POST", body: form });
      return { status: response.status, body: await response.json() };
    }, readFileSync(join(legacy, "sample.pdf")).toString("base64"));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.ok(result.body.content.includes("retain progress offline"));
    const paper = await page.evaluate(async encoded => {
      const form = new FormData();
      form.append("file", new File([Uint8Array.from(atob(encoded), letter => letter.charCodeAt(0))], "sample.pdf", { type: "application/pdf" }));
      const response = await fetch("/api/exams/import", { method: "POST", body: form });
      return { status: response.status, body: await response.json() };
    }, readFileSync(join(legacy, "sample.pdf")).toString("base64"));
    assert.equal(paper.status, 202, JSON.stringify(paper.body));
    const paperId = paper.body.paper?.id ?? paper.body.id;
    assert.ok(paperId, JSON.stringify(paper.body));
    await expect.poll(() => page.evaluate(async id => (await fetch(`/api/exams/${id}/pages/1`)).status, paperId), { timeout: 60_000 }).toBe(200);
    const previewOpened = application.waitForEvent("window");
    await page.evaluate(id => window.open(`/api/exams/${id}/pages/1`, "_blank"), paperId);
    const preview = await previewOpened;
    await preview.waitForLoadState();
    assert.ok(preview.url().includes(`/api/exams/${paperId}/pages/1`));
    assert.equal(await preview.evaluate(() => typeof window.vocabDesktop), "undefined");
    await preview.close();
    await page.evaluate(id => {
      const frame = document.createElement("iframe");
      frame.id = "desktop-pdf-smoke";
      frame.src = `/api/exams/${id}/source`;
      frame.style.cssText = "position:fixed;inset:20px;width:1000px;height:760px;z-index:999999;background:white";
      document.body.append(frame);
    }, paperId);
    await expect.poll(async () => {
      const screenshot = join(run, "embedded-pdf.png");
      await page.screenshot({ path: screenshot });
      return execFileSync(native, ["ocr-image", screenshot], { encoding: "utf8" }).toLowerCase();
    }, { timeout: 30_000, intervals: [1000, 2000] }).toContain("retain progress offline");
    await page.evaluate(() => document.getElementById("desktop-pdf-smoke")?.remove());
  }
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, backup);
  await page.getByRole("button", { name: "恢复备份", exact: true }).click();
  await expect.poll(async () => { try { return await count(); } catch { return 0; } }, { timeout: 120_000 }).toBe(2);
  assert.ok(readFileSync(join(profile, ".env"), "utf8").includes("synthetic-smoke-key"));
  if (packaged) {
    await page.evaluate(() => localStorage.setItem("desktop-smoke", "persisted"));
    await application.close();
    application = await electron.launch(options);
    page = await application.firstWindow({ timeout: 120_000 });
    await page.waitForFunction(() => !!window.vocabDesktop);
    assert.equal(await page.evaluate(() => localStorage.getItem("desktop-smoke")), "persisted");
    await expect.poll(count).toBe(2);
  }
  console.log(JSON.stringify({ result: "passed", mode: packaged ? "packaged" : "dev", evidence: run }));
} finally { await application?.close(); }
