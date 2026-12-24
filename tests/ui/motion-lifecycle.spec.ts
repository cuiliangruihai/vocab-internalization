import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, ready, evidence, navigate, createLearner } from "./fixtures";
import { installWordCardMotionProbe, measureWordCardAnswer, measureWordCardClose, waitForWordCardReadable } from "./helpers/motion-probe";
import { installPhaseProbe, phaseTraces } from "./helpers/motion-phase-probe";

async function readingAccount(page: Page, request: APIRequestContext, prefix: string, count: number) {
  const { headers } = await createLearner(page, request, prefix);
  expect((await request.put("/api/learning/settings", { headers, data: { daily_new_limit: count } })).ok()).toBeTruthy();
  const items: Array<{ id: string; text: string }> = [];
  for (let index = 0; index < count; index++) {
    const created = await request.post("/api/items", { headers, data: {
      text: `motion${prefix}${index}`, item_type: "word", meaning_zh: `动效验收${index}`,
      priority: "recognize", practice_skills: ["reading"],
    } });
    expect(created.status()).toBe(201);
    items.push(await created.json());
  }
  const today = await request.get("/api/practice/today?skill=reading", { headers });
  expect(today.ok()).toBeTruthy();
  const tasks = (await today.json()).tasks as Array<{ item_id: string; item_text: string; correct_answer: string }>;
  expect(tasks).toHaveLength(count);
  await page.goto("/");
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await ready(page);
  return { headers, items, tasks };
}

test("继续练习时，解除词卡锁的首帧就能看清下一题", async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { tasks } = await readingAccount(page, request, "handoff", 2);
  await page.getByRole("button", { name: tasks[0].correct_answer, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");

  // Observe the handoff itself: polling from the test runner can miss a second entrance fade.
  const unlocked = page.evaluate(nextWord => new Promise<number>(resolve => {
    const observer = new MutationObserver(() => {
      if (document.getElementById("root")?.inert || document.querySelector('[role="dialog"]')) return;
      const answer = document.querySelector<HTMLButtonElement>(".practice-answer-option:not(:disabled)");
      if (!answer || document.querySelector(".practice-prompt .pronunciation-word")?.textContent?.trim() !== nextWord) return;
      observer.disconnect();
      let opacity = 1;
      for (let node: HTMLElement | null = answer; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      resolve(opacity);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["inert", "disabled"] });
  }), tasks[1].item_text);
  await dialog.getByRole("button", { name: "我记住了，继续", exact: true }).click();
  expect(await unlocked).toBeGreaterThanOrEqual(.99);
});

test("词卡展开和收起的绘制帧不触发同步样式计算或布局", async ({ page, request }, info) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { tasks } = await readingAccount(page, request, "layout", 2);
  const session = await page.context().newCDPSession(page);
  await session.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline",
    transferMode: "ReturnAsStream",
  });
  const dialog = page.getByRole("dialog", { name: `${tasks[0].item_text}单词卡`, exact: true });
  // An unknown answer leaves the score unchanged, isolating card geometry
  // from score-number layout and the progress scene's movement.
  await page.getByRole("button", { name: "不知道", exact: true }).click();
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const completed = new Promise<{ stream?: string }>(resolve => session.once("Tracing.tracingComplete", resolve));
  await session.send("Tracing.end");
  const { stream } = await completed;
  if (!stream) throw new Error("Chrome did not return a timeline trace stream");
  let trace = "";
  for (;;) {
    const chunk = await session.send("IO.read", { handle: stream });
    trace += chunk.data;
    if (chunk.eof) break;
  }
  await session.send("IO.close", { handle: stream });
  await session.detach();
  type TraceEvent = { name: string; ts: number; dur?: number; pid: number; tid: number;
    args?: { data?: { functionName?: string; url?: string } } };
  const events = (JSON.parse(trace) as { traceEvents: TraceEvent[] }).traceEvents;
  await info.attach("card-trace.json", { body: Buffer.from(trace), contentType: "application/json" });
  const draws = events.filter(event => event.name === "FunctionCall"
    && event.args?.data?.functionName === "draw"
    && event.args.data.url?.includes("/src/motion/useWordCardOriginMotion.ts"));
  const forcedUpdates = events.filter(event => ["Layout", "UpdateLayoutTree"].includes(event.name)
    && draws.some(draw => draw.pid === event.pid && draw.tid === event.tid
      && draw.ts <= event.ts && event.ts + (event.dur ?? 0) <= draw.ts + (draw.dur ?? 0)));
  const report = { draw_frames: draws.length, forced_updates_in_card_draw: forcedUpdates.length,
    forced_update_duration_ms: forcedUpdates.reduce((sum, event) => sum + (event.dur ?? 0), 0) / 1000 };
  console.log(`[card-rendering] ${JSON.stringify(report)}`);
  await info.attach("card-rendering.json", { body: Buffer.from(JSON.stringify(report, null, 2)), contentType: "application/json" });
  expect(report.draw_frames).toBeGreaterThan(5);
  expect(report.forced_updates_in_card_draw).toBe(0);
});

