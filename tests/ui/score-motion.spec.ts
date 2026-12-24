import { test, expect } from "./fixtures";

test.describe.configure({ mode: "parallel" });

const fixture = "/tests/ui/fixtures/score-motion.html";

test("满进度条带和能力游标不扩大页面的横向范围", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/docs/design/progress-assets.html");
  await page.getByRole("button", { name: "完成", exact: true }).click();
  const fold = page.getByRole("progressbar", { name: "条带展开演示", exact: true });
  await expect(fold).toHaveAttribute("aria-valuenow", "100");
  const ruler = page.getByRole("progressbar", { name: "阅读识别", exact: true });
  await expect(ruler).toHaveAttribute("data-visual-score", "100");
  for (const width of [375, 618, 320, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    try {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    } catch (error) {
      const layout = await page.evaluate(() => ({
        viewport: innerWidth, scroll: document.documentElement.scrollWidth,
        overflowBoxes: [...document.querySelectorAll("*")].map(element => ({
          tag: element.tagName, className: element.getAttribute("class"),
          client: element.clientWidth, scroll: element.scrollWidth,
          rect: element.getBoundingClientRect().toJSON(),
        })).filter(element => element.scroll > element.client + 1),
        tracks: [...document.querySelectorAll(".ed-fold-bed,.ed-ruler-scale")].map(element => ({
          className: element.className, rect: element.getBoundingClientRect().toJSON(),
        })),
        elements: [...document.querySelectorAll("main *")].map(element => ({
          tag: element.tagName, className: element.getAttribute("class"),
          rect: element.getBoundingClientRect().toJSON(), style: element.getAttribute("style"),
        })).filter(element => element.rect.right > innerWidth + 1),
      }));
      await info.attach(`overflow-${width}`, { body: Buffer.from(JSON.stringify(layout, null, 2)), contentType: "application/json" });
      const isolated = await page.evaluate(() => [".progress-preview-controls", ".progress-preview-grid", "article", "canvas", ".wake-slider", ".ed-fold", ".ed-ruler"].map(selector => {
        const elements = [...document.querySelectorAll<HTMLElement>(selector)];
        const original = elements.map(element => element.getAttribute("style"));
        elements.forEach(element => element.style.setProperty("display", "none", "important"));
        const scroll = document.documentElement.scrollWidth;
        elements.forEach((element, index) => {
          if (original[index] === null) element.removeAttribute("style");
          else element.setAttribute("style", original[index]!);
        });
        return { selector, scroll };
      }));
      await info.attach(`overflow-isolation-${width}`, { body: Buffer.from(JSON.stringify(isolated, null, 2)), contentType: "application/json" });
      throw error;
    }
    await expect.poll(() => page.evaluate(() => {
      const fold = document.querySelector('.ed-fold-bed')!.getBoundingClientRect();
      const edge = document.querySelector('.ed-fold-edge')!.getBoundingClientRect();
      const scale = document.querySelector('.ed-ruler-scale')!.getBoundingClientRect();
      const cursor = document.querySelector('.ed-ruler-cursor')!.getBoundingClientRect();
      return Math.max(Math.abs(edge.right - fold.right), Math.abs(cursor.left + cursor.width / 2 - scale.right));
    })).toBeLessThan(1);
  }
});

test("计分在内容就绪后开始，暂停保留当前位置，逐帧更新不提交 React", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(fixture);
  const ruler = page.getByRole("progressbar", { name: "阅读识别", exact: true });
  await page.getByRole("button", { name: "准备 0 到 72", exact: true }).click();
  await expect(ruler).toHaveAttribute("aria-valuenow", "72");
  await expect(ruler).toHaveAttribute("data-visual-score", "0");
  await page.getByRole("button", { name: "清空提交记录", exact: true }).click();

  const samples = await page.evaluate(async () => {
    const ruler = document.querySelector<HTMLElement>(".ed-ruler")!;
    const button = (name: string) => [...document.querySelectorAll("button")].find(element => element.textContent === name)!;
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    for (let i = 0; i < 4; i += 1) await frame();
    const before = Number(ruler.dataset.visualScore);
    button("开始计分").click();
    while (Number(ruler.dataset.visualScore) === 0) await frame();
    button("暂停计分").click();
    await frame();
    const paused = Number(ruler.dataset.visualScore);
    for (let i = 0; i < 4; i += 1) await frame();
    const held = Number(ruler.dataset.visualScore);
    button("开始计分").click();
    const values = [];
    do {
      await frame();
      const score = Number(ruler.dataset.visualScore);
      const scale = ruler.querySelector(".ed-ruler-scale")!.getBoundingClientRect();
      const cursor = ruler.querySelector(".ed-ruler-cursor")!.getBoundingClientRect();
      values.push({ score, text: Number(ruler.querySelector("strong > [aria-hidden]")!.textContent),
        cursor: (cursor.left + cursor.width / 2 - scale.left) / scale.width * 100,
        filled: ruler.querySelectorAll('i[data-filled="true"]').length });
    } while (ruler.dataset.scoreMotion === "running");
    return { before, paused, held, values, commits: Number(document.querySelector("output")!.textContent) };
  });
  expect(samples.before).toBe(0);
  expect(samples.paused).toBeGreaterThan(0);
  expect(samples.paused).toBeLessThan(72);
  expect(samples.held).toBe(samples.paused);
  expect(samples.values.some(sample => sample.score > samples.held && sample.score < 72)).toBe(true);
  for (const sample of samples.values) {
    expect(sample.text).toBe(sample.score);
    expect(Math.abs(sample.cursor - sample.score)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample.filled - (Math.floor(sample.score / 2) + 1))).toBeLessThanOrEqual(1);
  }
  // Start, pause and resume each update readiness once. There is no threshold
  // crossing in this scenario, so counter frames must add no React commits.
  expect(samples.commits).toBeLessThanOrEqual(3);
  await expect(ruler).toHaveAttribute("data-visual-score", "72");
  await expect(ruler.locator(".ed-ruler-delta")).toHaveText("本次 +72");
  expect(await ruler.locator(".ed-ruler-cursor-track").evaluate(element => element.getAttribute("style"))).not.toContain("left");
  // A word-card phase change can rerender with readiness still true, then false
  // during closing. Neither may restore initial text, state or hide the badge.
  await page.getByRole("button", { name: "开始计分", exact: true }).click();
  await expect(ruler).toHaveAttribute("data-score-motion", "finished");
  await expect(ruler).toHaveAttribute("data-visual-score", "72");
  await expect(ruler.locator(".ed-ruler-delta")).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "暂停计分", exact: true }).click();
  await expect(ruler).toHaveAttribute("data-score-motion", "finished");
  await expect(ruler).toHaveAttribute("data-visual-score", "72");
  await expect(ruler.locator(".ed-ruler-delta")).toHaveCSS("opacity", "1");
  await info.attach("score-motion-samples", { body: Buffer.from(JSON.stringify(samples)), contentType: "application/json" });
});

