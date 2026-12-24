import { test, expect, ready, evidence, evidenceElement } from "./fixtures";
import type { Page } from "@playwright/test";
import type { SceneProbe } from "../../src/components/progress/cube/scene";

test.describe.configure({ mode: "parallel" });
type SceneCanvas = HTMLCanvasElement & { progressScene: SceneProbe };
type ProgressFrame = {
  at: number; quarter: number; target: number; total: number; phase: string;
  completionArt: boolean; completionAction: boolean; groundContacts: number;
};
type TraceWindow = typeof window & { __practiceRollTrace?: { frames: ProgressFrame[]; done: boolean } };

async function startProgressTrace(page: Page, completion: boolean) {
  await page.evaluate(completion => {
    const state = window as TraceWindow;
    const trace = { frames: [] as ProgressFrame[], done: false };
    state.__practiceRollTrace = trace;
    const firstTarget = (document.querySelector(".practice-progress-frame-canvas") as SceneCanvas).progressScene.inspect().target;
    const started = performance.now();
    function sample(at: number) {
      if (state.__practiceRollTrace !== trace || trace.done) return;
      const canvas = document.querySelector(".practice-progress-frame-canvas") as SceneCanvas | null;
      const pose = canvas?.progressScene?.inspect();
      if (!pose) { trace.done = true; return; }
      const action = document.querySelector<HTMLButtonElement>(".practice-completion-return");
      const frame: ProgressFrame = {
        at, quarter: pose.quarter, target: pose.target, total: pose.total, phase: pose.phase,
        completionArt: Boolean(document.querySelector(".practice-completion-art .studio-completion-type")),
        completionAction: Boolean(action && !action.disabled && action.getClientRects().length),
        groundContacts: pose.vertices.filter(vertex => Math.abs(vertex[1]) < .001).length,
      };
      trace.frames.push(frame);
      const stopped = pose.target !== firstTarget && pose.phase === "idle" && pose.quarter === pose.target;
      if ((completion ? frame.completionArt && stopped : stopped) || at - started > 20000) trace.done = true;
      else requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }, completion);
}

async function finishProgressTrace(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as TraceWindow).__practiceRollTrace?.done), { timeout: 22000 }).toBe(true);
  return page.evaluate(() => (window as TraceWindow).__practiceRollTrace!.frames);
}

function interiorCrossingSpeeds(frames: ProgressFrame[]) {
  // A straight run may pass many floor cells. Only its corner is a stopping point.
  // Observe the real rendered quarter-turn displacement on both sides of a cell,
  // without depending on the spring constants or its duration.
  const stops = new Map<number, Set<number>>();
  for (const frame of frames) {
    const positions = stops.get(frame.total) ?? new Set<number>([0]);
    positions.add(frame.target);
    if (["idle", "settling", "turning"].includes(frame.phase)) positions.add(frame.quarter);
    stops.set(frame.total, positions);
  }
  const boundaries = new Map<number, number[]>();
  for (const [total, positions] of stops) boundaries.set(total, [...positions].sort((a, b) => a - b));
  const crossings: { cell: number; speeds: number[]; ratio: number }[] = [];
  for (let i = 1; i < frames.length - 2; i++) {
    const [prior, before, after, next] = frames.slice(i - 1, i + 3);
    const cell = Math.ceil(before.quarter);
    if (before.quarter >= cell || after.quarter < cell) continue;
    if ([prior, before, after, next].some(frame => frame.phase !== "rolling" || frame.total !== before.total)) continue;
    const positions = boundaries.get(before.total)!;
    const end = positions.findIndex(position => position >= cell);
    if (end < 1 || cell < positions[end - 1] + 1 || cell >= positions[end] - 1) continue;
    const pairs = [[prior, before], [before, after], [after, next]];
    // Frames delayed by the test host cannot resolve a single-cell crossing.
    if (pairs.some(([a, b]) => b.at <= a.at || b.at - a.at > 75 || b.quarter - a.quarter > 1)) continue;
    const speeds = pairs.map(([a, b]) => (b.quarter - a.quarter) / (b.at - a.at));
    crossings.push({ cell, speeds, ratio: Math.min(...speeds) / Math.max(...speeds) });
  }
  return crossings;
}

