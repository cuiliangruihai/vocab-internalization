import { test, expect, navigate, ready, evidence } from "./fixtures";

type OriginMotionDialog = HTMLElement & { wordCardOriginMotion: { seek: (progress: number) => void; resume: () => void } };

for (const reduce of [false, true]) {
  test(`阅读词卡接续题目单词${reduce ? "，减少动态效果时直接显示" : "，展开中途关闭也能继续练习"}`, async ({ page, request }, info) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
    const registration = await request.post("/api/auth/register", {
      data: { email: `origin-${reduce}-${Date.now()}@example.test`, password: "qa-only-password" },
    });
    expect(registration.ok()).toBeTruthy();
    const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
    await page.context().setExtraHTTPHeaders(auth);
    const created = await request.post("/api/items", { headers: auth,
      data: { text: "smoothword", item_type: "word", meaning_zh: "经历；经受", priority: "recognize", practice_skills: ["reading"] } });
    expect(created.status()).toBe(201);
    await page.goto("/");
    await navigate(page, "学习项");
    await page.getByRole("button", { name: "查看 smoothword 单词卡", exact: true }).click();
    await page.getByRole("button", { name: "查看详情", exact: true }).click();
    await page.getByRole("button", { name: "练习这个词", exact: true }).click();
    await ready(page);
    const source = page.locator(".practice-prompt .pronunciation-word > span");
    const sourceBox = await source.boundingBox();
    expect(sourceBox).not.toBeNull();
    await page.evaluate(() => {
      const state = window as typeof window & { __originStart?: { x: number; y: number; width: number; source: { x: number; y: number; width: number } } };
      const observer = new MutationObserver(() => {
        const word = document.querySelector(".word-card-origin-word");
        if (!word) return;
        const box = word.getBoundingClientRect();
        const source = document.querySelector(".practice-prompt .pronunciation-word > span")!.getBoundingClientRect();
        state.__originStart = { x: box.x, y: box.y, width: box.width, source: { x: source.x, y: source.y, width: source.width } };
        observer.disconnect();
      });
      observer.observe(document.body, { subtree: true, childList: true });
    });
    await page.getByRole("button", { name: "经历；经受", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "smoothword单词卡", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "关闭单词卡", exact: true }).first()).toBeFocused();
    if (reduce) {
      await expect(dialog.locator(".word-card-origin-word")).toHaveCount(0);
      await expect(dialog.locator(".word-card-origin-meaning")).toHaveCount(0);
      await expect(dialog.locator("[data-word-card-meaning]")).toHaveText(["经历", "经受"]);
      await evidence(page, info, "word-card-origin-reduced");
    } else {
      await expect(dialog).toHaveAttribute("data-origin-motion", "true");
      const first = await page.evaluate(() => (window as typeof window & { __originStart?: { x: number; y: number; width: number; source: { x: number; y: number; width: number } } }).__originStart);
      expect(first).toBeDefined();
      expect(Math.abs(first!.x - first!.source.x)).toBeLessThan(2);
      expect(Math.abs(first!.y - first!.source.y)).toBeLessThan(2);
      expect(Math.abs(first!.width - first!.source.width)).toBeLessThan(2);
      await expect(dialog.locator(".word-card-origin-meaning")).toHaveText(["经历", "经受"]);
      // Freeze the same controller used by pointer and keyboard interaction.
      await page.evaluate(() => {
        document.querySelector<OriginMotionDialog>(".word-card-modal")!.wordCardOriginMotion.seek(0.5);
      });
      await info.attach("word-card-origin-midpoint", { body: await page.screenshot(), contentType: "image/png" });
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
    await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
  });
}

