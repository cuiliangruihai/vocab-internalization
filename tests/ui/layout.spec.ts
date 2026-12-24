import AxeBuilder from "@axe-core/playwright";
import { test, expect, ready, navigate, evidence } from "./fixtures";

test.describe.configure({ mode: "parallel" });

for (const width of [320, 375, 618, 1280]) {
  test(`${width}px 内容加载后可读，页面不横向溢出，热力图末端可访问`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width >= 1000 ? 800 : 594 });
    await page.goto("/");
    await expect(page.getByRole("progressbar", { name: "今日练习提示完成进度", exact: true })).toHaveAttribute("aria-valuenow", /\d/);
    await evidence(page, info, "home");
    for (const [label, selector] of [
      ["学习计划", ".studio-learning-overview"],
      ["学习项", ".studio-items-row"],
      ["视频学习", ".video-first-import"],
      ["学习进度", ".lp-abilities"],
      ["设置", ".studio-theme-preview--classic"],
    ]) {
      await navigate(page, label);
      await expect(page.locator(selector).first()).toBeVisible();
      await ready(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(audit.violations, JSON.stringify(audit.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, reason: n.failureSummary })) })), null, 2)).toEqual([]);
      await evidence(page, info, label);
      if (label === "学习计划") {
        await page.getByRole("button", { name: "查看条目", exact: true }).click();
        const queue = page.getByRole("region", { name: "未安排学习项列表", exact: true });
        await queue.focus(); await page.keyboard.press("End");
        await expect.poll(() => queue.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
        await page.keyboard.press("Escape");
      }
      if (label === "学习进度") {
        await page.getByText("查看完整练习记录").click();
        const calendar = page.locator(".heatmap-calendar-scroll");
        await calendar.scrollIntoViewIfNeeded();
        const end = await calendar.evaluate(element => {
          const maxScroll = Math.max(0, element.scrollWidth - element.clientWidth);
          const cell = [...element.querySelectorAll(".heatmap-cell")].at(-1)!;
          return {
            isAtLatestDate: element.scrollLeft >= maxScroll - 1,
            viewportRight: element.getBoundingClientRect().right,
            cellRight: cell.getBoundingClientRect().right,
          };
        });
        expect(end.isAtLatestDate).toBe(true);
        expect(end.cellRight).toBeLessThanOrEqual(end.viewportRight + 1);
        const lastDay = calendar.getByRole("button").last();
        await lastDay.focus(); await page.keyboard.press("Enter");
        await expect(lastDay).toHaveAttribute("aria-pressed", "true");
        await page.getByRole("tab", { name: "每周", exact: true }).click();
        await expect(page.getByRole("tab", { name: "每周", exact: true })).toHaveAttribute("aria-selected", "true");
        await page.getByRole("tab", { name: "5日均线", exact: true }).click();
        await expect(page.getByRole("tab", { name: "5日均线", exact: true })).toHaveAttribute("aria-selected", "true");
      }
    }
  });
}
