import { test, expect, navigate, ready, evidence } from "./fixtures";

for (const width of [320, 1280]) {
  test(`${width}px 可浏览与筛选本地 DJ 音标图表`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width >= 1000 ? 800 : 812 });
    await page.goto("/");
    await ready(page);

    await navigate(page, "课程");
    await expect(page.getByRole("heading", { name: "课程", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "DJ 音标图表", exact: true }).click();

    await expect(page.getByRole("heading", { name: "DJ 音标图表", level: 1 })).toBeVisible();
    await expect(page.locator(".course-phonetic-card")).toHaveCount(44);
    await expect(page.locator(".course-phonetic-result-count")).toHaveText("显示 44 个音标");
    await expect(page.getByRole("heading", { name: "单元音（短）" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "近音" })).toBeVisible();
    await expect(page.getByRole("button", { name: /播放单音素录音/ })).toHaveCount(44);
    await expect(page.locator(".course-phonetic-study")).toHaveCount(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 320 || width === 1280) await evidence(page, info, "phonetic-chart");

    const firstCard = page.locator(".course-phonetic-card").first();
    await firstCard.getByText("学习这个音", { exact: true }).click();
    await expect(firstCard.getByText(/点“听音素”/)).toBeVisible();
    await page.route("**/api/phonetic-audio/ph_i.mp3", (route) => route.fulfill({
      status: 200,
      contentType: "audio/mpeg",
      body: Buffer.from([]),
    }));
    const phonemeRequest = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/phonetic-audio/ph_i.mp3");
    await firstCard.getByRole("button", { name: /播放单音素录音/ }).click();
    await phonemeRequest;

    await page.getByRole("button", { name: "双元音", exact: true }).click();
    await expect(page.locator(".course-phonetic-card")).toHaveCount(8);
    await expect(page.locator(".course-phonetic-result-count")).toHaveText("显示 8 个音标");
    await expect(page.getByRole("heading", { name: "单元音（短）" })).toHaveCount(0);

    await page.getByRole("button", { name: "辅音", exact: true }).click();
    await expect(page.locator(".course-phonetic-card")).toHaveCount(24);
    await expect(page.locator(".course-phonetic-result-count")).toHaveText("显示 24 个音标");
    await expect(page.getByRole("heading", { name: "爆破音" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
