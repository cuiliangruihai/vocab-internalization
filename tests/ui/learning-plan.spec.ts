import { test, expect, navigate, evidence } from "./fixtures";

test("今日计划数值标记为零时隐藏标签，为一时显示标签", async ({ page }, info) => {
  let isExtra = 0;
  // Exercise the numeric API flag in both list renderers without changing learning records.
  await page.route("**/api/learning/plan", async route => {
    const response = await route.fetch();
    const plan = await response.json();
    plan.new_items = [{ ...plan.new_items[0], is_extra: isExtra }];
    plan.review_items = [{ ...plan.new_items[0], is_extra: isExtra }];
    await route.fulfill({ response, json: plan });
  });
  await page.goto("/");
  await navigate(page, "学习计划");
  const newItems = page.getByRole("region", { name: "今日新学列表", exact: true });
  const reviewItems = page.getByRole("region", { name: "今日复习列表", exact: true });
  await expect(newItems.locator("p").first()).toContainText("kerning");
  await expect(newItems.locator("p").first()).toContainText("阅读");
  await expect(reviewItems.locator("p").first()).toContainText("kerning");
  await newItems.scrollIntoViewIfNeeded();
  await evidence(page, info, "learning-plan-ordinary-items");
  isExtra = 1;
  await page.reload();
  await navigate(page, "学习计划");
  await expect(newItems.locator("p").first()).toContainText("kerning");
  await expect(newItems.locator("p").first()).toContainText("额外安排");
  await expect(reviewItems.locator("p").first()).toContainText("kerning");
  await expect(reviewItems.locator("p").first()).toContainText("逾期补入");
});
