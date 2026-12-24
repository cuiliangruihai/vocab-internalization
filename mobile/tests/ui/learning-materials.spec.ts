import { test, expect } from "@playwright/test";
import { evidence } from "../../../tests/ui/fixtures";

test("bundled learning materials display offline and remain available after saving and reopening", async ({ page, context }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await context.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  expect(await page.getByPlaceholder("例如 approach").evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  for (const [word, ipa, translation] of [
    ["a", "/ə/", "一个孩子正在窗边读书。"],
    ["impermanency", "/ɪmˈpɜːmənənsi/", "这项安排的暂时性使规划变得困难。"],
    ["affordable", "/əˈfɔːdəbəl/", "我们正在寻找一个住得起的地方。"],
  ]) {
    await page.getByPlaceholder("例如 approach").fill(word);
    await page.getByRole("button", { name: "查询单词或短语", exact: true }).click();
    const card = page.getByRole("dialog", { name: `${word}单词卡`, exact: true });
    await expect(card).toContainText(ipa);
    await expect(card).toContainText(translation);
    await card.locator(".wordcard-example").scrollIntoViewIfNeeded();
    await expect(card.locator(".wordcard-example")).toBeInViewport({ ratio: 1 });
    expect(await card.locator(".word-card-modal-body").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await evidence(page, info, `offline-material-${word}`);
    if (word === "affordable") {
      await card.getByRole("button", { name: "加入学习", exact: true }).click();
      await expect(card.getByRole("button", { name: "查看详情", exact: true })).toBeVisible();
    }
    await card.locator('button[aria-label="关闭单词卡"]').click();
  }
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const saved = await page.evaluate(async () => (await (await fetch("/api/items?limit=10")).json()).items[0]);
  expect(saved).toMatchObject({ text: "affordable", phonetic: "/əˈfɔːdəbəl/", example_translation: "我们正在寻找一个住得起的地方。" });
  expect(saved.inflection_review).toBeFalsy();
});
