import { test, expect, type Page } from "@playwright/test";
import { evidence, navigate, ready } from "../../../tests/ui/fixtures";
import catalog from "../../../data/course-catalog.json" with { type: "json" };

async function localRequest(page: Page, path: string, method = "GET", data?: unknown) {
  return page.evaluate(async ({ path, method, data }) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
    return { status: response.status, body: await response.json() };
  }, { path, method, data });
}

test("first mobile lookup can enroll and complete vocabulary without network or AI configuration", async ({ page, context }, info) => {
  const outbound: string[] = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") { outbound.push(url.hostname); await route.abort(); }
    else if (url.pathname.startsWith("/api/")) throw new Error(`Local API escaped the worker: ${url.pathname}`);
    else await route.continue();
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible({ timeout: 90_000 });
  await page.getByPlaceholder("例如 approach").fill("abandon");
  await page.getByRole("button", { name: "查询单词或短语", exact: true }).click();
  const card = page.getByRole("dialog", { name: "abandon单词卡", exact: true });
  await expect(card).toContainText("放弃");
  await ready(page);
  await card.getByRole("button", { name: "加入学习", exact: true }).click();
  await expect(card.getByRole("button", { name: "查看详情", exact: true })).toBeVisible();
  await card.locator('button[aria-label="关闭单词卡"]').click();
  await page.getByRole("button", { name: "开始今日练习", exact: true }).click();
  await expect(page.locator(".practice-continuity")).toBeVisible();
  const task = (await localRequest(page, "/api/practice/today")).body.tasks.find((task: { item_text: string }) => task.item_text === "abandon");
  expect(task).toBeTruthy();
  await page.getByRole("button", { name: task.correct_answer, exact: true }).click();
  await expect(card).toBeVisible();
  const saved = (await localRequest(page, `/api/items/${task.item_id}`)).body;
  expect(saved.skills.reading).toBe(12);
  expect(saved.skill_states.find((state: { skill: string }) => state.skill === "reading").review_count).toBe(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "今日任务已完成", exact: true })).toBeVisible({ timeout: 90_000 });
  expect((await localRequest(page, `/api/items/${task.item_id}`)).body.skills.reading).toBe(12);
  await evidence(page, info, "mobile-first-vocabulary-saved");
  expect(outbound).toEqual([]);
});

test("a fresh mobile learner can select a public wordbook and receive a complete offline plan", async ({ page, context }, info) => {
  const outbound: string[] = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") { outbound.push(url.hostname); await route.abort(); }
    else if (url.pathname.startsWith("/api/")) throw new Error(`Local API escaped the worker: ${url.pathname}`);
    else await route.continue();
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible({ timeout: 90_000 });
  await navigate(page, "学习计划");
  await page.getByRole("button", { name: "每日设置", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("每日新学能力单元", { exact: true }).fill("2");
  const selected = dialog.getByRole("checkbox", { checked: true });
  while (await selected.count()) await selected.first().uncheck();
  await dialog.getByRole("checkbox", { name: /^CET4 词汇表.*内置词表/ }).check();
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(dialog).not.toBeVisible({ timeout: 30_000 });
  const today = (await localRequest(page, "/api/practice/today")).body;
  expect(today.new_item_count).toBe(2);
  expect(today.tasks.length).toBe(2);
  expect(today.tasks.every((task: { correct_answer: string }) => task.correct_answer && task.correct_answer !== "待补充释义")).toBe(true);
  await page.reload();
  await expect(page.getByRole("button", { name: "开始今日练习", exact: true })).toBeEnabled({ timeout: 90_000 });
  await page.getByRole("button", { name: "开始今日练习", exact: true }).click();
  await expect(page.locator(".practice-options button")).toHaveCount(4);
  await evidence(page, info, "mobile-wordbook-offline-plan");
  expect(outbound).toEqual([]);
});

test("unchanged local reads do not rewrite the entire mobile profile", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible({ timeout: 90_000 });
  const writes = await page.evaluate(async () => {
    const original = IDBObjectStore.prototype.put;
    let writes = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "learn-english-mobile-profile") writes++;
      return original.apply(this, args);
    };
    try {
      for (let index = 0; index < 3; index++) {
        const response = await fetch("/api/health");
        if (!response.ok || !(await response.json()).ok) throw new Error("Local health request failed");
      }
      return writes;
    } finally { IDBObjectStore.prototype.put = original; }
  });
  expect(writes).toBe(0);
  const created = await localRequest(page, "/api/items", "POST", { text: "apple", meaning_zh: "苹果", item_type: "word", note: "aa" });
  expect(created.status).toBe(201);
  expect((await localRequest(page, `/api/items/${created.body.id}`, "PUT", { note: "bb" })).status).toBe(200);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  expect((await localRequest(page, `/api/items/${created.body.id}`)).body.note).toBe("bb");
});

