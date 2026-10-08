import { test, expect, evidence } from "./fixtures";

test("进度资产如实表达边界、回退和未知值，回退后图形恢复", async ({ page }, info) => {
  await page.goto("/docs/design/editorial-prototype.html?scene=assets");
  const fold = page.getByRole("progressbar", { name: "条带完成度演示", exact: true });
  await expect(fold).toHaveAttribute("aria-valuenow", "36");
  // Toggle the preference while mounted, rather than testing only the initial setting.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "12%", exact: true }).click();
  await expect(fold).toHaveAttribute("aria-valuenow", "12");
  const ribbon = fold.locator(".ed-fold-bed");
  const before = await ribbon.screenshot({ animations: "disabled" });
  for (const value of [0, 79, 80, 100]) {
    await page.getByRole("button", { name: `${value}%`, exact: true }).click();
    await expect(fold).toHaveAttribute("aria-valuenow", String(value));
    await expect(page.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", String(value));
  }
  expect(await ribbon.screenshot({ animations: "disabled" })).not.toEqual(before);
  await page.getByRole("button", { name: "12%", exact: true }).click();
  await expect(fold).toHaveAttribute("aria-valuenow", "12");
  expect(await ribbon.screenshot({ animations: "disabled" })).toEqual(before);
  await evidence(page, info, "asset-rollback");
  await page.getByRole("button", { name: "无目标", exact: true }).click();
  await expect(fold).not.toHaveAttribute("aria-valuenow");
  await expect(fold).toHaveAttribute("aria-valuetext", "尚无目标");
  await page.getByRole("button", { name: "准备中", exact: true }).click();
  await expect(fold).not.toHaveAttribute("aria-valuenow");
  await expect(fold).toHaveAttribute("aria-valuetext", "正在准备，进度未知");
  expect(await fold.evaluate(element => element.getAnimations({ subtree: true }).some(animation => animation.playState === "running"))).toBe(false);
});
