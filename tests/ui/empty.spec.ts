import { test, expect, navigate, evidence } from "./fixtures";

test("空账户显示空状态和无目标，不伪造百分比", async ({ page, learner }, info) => {
  void learner;
  await page.goto("/");
  const progress = page.getByRole("progressbar", { name: "今日练习提示完成进度", exact: true });
  await expect(progress).toHaveAttribute("aria-valuetext", "尚无目标");
  await expect(progress).not.toHaveAttribute("aria-valuenow");
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible();
  await navigate(page, "学习项");
  await expect(page.getByText("还没有学习项", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /查看 .* 单词卡/ })).toHaveCount(0);
  await evidence(page, info, "items-empty");
});
