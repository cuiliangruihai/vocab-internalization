import { test, expect, navigate, evidence } from "./fixtures";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

test("学习项按页读取且筛选后回到第一页", async ({ page, request }, info) => {
  const registered = await request.post("/api/auth/register", { data: { email: `paging-${Date.now()}@example.com`, password: "password123" } });
  const token = (await registered.json()).access_token as string;
  const headers = { Authorization: `Bearer ${token}` };
  const added = await request.post("/api/learning/batch", { headers, data: { items: Array.from({ length: 55 }, (_, i) => ({ text: `paging-word-${i}`, meaning_zh: "分页验收" })) } });
  expect(added.status()).toBe(201);
  await page.route("**/api/**", async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), ...headers } });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await navigate(page, "学习项");
  await expect(page.locator(".studio-items-row")).toHaveCount(50);
  const pagination = page.getByRole("navigation", { name: "学习项分页" });
  await expect(pagination).toContainText("共 55 项");
  await pagination.getByRole("button", { name: "下一页" }).click();
  await expect(page.locator(".studio-items-row")).toHaveCount(5);
  await page.getByRole("combobox", { name: "按状态或优先级筛选" }).selectOption("new");
  await expect(page.locator(".studio-items-row")).toHaveCount(50);
  await expect(pagination).toContainText("1 / 2 页");
  await evidence(page, info, "items-server-pagination");
});

test("学习计划只请求计划和学习集，排序可跨页移动", async ({ page, request }, info) => {
  const created = await request.post("/api/learning/sets", { data: { name: "分页排序验收", entries: Array.from({ length: 45 }, (_, i) => ({ text: `sort-entry-${i}`, meaning_zh: "顺序" })) } });
  expect(created.status()).toBe(201);
  const setId = (await created.json()).id as string;
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/learning/")) requests.push(new URL(request.url()).pathname); });
  await page.goto("/");
  requests.length = 0;
  await navigate(page, "学习计划");
  await expect(page.getByRole("region", { name: "今日新学列表", exact: true })).toBeVisible();
  expect(requests).not.toContain("/api/learning/settings");
  expect(requests).not.toContain("/api/learning/queue");
  await page.getByRole("button", { name: "每日设置", exact: true }).click();
  await page.getByRole("button", { name: "排序分页排序验收中的学习项", exact: true }).click();
  const list = page.getByRole("list", { name: "分页排序验收中的学习项顺序" });
  await expect(list.locator(":scope > div")).toHaveCount(40);
  await list.getByRole("button", { name: "将sort-entry-39下移", exact: true }).click();
  await expect(list.getByText("sort-entry-40", { exact: true })).toBeVisible();
  const setPanel = page.getByRole("group", { name: "选择和排序今日学习集" }).locator(":scope > div").filter({ hasText: "分页排序验收" });
  await setPanel.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(list.locator(":scope > div")).toHaveCount(5);
  await expect(list.getByText("sort-entry-39", { exact: true })).toBeVisible();
  const saved = await request.get(`/api/learning/sets/${encodeURIComponent(setId)}/entries?offset=40&limit=40`);
  expect((await saved.json()).entries[0].text).toBe("sort-entry-39");
  await evidence(page, info, "learning-set-server-pagination");
});

test("视频直接播放文件地址，字幕更新不重新下载或重置播放位置", async ({ page, request }, info) => {
  const uploaded = await request.post("/api/learning/video-library", { multipart: { file: {
    name: "performance-playback.mp4", mimeType: "video/mp4",
    buffer: readFileSync(path.join(__dirname, "fixtures/playback.mp4")),
  } } });
  expect(uploaded.status()).toBe(201);
  const clip = await uploaded.json() as { id: string };
  const fileUrl = `/api/learning/video-library/${clip.id}/file`;
  let fileRequests = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === fileUrl) fileRequests++; });
  await page.goto("/");
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "performance-playback" }).click();
  const player = page.locator(".video-player");
  await expect(player).toHaveAttribute("src", fileUrl);
  await expect.poll(() => player.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1);
  await player.evaluate(async element => {
    const video = element as HTMLVideoElement;
    await video.play();
    video.pause();
    video.currentTime = .75;
  });
  await expect.poll(() => player.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(.75, 1);
  const requestsBeforeSave = fileRequests;
  await page.locator('input[type="file"][accept*=".srt"]').setInputFiles({
    name: "playback.srt", mimeType: "application/x-subrip",
    buffer: Buffer.from("1\n00:00:00,000 --> 00:00:02,000\nA blue video.\n"),
  });
  await expect(page.getByText("A blue video.", { exact: true })).toBeVisible();
  expect(fileRequests).toBe(requestsBeforeSave);
  expect(await player.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(.75, 1);
  await evidence(page, info, "video-stream-playback");
});