test("初始掌握值直接显示，跨越门槛只触发一次印章，回退移除印章", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(fixture);
  const ruler = page.getByRole("progressbar", { name: "阅读识别", exact: true });
  await expect(ruler).toHaveAttribute("data-visual-score", "84");
  const initialStamp = await ruler.locator(".ed-stamp").evaluate(element => ({ opacity: Number(getComputedStyle(element).opacity), transform: getComputedStyle(element).transform }));
  expect(initialStamp.opacity).toBe(1);
  const initialScale = await ruler.locator(".ed-stamp").evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return Math.hypot(matrix.a, matrix.b);
  });
  expect(initialScale).toBeCloseTo(1, 3);
  await page.getByRole("button", { name: "准备 72 到 84", exact: true }).click();
  await expect(ruler.locator(".ed-stamp")).toHaveCount(0);
  await page.getByRole("button", { name: "清空提交记录", exact: true }).click();
  await page.getByRole("button", { name: "开始计分", exact: true }).click();
  await expect(ruler).toHaveAttribute("data-score-motion", "finished");
  await expect(ruler.locator(".ed-stamp")).toHaveCount(1);
  await expect(page.getByLabel("React 提交次数")).toHaveText("2");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const restoredScale = await ruler.locator(".ed-stamp").evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return Math.hypot(matrix.a, matrix.b);
  });
  expect(restoredScale).toBeCloseTo(1, 3);
  await page.getByRole("button", { name: "回退到 72", exact: true }).click();
  await expect(ruler).toHaveAttribute("aria-valuenow", "72");
  await expect(ruler).toHaveAttribute("data-score-motion", "finished");
  await expect(ruler).toHaveAttribute("data-visual-score", "72");
  await expect(ruler.locator(".ed-stamp")).toHaveCount(0);
  await expect(ruler.locator(".ed-ruler-delta")).toHaveText("本次 −12");
  await info.attach("score-ruler-regression", { body: await ruler.screenshot(), contentType: "image/png" });
});

test("运行中减少动态效果直接完成计分，恢复偏好和卸载不会重播", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(fixture);
  const ruler = page.getByRole("progressbar", { name: "阅读识别", exact: true });
  await page.getByRole("button", { name: "准备 0 到 72", exact: true }).click();
  await page.getByRole("button", { name: "开始计分", exact: true }).click();
  await page.waitForFunction(() => {
    const value = Number(document.querySelector<HTMLElement>(".ed-ruler")!.dataset.visualScore);
    return value > 0 && value < 72;
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(ruler).toHaveAttribute("data-score-motion", "finished");
  await expect(ruler).toHaveAttribute("data-visual-score", "72");
  await expect(ruler.locator(".ed-ruler-delta")).toHaveText("本次 +72");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(ruler).toHaveAttribute("data-score-motion", "finished");
  await expect(ruler).toHaveAttribute("data-visual-score", "72");
  await page.getByRole("button", { name: "准备 72 到 84", exact: true }).click();
  await page.getByRole("button", { name: "开始计分", exact: true }).click();
  await page.getByRole("button", { name: "移除刻度", exact: true }).click();
  await expect(ruler).toHaveCount(0);
  // Let the cancelled counter's former completion deadline pass.
  await page.waitForTimeout(350);
  expect(errors).toEqual([]);
});
