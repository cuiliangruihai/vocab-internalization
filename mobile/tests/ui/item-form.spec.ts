import { test, expect } from "@playwright/test";
import { evidence, navigate } from "../../../tests/ui/fixtures";

test("mobile production form lays out readable controls and restores a saved item", async ({ page, context }, info) => {
  await context.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "添加学习项", exact: true }).filter({ visible: true }).first().click();
  const english = page.getByLabel(/^英文内容/);
  const meaning = page.getByLabel(/^中文意思/);
  await expect(english).toBeVisible();
  await expect(english).toHaveAttribute("autocapitalize", "none");
  await expect(english).toHaveAttribute("autocorrect", "off");
  await expect(english).toHaveAttribute("spellcheck", "false");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(english.locator("..")).toHaveCSS("display", "block");
    await expect(english.locator("../..")).toHaveCSS("display", "grid");
    const first = await english.boundingBox();
    const second = await meaning.boundingBox();
    expect(first!.height).toBeGreaterThanOrEqual(44);
    expect(first!.width).toBeGreaterThan(200);
    expect(second!.y).toBeGreaterThan(first!.y + first!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await english.fill("orchard");
  await meaning.fill("果园");
  await page.getByLabel("备注", { exact: true }).fill("手机表单保存验证");
  await evidence(page, info, "mobile-item-form");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "orchard", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.getByLabel(/^英文内容/)).toHaveAttribute("autocapitalize", "none");
  await expect(page.getByLabel(/^英文内容/)).toHaveAttribute("autocorrect", "off");
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const saved = await page.evaluate(async () => {
    const list = await (await fetch("/api/items?limit=10")).json();
    const item = list.items.find((entry: { text: string }) => entry.text === "orchard");
    return item ? (await fetch(`/api/items/${item.id}`)).json() : null;
  });
  expect(saved).toMatchObject({ text: "orchard", meaning_zh: "果园", note: "手机表单保存验证" });
  await navigate(page, "学习项");
  await expect(page.getByRole("button", { name: "查看 orchard 单词卡", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "删除 orchard", exact: true }).click();
  await expect(page.getByRole("button", { name: "查看 orchard 单词卡", exact: true })).toBeHidden();
  await navigate(page, "今日任务");
  await expect(page.locator(".studio-home")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible({ timeout: 90_000 });
  const afterDeletion = await page.evaluate(async () => (await fetch("/api/items?limit=10")).json());
  expect(afterDeletion.items).toEqual([]);
  expect(afterDeletion.total).toBe(0);
  await evidence(page, info, "mobile-item-deletion-after-restart");
});
