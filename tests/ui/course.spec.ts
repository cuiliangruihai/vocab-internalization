import { test, expect, navigate, ready, evidence } from "./fixtures";

const firstTitle = "拆词分析的基本工具：词素、词根、词基和词缀";
const firstPointTitle = "词素：形式与意义的最小配对";
const previousTitle = "spect-：与看、观察有关";
const selectedTitle = "struct-：与建造、组织结构有关";
const lastTitle = "-logy：表示学科或系统研究";
const tutorialCount = 73;

for (const width of [320, 375, 618, 1280]) {
  test(`${width}px 课程入口可浏览构词法教程并顺序阅读`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width >= 1000 ? 800 : 812 });
    await page.goto("/");
    await ready(page);

    await navigate(page, "课程");
    await expect(page.getByRole("heading", { name: "课程", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "构词法", exact: true })).toHaveCount(1);
    await expect(page.getByText("音系学", { exact: true })).toHaveCount(0);
    if (width === 320 || width === 1280) await evidence(page, info, "course-directory");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "构词法", exact: true }).click();

    await expect(page.getByRole("heading", { name: "构词法", level: 1 })).toBeVisible();
    const lessonItems = page.locator(".course-lesson-list > li");
    await expect(lessonItems).toHaveCount(tutorialCount);
    await expect(lessonItems.first().getByText(firstTitle, { exact: true })).toBeVisible();
    await expect(lessonItems.last().getByText(lastTitle, { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "先建立分析框架", level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "理解英语的构词与形态变化", level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "并行积累常见词素", level: 2 })).toBeVisible();
    await expect(page.getByText("组内可并行", { exact: true })).toHaveCount(3);
    await expect(page.getByRole("button", { name: selectedTitle, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: selectedTitle, exact: true }).getByText(`必要前置：${firstTitle}`, { exact: true })).toBeVisible();
    if (width === 320 || width === 1280) await evidence(page, info, "morphology-lessons");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await page.getByRole("button", { name: firstTitle, exact: true }).click();
    await expect(page.getByRole("heading", { name: firstTitle, level: 1 })).toBeVisible();
    await expect(page.getByText("综合教程 · 7 个要点 · 1 / 73", { exact: true })).toBeVisible();
    await expect(page.locator(".course-tutorial-section")).toHaveCount(5);
    await expect(page.getByRole("heading", { name: firstPointTitle, level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "自由词素与黏着词素：能否独立出现", level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "词根、词基和词缀", level: 2 })).toBeVisible();
    const rootBaseAffixSection = page.locator(".course-tutorial-section").nth(2);
    await expect(rootBaseAffixSection.locator(".course-tutorial-section-definition")).toHaveText("词根（root）是当前分析中不能再拆的核心意义部分。词基（base）是词缀附着的形式：可以是词根，也可以已经带有词缀。词缀（affix）通常不能独立成词；前缀在词基前，后缀在词基后。");
    await expect(rootBaseAffixSection.locator(".course-tutorial-part")).toHaveCount(4);
    await expect(rootBaseAffixSection.locator(".course-tutorial-result")).toHaveText("unhelpfulness");
    await expect(page.getByText("help 是词根；help、helpful、helpfulness 可在不同步骤中作词基。un-、-ful、-ness 是词缀。", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "返回教程列表", exact: true }).click();

    // A learner can open a later lesson directly, without first opening earlier lessons.
    await page.getByRole("button", { name: selectedTitle, exact: true }).click();
    await expect(page.getByRole("heading", { name: selectedTitle, level: 1 })).toBeVisible();
    await expect(page.getByText("词根与结合形式", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "必要前置", level: 2 })).toBeVisible();
    await expect(page.getByRole("button", { name: `打开前置教程：${firstTitle}`, exact: true })).toBeVisible();
    await expect(page.getByText(/单面教程卡 ·/)).toBeVisible();
    await expect(page.getByText("construct", { exact: true })).toBeVisible();
    await expect(page.getByText("structure", { exact: true })).toBeVisible();
    await page.getByText("参考资料", { exact: true }).click();
    await expect(page.getByRole("link", { name: /Roots, bases, and affixes/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "练习", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: `打开前置教程：${firstTitle}`, exact: true }).click();
    await expect(page.getByRole("heading", { name: firstTitle, level: 1 })).toBeVisible();
    await expect(page.locator(".course-tutorial-section")).toHaveCount(5);
    if (width === 320 || width === 1280) await evidence(page, info, "morphology-prerequisite-overview");
    await page.getByRole("button", { name: "返回教程列表", exact: true }).click();
    await page.getByRole("button", { name: selectedTitle, exact: true }).click();
    await expect(page.getByRole("heading", { name: selectedTitle, level: 1 })).toBeVisible();
    if (width === 320 || width === 1280) await evidence(page, info, "morphology-lesson");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await page.getByRole("button", { name: "上一篇", exact: true }).click();
    await expect(page.getByRole("heading", { name: previousTitle, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "下一篇", exact: true }).click();
    await expect(page.getByRole("heading", { name: selectedTitle, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "返回教程列表", exact: true }).click();
    await expect(page.getByRole("heading", { name: "构词法", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: firstTitle, exact: true })).toBeVisible();
  });
}