for (const wrong of [false, true]) {
  test(`中文释义分别从正确选项接续到词卡标签${wrong ? "，错误选项不移入正确释义" : "，键盘作答同样接续"}`, async ({ page, request }, info) => {
    await page.setViewportSize({ width: 1113, height: 890 });
    const registration = await request.post("/api/auth/register", { data: {
      email: `meaning-origin-${wrong}-${Date.now()}@example.test`, password: "qa-only-password",
    } });
    expect(registration.ok()).toBeTruthy();
    const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
    await page.context().setExtraHTTPHeaders(auth);
    const created = await request.post("/api/items", { headers: auth, data: {
      text: "undergo", item_type: "word", meaning_zh: "经历；经受", priority: "recognize", practice_skills: ["reading"],
    } });
    expect(created.status()).toBe(201);
    await page.goto("/");
    await page.getByRole("button", { name: /阅读练习/ }).click();
    await ready(page);
    const option = page.getByRole("button", { name: "经历；经受", exact: true });
    const number = await option.locator("kbd").textContent();
    await page.evaluate(() => {
      const state = window as typeof window & { __meaningOrigins?: { x: number; y: number; width: number; height: number }[] };
      const original = Range.prototype.getBoundingClientRect;
      const origins = new Map<string, { x: number; y: number; width: number; height: number }>();
      // Capture the actual measured origin before the option's confirmation animation advances.
      Range.prototype.getBoundingClientRect = function () {
        const box = original.call(this), text = this.toString();
        if (this.startContainer.parentElement?.matches(".practice-answer-meaning")
          && ["经历", "经受"].includes(text) && !origins.has(text)) {
          origins.set(text, { x: box.x, y: box.y, width: box.width, height: box.height });
          if (origins.size === 2) {
            state.__meaningOrigins = [origins.get("经历")!, origins.get("经受")!];
            Range.prototype.getBoundingClientRect = original;
          }
        }
        return box;
      };
    });
    if (wrong) await page.getByRole("button", { name: "不知道", exact: true }).click();
    else await page.keyboard.press(number!.trim());
    const dialog = page.getByRole("dialog", { name: "undergo单词卡", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".word-card-origin-meaning")).toHaveText(["经历", "经受"]);
    const positions = await page.evaluate(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const ghosts = Array.from(document.querySelectorAll<HTMLElement>(".word-card-origin-meaning"));
      const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-word-card-meaning]"));
      const sourceBoxes = (window as typeof window & { __meaningOrigins: { x: number; y: number; width: number; height: number }[] }).__meaningOrigins;
      const controller = document.querySelector<OriginMotionDialog>(".word-card-modal")!.wordCardOriginMotion;
      controller.seek(0);
      const firstDetails = ghosts.map((ghost, index) => {
        const box = ghost.getBoundingClientRect(), expected = sourceBoxes[index];
        const actual = { x: box.x, y: box.y, width: box.width, height: box.height };
        const delta = { x: box.x - expected.x, y: box.y - expected.y,
          width: box.width - expected.width, height: box.height - expected.height };
        return { text: ghost.textContent, expected, actual, delta };
      });
      const first = firstDetails.map(({ delta }) => Math.max(Math.abs(delta.x), Math.abs(delta.y), Math.abs(delta.width), Math.abs(delta.height)));
      controller.seek(1);
      const last = ghosts.map((ghost, index) => {
        const box = ghost.getBoundingClientRect(), expected = targets[index].getBoundingClientRect();
        return Math.max(Math.abs(box.x - expected.x), Math.abs(box.y - expected.y), Math.abs(box.width - expected.width), Math.abs(box.height - expected.height));
      });
      const nestedChipBorders = targets.map(target => getComputedStyle(target).borderTopWidth);
      controller.seek(0.5);
      return { first, firstDetails, last, nestedChipBorders };
    });
    await info.attach("meaning-origin-geometry", {
      body: Buffer.from(JSON.stringify(positions, null, 2)),
      contentType: "application/json",
    });
    expect(Math.max(...positions.first)).toBeLessThan(2);
    expect(Math.max(...positions.last)).toBeLessThan(2);
    expect(positions.nestedChipBorders).toEqual(["0px", "0px"]);
    await info.attach("meaning-origin-midpoint", { body: await page.screenshot(), contentType: "image/png" });
    await page.evaluate(() => document.querySelector<OriginMotionDialog>(".word-card-modal")!.wordCardOriginMotion.resume());
    await ready(page);
    for (const target of await dialog.locator("[data-word-card-meaning]").all()) await expect(target).toHaveCSS("opacity", "1");
    for (const ghost of await dialog.locator(".word-card-origin-meaning").all()) await expect(ghost).toHaveCSS("visibility", "hidden");
    // Cached text offsets must refresh when the open card changes layout.
    await page.setViewportSize({ width: 375, height: 890 });
    const resizedErrors = await dialog.evaluate(element => {
      (element as OriginMotionDialog).wordCardOriginMotion.seek(1);
      const targets = [...element.querySelectorAll<HTMLElement>("[data-word-card-meaning]")];
      return [...element.querySelectorAll<HTMLElement>(".word-card-origin-meaning")].map((ghost, index) => {
        const box = ghost.getBoundingClientRect(), target = targets[index].getBoundingClientRect();
        return Math.max(Math.abs(box.x - target.x), Math.abs(box.y - target.y));
      });
    });
    expect(resizedErrors).toHaveLength(2);
    expect(Math.max(...resizedErrors)).toBeLessThan(2);
    await dialog.evaluate(element => (element as OriginMotionDialog).wordCardOriginMotion.resume());
    await evidence(page, info, "meaning-origin-landed");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".word-card-origin-meaning")).toHaveCount(0);
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
  });
}
