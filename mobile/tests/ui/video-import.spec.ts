import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evidence, navigate } from "../../../tests/ui/fixtures";

const videoPath = fileURLToPath(new URL("../fixtures/playback.mp4", import.meta.url));

test("mobile imports a real video offline, decodes it, and restores the video and subtitles after reopening", async ({ page, context }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname.startsWith("/api/")) throw new Error(`Local media escaped the worker: ${url.pathname}`);
    return route.continue();
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "视频学习");
  await expect(page.locator(".video-local-note")).toContainText("不会随学习进度同步上传");
  await page.locator(".video-file-input").setInputFiles(videoPath);
  const player = page.locator(".video-player");
  await expect(player).toBeVisible({ timeout: 15_000 });
  expect(await page.getByRole("combobox", { name: "播放速度", exact: true }).evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  await expect.poll(() => player.evaluate(node => ({ width: (node as HTMLVideoElement).videoWidth, error: (node as HTMLVideoElement).error?.code ?? null })))
    .toEqual({ width: 64, error: null });
  const subtitleActions = page.locator(".video-transcript-actions");
  await expect(subtitleActions.getByRole("button", { name: "自动生成字幕", exact: true })).toHaveCount(0);
  await expect(subtitleActions.getByRole("button", { name: "选择字幕文件", exact: true })).toBeVisible();
  await expect(page.getByText(/首次转录会下载 faster-whisper/)).toHaveCount(0);
  const actionBoxes = await subtitleActions.locator("button").evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    return { width: box.width, height: box.height };
  }));
  expect(actionBoxes).toHaveLength(1);
  for (const box of actionBoxes) {
    expect(box.width).toBeGreaterThan(80);
    expect(box.height).toBeLessThan(55);
  }
  await subtitleActions.scrollIntoViewIfNeeded();
  await expect(subtitleActions.getByRole("button", { name: "选择字幕文件", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("视频已保存在这台设备，可以离线播放", { exact: true })).toBeHidden();
  await evidence(page, info, "mobile-video-subtitle-import");
  await player.evaluate(node => { (node as HTMLVideoElement).muted = true; });
  await page.getByRole("button", { name: "从头播放完整视频", exact: true }).click();
  await expect.poll(() => player.evaluate(node => (node as HTMLVideoElement).currentTime)).toBeGreaterThan(.2);
  await player.evaluate(node => (node as HTMLVideoElement).pause());
  const subtitleFile = page.locator('.video-subtitle-import input[type="file"]');
  await subtitleFile.setInputFiles(videoPath);
  await expect(page.getByText("请选择 SRT 或 VTT 字幕文件", { exact: true })).toBeVisible();
  await expect(page.locator(".video-library-open")).toContainText("待添加字幕");
  await subtitleFile.setInputFiles({ name: "notes.srt", mimeType: "text/plain", buffer: Buffer.from("These are notes without timestamps.") });
  await expect(page.getByText("没有读到带时间码的字幕，请选择 SRT 或 VTT 文件", { exact: true })).toBeVisible();
  await subtitleFile.setInputFiles({
    name: "offline.srt", mimeType: "application/x-subrip",
    buffer: Buffer.from("1\n00:00:00,000 --> 00:00:00,800\nAn apple.\n\n2\n00:00:00,800 --> 00:00:02,800\nA banana.\n"),
  });
  await expect(page.locator(".video-transcript-panel")).toContainText("apple");
  expect(await page.getByRole("textbox", { name: "搜索英文字幕", exact: true }).evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  await page.getByRole("textbox", { name: "搜索英文字幕", exact: true }).fill("banana");
  await expect(page.locator(".video-transcript-sentence")).toHaveCount(1);
  await expect(page.locator(".video-transcript-sentence")).toContainText("banana");
  await page.getByRole("textbox", { name: "搜索英文字幕", exact: true }).fill("");
  await expect(page.locator(".video-transcript-sentence")).toHaveCount(2);
  await expect(page.locator(".video-library-open")).toContainText("2 条字幕");
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "视频学习");
  await expect(page.locator(".video-library-open").filter({ hasText: "playback" })).toBeInViewport({ ratio: .5 });
  await page.locator(".video-library-open").filter({ hasText: "playback" }).click();
  await expect(player).toBeVisible();
  await expect.poll(() => player.evaluate(node => (node as HTMLVideoElement).videoWidth)).toBe(64);
  await expect(player).toBeInViewport({ ratio: .5 });
  await player.evaluate(node => { (node as HTMLVideoElement).muted = true; });
  await page.getByRole("button", { name: "从头播放完整视频", exact: true }).click();
  await expect.poll(() => player.evaluate(node => (node as HTMLVideoElement).currentTime)).toBeGreaterThan(1.2);
  await expect(player).toBeInViewport({ ratio: .5 });
  await player.evaluate(node => (node as HTMLVideoElement).pause());
  await expect(page.locator(".video-transcript-panel")).toContainText("apple");
  await page.getByRole("button", { name: "查询 apple", exact: true }).click({ timeout: 5_000 });
  const card = page.getByRole("dialog", { name: "apple单词卡", exact: true });
  await expect(card).toContainText("苹果");
  await card.getByRole("button", { name: "加入视频学习集", exact: true }).click();
  await expect(card.getByRole("button", { name: "已在视频学习集", exact: true })).toBeVisible();
  await card.getByRole("button", { name: "返回字幕", exact: true }).click();
  const bytes = await page.evaluate(async () => {
    const clips = await (await fetch("/api/learning/video-library")).json();
    const file = await fetch(`/api/learning/video-library/${clips.clips[0].id}/file`);
    return { status: file.status, bytes: Array.from(new Uint8Array(await file.arrayBuffer())), learnedWords: clips.clips[0].learnedWords };
  });
  expect(bytes.status).toBe(200);
  expect(Buffer.from(bytes.bytes)).toEqual(readFileSync(videoPath));
  expect(bytes.learnedWords).toContain("apple");
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const restored = await page.evaluate(async () => (await (await fetch("/api/learning/video-library")).json()).clips[0]);
  expect(restored.learnedWords).toContain("apple");
  expect(restored.sentences).toHaveLength(2);
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "playback" }).click();
  await expect(player).toBeInViewport({ ratio: .5 });
  await evidence(page, info, "mobile-offline-video-restored");
});
