import { test, expect, navigate, evidence } from "./fixtures";

test.describe.configure({ mode: "parallel" });

const coreStageCounts = [6, 5, 6, 4, 5];
const coreStageTitles = [
  "Stage 1 · 短元音：读准常见短词",
  "Stage 2 · 辅音组合：分清单音与连缀",
  "Stage 3 · 长元音：积累常见拼写组合",
  "Stage 4 · 特殊元音：R 控制与双元音",
  "Stage 5 · 长词拼读：切分、弱读与例外",
];

for (const width of [320, 375, 618, 1280]) {
  test(`${width}px 自然拼读目录覆盖完整教程体系并可打开单篇学习`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width >= 1000 ? 800 : 812 });
    await page.goto("/");

    await navigate(page, "课程");
    await page.getByRole("button", { name: "自然拼读", exact: true }).click();

    await expect(page.getByRole("heading", { name: "自然拼读", level: 1 })).toBeVisible();
    await expect(page.getByText(/5 个进阶阶段、26 个核心单元.*共 28 篇/)).toBeVisible();
    const stages = page.locator(".course-learning-stage");
    await expect(stages).toHaveCount(6);
    await expect(stages.nth(0).locator(".course-lesson-list > li")).toHaveCount(2);
    for (let index = 0; index < coreStageCounts.length; index += 1) {
      const stage = stages.nth(index + 1);
      await expect(stage.getByRole("heading", { name: coreStageTitles[index], level: 2 })).toBeVisible();
      await expect(stage.locator(".course-lesson-list > li")).toHaveCount(coreStageCounts[index]);
    }
    await expect(page.locator(".course-lesson-list > li")).toHaveCount(28);
    await expect(page.getByRole("button", { name: "短 a：CVC 拼读与 -at、-an、-ap 词族", exact: true })).toBeVisible();
    await page.getByText("课程范围参考", { exact: true }).click();
    await expect(page.getByRole("link", { name: /拼读树 · 自然拼读课程目录/ })).toHaveAttribute("href", "https://www.pindushu.com/course/phonics");
    await page.getByText("课程范围参考", { exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 320 || width === 1280) await evidence(page, info, "phonics-course-directory");

    await page.getByRole("button", { name: "短 a：CVC 拼读与 -at、-an、-ap 词族", exact: true }).click();
    await expect(page.getByRole("heading", { name: "短 a：CVC 拼读与 -at、-an、-ap 词族", level: 1 })).toBeVisible();
    await expect(page.getByText("3 / 28 · 可直接打开", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "目标音发音示范" })).toBeVisible();
    await expect(page.getByRole("button", { name: /听目标音/ })).toBeVisible();
    await expect(page.locator(".course-phonics-example .course-phonics-audio-button")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "下一篇", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 320 || width === 1280) await evidence(page, info, "phonics-course-lesson");

    await page.getByRole("button", { name: "下一篇", exact: true }).click();
    await expect(page.getByRole("heading", { name: "短 i：CVC 拼读与 -it、-in、-ip 词族", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "返回教程列表", exact: true }).click();
    await expect(page.getByRole("heading", { name: "自然拼读", level: 1 })).toBeVisible();
  });
}
