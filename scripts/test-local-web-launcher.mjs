// Run after npm run build on macOS. Only synthetic data is written; never use the linked desktop profile.
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const qa = path.join(root, "work", "local-product-qa");
await mkdir(qa, { recursive: true });
const run = await mkdtemp(path.join(qa, "run-"));
const portable = process.argv[2] ? path.resolve(process.argv[2]) : null;
const launcher = portable ? path.join(portable, "开始学习.command") : path.join(root, "打开词汇内化.command");
// No portable-root override on first launch: exercise Finder’s normal location under this test HOME.
const profile = path.join(run, "Library", "Application Support", "词汇内化便携版");
const env = { PATH: portable ? "/usr/bin:/bin" : process.env.PATH, LANG: "en_US.UTF-8", HOME: run,
  VOCAB_DATA_DIR: path.join(run, "data"), VOCAB_ENV_PATH: path.join(run, "settings.env"),
  SENSENOVA_AGENT_ENABLED: "false", TTS_PROVIDER: "none", NO_PROXY: "127.0.0.1,localhost",
  HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", PYTHONUNBUFFERED: "1" };
let server, exited, browser;
async function start(port) {
  server = spawn(launcher, ["--no-browser", "--port", String(port)],
    { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] });
  exited = once(server, "exit");
  const lines = createInterface({ input: server.stdout });
  const timeout = setTimeout(() => server?.kill("SIGTERM"), 120_000);
  try { for await (const line of lines) {
    const match = line.match(/^词汇内化已就绪：(http:\/\/127\.0\.0\.1:\d+\/)$/u);
    if (match) return match[1];
  } } finally { clearTimeout(timeout); }
  throw new Error("Local launcher exited without a verified learning page");
}
async function stop() {
  if (!server) return;
  if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
  const [code] = await exited;
  server = undefined;
  assert.equal(code, 0, "Local launcher must shut down cleanly");
}
async function launchPage(url) {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  page.setDefaultTimeout(30_000);
  await page.goto(url);
  await expect(page.getByRole("textbox", { name: "输入单词或短语" })).toBeVisible();
  return page;
}
try {
  const url = await start(0);
  let page = await launchPage(url);
  const health = await page.request.get(url + "api/health");
  assert.equal(health.headers()["x-vocab-local-edition"], portable ? "portable" : "source");
  for (const headers of [{ Origin: "https://example.invalid" }, { Host: "example.invalid" }, { "Sec-Fetch-Site": "cross-site" }]) {
    assert.equal((await page.request.get(url + "api/health", { headers })).status(), 403);
  }
  const pinned = ["--no-browser", "--port", new URL(url).port];
  assert.ok(execFileSync(launcher, pinned, { env, cwd: run, encoding: "utf8", timeout: 20_000 }).includes(url));
  const otherRoot = path.join(run, "different profile");
  const collision = spawnSync(launcher, pinned, { cwd: run, encoding: "utf8", timeout: 20_000,
    env: { ...env, VOCAB_PORTABLE_ROOT: otherRoot, VOCAB_DATA_DIR: path.join(otherRoot, "data") } });
  assert.equal(collision.status, 1, "A different profile must not reuse this URL");
  assert.match(collision.stderr, /没有停止或接管其他服务/u);
  await page.getByRole("textbox", { name: "输入单词或短语" }).fill("abandon");
  await page.getByRole("button", { name: "查询单词或短语" }).click();
  const card = page.getByRole("dialog", { name: "abandon单词卡" });
  await expect(card).toContainText("放弃");
  await card.getByRole("button", { name: "加入学习" }).click();
  await card.getByRole("button", { name: "查看详情" }).click();
  const tasks = page.waitForResponse(res => /\/api\/items\/[^/]+\/practice(?:\?|$)/.test(res.url()) && res.request().method() === "POST");
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  const response = await tasks;
  assert.ok(response.ok());
  const { tasks: [task] } = await response.json();
  assert.equal(task.item_text, "abandon");
  assert.equal(task.skill, "reading");
  assert.ok(task.correct_answer.includes("放弃"));
  await page.getByRole("button", { name: task.correct_answer, exact: true }).click();
  await expect(card.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "12");
  await card.getByRole("button", { name: "我记住了，继续" }).click();
  await expect(page.getByRole("heading", { name: "这一轮，完成了。" })).toBeVisible();
  await page.getByRole("button", { name: "返回学习项", exact: true }).click();
  await page.getByRole("button", { name: "学习进度", exact: true }).click();
  await expect(page.getByRole("heading", { name: "学习进度", exact: true })).toBeVisible();
  await browser.close(); browser = undefined;
  await stop();
  const restarted = await start(Number(new URL(url).port));
  page = await launchPage(restarted);
  await page.getByRole("button", { name: "学习项", exact: true }).click();
  await page.getByRole("button", { name: "查看 abandon 单词卡", exact: true }).click();
  await expect(cardFor(page).getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "12");
  const item = await (await page.request.get(new URL("/api/items/" + task.item_id, restarted).href)).json();
  assert.equal(item.skills.reading, 12);
  await page.screenshot({ path: path.join(run, "reopened-score.png") });
  await browser.close(); browser = undefined;
  await stop();
  if (portable) {
    execFileSync(path.join(portable, "导出学习备份.command"), [], { env, cwd: run });
    const [archive] = (await readdir(path.join(profile, "backups"))).filter(name => name.endsWith(".vocab-backup"));
    assert.ok(archive);
    const restored = path.join(run, "restored-profile");
    const restore = path.join(portable, "恢复学习备份.command");
    const file = path.join(profile, "backups", archive);
    env.VOCAB_PORTABLE_ROOT = restored;
    const restoreOpts = { env, cwd: run, encoding: "utf8", timeout: 30_000 };
    assert.match(execFileSync(restore, [file], { ...restoreOpts, input: "\n" }), /已取消/u);
    await assert.rejects(access(restored), { code: "ENOENT" });
    assert.match(execFileSync(restore, [file], { ...restoreOpts, input: "恢复\n" }), /恢复成功/u);
    const url = await start(0);
    const restoredItem = await (await fetch(url + "api/items/" + task.item_id)).json();
    assert.equal(restoredItem.skills.reading, 12);
    const locked = spawnSync(restore, [file], { ...restoreOpts, input: "恢复\n" });
    assert.equal(locked.status, 1);
    assert.match(locked.stderr, /另一端学习服务正在使用这份资料/u);
    await stop();
  }
  let offlineContent;
  if (portable) {
    // A separate, new user exercises a real multi-question queue in the shipped build.
    env.VOCAB_PORTABLE_ROOT = path.join(run, "offline content");
    const url = await start(0);
    page = await launchPage(url);
    const api = page.request;
    const { word_books: books } = await (await api.get(url + "api/wordbook/books")).json();
    assert.ok(["cet4", "cet6", "kaoyan-english", "ielts-english"].every(id => books.some(book => book.id === id && book.total_words > 0)));
    for (const [text, meaning_zh] of [["orchard", "果园"], ["lantern", "灯笼"]]) {
      const result = await api.post(url + "api/items", { data: { text, meaning_zh, item_type: "word", priority: "recognize", practice_skills: ["reading"] } });
      assert.equal(result.status(), 201);
    }
    const { tasks } = await (await api.get(url + "api/practice/today?skill=reading")).json();
    assert.equal(tasks.length, 2);
    await page.reload();
    await page.getByRole("button", { name: /阅读练习/ }).click();
    for (const task of tasks) {
      await expect(page.getByRole("button", { name: task.item_text + "，点击播放发音", exact: true })).toBeVisible();
      await page.getByRole("button", { name: task.correct_answer, exact: true }).click();
      const feedback = page.getByRole("dialog", { name: task.item_text + "单词卡", exact: true });
      await feedback.getByRole("button", { name: "我记住了，继续", exact: true }).click();
    }
    await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
    for (const task of tasks) assert.equal((await (await api.get(url + "api/items/" + task.item_id)).json()).skills.reading, 12);
    const article = await api.post(url + "api/reading/articles", { data: { title: "My orchard", content: "A lantern lights the orchard.", source_type: "paste" } });
    assert.equal(article.status(), 201);
    const { articles } = await (await api.get(url + "api/reading/articles")).json();
    assert.ok(articles.some(a => a.title === "My orchard"));
    const session = await api.post(url + "api/learning/course-tasks/practice", { data: { course_id: "morphology", include_offline_materials: true } });
    assert.ok(session.ok());
    const { tasks: [course] } = await session.json();
    assert.ok(course.correct_answer);
    assert.ok((await api.post(url + "api/learning/course-tasks/practice/" + course.id + "/submit", { data: { user_answer: course.correct_answer } })).ok());
    offlineContent = { multiQuestionRound: tasks.length, seededBooks: books.length, articleSaved: true, courseAnswerAccepted: true };
    await browser.close(); browser = undefined;
    await stop();
  }
  const result = { passed: true, offlineContent, entry: portable ? "portable ZIP" : "Finder launcher", backupRoundTrip: Boolean(portable), freshProfile: true, profileCollisionRejected: true, crossSiteRejected: true, word: item.text,
    persistedReadingScore: item.skills.reading, restartedServer: true, newBrowserSession: true };
  await writeFile(path.join(run, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ ...result, evidence: run }));
} finally {
  try { await browser?.close(); } finally { await stop(); }
}
function cardFor(page) { return page.getByRole("dialog", { name: "abandon单词卡" }); }
