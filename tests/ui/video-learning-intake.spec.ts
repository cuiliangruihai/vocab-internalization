import { test, expect, navigate, evidence } from "./fixtures";

test("完整字幕单词先全选预览，确认后写入视频学习集并可重新读取", async ({ page, request }, info) => {
  const uploaded = await request.post("/api/learning/video-library", {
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

  const setsResponse = await request.get("/api/learning/sets");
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
  const videoSet = learningSets.locator(":scope > div").filter({ hasText: clip.title });
  await expect(videoSet).toHaveCount(1);
  await expect(videoSet.getByText("6 项 · 视频语境", { exact: true })).toBeVisible();
  await evidence(page, info, "video-learning-set-count");
});