test("阶段探针保留同批 DOM 变更中的每次阶段", async ({ page }) => {
  await installPhaseProbe(page);
  await page.goto("/");
  await page.evaluate(() => {
    const card = document.createElement("div");
    card.className = "word-card-modal";
    card.setAttribute("aria-label", "probe单词卡");
    card.dataset.motionPhase = "opening";
    document.body.append(card);
    card.dataset.motionPhase = "readable";
    card.dataset.motionPhase = "open";
  });
  expect(await phaseTraces(page, "probe单词卡")).toEqual([["opening", "readable", "open"]]);
});

test("模拟较慢 CPU 时词卡可读、计分完成且下一题可操作，静止场景停止绘制", async ({ page, request }, info) => {
  test.setTimeout(60000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await installWordCardMotionProbe(page);
  await installPhaseProbe(page);
  await page.addInitScript(() => {
    // Count actual WebGL draws for each canvas; an idle phase marker alone
    // cannot show that the rendering loop has stopped.
    for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      for (const name of ["drawArrays", "drawElements"] as const) {
        const original = prototype[name];
        Object.defineProperty(prototype, name, { configurable: true, value: function (this: WebGLRenderingContext, ...args: unknown[]) {
          if (this.canvas instanceof HTMLCanvasElement) {
            const canvas = this.canvas as HTMLCanvasElement & { qaDrawCount?: number };
            canvas.qaDrawCount = (canvas.qaDrawCount ?? 0) + 1;
          }
          return Reflect.apply(original, this, args);
        } });
      }
    }
  });
  const { headers, tasks } = await readingAccount(page, request, "slow", 2);
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  try {
    const answer = await measureWordCardAnswer(page,
      page.getByRole("button", { name: tasks[0].correct_answer, exact: true }), tasks[0].item_text);
    const dialog = page.getByRole("dialog", { name: `${tasks[0].item_text}单词卡`, exact: true });
    await expect(dialog).toHaveAttribute("data-motion-phase", "open");
    await expect(dialog).toHaveAttribute("data-origin-motion", "true");
    expect(await phaseTraces(page, `${tasks[0].item_text}单词卡`)).toEqual([[
      "opening", "readable", "open",
    ]]);
    const ruler = dialog.getByRole("progressbar", { name: "阅读识别", exact: true });
    await expect(ruler).toHaveAttribute("data-score-motion", "finished");
    await expect(ruler).toHaveAttribute("data-visual-score", "12");
    await expect(ruler).toHaveAttribute("aria-valuenow", "12");
    const close = await measureWordCardClose(page,
      dialog.getByRole("button", { name: "我记住了，继续", exact: true }), tasks[1].item_text);
    await expect.poll(async () => phaseTraces(page, `${tasks[0].item_text}单词卡`)).toEqual([[
      "opening", "readable", "open", "closing", "returning",
    ]]);
    const canvas = page.locator(".practice-progress-frame-canvas");
    await expect(canvas).toHaveAttribute("data-ready", "true");
    await expect.poll(() => canvas.evaluate(element => element.getAttribute("data-phase") === "idle"
      && Number(element.getAttribute("data-quarter")) === Number(element.getAttribute("data-target"))), { timeout: 20000 }).toBe(true);
    const idle = await canvas.evaluate(async element => {
      const canvas = element as HTMLCanvasElement & { qaDrawCount?: number };
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const before = canvas.qaDrawCount ?? 0;
      const start = performance.now();
      await new Promise<void>(resolve => {
        function sample() {
          if (performance.now() - start >= 400) resolve();
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
      return { before, after: canvas.qaDrawCount ?? 0, observed_ms: performance.now() - start };
    });
    expect(idle.before).toBeGreaterThan(0);
    expect(idle.after).toBe(idle.before);
    const saved = await request.get(`/api/items/${tasks[0].item_id}`, { headers });
    expect((await saved.json()).skills.reading).toBe(12);
    const today = await (await request.get("/api/practice/today?skill=reading", { headers })).json();
    expect(today.plan_progress.today_items.completed).toBe(1);
    await info.attach("motion-cpu-and-idle.json", { body: Buffer.from(JSON.stringify({
      cpu_throttling_rate: 4,
      answer_to_first_feedback_ms: answer.firstFeedbackAt! - answer.inputAt,
      answer_to_readable_ms: answer.readableAt! - answer.inputAt,
      close_to_next_operable_ms: close.operableAt! - close.inputAt,
      idle_webgl_draws: idle,
      scope: "bounded browser lifecycle and idle rendering checks; not a real-device FPS measurement",
    }, null, 2)), contentType: "application/json" });
    await evidence(page, info, "motion-throttled-next-question");
  } finally {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await session.detach();
  }
});

test("同批收到正文和来源动画完成时仍提交可读阶段", async ({ page, request }) => {
  const flushWarnings: string[] = [];
  page.on("console", message => { if (message.text().includes("flushSync")) flushWarnings.push(message.text()); });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await installWordCardMotionProbe(page);
  await installPhaseProbe(page);
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<Element["animate"]>) {
      const animation = Reflect.apply(animate, this, args) as Animation;
      if (this.matches(".word-card-modal-header, .word-card-modal-body, .word-card-modal-footer")) {
        // Delay only completion delivery, as a busy frame does. The real
        // content animation and origin springs still run to completion.
        const finished = animation.finished.then(() => new Promise<Animation>(resolve => {
          setTimeout(() => resolve(animation), 600);
        }));
        Object.defineProperty(animation, "finished", { value: finished });
      }
      return animation;
    };
  });
  const { tasks } = await readingAccount(page, request, "batched", 1);
  await measureWordCardAnswer(page,
    page.getByRole("button", { name: tasks[0].correct_answer, exact: true }), tasks[0].item_text);
  const label = `${tasks[0].item_text}单词卡`;
  await expect(page.getByRole("dialog", { name: label, exact: true })).toHaveAttribute("data-motion-phase", "open");
  expect(await phaseTraces(page, label)).toEqual([["opening", "readable", "open"]]);
  expect(flushWarnings).toEqual([]);
});

