import { test, expect, navigate, evidence } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";

test.use({ gamepadInput: true });

const qaGamepadButtonIndex = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6 } as const;
const qaAnswerButtons = ["A", "B", "X", "Y"] as const;
type QaGamepadButton = keyof typeof qaGamepadButtonIndex;

declare global {
  interface Window {
    __qaPad: {
      id: string;
      index: number;
      connected: boolean;
      mapping: string;
      buttons: { pressed: boolean; value: number }[];
      axes: number[];
    };
    __qaPadFocused: boolean;
    __qaPadReads: number;
  }
}

async function installPad(page: Page, mode: "standard" | "unmapped" | "unavailable" | "blocked" = "standard") {
  await page.addInitScript(mode => {
    window.__qaPad = {
      id: "QA Xbox Controller", index: 1, connected: true,
      mapping: mode === "unmapped" ? "" : "standard",
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
      axes: [],
    };
    window.__qaPadFocused = true;
    window.__qaPadReads = 0;
    Object.defineProperty(document, "hasFocus", { value: () => window.__qaPadFocused });
    Object.defineProperty(navigator, "getGamepads", { value: mode === "unavailable" ? undefined : () => {
      window.__qaPadReads += 1;
      if (mode === "blocked") throw new DOMException("Gamepad access denied", "SecurityError");
      return [null, window.__qaPad.connected ? window.__qaPad : null];
    } });
  }, mode);
}

async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
}

async function hold(page: Page, button: QaGamepadButton) {
  const index = qaGamepadButtonIndex[button];
  await page.evaluate(index => {
    window.__qaPad.buttons[index] = { pressed: true, value: 1 };
  }, index);
  await frames(page);
}

async function release(page: Page) {
  await page.evaluate(() => {
    window.__qaPad.buttons.forEach(button => { button.pressed = false; button.value = 0; });
  });
  await frames(page);
}

async function press(page: Page, button: QaGamepadButton) {
  await release(page);
  await hold(page, button);
  await release(page);
}

async function pressAnswerOption(page: Page, index: number) {
  const button = qaAnswerButtons[index];
  if (!button) throw new Error(`No gamepad answer button for option ${index}`);
  await press(page, button);
}

async function expectPadStatus(page: Page, status: string) {
  await expect(page.locator("[data-gamepad-status]")).toHaveAttribute("data-gamepad-status", status);
  await expect(page.locator("[data-gamepad-status]")).toHaveClass("sr-only");
}

async function expectButtonPositions(page: Page) {
  const positions = await page.locator(".practice-options button[data-gamepad-position]").evaluateAll(buttons =>
    buttons.map(button => {
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }));
  const [a, b, x, y] = positions;
  expect(y.y).toBeLessThan(x.y);
  expect(y.y).toBeLessThan(b.y);
  expect(a.y).toBeGreaterThan(x.y);
  expect(a.y).toBeGreaterThan(b.y);
  expect(x.x).toBeLessThan(y.x);
  expect(b.x).toBeGreaterThan(y.x);
  expect(a.x).toBeCloseTo(y.x);
  expect(x.y).toBeCloseTo(b.y);
}

async function startPractice(page: Page, request: APIRequestContext, skill = "reading", gamepadDebug = false) {
  const registration = await request.post("/api/auth/register", { data: {
    email: `gamepad-${skill}-${Date.now()}@example.test`, password: "qa-only-password",
  } });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);
  const created = await request.post("/api/items", { headers: auth, data: {
    text: "controller", item_type: "word", meaning_zh: "控制器", priority: skill === "speaking" ? "core" : "recognize", practice_skills: [skill],
  } });
  expect(created.status()).toBe(201);
  const item = await created.json();
  await page.goto(gamepadDebug ? "/?gamepadDebug=1" : "/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 controller 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  if (skill === "speaking") await expect(page.getByRole("button", { name: "显示答案", exact: true })).toBeVisible();
  else await expect(page.locator(".practice-options button")).toHaveCount(4 + (skill === "listening" ? 1 : 0));
  return { auth, item };
}