test("跨格采样包含转角后的可解析直线段，仍拒绝低分辨率帧", () => {
  const frame = (at: number, quarter: number, phase = "rolling"): ProgressFrame => ({
    at, quarter, phase, target: 56, total: 112,
    completionArt: false, completionAction: false, groundContacts: 2,
  });
  const frames = [
    frame(5800, 22, "settling"),
    frame(6895.3, 52.7985679522628),
    frame(6928.6, 53.4690125127593),
    frame(6945.3, 54.017336778736976),
    frame(6978.6, 54.404273701725906),
    frame(8100, 56, "idle"),
  ];
  const crossings = interiorCrossingSpeeds(frames);
  expect(crossings.map(crossing => crossing.cell)).toEqual([54]);
  expect(crossings[0].ratio).toBeGreaterThan(.1);
  expect(interiorCrossingSpeeds(frames.map((value, index) => index === 4 ? { ...value, at: value.at + 100 } : value))).toEqual([]);
  expect(interiorCrossingSpeeds(frames.map((value, index) => index === 4 ? { ...value, quarter: 55.8 } : value))).toEqual([]);
});

test("答题切到较高的下一题后，练习方块从当前进度连续翻滚", async ({ page, request, learner }, info) => {
  await page.setViewportSize({ width: 718, height: 890 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { headers: auth } = learner;
  const longPrompt = "rollingbetawithaverylongwordthatwrapsacrossseverallines";
  for (const [text, meaning] of [["rollingalpha", "前进"], [longPrompt, "前进方向"]]) {
    const created = await request.post("/api/items", { headers: auth, data: {
      text, item_type: "word", meaning_zh: meaning, priority: "recognize", practice_skills: ["reading"],
    } });
    expect(created.status()).toBe(201);
  }

  await page.goto("/");
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await ready(page);
  const frame = page.locator(".practice-progress-frame");
  const canvas = frame.locator("canvas");
  await expect(canvas).toHaveAttribute("data-ready", "true");
  await expect(page.getByRole("button", { name: "rollingalpha，点击播放发音" })).toBeVisible();
  const originalHeight = await frame.evaluate(element => element.getBoundingClientRect().height);
  const before = await canvas.evaluate(element => (element as SceneCanvas).progressScene.inspect());

  await page.getByRole("button", { name: "前进", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "本轮练习完成度" })).toHaveAttribute("aria-valuenow", "1");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: `${longPrompt}，点击播放发音` })).toBeVisible();
  await expect.poll(() => frame.evaluate(element => element.getBoundingClientRect().height))
    .toBeGreaterThan(originalHeight);

  const transition = await frame.evaluate(root => new Promise<{
    before: { quarter: number; total: number };
    after: { quarter: number; target: number; total: number; phase: string; camera: number[] };
    height: number;
  } | null>(resolve => {
    const canvas = root.querySelector("canvas") as SceneCanvas;
    let before: { quarter: number; total: number } | null = null;
    let oldCamera: number[] | null = null;
    const timeout = window.setTimeout(() => resolve(null), 3000);
    function sample() {
      const state = canvas.progressScene.inspect();
      if (!before && state.phase === "rolling" && state.quarter > 0) {
        before = { quarter: state.quarter, total: state.total };
        oldCamera = state.camera;
        (root.querySelector(".practice-progress-frame-content") as HTMLElement).style.paddingBottom = "240px";
      } else if (before && oldCamera && state.camera.some((value, index) => value !== oldCamera![index])) {
        window.clearTimeout(timeout);
        resolve({ before, after: state, height: root.getBoundingClientRect().height });
        return;
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }));
  expect(transition).not.toBeNull();
  expect(transition!.height).toBeGreaterThan(originalHeight + 100);
  const resized = transition!.after;
  expect(resized.phase).toBe("rolling");
  expect(resized.quarter).toBeGreaterThan(0);
  expect(resized.quarter).toBeLessThan(resized.target);
  expect(Math.abs(resized.quarter / resized.total - transition!.before.quarter / transition!.before.total) * resized.total)
    .toBeLessThan(2);
  await evidenceElement(page, info, "practice-tall-next-question", ".practice-progress-frame");
  await expect.poll(() => canvas.evaluate(element => {
    const state = (element as SceneCanvas).progressScene.inspect();
    return state.phase === "idle" && state.quarter === state.target;
  }), { timeout: 20000 }).toBe(true);
});

