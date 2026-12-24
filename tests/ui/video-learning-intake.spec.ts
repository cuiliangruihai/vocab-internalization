import { test, expect, navigate, evidence, createLearner } from "./fixtures";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("视频首次打开就预留播放器高度，字幕操作不会等媒体加载后下移", async ({ page, request, learner }, info) => {
  const { headers } = learner;
  await page.setViewportSize({ width: 390, height: 844 });
  const name = `reserved-player-${Date.now()}`;
  const uploaded = await request.post("/api/learning/video-library", { headers, multipart: { file: {
    name: `${name}.mp4`, mimeType: "video/mp4",
    buffer: readFileSync(resolve("mobile/tests/fixtures/playback.mp4")),
  } } });
  expect(uploaded.status()).toBe(201);
  const clip = await uploaded.json() as { id: string };
  let releaseMedia!: () => void;
  const mediaReady = new Promise<void>(resolve => { releaseMedia = resolve; });
  await page.route(`**/api/learning/video-library/${clip.id}/file`, async route => {
    await mediaReady;
    await route.continue();
  });
  await page.goto("/");
  await navigate(page, "视频学习");
  await page.evaluate(() => {
    const frames: Array<{ mediaHeight: number; hasPlayer: boolean }> = [];
    Object.assign(window, { qaVideoMountFrames: frames });
    new MutationObserver(() => {
      const card = document.querySelector(".video-player-card");
      const title = card?.querySelector(".video-player-topline");
      const controls = card?.querySelector(".video-player-controls");
      if (!title || !controls) return;
      frames.push({ mediaHeight: controls.getBoundingClientRect().top - title.getBoundingClientRect().bottom,
        hasPlayer: Boolean(card?.querySelector(".video-player")) });
    }).observe(document.body, { subtree: true, childList: true });
  });
  try {
    await page.locator(".video-library-open").filter({ hasText: name }).click();
    await expect(page.locator(".video-player-card")).toBeVisible();
    const frames = await page.evaluate(() => Reflect.get(window, "qaVideoMountFrames") as Array<{ mediaHeight: number; hasPlayer: boolean }>);
    await info.attach("video-first-mount-space", { body: Buffer.from(JSON.stringify(frames)), contentType: "application/json" });
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every(frame => frame.mediaHeight > 120), JSON.stringify(frames)).toBe(true);
  } finally { releaseMedia(); }
  await expect.poll(() => page.locator(".video-player").evaluate(element => (element as HTMLVideoElement).videoWidth)).toBe(64);
});