test("连续中途关闭重开词卡后，切换减少动态效果可恢复正文与背景", async ({ page, request }, info) => {
  const clockStarted = Date.now();
  await page.clock.install({ time: clockStarted });
  await page.addInitScript(() => {
    const held = new WeakSet<Animation>();
    new MutationObserver(() => {
      for (const card of document.querySelectorAll('.word-card-modal[data-motion-phase="opening"]')) {
        for (const animation of card.getAnimations({ subtree: true })) {
          const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
          if (!(target instanceof Element) || target.parentElement !== card
            || animation instanceof CSSAnimation || animation instanceof CSSTransition) continue;
          if (!held.has(animation)) { held.add(animation); animation.pause(); }
        }
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-motion-phase"] });
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await installWordCardMotionProbe(page);
  await installPhaseProbe(page);
  const { headers, tasks } = await readingAccount(page, request, "interrupt", 1);
  const dialog = page.getByRole("dialog", { name: `${tasks[0].item_text}单词卡`, exact: true });
  await expect(page.getByRole("button", { name: "不知道", exact: true })).toBeEnabled();
  for (let attempt = 0; attempt < 3; attempt++) {
    // Hold the opening/closing boundary while browser protocol commands run.
    // Otherwise a slow host can finish the handoff before emulateMedia arrives.
    await page.clock.pauseAt(clockStarted + (attempt + 1) * 60_000);
    await page.getByRole("button", { name: "不知道", exact: true }).click();
    await expect(dialog).toHaveAttribute("data-motion-phase", "opening");
    await page.clock.runFor(100);
    // Repeated cancellation must not call onClose twice or leave a source hidden.
    await page.keyboard.press("Escape");
    if (attempt === 2) {
      await expect(dialog).toHaveAttribute("data-motion-phase", "closing");
      await page.emulateMedia({ reducedMotion: "reduce" });
    }
    await page.keyboard.press("Escape");
    if (attempt < 2) await page.clock.resume();
    await expect(dialog).toHaveCount(0);
    if (attempt === 2) await page.clock.resume();
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
    await expect(page.locator(".practice-prompt .pronunciation-word > span")).toHaveCSS("opacity", "1");
    await expect(page.locator(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "不知道", exact: true })).toBeEnabled();
    const traces = await phaseTraces(page, `${tasks[0].item_text}单词卡`);
    const phases = traces[attempt];
    if (attempt === 2) await info.attach("reduce-during-close-phase-timing", {
      body: Buffer.from(JSON.stringify(await page.evaluate(() => window.__wordCardPhaseEvents))),
      contentType: "application/json",
    });
    expect(phases[0]).toBe("opening");
    expect(phases.indexOf("closing")).toBeGreaterThan(phases.indexOf("opening"));
    if (attempt < 2) {
      expect(phases.indexOf("returning")).toBeGreaterThan(phases.indexOf("closing"));
      expect(phases.at(-1)).toBe("returning");
    } else {
      expect(phases).toEqual(["opening", "closing"]);
    }
    if (attempt === 2) await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  await page.clock.pauseAt(clockStarted + 4 * 60_000);
  await page.getByRole("button", { name: "不知道", exact: true }).click();
  await expect(dialog).toHaveAttribute("data-motion-phase", "opening");
  await page.clock.runFor(100);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");
  await page.clock.resume();
  await waitForWordCardReadable(page);
  await expect.poll(async () => phaseTraces(page, `${tasks[0].item_text}单词卡`)).toHaveLength(4);
  expect((await phaseTraces(page, `${tasks[0].item_text}单词卡`))[3]).toEqual(["opening", "open"]);
  await expect(dialog.locator(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface")).toHaveCount(0);
  await expect(dialog.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("data-score-motion", "finished");
  await expect(dialog.locator("[data-word-card-meaning]")).toHaveCSS("opacity", "1");
  await evidence(page, info, "motion-runtime-reduced-readable");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect((await phaseTraces(page, `${tasks[0].item_text}单词卡`))[3]).toEqual(["opening", "open"]);
  await expect(page.locator("#root")).not.toHaveAttribute("inert");
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  const failed = await request.get(`/api/items/${tasks[0].item_id}`, { headers });
  expect((await failed.json()).skills.reading).toBe(0);
  const incomplete = await (await request.get("/api/practice/today?skill=reading", { headers })).json();
  expect(incomplete.plan_progress.today_items.completed).toBe(0);
  await page.getByRole("button", { name: tasks[0].correct_answer, exact: true }).click();
  await waitForWordCardReadable(page);
  await expect(dialog.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("data-visual-score", "12");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
  const completed = await (await request.get("/api/practice/today?skill=reading", { headers })).json();
  expect(completed.plan_progress.today_items.completed).toBe(1);
  expect((await (await request.get(`/api/items/${tasks[0].item_id}`, { headers })).json()).skills.reading).toBe(12);
});

test("无来源词卡发出回退阶段，减少动态效果直接打开和关闭", async ({ page }, info) => {
  await installPhaseProbe(page);
  await page.goto("/");
  await navigate(page, "学习项");
  const source = page.getByRole("button", { name: "查看 kerning 单词卡", exact: true });
  await source.click();
  const dialog = page.getByRole("dialog", { name: "kerning单词卡", exact: true });
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");
  await expect(dialog).not.toHaveAttribute("data-origin-motion", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => phaseTraces(page, "kerning单词卡")).toEqual([[
    "opening", "open", "closing", "returning",
  ]]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await source.click();
  await expect(dialog).toHaveAttribute("data-motion-phase", "open");
  await expect.poll(async () => phaseTraces(page, "kerning单词卡")).toHaveLength(2);
  expect((await phaseTraces(page, "kerning单词卡"))[1]).toEqual(["open"]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect((await phaseTraces(page, "kerning单词卡"))[1]).toEqual(["open"]);
  await expect(page.locator("#root")).not.toHaveAttribute("inert");
  await evidence(page, info, "motion-phases-fallback-and-reduced");
});