for (const reduce of [false, true]) {
  test(`三维口字轨道由真实练习完成度推进${reduce ? "，减少动态效果时直接定位" : "，词卡关闭后翻滚"}`, async ({ page, request, learner }, info) => {
    await page.setViewportSize({ width: 718, height: 890 });
    await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
    const { headers: auth } = learner;
    for (const text of ["rollingalpha", "rollingbeta"]) {
      const created = await request.post("/api/items", { headers: auth, data: {
        text, item_type: "word", meaning_zh: "前进", priority: "recognize", practice_skills: ["reading"],
      } });
      expect(created.status()).toBe(201);
    }
    await page.goto("/");
    await page.getByRole("button", { name: /阅读练习/ }).click();
    await ready(page);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const meter = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
    const canvas = page.locator(".practice-progress-frame-canvas");
    await expect(meter).toHaveAttribute("aria-valuenow", "0");
    await expect(canvas).toHaveAttribute("data-ready", "true");
    const initial = await canvas.evaluate(element => (element as SceneCanvas).progressScene.inspect());
    expect(initial.programsLinked).toBe(true);
    expect(initial.renderedMeshes).toBe(2);
    expect(initial.quarter).toBe(0);
    await page.getByRole("button", { name: "前进", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(meter).toHaveAttribute("aria-valuenow", "1");
    if (!reduce) await expect(canvas).toHaveAttribute("data-quarter", "0.00000");
    if (!reduce) await startProgressTrace(page, false);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => canvas.evaluate(element => {
      const state = (element as SceneCanvas).progressScene.inspect();
      return state.phase === "idle" && state.quarter === state.target;
    }), { timeout: 20000 }).toBe(true);
    if (!reduce) {
      const frames = await finishProgressTrace(page);
      const crossings = interiorCrossingSpeeds(frames);
      await info.attach("practice-straight-run-velocity", { body: Buffer.from(JSON.stringify({ crossings, frames })), contentType: "application/json" });
      expect(crossings.length, "the trace resolves at least one interior floor-cell crossing").toBeGreaterThan(0);
      expect(crossings.every(crossing => crossing.ratio > .1), JSON.stringify(crossings)).toBe(true);
    }
    const end = await canvas.evaluate(element => (element as SceneCanvas).progressScene.inspect());
    expect(end.target).toBe(Math.round(end.total / 2));
    expect(end.quarter).toBe(end.target);
    expect(Math.min(...end.vertices.map(vertex => vertex[1]))).toBeCloseTo(0, 4);
    expect(end.center).not.toEqual(initial.center);
    expect(Math.max(...end.camera.map((value, index) => Math.abs(value - initial.camera[index])))).toBeLessThan(.001);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(718);
    await evidence(page, info, reduce ? "practice-frame-reduced" : "practice-frame-completed");
    await page.getByRole("button", { name: "不知道", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(meter).toHaveAttribute("aria-valuenow", "1");
    const afterWrong = await canvas.evaluate(element => (element as SceneCanvas).progressScene.inspect());
    expect(afterWrong.quarter / afterWrong.total).toBeCloseTo(end.quarter / end.total, 4);
    // Finish the last word after the wrong attempt; the same scene survives the completion screen.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "前进", exact: true }).click();
    await expect(dialog).toBeVisible();
    if (!reduce) await startProgressTrace(page, true);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "这一轮，完成了。" })).toBeVisible();
    await expect(page.getByRole("button", { name: "返回今日任务", exact: true })).toBeEnabled();
    await expect.poll(() => canvas.evaluate(element => {
      const state = (element as SceneCanvas).progressScene.inspect();
      return state.phase === "idle" && state.quarter === state.target && state.target === state.total;
    }), { timeout: 20000 }).toBe(true);
    if (!reduce) {
      const frames = await finishProgressTrace(page);
      const artFrames = frames.filter(frame => frame.completionArt);
      await info.attach("practice-final-arrival-handoff", { body: Buffer.from(JSON.stringify(frames)), contentType: "application/json" });
      expect(artFrames.length).toBeGreaterThan(0);
      expect(artFrames.every(frame => frame.phase === "idle" && frame.quarter === frame.total && frame.target === frame.total && frame.groundContacts === 4),
        "the completion artwork starts only after the final flat arrival").toBe(true);
      expect(frames.some(frame => frame.completionAction && !frame.completionArt && frame.quarter < frame.total),
        "the return action remains usable while the final progress is still arriving").toBe(true);
    }
    const finished = await canvas.evaluate(element => (element as SceneCanvas).progressScene.inspect());
    expect(finished.quarter).toBe(finished.total);
    await evidence(page, info, "practice-frame-full-loop");
    const loop = await canvas.evaluate(element => {
      const probe = (element as SceneCanvas).progressScene;
      const end = probe.inspect();
      probe.seek(0);
      const start = probe.inspect();
      probe.seek(end.total);
      return { start: start.center, end: end.center };
    });
    expect(Math.hypot(loop.end[0] - loop.start[0], loop.end[2] - loop.start[2])).toBeLessThan(.01);
  });
}