test("完整字幕单词先全选预览，确认后写入视频学习集并可重新读取", async ({ page, request, learner }, info) => {
  const { headers } = learner;
  const uploaded = await request.post("/api/learning/video-library", {
    headers,
    multipart: {
      file: {
        name: "full-transcript-intake.mp4",
        mimeType: "video/mp4",
        buffer: Buffer.from("QA fixture; video decoding is outside this test"),
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const clip = await uploaded.json() as { id: string; title: string };
  const sentence = "The cat sees a cat, and a dog.";
  const savedTranscript = await request.put(`/api/learning/video-library/${clip.id}`, {
    headers,
    data: {
      sentences: [{ id: "sentence-1", text: sentence, start: 0, end: 5 }],
      learned_words: [],
    },
  });
  expect(savedTranscript.ok()).toBeTruthy();

  await page.goto("/");
  await navigate(page, "视频学习");
  const video = page.locator(".video-library-open").filter({ hasText: "full-transcript-intake" });
  await expect(video).toBeVisible();
  await video.click();
  await expect(page.getByRole("textbox", { name: "搜索英文字幕", exact: true })).toBeVisible();
  await expect(page.getByText(sentence, { exact: true })).toBeVisible();

  const player = page.locator(".video-player");
  await player.evaluate((element) => {
    const video = element as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { configurable: true, writable: true, value: 35 });
    Object.defineProperty(video, "paused", { configurable: true, get: () => false });
    video.play = () => {
      video.dataset.playbackRequested = "true";
      return Promise.resolve();
    };
  });
  await page.getByRole("button", { name: "从头播放完整视频", exact: true }).click();
  await expect(page.getByRole("button", { name: "循环当前句", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(player).toHaveAttribute("data-playback-requested", "true");
  await expect.poll(() => player.evaluate((element) => (element as HTMLVideoElement).currentTime)).toBe(0);
  await player.evaluate((element) => {
    const video = element as HTMLVideoElement;
    video.currentTime = 4.7;
    video.dispatchEvent(new Event("timeupdate"));
    video.currentTime = 5.2;
    video.dispatchEvent(new Event("timeupdate"));
  });
  await expect.poll(() => player.evaluate((element) => (element as HTMLVideoElement).currentTime)).toBe(5.2);

  await page.getByRole("button", { name: "提取全部单词", exact: true }).click();
  const preview = page.getByRole("region", { name: "自动提取学习项预览", exact: true });
  await expect(preview.getByText("共 6 项", { exact: false })).toBeVisible();
  const expectedWords = ["The", "cat", "sees", "a", "and", "dog"];
  await expect(preview.locator("article")).toHaveCount(expectedWords.length);
  for (const word of expectedWords) {
    await expect(preview.locator("article").filter({ has: page.getByText(word, { exact: true }) })).toHaveCount(1);
  }
  await evidence(page, info, "video-transcript-word-preview");

  await preview.getByRole("button", { name: "加入 6 项到视频学习集", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已加入视频学习集：新建 6 项，复用 0 项");
  await expect(preview).toHaveCount(0);

  const setsResponse = await request.get("/api/learning/sets", { headers });
  expect(setsResponse.ok()).toBeTruthy();
  const sets = (await setsResponse.json()).learning_sets as Array<{
    source_kind: string;
    source_id: string;
    item_count: number;
  }>;
  expect(sets.find(set => set.source_kind === "video" && set.source_id === clip.id)?.item_count).toBe(6);

  await page.reload();
  await navigate(page, "视频学习");
  const reopenedVideo = page.locator(".video-library-open").filter({ hasText: "full-transcript-intake" });
  await expect(reopenedVideo).toBeVisible();
  await reopenedVideo.click();
  const stats = page.locator(".video-learning-stats");
  await expect(stats.locator("div").nth(1)).toContainText("加入学习");
  await expect(stats.locator("div").nth(1).locator("strong")).toHaveText("6");

  await navigate(page, "学习计划");
  const learningSets = page.getByRole("group", { name: "选择和排序今日学习集", exact: true });
  const dailySettings = page.getByRole("button", { name: "每日设置", exact: true });
  await expect(learningSets.or(dailySettings).filter({ visible: true }).first()).toBeVisible();
  if (await dailySettings.isVisible()) await dailySettings.click();
  const videoSet = learningSets.locator(":scope > div").filter({ hasText: clip.title });
  await expect(videoSet).toHaveCount(1);
  await expect(videoSet.getByText("6 项 · 视频语境", { exact: true })).toBeVisible();
  await evidence(page, info, "video-learning-set-count");
});

async function openIntakeVideo(page: import("@playwright/test").Page, request: import("@playwright/test").APIRequestContext, name: string, sentence: string) {
  const { headers: auth } = await createLearner(page, request, name);
  const uploaded = await request.post("/api/learning/video-library", {
    headers: auth,
    multipart: { file: {
      name: `${name}.mp4`, mimeType: "video/mp4",
      buffer: Buffer.from("QA fixture; video decoding is outside this test"),
    } },
  });
  expect(uploaded.status()).toBe(201);
  const clip = await uploaded.json() as { id: string };
  expect((await request.put(`/api/learning/video-library/${clip.id}`, { headers: auth, data: {
    sentences: [{ id: "intake-sentence", text: sentence, start: 0, end: 5 }], learned_words: [],
  } })).ok()).toBeTruthy();
  await page.goto("/");
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: name }).click();
  await expect(page.getByText(sentence, { exact: true })).toBeVisible();
  return { clip, auth };
}

test("视频批量纳入部分失败仅标记成功项，保留失败候选重试后真实保存", async ({ page, request }, info) => {
  const { clip, auth } = await openIntakeVideo(page, request, "partial-video-intake", "Apple banana.");
  let firstAttempt = true;
  const attempts: string[][] = [];
  await page.route("**/api/learning/videos/import", async route => {
    const payload = route.request().postDataJSON() as { items: Array<{ text: string }> };
    attempts.push(payload.items.map(item => item.text));
    if (!firstAttempt) return route.continue();
    firstAttempt = false;
    // Persist only the successful entry; the rejected candidate never reaches the real server.
    const response = await route.fetch({ postData: JSON.stringify({ ...payload, items: payload.items.slice(0, 1) }) });
    expect(response.status()).toBe(201);
    const result = await response.json();
    await route.fulfill({ response, json: { ...result, failed_count: 1, items: [
      ...result.items, { text: payload.items[1].text, import_result: "failed", error: "本条纳入失败" },
    ] } });
  });
  await page.getByRole("button", { name: "提取全部单词", exact: true }).click();
  const preview = page.getByRole("region", { name: "自动提取学习项预览", exact: true });
  await preview.getByRole("button", { name: "加入 2 项到视频学习集", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("失败 1 项，已保留在预览中，可重试");
  await expect(preview.locator("article")).toHaveCount(1);
  await expect(preview.locator("article strong")).toHaveText("banana");
  await expect(page.getByRole("button", { name: "查询 Apple", exact: true })).toHaveClass(/is-learned/);
  await expect(page.getByRole("button", { name: "查询 banana", exact: true })).not.toHaveClass(/is-learned/);
  const stats = page.locator(".video-learning-stats > div").nth(1).locator("strong");
  await expect(stats).toHaveText("1");
  const firstSavedClip = await (await request.get(`/api/learning/video-library/${clip.id}`, { headers: auth })).json();
  expect(firstSavedClip.learnedWords).toEqual(["apple"]);
  const firstSets = (await (await request.get("/api/learning/sets", { headers: auth })).json()).learning_sets as Array<{ id: string; source_id: string; item_count: number }>;
  const firstSet = firstSets.find(set => set.source_id === clip.id);
  expect(firstSet?.item_count).toBe(1);
  expect((await (await request.get(`/api/learning/sets/${firstSet!.id}/entries`, { headers: auth })).json()).entries.map((entry: { text: string }) => entry.text)).toEqual(["apple"]);
  await evidence(page, info, "video-partial-import-retains-failed-candidate");

  await preview.getByRole("button", { name: "加入 1 项到视频学习集", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(stats).toHaveText("2");
  expect(attempts).toEqual([["Apple", "banana"], ["banana"]]);
  const finalEntries = (await (await request.get(`/api/learning/sets/${firstSet!.id}/entries`, { headers: auth })).json()).entries as Array<{ text: string }>;
  expect(finalEntries.map(entry => entry.text).sort()).toEqual(["apple", "banana"]);
  await page.reload();
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "partial-video-intake" }).click();
  await expect(stats).toHaveText("2");
  expect((await (await request.get(`/api/learning/video-library/${clip.id}`, { headers: auth })).json()).learnedWords).toEqual(["apple", "banana"]);
  await evidence(page, info, "video-partial-import-retry-saved");
});

test("视频单词纳入失败保留原词卡，重试成功后才标记学习并保存视频归属", async ({ page, request }, info) => {
  const { clip, auth } = await openIntakeVideo(page, request, "single-video-intake", "Marigold.");
  const created = await request.post("/api/items", { headers: auth, data: {
    text: "marigold", item_type: "word", meaning_zh: "金盏花（原释义）", priority: "recognize",
  } });
  expect(created.status()).toBe(201);
  const item = await created.json() as { id: string };
  let reject = true;
  await page.route("**/api/learning/videos/import", async route => {
    if (!reject) return route.continue();
    reject = false;
    await route.fulfill({ status: 201, json: {
      learning_set: { id: "not-persisted" }, created_count: 0, reused_count: 0, failed_count: 1, skipped_count: 0,
      items: [{ text: "marigold", import_result: "failed", error: "本条纳入失败" }],
    } });
  });
  await page.getByRole("button", { name: "查询 Marigold", exact: true }).click();
  const card = page.getByRole("dialog", { name: "marigold单词卡", exact: true });
  await expect(card).toBeVisible();
  await expect(card.getByText("金盏花（原释义）", { exact: true })).toBeVisible();
  const addButton = card.getByRole("button", { name: "加入视频学习集", exact: true });
  await expect(addButton).toBeEnabled();
  await addButton.click();
  await expect(page.locator(".studio-toast[role=status]")).toContainText("加入学习失败：本条纳入失败，请重试");
  await expect(card).toBeVisible();
  await expect(card.getByText("金盏花（原释义）", { exact: true })).toBeVisible();
  await expect(addButton).toBeEnabled();
  await expect(card.getByRole("button", { name: "已在视频学习集", exact: true })).toHaveCount(0);
  expect((await (await request.get(`/api/learning/video-library/${clip.id}`, { headers: auth })).json()).learnedWords).toEqual([]);
  const setsBefore = (await (await request.get("/api/learning/sets", { headers: auth })).json()).learning_sets as Array<{ source_id: string }>;
  expect(setsBefore.find(set => set.source_id === clip.id)).toBeUndefined();
  await evidence(page, info, "video-single-import-failure-keeps-word-card");

  await addButton.click();
  await expect(page.locator(".studio-toast[role=status]")).toContainText("已复用原学习项，并保存视频语境");
  await expect(card.getByRole("button", { name: "已在视频学习集", exact: true })).toBeVisible();
  const savedItem = await (await request.get(`/api/items/${item.id}`, { headers: auth })).json();
  expect(savedItem.video_contexts.map((context: { video_id: string }) => context.video_id)).toEqual([clip.id]);
  expect((await (await request.get(`/api/learning/video-library/${clip.id}`, { headers: auth })).json()).learnedWords).toEqual(["marigold"]);
  await card.getByRole("button", { name: "返回字幕", exact: true }).click();
  await page.reload();
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "single-video-intake" }).click();
  await expect(page.locator(".video-learning-stats > div").nth(1).locator("strong")).toHaveText("1");
  await expect(page.getByRole("button", { name: "查询 Marigold", exact: true })).toHaveClass(/is-learned/);
  await evidence(page, info, "video-single-import-retry-saved");
});
