import { test, expect, ready } from "./fixtures";

for (const rejectFirstSave of [false, true]) {
  test(`首页查词加入学习${rejectFirstSave ? "失败后保留词卡并可重试" : "后立即更新今日任务"}`, async ({ page, request, learner }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const { headers: auth } = learner;
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible();
    await page.getByPlaceholder("例如 approach").fill("abandon");
    await page.getByRole("button", { name: "查询单词或短语", exact: true }).click();
    const card = page.getByRole("dialog", { name: "abandon单词卡", exact: true });
    await expect(card).toContainText("放弃");
    await ready(page);
    if (rejectFirstSave) {
      await page.route("**/api/items", route => route.fulfill({ status: 503, json: { detail: "本机资料暂时无法保存" } }));
      await card.getByRole("button", { name: "加入学习", exact: true }).click();
      await expect(card.getByRole("alert")).toContainText("本机资料暂时无法保存");
      await expect(card.getByRole("button", { name: "加入学习", exact: true })).toBeEnabled();
      await page.unroute("**/api/items");
    }
    await card.getByRole("button", { name: "加入学习", exact: true }).click();
    await expect(card.getByRole("button", { name: "查看详情", exact: true })).toBeVisible();
    await card.locator('button[aria-label="关闭单词卡"]').click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("button", { name: "开始今日练习", exact: true })).toBeEnabled();
    const saved = await (await request.get("/api/items", { headers: auth })).json();
    expect(saved.items.map((item: { text: string }) => item.text)).toEqual(["abandon"]);
  });
}
