import { test, expect } from "./fixtures";

for (const pendingReview of [false, true]) {
  test(`词形检查期间收到${pendingReview ? "待确认" : "已确认"}数据后结束加载`, async ({ page }) => {
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
    await page.route("**/api/items/consequence-fixture/resolve-inflection", async route => {
      await responseGate;
      await route.fulfill({ status: 503, json: { detail: "已过期的检查请求" } });
    });
    await page.goto("/tests/ui/fixtures/inflection-review.html");
    const review = page.getByRole("region", { name: "学习项词形", exact: true });
    await expect(review.getByRole("status")).toHaveText("正在确认词形…");
    await page.getByRole("button", { name: pendingReview ? "载入待确认词形" : "载入已确认词形", exact: true }).click();
    try {
      await expect(review.getByRole("status")).toHaveCount(0);
      if (pendingReview) {
        await expect(review.getByRole("button", { name: "保留独立学习项", exact: true })).toBeEnabled();
      } else {
        await expect(review).toHaveCount(0);
      }
      releaseResponse();
      await expect(page.getByRole("alert")).toHaveCount(0);
    } finally {
      releaseResponse();
    }
  });
}
