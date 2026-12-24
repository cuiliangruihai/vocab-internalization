import { test, expect } from "@playwright/test";
import { evidence, navigate, ready } from "../../../tests/ui/fixtures";

test("a full mobile word card keeps its close control and footer inside the screen safe area", async ({ page, context }, info) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, topMax: 59, bottom: 34, bottomMax: 34, left: 0, right: 0 } });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await expect(page.locator("body")).toHaveCSS("padding-top", "59px");
  await page.evaluate(async () => {
    const result = await fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "orchard", meaning_zh: "果园", item_type: "word" }) });
    if (!result.ok) throw new Error("Unable to create the isolated test word");
  });
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 orchard 单词卡", exact: true }).filter({ visible: true }).click();
  const card = page.getByRole("dialog", { name: "orchard单词卡", exact: true });
  await expect(card).toBeVisible();
  await expect(page.locator(".word-card-modal-backdrop")).toHaveCSS("padding-top", "59px");
  await expect(page.locator(".word-card-modal-backdrop")).toHaveCSS("padding-bottom", "34px");
  await ready(page);
  const bounds = await card.boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(59);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844 - 34);
  const close = card.locator('button[aria-label="关闭单词卡"]');
  const control = await close.boundingBox();
  expect(control!.width).toBeGreaterThanOrEqual(44);
  expect(control!.height).toBeGreaterThanOrEqual(44);
  await evidence(page, info, "mobile-wordcard-safe-area");
  await close.click();
  await expect(card).toHaveCount(0);
});
