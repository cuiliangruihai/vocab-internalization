import { test, expect, navigate, ready, evidence } from "./fixtures";

const coreStageCounts = [5, 2, 4, 6, 5, 7, 7];
const coreStageTitles = [
  "Level 1+ · 单字母与短元音",
  "Level 2 · 较少见辅音与二合字母",
  "Level 3 · 元音组合与复杂字素",
  "Level 4 · 辅音连缀",
  "Level 5 · 短元音韵脚词族",
  "Level 6 · Magic E 与长元音拼写",
  "Level 7 · 一个拼写，多种读音",
];

for (const width of [320, 375, 618, 1280]) {
  test(`${width}px 自然拼读目录覆盖完整七级教程并可打开单篇学习`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width >= 1000 ? 800 : 812 });
    await page.goto("/");
    await ready(page);

    await navigate(page, "课程");
    await page.getByRole("button", { name: "自然拼读", exact: true }).click();

    await expect(page.getByRole("heading", { name: "自然拼读", level: 1 })).toBeVisible();
    await expect(page.getByText(/7 个级别、36 个核心单元.*共 41 篇/)).toBeVisible();
    const stages = page.locator(".course-learning-stage");
    await expect(stages).toHaveCount(9);
    await expect(stages.nth(0).locator(".course-lesson-list > li")).toHaveCount(2);
    for (let index = 0; index < coreStageCounts.length; index += 1) {
      const stage = stages.nth(index + 1);
      await expect(stage.getByRole("heading", { name: coreStageTitles[index], level: 2 })).toBeVisible();
      await expect(stage.locator(".course-lesson-list > li")).toHaveCount(coreStageCounts[index]);
    }
    await expect(stages.nth(8).locator(".course-lesson-list > li")).toHaveCount(3);
    await expect(page.locator(".course-lesson-list > li")).toHaveCount(41);
    await expect(page.getByRole("button", { name: "短 a：从 s、a、t、p 拼出短词", exact: true })).toBeVisible();
    await page.getByText("课程范围参考", { exact: true }).click();
    await expect(page.getByRole("link", { name: /拼读树 · 自然拼读课程目录/ })).toHaveAttribute("href", "https://www.pindushu.com/course/phonics");
    await page.getByText("课程范围参考", { exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 320 || width === 1280) await evidence(page, info, "phonics-course-directory");

    await page.getByRole("button", { name: "短 a：从 s、a、t、p 拼出短词", exact: true }).click();
    await expect(page.getByRole("heading", { name: "短 a：从 s、a、t、p 拼出短词", level: 1 })).toBeVisible();
    await expect(page.getByText("3 / 41 · 可直接打开", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "目标音发音示范" })).toBeVisible();
    await expect(page.getByRole("button", { name: /听目标音/ })).toBeVisible();
    await expect(page.locator(".course-phonics-example .course-phonics-audio-button")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "下一篇", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 320 || width === 1280) await evidence(page, info, "phonics-course-lesson");

    await page.getByRole("button", { name: "下一篇", exact: true }).click();
    await expect(page.getByRole("heading", { name: "短 i：把 /ɪ/ 放进短词", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "返回教程列表", exact: true }).click();
    await expect(page.getByRole("heading", { name: "自然拼读", level: 1 })).toBeVisible();
  });
}