test("bundled mobile client starts, grades and restores learning without an HTTP backend", async ({ page, context }, info) => {
  const outbound: string[] = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") { outbound.push(url.hostname); await route.abort(); }
    else if (url.pathname.startsWith("/api/")) throw new Error(`Local API escaped the worker: ${url.pathname}`);
    else await route.continue();
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("安装到主屏幕", { exact: true })).toHaveCount(0);
  const created = await localRequest(page, "/api/items", "POST", { text: "apple", meaning_zh: "苹果", item_type: "word", priority: "core" });
  expect(created.status).toBe(201);
  const second = await localRequest(page, "/api/items", "POST", { text: "orange", meaning_zh: "橙子", item_type: "word", priority: "core" });
  expect(second.status).toBe(201);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const today = await localRequest(page, "/api/practice/today");
  expect(today.status).toBe(200);
  const task = today.body.tasks.find((task: { item_id: string }) => task.item_id === created.body.id);
  expect(task).toBeTruthy();
  expect((await localRequest(page, `/api/practice/${task.id}/submit`, "POST", { user_answer: "苹果" })).body.is_correct).toBe(true);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const restored = await localRequest(page, `/api/items/${created.body.id}`);
  expect(restored.body.skill_states.find((state: { skill: string }) => state.skill === task.skill).review_count).toBe(1);
  expect(restored.body.skill_states.find((state: { skill: string }) => state.skill === task.skill).next_review_at).toBeTruthy();
  expect((await localRequest(page, `/api/practice/${task.id}/submit`, "POST", { user_answer: "苹果" })).status).toBe(409);
  // Exercise the shared React practice page, not only the transport seam.
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await expect(page.locator(".practice-continuity")).toBeVisible();
  await expect(page.getByText("orange", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: /橙子/ }).click();
  await expect.poll(async () => {
    const item = await localRequest(page, `/api/items/${second.body.id}`);
    return item.body.skill_states.find((state: { skill: string }) => state.skill === "reading").review_count;
  }).toBe(1);
  await expect(page.getByText(/正在确认词形/)).toHaveCount(0, { timeout: 30_000 });
  await evidence(page, info, "offline-practice");
  expect(outbound).toEqual([]);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "learn-english-mobile-profile") throw new DOMException("Disk full", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  const failed = await localRequest(page, "/api/items", "POST", { text: "pear", meaning_zh: "梨", item_type: "word" });
  expect(failed.status).toBe(503);
  expect(failed.body.detail).toContain("无法保存本机资料");
  const blocked = await localRequest(page, "/api/items", "POST", { text: "peach", meaning_zh: "桃子", item_type: "word" });
  expect(blocked.status).toBe(503);
  expect(blocked.body.detail).toContain("请重新打开应用");
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const saved = await localRequest(page, "/api/stats");
  expect(saved.body.summary.total_items).toBe(2);
});

test("fresh mobile profile can complete bundled course learning, reopen progress and browse every main page offline", async ({ page, context }, info) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const outbound: string[] = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") { outbound.push(url.hostname); await route.abort(); }
    else if (url.pathname.startsWith("/api/")) throw new Error(`Local API escaped the worker: ${url.pathname}`);
    else await route.continue();
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: /^课程练习，/ }).click();
  await page.getByRole("button", { name: /构词法.*知识卡/ }).click();
  const session = await localRequest(page, "/api/learning/course-tasks/practice", "POST", {});
  expect(session.status).toBe(200);
  expect(session.body.tasks.length).toBeGreaterThan(0);
  const answers = new Map(catalog.flatMap(course => course.lessons.flatMap(lesson => lesson.cards.map(card => [card.id, card.answer] as const))));
  for (const card of session.body.tasks) {
    await expect(page.locator(".course-memory-prompt")).toHaveText(card.prompt);
    await page.getByRole("group", { name: "课程题目选项" }).getByText(answers.get(card.card_id)!, { exact: true }).click();
    await expect(page.getByRole("status")).toContainText("答对了");
    await page.getByRole("button", { name: "继续", exact: true }).click();
  }
  await expect(page.getByRole("heading", { name: "本轮知识卡已完成" })).toBeVisible();
  const saved = (await localRequest(page, "/api/learning/course-tasks")).body;
  expect(saved.completed_card_count).toBe(session.body.tasks.length);
  expect(saved.pending_card_count).toBe(0);
  await evidence(page, info, "mobile-course-completed");
  await page.reload();
  await expect(page.getByRole("heading", { name: "今日任务已完成", exact: true })).toBeVisible({ timeout: 90_000 });
  expect((await localRequest(page, "/api/learning/course-tasks")).body.completed_card_count).toBe(session.body.tasks.length);
  const smallInputs: Array<{ page: string; element: string; fontSize: number }> = [];
  for (const label of ["学习计划", "学习进度", "学习项", "卡组", "课程", "视频学习", "试卷", "笔记", "设置"]) {
    await navigate(page, label);
    await ready(page);
    await expect(page.getByRole("heading").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), label).toBeLessThanOrEqual(320);
    const inputs = await page.locator("input, textarea, select").evaluateAll(nodes => nodes.filter(node => {
      const input = node as HTMLInputElement;
      return node.getClientRects().length > 0 && !["hidden", "checkbox", "radio", "range", "file", "button", "submit", "reset", "image", "color"].includes(input.type);
    }).map(node => ({ element: `${node.tagName.toLowerCase()}.${node.className}`, fontSize: parseFloat(getComputedStyle(node).fontSize) })).filter(node => node.fontSize < 16));
    smallInputs.push(...inputs.map(input => ({ page: label, ...input })));
  }
  expect(smallInputs, "Mobile text controls must stay readable when focused on iOS").toEqual([]);
  await navigate(page, "笔记");
  await page.getByLabel("选择 Markdown 文件").setInputFiles({ name: "offline-note.md", mimeType: "text/markdown", buffer: Buffer.from("# 手机离线笔记\n\n学习已经保存。") });
  await expect(page.getByRole("heading", { name: "手机离线笔记", exact: true })).toBeVisible();
  await navigate(page, "学习进度");
  await evidence(page, info, "mobile-progress-restored");
  expect(outbound).toEqual([]);
});
