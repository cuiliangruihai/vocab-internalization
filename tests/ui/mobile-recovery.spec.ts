import { test, expect, navigate, ready } from "./fixtures";

test("保存失败保留输入并显示原因，重试后可重新读取已保存的学习项", async ({ page, learner }) => {
  void learner;
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/");
  await page.getByRole("button", { name: "添加学习项", exact: true }).filter({ visible: true }).click();
  await page.getByRole("textbox", { name: "英文内容" }).fill("recovery-probe");
  await page.getByRole("textbox", { name: "中文意思" }).fill("恢复验证");
  await page.route("**/api/items", route => route.request().method() === "POST"
    ? route.fulfill({ status: 503, json: { detail: "无法保存本机资料，请检查手机存储空间后重新打开应用" } })
    : route.continue());
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("无法保存本机资料");
  await expect(page.getByRole("textbox", { name: "英文内容" })).toHaveValue("recovery-probe");
  await expect(page.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
  await page.unroute("**/api/items");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "recovery-probe", exact: true })).toBeVisible();
  await navigate(page, "学习项");
  await expect(page.getByRole("button", { name: "查看 recovery-probe 单词卡", exact: true })).toBeVisible();
});

test("Android 返回先关闭更多菜单并保留当前页面", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.addInitScript(() => { Object.assign(window, { vocabMobile: true }); });
  await page.goto("/");
  await navigate(page, "学习计划");
  await expect(page.locator('[data-view="learning"]')).toBeVisible();
  await ready(page);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "更多页面" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "更多页面" }).getByRole("button", { name: "关闭更多菜单" })).toBeFocused();
  expect(await page.evaluate(() => !document.dispatchEvent(new Event("vocab-mobile-back", { bubbles: true, cancelable: true })))).toBe(true);
  await ready(page);
  await expect(page.getByRole("dialog", { name: "更多页面" })).toHaveCount(0);
  await expect(page.locator('[data-view="learning"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "更多", exact: true })).toBeFocused();
});

for (const overlay of ["settings", "word-card"] as const) {
  test(`Android 返回关闭${overlay === "settings" ? "每日设置" : "单词卡"}并保留来源页面`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.addInitScript(() => { Object.assign(window, { vocabMobile: true }); });
    await page.goto("/");
    const destination = overlay === "settings" ? "learning" : "items";
    await navigate(page, overlay === "settings" ? "学习计划" : "学习项");
    await ready(page);
    if (overlay === "settings") await page.getByRole("button", { name: "每日设置", exact: true }).click();
    else await page.getByRole("button", { name: /查看 .* 单词卡/ }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await ready(page);
    expect(await page.evaluate(() => !document.dispatchEvent(new Event("vocab-mobile-back", { bubbles: true, cancelable: true })))).toBe(true);
    await expect(dialog).not.toBeVisible();
    await ready(page);
    await expect(page.locator(`[data-view="${destination}"]`)).toBeVisible();
  });
}