for (const [index, key] of qaAnswerButtons.entries()) {
  test(`手柄 ${key} 选择第 ${index + 1} 项，长按不重复提交或跳过词卡`, async ({ page, request }, info) => {
    await installPad(page);
    const { auth, item } = await startPractice(page, request);
    await expectPadStatus(page, "connected");
    await expect(page.locator("[data-gamepad-diagnostics]")).toHaveCount(0);
    await expectButtonPositions(page);
    const option = page.locator(".practice-options button").nth(index);
    const answer = await option.locator(".practice-answer-meaning").innerText();
    await expect(option.getByLabel(`手柄 ${key}`, { exact: true })).toHaveText(key);
    await expect(option.locator("kbd")).toHaveText(key);
    let submits = 0;
    page.on("request", event => { if (/\/practice\/[^/]+\/submit$/.test(event.url())) submits += 1; });
    const submission = page.waitForRequest(event => /\/practice\/[^/]+\/submit$/.test(event.url()));
    await hold(page, key);
    expect((await submission).postDataJSON()).toEqual({ user_answer: answer });
    const dialog = page.getByRole("dialog", { name: "controller单词卡", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "X · 我记住了，继续", exact: true })).toBeVisible();
    await frames(page);
    await expect(dialog).toBeVisible();
    expect(submits).toBe(1);
    const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
    expect((await saved.json()).skills.reading).toBe(answer === "控制器" ? 12 : 0);
    if (key === "A") await evidence(page, info, "gamepad-held-answer-card");
    await press(page, "X");
    await expect(dialog).toHaveCount(0);
    expect(submits).toBe(1);
  });
}

test("RB 不知道、X 继续、LB 上一题和完成后返回都使用原练习流程", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 800, height: 830 });
  await installPad(page);
  const { auth, item } = await startPractice(page, request);
  await expectPadStatus(page, "connected");
  await evidence(page, info, "gamepad-reading-choice");
  const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
  await press(page, "LB");
  await expect(page.getByRole("button", { name: /上一题/ })).toBeDisabled();
  const unknown = page.waitForRequest(event => /\/practice\/[^/]+\/submit$/.test(event.url()));
  await press(page, "RB");
  expect((await unknown).postDataJSON()).toEqual({ user_answer: "__unknown__" });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await press(page, "X");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: /上一题/ })).toBeEnabled();
  await press(page, "LB");
  await expect(page.getByRole("button", { name: /上一题/ })).toBeDisabled();
  await expect(page.locator(".practice-options button").first()).toBeDisabled();
  await press(page, "A");
  await expect(page.getByRole("button", { name: /上一题/ })).toBeEnabled();
  const options = await page.locator(".practice-options .practice-answer-meaning").allTextContents();
  await pressAnswerOption(page, options.indexOf("控制器"));
  await expect(dialog).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
  expect((await saved.json()).skills.reading).toBe(12);
  await press(page, "X");
  await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
  await press(page, "A");
  await expect(page.locator(".practice-page")).toHaveCount(0);
  const reads = await page.evaluate(() => window.__qaPadReads);
  await frames(page);
  expect(await page.evaluate(() => window.__qaPadReads)).toBe(reads);
});

test("显式开启本地手柄诊断后记录设备、输入和练习上下文", async ({ page, request }) => {
  await installPad(page);
  await startPractice(page, request, "reading", true);
  await expectPadStatus(page, "connected");

  const panel = page.getByRole("complementary", { name: "手柄诊断（本地）" });
  await expect(panel).toBeVisible();
  await panel.locator("summary").click();
  const trace = panel.getByRole("log", { name: "手柄诊断记录" });
  await expect(trace).toContainText('"event": "status_changed"');
  await expect(trace).toContainText('"id": "QA Xbox Controller"');
  await expect(trace).toContainText('"mapping": "standard"');

  await press(page, "RB");
  await expect(trace).toContainText('"control": "rb"');
  await expect(trace).toContainText('"buttonIndex": 5');
  await expect(trace).toContainText('"context": "choice-question"');
  await expect(panel).toContainText("仅保存在当前页面内存");

  await panel.getByRole("button", { name: "清空", exact: true }).click();
  await expect(trace).toHaveText("等待手柄事件…");
});

test("失焦和重连期间的按住按钮不会答题，断开后键盘仍可用", async ({ page, request }) => {
  await installPad(page);
  await startPractice(page, request);
  await expectPadStatus(page, "connected");
  let submits = 0;
  page.on("request", event => { if (/\/practice\/[^/]+\/submit$/.test(event.url())) submits += 1; });
  await page.evaluate(() => { window.__qaPadFocused = false; window.dispatchEvent(new Event("blur")); });
  await hold(page, "A");
  await page.evaluate(() => { window.__qaPadFocused = true; window.dispatchEvent(new Event("focus")); });
  await frames(page);
  expect(submits).toBe(0);
  await page.evaluate(() => { window.__qaPad.connected = false; });
  await expectPadStatus(page, "disconnected");
  await expect(page.locator(".practice-options--gamepad")).toHaveCount(0);
  await page.evaluate(() => { window.__qaPad.connected = true; });
  await expectPadStatus(page, "connected");
  await frames(page);
  expect(submits).toBe(0);
  await release(page);
  await page.evaluate(() => { window.__qaPad.connected = false; });
  await expectPadStatus(page, "disconnected");
  await expect(page.getByLabel("手柄 A", { exact: true })).toHaveCount(0);
  await page.keyboard.press("1");
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(submits).toBe(1);
});

