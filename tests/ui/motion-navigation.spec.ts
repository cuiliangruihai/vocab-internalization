import { test, expect, navigate, ready, evidence } from "./fixtures";

test.describe.configure({ mode: "parallel" });

type RouteOverlap = {
  outgoingInert: boolean;
  outgoingHidden: boolean;
  outgoingPosition: string;
  incomingPosition: string;
  outgoingAcceptsFocus: boolean;
};

declare global {
  interface Window {
    __routeOverlaps?: RouteOverlap[];
    __letterMounts?: number[][];
    __numberMismatches?: string[];
    __focusedExit?: { empty: boolean; keyPrevented: boolean };
  }
}

async function observeRevisit(page: Parameters<typeof ready>[0], numberSelector: string) {
  await page.addInitScript((selector) => {
    window.__letterMounts = [];
    window.__numberMismatches = [];
    const mountedLetters = new WeakSet<Element>();
    new MutationObserver(() => {
      for (const letter of document.querySelectorAll(".ed-letter")) {
        if (mountedLetters.has(letter)) continue;
        const strips = [...letter.querySelectorAll("g[clip-path]")];
        if (!strips.length) continue;
        mountedLetters.add(letter);
        window.__letterMounts!.push(strips.map(strip => Number(getComputedStyle(strip).opacity)));
      }
      for (const number of document.querySelectorAll(selector)) {
        const accessible = number.parentElement?.querySelector(".sr-only")?.textContent;
        if (accessible && number.textContent !== accessible) window.__numberMismatches!.push(number.textContent ?? "");
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, numberSelector);
}

for (const width of [375, 1280]) {
  test(`导航立即挂载目标页，退出内容不占布局且不能获得焦点 ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await ready(page);
    await page.evaluate(() => {
      window.__routeOverlaps = [];
      new MutationObserver(() => {
        const outgoing = document.querySelector<HTMLElement>('[data-view="dashboard"][data-page-presence="exiting"]');
        const incoming = document.querySelector<HTMLElement>('[data-view="learning"][data-page-presence="present"]');
        if (!outgoing || !incoming) return;
        const button = outgoing.querySelector<HTMLButtonElement>("button");
        button?.focus();
        window.__routeOverlaps!.push({
          outgoingInert: outgoing.inert,
          outgoingHidden: outgoing.getAttribute("aria-hidden") === "true",
          outgoingPosition: getComputedStyle(outgoing).position,
          incomingPosition: getComputedStyle(incoming).position,
          outgoingAcceptsFocus: Boolean(button && document.activeElement === button),
        });
      }).observe(document.getElementById("root")!, { childList: true, subtree: true, attributes: true });
    });

    await page.getByRole("button", { name: "查看学习计划", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__routeOverlaps?.length ?? 0)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.__routeOverlaps![0])).toEqual({
      outgoingInert: true,
      outgoingHidden: true,
      outgoingPosition: "absolute",
      incomingPosition: "relative",
      outgoingAcceptsFocus: false,
    });
    await expect(page.getByRole("region", { name: "今日新学列表", exact: true })).toBeVisible();
    await evidence(page, info, `immediate-route-${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.locator('[data-page-presence="exiting"]')).toHaveCount(0);
  });
}

test("导航意图预取目标模块，悬停时仍保留当前页", async ({ page }) => {
  await page.goto("/");
  await ready(page);
  const moduleRequest = page.waitForRequest(request => /\/LearningPlan(?:\.tsx|-)/.test(new URL(request.url()).pathname));
  await page.getByRole("button", { name: "学习计划", exact: true }).filter({ visible: true }).hover();
  await moduleRequest;
  await expect(page.locator('[data-view="dashboard"][data-page-presence="present"]')).toHaveCount(1);
  await expect(page.locator('[data-view="learning"]')).toHaveCount(0);
});

test("返回首页不重播字母与已确认数字，点击仍可重组", async ({ page }, info) => {
  await observeRevisit(page, '.studio-due-number span[aria-hidden="true"]');
  await page.goto("/");
  await expect(page.locator(".studio-due-number")).toBeVisible();
  await ready(page);
  expect(await page.evaluate(() => window.__numberMismatches)).toEqual([]);
  expect(await page.evaluate(() => window.__letterMounts![0].some(opacity => opacity < 1))).toBe(true);

  await navigate(page, "学习计划");
  await ready(page);
  await navigate(page, "今日任务");
  await expect(page.locator(".studio-due-number")).toBeVisible();
  await ready(page);
  expect(await page.evaluate(() => window.__numberMismatches)).toEqual([]);
  expect(await page.evaluate(() => window.__letterMounts![1])).toEqual(Array(11).fill(1));

  await page.evaluate(() => {
    const strip = document.querySelector(".ed-letter g[clip-path]")!;
    new MutationObserver(() => {
      const mounted = [...document.querySelectorAll(".ed-letter g[clip-path]")];
      if (!mounted.includes(strip)) window.__letterMounts!.push(mounted.map(node => Number(getComputedStyle(node).opacity)));
    }).observe(document.querySelector(".ed-letter")!, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "重新组装字母 a", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__letterMounts!.at(-1)!.some(opacity => opacity < 1))).toBe(true);
  await expect.poll(() => page.locator(".ed-letter g[clip-path]").evaluateAll(strips => strips.every(strip => getComputedStyle(strip).opacity === "1"))).toBe(true);
  await evidence(page, info, "homepage-revisit-replay");
});

test("样例首次直接显示数字，后续数值变化保留补间，字母样例仍自动播放", async ({ page }) => {
  await observeRevisit(page, '.ed-asset-value strong > span[aria-hidden="true"]');
  await page.goto("/docs/design/editorial-prototype.html?scene=assets");
  await ready(page);
  expect(await page.evaluate(() => window.__numberMismatches)).toEqual([]);
  await page.getByRole("button", { name: "79%", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__numberMismatches!.length)).toBeGreaterThan(0);
  await ready(page);
  await expect(page.locator('.ed-asset-value strong > span[aria-hidden="true"]')).toHaveText("79%");
  await page.locator(".ed-header nav").getByRole("button", { name: /今日学习/ }).click();
  await ready(page);
  expect(await page.evaluate(() => window.__letterMounts![0].some(opacity => opacity < 1))).toBe(true);
  await page.locator(".ed-header nav").getByRole("button", { name: /进度资产/ }).click();
  await ready(page);
  await page.locator(".ed-header nav").getByRole("button", { name: /今日学习/ }).click();
  await ready(page);
  expect(await page.evaluate(() => window.__letterMounts![1].some(opacity => opacity < 1))).toBe(true);
});

test("减少动态效果时导航直接显示最终状态", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "查看学习计划", exact: true }).click();
  await expect(page.getByRole("region", { name: "今日新学列表", exact: true })).toBeVisible();
  await ready(page);
  await expect(page.locator('[data-page-presence="exiting"]')).toHaveCount(0);
  expect(await page.locator('[data-view="learning"]').evaluate(element => getComputedStyle(element).opacity)).toBe("1");
});

test("离开练习时立即卸载旧内容，原快捷键不再处理输入", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await expect(page.locator(".practice-task-content")).toBeVisible();
  await ready(page);
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (window.__focusedExit) return;
      const outgoing = document.querySelector('[data-view="practice"][data-page-presence="exiting"]');
      const incoming = document.querySelector('[data-view="dashboard"][data-page-presence="present"]');
      if (!outgoing || !incoming) return;
      const key = new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true });
      document.body.dispatchEvent(key);
      window.__focusedExit = { empty: outgoing.childElementCount === 0, keyPrevented: key.defaultPrevented };
    }).observe(document.getElementById("root")!, { childList: true, subtree: true, attributes: true });
  });
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__focusedExit)).toEqual({ empty: true, keyPrevented: false });
  await expect(page.getByRole("button", { name: "查看学习计划", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("从打开的词卡进入详情时立即释放 portal 与背景锁", async ({ page }) => {
  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 kerning 单词卡", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "kerning单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "查看详情", exact: true }).click();
  await expect(page.locator('[data-view="detail"][data-page-presence="present"]')).toHaveCount(1);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#root")).not.toHaveAttribute("inert");
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  await ready(page);
});
