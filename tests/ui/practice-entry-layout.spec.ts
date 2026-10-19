import { test, expect, ready, evidence } from "./fixtures";

test("短桌面窗口进入练习即显示完整选项、底部操作和轨道，缩回窗口仍可完整显示", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1224, height: 660 });
  const registration = await request.post("/api/auth/register", { data: {
    email: `entry-layout-${Date.now()}@example.test`, password: "qa-only-password",
  } });
  const headers = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(headers);
  const words = [["geographically", "地理上地；按地理分布"], ["method", "方式；方法；道路"], ["equal", "平等的；相等的"], ["feedback", "反馈；回应"]];
  let itemId = "";
  for (const [text, meaning_zh] of words) {
    const response = await request.post("/api/items", { headers, data: {
      text, meaning_zh, item_type: "word", practice_skills: ["reading"], priority: "recognize",
    } });
    expect(response.status()).toBe(201);
    if (!itemId) itemId = (await response.json()).id;
  }
  const generated = await request.post(`/api/items/${itemId}/practice?skill=reading`, { headers });
  const tasks = (await generated.json()).tasks;
  expect(tasks[0].options).toHaveLength(4);
  await page.route("**/api/practice/today**", route => {
    if (new URL(route.request().url()).searchParams.get("include_tasks") === "false") return route.continue();
    return route.fulfill({ json: { tasks } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await expect(page.getByRole("heading", { name: /geographically/ })).toBeVisible();
  await ready(page);
  const assertFits = async () => {
    await expect.poll(() => page.evaluate(() => {
      const frame = document.querySelector(".practice-progress-frame")!.getBoundingClientRect();
      const unknown = document.querySelector(".unknown-choice")!.getBoundingClientRect();
      return { top: Math.round(scrollY), fits: frame.bottom <= innerHeight && unknown.bottom <= innerHeight };
    })).toEqual({ top: 0, fits: true });
    await expect(page.getByRole("button", { name: "不知道", exact: true })).toBeInViewport({ ratio: 1 });
  };
  await assertFits();
  await evidence(page, info, "practice-entry-short-desktop");
  await page.setViewportSize({ width: 1224, height: 900 });
  await ready(page);
  await page.setViewportSize({ width: 1044, height: 615 });
  await ready(page);
  await assertFits();
  await evidence(page, info, "practice-entry-resized-short-desktop");
});