test("真实三维地面承托每次翻滚，接触棱不滑动，四个转角落稳后转向", async ({ page }, info) => {
  await page.goto("/docs/design/progress-assets.html#cube-frame");
  const study = page.locator(".progress-cube-study");
  const canvas = study.locator("canvas");
  await expect(canvas).toHaveAttribute("data-ready", "true");
  await study.scrollIntoViewIfNeeded();
  await evidence(page, info, "cube-ground-before");
  const verification = await canvas.evaluate(element => {
    const probe = (element as SceneCanvas).progressScene;
    const initial = probe.inspect();
    const inside = (point: number[], polygon: number[][]) => {
      const signs = polygon.map((a, i) => {
        const b = polygon[(i + 1) % polygon.length];
        return (b[0] - a[0]) * (point[2] - a[2]) - (b[2] - a[2]) * (point[0] - a[0]);
      });
      return signs.every(sign => sign >= -.01) || signs.every(sign => sign <= .01);
    };
    let maxGroundError = 0, maxPivotError = 0, missingFloor = 0;
    let prior: { id: number; p: number[] }[] = [];
    for (let q = 0; q < initial.total; q++) {
      prior = [];
      for (const fraction of [.1, .3, .5, .7, .9]) {
        probe.seek(q + fraction);
        const pose = probe.inspect();
        const minimum = Math.min(...pose.vertices.map(p => p[1]));
        maxGroundError = Math.max(maxGroundError, Math.abs(minimum));
        const contact = pose.vertices.map((p, id) => ({ p, id })).filter(v => Math.abs(v.p[1]) < .01);
        for (const vertex of contact) {
          if (!inside(vertex.p, pose.floorVertices) || inside(vertex.p, pose.floorHoleVertices)) missingFloor++;
          const last = prior.find(v => v.id === vertex.id);
          if (last) maxPivotError = Math.max(maxPivotError, Math.hypot(...vertex.p.map((x, i) => x - last.p[i])));
        }
        prior = contact;
      }
    }
    probe.seek(initial.total);
    const end = probe.inspect();
    probe.seek(0);
    return { maxGroundError, maxPivotError, missingFloor, initial, end };
  });
  expect(verification.maxGroundError).toBeLessThan(.001);
  expect(verification.maxPivotError).toBeLessThan(.001);
  expect(verification.missingFloor).toBe(0);
  expect(verification.initial.programsLinked).toBe(true);
  expect(verification.initial.floorVertices.every(p => p[1] === 0)).toBe(true);
  expect(Math.hypot(verification.end.center[0] - verification.initial.center[0], verification.end.center[2] - verification.initial.center[2])).toBeLessThan(.001);
  await info.attach("cube-world-contact-verification", { body: Buffer.from(JSON.stringify(verification)), contentType: "application/json" });
  await study.getByRole("button", { name: "完成本轮", exact: true }).click();
  const frames = await canvas.evaluate(async element => {
    const probe = (element as SceneCanvas).progressScene;
    const frames: ReturnType<SceneProbe["inspect"]>[] = [];
    await new Promise<void>(resolve => {
      const start = performance.now();
      function sample() {
        const snapshot = probe.inspect(); frames.push(snapshot);
        if ((snapshot.quarter === snapshot.total && snapshot.phase === "idle") || performance.now() - start > 20000) resolve();
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    return frames;
  });
  const turns = frames.filter(frame => frame.phase === "turning");
  expect(new Set(turns.map(frame => frame.quarter)).size).toBe(4);
  expect(turns.every(frame => frame.vertices.filter(p => Math.abs(p[1]) < .001).length === 4)).toBe(true);
  expect(frames.every(frame => Math.abs(Math.min(...frame.vertices.map(p => p[1]))) < .001)).toBe(true);
  await evidence(page, info, "cube-ground-full-loop");
});
