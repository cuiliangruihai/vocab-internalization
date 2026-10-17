import { test, expect, navigate, evidence, ready } from "./fixtures";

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
  await page.getByRole("tab", { name: /^复习/ }).click();
  await expect(reviewItems.locator("p").first()).toContainText("kerning");
  await page.getByRole("tab", { name: /^新学/ }).click();
  await newItems.scrollIntoViewIfNeeded();
  await evidence(page, info, "learning-plan-ordinary-items");
  isExtra = 1;
  await page.reload();
  await navigate(page, "学习计划");
  await expect(newItems.locator("p").first()).toContainText("kerning");
  await expect(newItems.locator("p").first()).toContainText("额外安排");
  await page.getByRole("tab", { name: /^复习/ }).click();
  await expect(reviewItems.locator("p").first()).toContainText("kerning");
  await expect(reviewItems.locator("p").first()).toContainText("逾期补入");
});

test("新学编辑失败保留选择，重试保存并重新载入后仍是已选条目", async ({ page, request }, info) => {
  const registered = await request.post("/api/auth/register", {
    data: { email: `plan-editor-${Date.now()}@example.com`, password: "password123" },
  });
  const headers = { Authorization: `Bearer ${(await registered.json()).access_token}` };
  await request.post("/api/learning/batch", { headers, data: { items: [
    { text: "editor-one", meaning_zh: "第一项" },
    { text: "editor-two", meaning_zh: "第二项" },
  ] } });
  await request.put("/api/learning/settings", { headers, data: { daily_new_limit: 1 } });
  let rejectSave = true;
  await page.route("**/api/**", async route => {
    if (route.request().method() === "PUT" && new URL(route.request().url()).pathname === "/api/learning/plan" && rejectSave) {
      await route.fulfill({ status: 503, json: { detail: "暂时无法保存计划" } });
      return;
    }
    const response = await route.fetch({ headers: { ...route.request().headers(), ...headers } });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await navigate(page, "学习计划");
  const editButton = page.getByRole("button", { name: "调整新学", exact: true });
  await editButton.click();
  const dialog = page.getByRole("dialog", { name: "调整今日新学", exact: true });
  await dialog.getByRole("checkbox", { name: /^editor-one / }).uncheck();
  await dialog.getByRole("checkbox", { name: /^editor-two / }).check();
  await dialog.getByRole("button", { name: "保存计划", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("暂时无法保存计划");
  await expect(dialog.getByRole("checkbox", { name: /^editor-two / })).toBeChecked();
  rejectSave = false;
  await dialog.getByRole("button", { name: "保存计划", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(editButton).toBeFocused();
  const saved = await (await request.get("/api/learning/plan", { headers })).json();
  expect(saved.new_items.map((item: { text: string }) => item.text)).toEqual(["editor-two"]);
  await page.reload();
  await navigate(page, "学习计划");
  const newItems = page.getByRole("region", { name: "今日新学列表", exact: true });
  await expect(newItems).toContainText("editor-two");
  await expect(newItems).not.toContainText("editor-one");
  await evidence(page, info, "learning-plan-editor-saved");
});

test("关闭设置后迟到的排序请求错误不会显示在批量添加弹窗", async ({ page, request }) => {
  const name = `弹窗请求验收-${Date.now()}`;
  const created = await request.post("/api/learning/sets", { data: { name, entries: [{ text: "dialog-request-word", meaning_zh: "请求隔离" }] } });
  const setId = (await created.json()).id as string;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/learning/sets/${encodeURIComponent(setId)}/entries?*`, async route => {
    await gate;
    await route.fulfill({ status: 503, json: { detail: "旧设置请求加载失败" } });
  });
  try {
    await page.goto("/");
    await navigate(page, "学习计划");
    await page.getByRole("button", { name: "每日设置", exact: true }).click();
    await page.getByRole("button", { name: `排序${name}中的学习项`, exact: true }).click();
    await expect(page.getByText("加载学习项…", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "批量添加", exact: true }).click();
    const failure = page.waitForResponse(response => response.url().includes(`/learning/sets/${encodeURIComponent(setId)}/entries?`) && response.status() === 503);
    release();
    await failure;
    await ready(page);
    const batch = page.getByRole("dialog", { name: "批量添加", exact: true });
    await expect(batch).toBeVisible();
    await expect(batch.getByRole("alert")).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 700 });
    await batch.getByRole("textbox", { name: "批量输入学习条目", exact: true }).fill("a-long-phrase-for-layout-verification");
    expect(await batch.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(await batch.evaluate(element => element.clientWidth));
  } finally {
    release();
  }
});