test("未安排列表排除今日已安排和已开始的词", async ({ page, request }, info) => {
  const registered = await request.post("/api/auth/register", { data: { email: `waiting-${Date.now()}@example.com`, password: "password123" } });
  const token = (await registered.json()).access_token as string;
  const headers = { Authorization: `Bearer ${token}` };
  await request.post("/api/learning/batch", { headers, data: { items: [
    { text: "waiting-one", meaning_zh: "一" },
    { text: "waiting-two", meaning_zh: "二" },
    { text: "waiting-three", meaning_zh: "三" },
  ] } });
  await request.put("/api/learning/settings", { headers, data: { daily_new_limit: 1 } });
  const initialPlan = await (await request.get("/api/learning/plan", { headers })).json();
  await page.route("**/api/**", async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), ...headers } });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await navigate(page, "学习计划");
  await page.getByRole("button", { name: "查看条目", exact: true }).click();
  const waiting = page.getByRole("region", { name: "未安排学习项列表", exact: true });
  await expect(waiting.locator(":scope > div")).toHaveCount(2);
  await expect(waiting.getByText(initialPlan.new_items[0].text, { exact: true })).toHaveCount(0);
  await request.get("/api/practice/today", { headers });
  await page.reload();
  await navigate(page, "学习计划");
  await page.getByRole("button", { name: "查看条目", exact: true }).click();
  await expect(waiting.locator(":scope > div")).toHaveCount(2);
  await expect(waiting.getByText(initialPlan.new_items[0].text, { exact: true })).toHaveCount(0);
  await evidence(page, info, "waiting-list-consistency");
});

test("答题后词卡可见延迟", async ({ page, request }, info) => {
  const sampleCount = 20;
  const registered = await request.post("/api/auth/register", {
    data: { email: `visible-card-${Date.now()}@example.com`, password: "password123" },
  });
  expect(registered.ok()).toBeTruthy();
  const token = (await registered.json()).access_token as string;
  const headers = { Authorization: `Bearer ${token}` };
  const settings = await request.put("/api/learning/settings", {
    headers,
    data: { daily_new_limit: sampleCount },
  });
  expect(settings.ok()).toBeTruthy();

  const items: string[] = [];
  for (let index = 0; index < sampleCount; index++) {
    const text = `benchcard${index.toString().padStart(2, "0")}`;
    const response = await request.post("/api/items", {
      headers,
      data: {
        text,
        item_type: "word",
        meaning_zh: "词卡延迟样例",
        priority: "recognize",
        practice_skills: ["reading"],
      },
    });
    expect(response.status()).toBe(201);
    items.push(text);
  }

  const practiceResponse = await request.get("/api/practice/today?skill=reading", { headers });
  expect(practiceResponse.ok()).toBeTruthy();
  const tasks = (await practiceResponse.json()).tasks as Array<{
    item_text: string;
    correct_answer: string;
  }>;
  expect(tasks).toHaveLength(sampleCount);
  const manifest = await (await request.get("/__qa__/manifest")).json();
  await page.context().setExtraHTTPHeaders(headers);
  await page.goto("/");
  const readingMode = page.getByRole("button", { name: /阅读练习/ });
  await expect(readingMode).toBeEnabled();
  await readingMode.click();
  const samples: number[] = [];
  for (const [index, task] of tasks.entries()) {
    await expect(page.getByRole("button", { name: `${task.item_text}，点击播放发音`, exact: true })).toBeVisible();
    const startedAt = await page.evaluate(() => performance.now());
    await page.getByRole("button", { name: task.correct_answer, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `${task.item_text}单词卡`, exact: true });
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.evaluate(element => Number(getComputedStyle(element).opacity))).toBeGreaterThanOrEqual(0.99);
    const visibleAt = await page.evaluate(() => performance.now());
    samples.push(visibleAt - startedAt);
    if (index < tasks.length - 1) {
      await dialog.getByRole("button", { name: "我记住了，继续", exact: true }).click();
    }
  }

  const ordered = [...samples].sort((left, right) => left - right);
  const report = {
    metric: "answer_to_word_card_visible_ms",
    samples: sampleCount,
    p50_ms: Math.round(ordered[Math.floor(ordered.length / 2)] * 100) / 100,
    answer_to_word_card_visible_p95_ms: Math.round(ordered[Math.ceil(ordered.length * 0.95) - 1] * 100) / 100,
    max_ms: Math.round(ordered[ordered.length - 1] * 100) / 100,
    starts_at: "immediately before clicking the correct answer",
    ends_at: "word-card dialog is visible and reaches 99% opacity",
    qa_database: manifest.paths.DB_PATH,
    qa_items: items.length,
    qa_tasks: tasks.length,
  };
  const outputDirectory = process.env.LEARN_ENGLISH_PERFORMANCE_OUTPUT_DIR
    ?? path.resolve(__dirname, "../../work/performance");
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(path.join(outputDirectory, "browser.json"), `${JSON.stringify(report, null, 2)}\n`);
  await info.attach("answer-to-word-card-visible-p95.json", {
    body: Buffer.from(`${JSON.stringify(report, null, 2)}\n`),
    contentType: "application/json",
  });
  console.log(`[performance] ${JSON.stringify(report)}`);
});
