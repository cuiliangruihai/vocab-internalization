import { test, expect, ready, evidence, navigate } from "./fixtures";
import type { PracticeResult } from "../../src/types";

test.describe.configure({ mode: "parallel" });

for (const scenario of [
  { name: "答对增加", boosts: 0, correct: true, from: 0, to: 12, delta: "+12", reduce: false },
  { name: "答错扣分与重复错误", boosts: 1, correct: false, from: 8, to: 0, delta: "−8", reduce: false },
  { name: "上限只显示实际增加", boosts: 23, correct: true, from: 96, to: 100, delta: "+4", reduce: false },
  { name: "满分未变化", boosts: 24, correct: true, from: 100, to: 100, delta: "±0", reduce: true },
  { name: "减少动态效果保留增量", boosts: 0, correct: true, from: 0, to: 12, delta: "+12", reduce: true },
]) {
  test(`词卡能力刻度${scenario.name}`, async ({ page, request, learner }, info) => {
    await page.setViewportSize({ width: scenario.reduce ? 375 : 904, height: 890 });
    await page.emulateMedia({ reducedMotion: scenario.reduce ? "reduce" : "no-preference" });
    const { headers: auth } = learner;
    const created = await request.post("/api/items", { headers: auth, data: {
      text: "motivation", item_type: "word", meaning_zh: "动力", priority: "recognize", practice_skills: ["reading"],
      example_sentence: "Her motivation for studying is to help others.", example_translation: "她学习的动力是帮助他人。",
    } });
    expect(created.status()).toBe(201);
    const item = await created.json();
    // Establish scores through the real self-report API in this isolated QA account.
    for (let i = 0; i < scenario.boosts; i++) expect((await request.post(`/api/items/${item.id}/skills/reading/boost`, { headers: auth })).ok()).toBeTruthy();
    expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.reading).toBe(scenario.from);
    await page.goto("/");
    await navigate(page, "学习项");
    await page.getByRole("button", { name: "查看 motivation 单词卡", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "motivation单词卡", exact: true });
    await expect(preview.locator(".ed-ruler-delta")).toHaveCount(0);
    await preview.getByRole("button", { name: "查看详情", exact: true }).click();
    await page.getByRole("button", { name: "练习这个词", exact: true }).click();
    await ready(page);
    const response = page.waitForResponse(res => res.url().includes("/submit") && res.request().method() === "POST");
    if (!scenario.reduce) {
      await page.evaluate(() => {
        const state = window as typeof window & { __observedScoreValues?: number[]; __observedScoreRunning?: boolean };
        state.__observedScoreValues = [];
        state.__observedScoreRunning = false;
        const record = () => {
          const ruler = document.querySelector<HTMLElement>(".word-card-modal .ed-ruler");
          if (!ruler) return;
          if (ruler.dataset.scoreMotion === "running") state.__observedScoreRunning = true;
          const val = Number(ruler.dataset.visualScore);
          if (!Number.isNaN(val) && state.__observedScoreValues!.at(-1) !== val) {
            state.__observedScoreValues!.push(val);
          }
        };
        new MutationObserver(record).observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["data-visual-score", "data-score-motion"],
        });
      });
    }
    await page.getByRole("button", { name: scenario.correct ? /动力/ : /不知道/ }).click();
    const result: PracticeResult = await (await response).json();
    expect(result.new_skill_score).toBe(scenario.to);
    expect(result.score_change).toBe(scenario.to - scenario.from);
    const dialog = page.getByRole("dialog", { name: "motivation单词卡", exact: true });
    await expect(dialog).toBeVisible();
    const bar = dialog.getByRole("progressbar", { name: "阅读识别", exact: true });
    await expect(bar).toHaveAttribute("aria-valuenow", String(scenario.to));
    await expect(bar.locator(".ed-ruler-delta")).toHaveText(`本次 ${scenario.delta}`);
    if (!scenario.reduce) {
      await expect.poll(() => page.evaluate(() => (window as typeof window & { __observedScoreRunning?: boolean }).__observedScoreRunning)).toBe(true);
      await expect.poll(() => page.evaluate(() => (window as typeof window & { __observedScoreValues?: number[] }).__observedScoreValues?.[0])).toBe(scenario.from);
      await expect.poll(() => page.evaluate(({ from, to }) => {
        const values = (window as typeof window & { __observedScoreValues?: number[] }).__observedScoreValues ?? [];
        return values.some(visual => visual > Math.min(from, to) && visual < Math.max(from, to));
      }, { from: scenario.from, to: scenario.to })).toBe(true);
      await info.attach(`score-${scenario.name}-travelling`, { body: await page.screenshot(), contentType: "image/png" });
    }
    await expect(bar).toHaveAttribute("data-score-motion", "finished");
    await expect(bar).toHaveAttribute("data-visual-score", String(scenario.to));
    await ready(page);
    const geometry = await bar.evaluate(element => {
      const scale = element.querySelector(".ed-ruler-scale")!.getBoundingClientRect();
      const cursor = element.querySelector(".ed-ruler-cursor")!.getBoundingClientRect();
      return (cursor.left + cursor.width / 2 - scale.left) / scale.width * 100;
    });
    expect(geometry).toBeCloseTo(scenario.to, 0);
    expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.reading).toBe(scenario.to);
    await evidence(page, info, `score-change-${scenario.name}`);
    if (!scenario.correct) {
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: /不知道/ }).click();
      await expect(dialog).toBeVisible();
      await expect(bar.locator(".ed-ruler-delta")).toHaveText("本次 ±0");
      await expect(bar).toHaveAttribute("aria-valuenow", "0");
      await expect(bar).toHaveAttribute("data-score-motion", "finished");
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
}