for (const mode of ["unmapped", "unavailable", "blocked"] as const) {
  test(`${mode} 手柄状态不阻断鼠标答题`, async ({ page, request }) => {
    await installPad(page, mode);
    await startPractice(page, request);
    await expectPadStatus(page, mode === "unmapped" ? "unmapped" : "unavailable");
    await hold(page, "A");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "控制器", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
}

test("听力选择题也支持四个手柄答案键，窄屏提示不溢出", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installPad(page);
  const { auth, item } = await startPractice(page, request, "listening");
  await expectPadStatus(page, "connected");
  const playButton = page.getByRole("button", { name: "播放", exact: true });
  await expect(playButton.locator("kbd")).toHaveText("LT");
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expectButtonPositions(page);
    await evidence(page, info, `gamepad-listening-mobile-${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  const replayRequest = page.waitForRequest(event => event.url().includes("/api/pronunciation?text=controller"));
  await press(page, "LT");
  await replayRequest;
  const options = await page.locator(".practice-options .practice-answer-meaning").allTextContents();
  await pressAnswerOption(page, options.indexOf("控制器"));
  await expect(page.getByRole("dialog")).toBeVisible();
  const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
  expect((await saved.json()).skills.listening).toBe(12);
});

for (const rating of ["success", "failed"] as const) {
  test(`口语练习手柄揭晓、左右自评 ${rating} 和继续使用真实计分`, async ({ page, request }, info) => {
    await page.setViewportSize({ width: 751, height: 703 });
    await installPad(page);
    const { auth, item } = await startPractice(page, request, "speaking");
    await expectPadStatus(page, "connected");
    const reveal = page.getByRole("button", { name: "显示答案", exact: true });
    await expect(reveal.locator("kbd")).toHaveText("X");
    if (rating === "success") await evidence(page, info, "gamepad-speaking-prompt");
    let submits = 0;
    page.on("request", event => { if (/\/practice\/[^/]+\/submit$/.test(event.url())) submits += 1; });
    let pronunciationRequests = 0;
    page.on("request", event => { if (event.url().includes("/api/pronunciation?text=controller")) pronunciationRequests += 1; });
    await hold(page, "X");
    const dialog = page.getByRole("dialog", { name: "controller单词卡", exact: true });
    await expect(dialog).toBeVisible();
    await frames(page);
    expect(submits).toBe(0);
    await release(page);
    await expect(dialog).toBeVisible();
    expect(submits).toBe(0);
    const known = dialog.getByRole("button", { name: "会", exact: true });
    const unknown = dialog.getByRole("button", { name: "不会", exact: true });
    await expect(dialog.locator(".word-card-pronunciation-key")).toHaveText("LT");
    await expect.poll(() => pronunciationRequests).toBeGreaterThanOrEqual(1);
    const pronunciationRequestsBeforeReplay = pronunciationRequests;
    await press(page, "LT");
    await expect.poll(() => pronunciationRequests).toBe(pronunciationRequestsBeforeReplay + 1);
    expect(submits).toBe(0);
    await expect(known.locator("kbd")).toHaveText("X");
    await expect(unknown.locator("kbd")).toHaveText("B");
    const left = await known.boundingBox();
    const right = await unknown.boundingBox();
    expect(left!.x).toBeLessThan(right!.x);
    expect(left!.y).toBeCloseTo(right!.y);
    if (rating === "success") await evidence(page, info, "gamepad-speaking-ratings");
    const submission = page.waitForRequest(event => /\/practice\/[^/]+\/submit$/.test(event.url()));
    await hold(page, rating === "success" ? "X" : "B");
    expect((await submission).postDataJSON()).toEqual({ self_rating: rating });
    const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
    await expect(dialog.getByRole("button", { name: "X · 我记住了，继续", exact: true })).toBeVisible();
    await expect(progress).toHaveAttribute("aria-valuenow", rating === "success" ? "1" : "0");
    await frames(page);
    expect(submits).toBe(1);
    const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
    expect((await saved.json()).skills.speaking).toBe(rating === "success" ? 8 : 0);
    await press(page, "X");
    await expect(dialog).toHaveCount(0);
    if (rating === "failed") {
      await expect(reveal).toBeVisible();
      // The retry task is appended after the failed prompt, so LB returns to its result.
      await press(page, "LB");
      await expect(page.getByRole("button", { name: /上一个/ })).toBeDisabled();
      // A advances back to the retry prompt; X then reveals its word card.
      await press(page, "A");
      await expect(reveal).toBeVisible();
      await press(page, "X");
      await expect(dialog).toBeVisible();
      await press(page, "X");
      await expect(progress).toHaveAttribute("aria-valuenow", "1");
      await press(page, "X");
    }
    await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
    const completed = await request.get(`/api/items/${item.id}`, { headers: auth });
    expect((await completed.json()).skills.speaking).toBe(8);
  });
}
