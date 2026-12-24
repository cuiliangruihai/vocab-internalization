import { test, expect } from "@playwright/test";
import { evidence, navigate } from "../../../tests/ui/fixtures";

const talkUrl = "https://github-main-preview.ai.engineer/talks/abcdefghijk-qa-learning#edited-transcript";
const talk = { videoId: "abcdefghijk", title: "QA AI Engineer Talk", slug: "qa-learning", durationMs: 20000 };
const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { model: { talk } } } })}</script></html>`;

test("mobile imports timestamped talk subtitles, keeps word learning offline and reuses the saved talk", async ({ page, context }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let offline = false;
  let pageFetches = 0;
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") {
      if (url.pathname.startsWith("/api/")) throw new Error(`Local request escaped worker: ${url.pathname}`);
      return route.continue();
    }
    if (offline) return route.abort();
    if (url.hostname === "github-main-preview.ai.engineer" && url.pathname.startsWith("/talks/")) {
      pageFetches++;
      return route.fulfill({ contentType: "text/html", headers: { "Access-Control-Allow-Origin": "*" }, body: html });
    }
    if (url.hostname === "github-main-preview.ai.engineer" && url.pathname === "/api/data/transcript") {
      return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, json: [
        { startMs: 100, text: "An apple grows in an orchard." },
        { startMs: 10000, text: "Practice makes learning easier." },
      ] });
    }
    return route.abort();
  });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "视频学习");
  await page.getByRole("button", { name: "导入演讲链接", exact: true }).click();
  await page.getByLabel("AI Engineer 演讲链接", { exact: true }).fill(talkUrl);
  await page.getByRole("button", { name: "导入字幕", exact: true }).click();
  await expect(page.locator(".video-library-open")).toContainText(talk.title, { timeout: 30_000 });
  await expect(page.locator(".video-transcript-sentence")).toHaveCount(2);
  await expect(page.locator("video")).toHaveCount(0);
  await page.getByRole("button", { name: "从 0:10 播放", exact: true }).click();
  await expect(page.getByRole("link", { name: "在 YouTube 打开当前片段" })).toHaveAttribute("href", /t=10s$/);
  await expect(page.getByRole("link", { name: "阅读原文", exact: true })).toHaveAttribute("href", /\/talks\/abcdefghijk-qa-learning$/);
  await page.getByRole("button", { name: "查询 apple", exact: true }).click();
  const card = page.getByRole("dialog", { name: "apple单词卡", exact: true });
  await expect(card).toContainText("苹果");
  await card.getByRole("button", { name: "加入视频学习集", exact: true }).click();
  await expect(card.getByRole("button", { name: "已在视频学习集", exact: true })).toBeVisible();
  await card.getByRole("button", { name: "返回字幕", exact: true }).click();
  await page.getByRole("button", { name: "导入演讲链接", exact: true }).click();
  await page.getByLabel("AI Engineer 演讲链接", { exact: true }).fill(talkUrl.replace("#edited-transcript", "#another-section"));
  await page.getByRole("button", { name: "导入字幕", exact: true }).click();
  await expect(page.getByText("已打开导入过的演讲，保留原有字幕和学习记录", { exact: true })).toBeVisible();
  const before = await page.evaluate(async () => (await (await fetch("/api/learning/video-library")).json()).clips);
  expect(before).toHaveLength(1);
  expect(before[0].learnedWords).toContain("apple");
  expect(before[0].sentences.map((s: { start: number; end: number }) => [s.start, s.end])).toEqual([[.1, 10], [10, 20]]);
  expect(pageFetches).toBeGreaterThan(0);
  offline = true;
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const after = await page.evaluate(async () => (await (await fetch("/api/learning/video-library")).json()).clips);
  expect(after).toEqual(before);
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: talk.title }).click();
  await expect(page.locator(".video-transcript-sentence")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "查询 apple", exact: true })).toHaveClass(/is-learned/);
  await evidence(page, info, "mobile-talk-offline-restored");
});
