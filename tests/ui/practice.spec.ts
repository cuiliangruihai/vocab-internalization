import { test, expect, navigate, evidence } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";

test.describe.configure({ mode: "parallel" });

// A local tone exercises the real audio element without external pronunciation sources.
function recording() {
  const rate = 8000, samples = rate;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 220 / rate) * 300), 44 + i * 2);
  return wav;
}

async function enablePracticeModes(page: Page, request: APIRequestContext) {
  const settings = await (await request.get("/api/settings")).json();
  settings.practice.mixed_skills = Array.from(new Set([...settings.practice.mixed_skills, "spelling", "listening"]));
  await page.route("**/api/settings", route => route.fulfill({ json: settings }));
  await page.route("**/api/practice/today**", route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("include_tasks") === "false") {
      return route.fulfill({ json: {
        review_count: 1,
        learning_count: 1,
        internalized_count: 0,
        weak_skill: "reading",
        skill_counts: { reading: 0, listening: 1, spelling: 1, speaking: 0, usage: 0 },
        tasks: [],
      } });
    }
    const skill = url.searchParams.get("skill");
    const task = skill === "spelling" ? {
      id: "qa-spelling-task", item_id: "qa-ability", item_text: "ability", skill: "spelling", task_type: "spelling_input",
      prompt: "能力", correct_answer: "ability", example_sentence: "She has the ability to solve complex problems.",
      example_translation: "她有能力解决复杂问题。",
    } : skill === "listening" ? {
      id: "qa-listening-task", item_id: "qa-listen", item_text: "ability", skill: "listening", task_type: "listening_choice",
      prompt: "能力", correct_answer: "能力", options: ["能力", "意图"],
    } : null;
    return task ? route.fulfill({ json: { tasks: [task] } }) : route.continue();
  });
}

test("拼写题保留中文提示但不显示提示标签", async ({ page, request }) => {
  await enablePracticeModes(page, request);
  await page.goto("/");
  await expect(page.getByText("道练习提示，等你继续。", { exact: true })).toHaveCount(0);
  const spellingMode = page.getByRole("button", { name: /拼写练习/ });
  await expect(spellingMode).toBeEnabled();
  await spellingMode.click();
  const answer = page.getByRole("textbox", { name: "请输入缺失的英文", exact: true });
  await expect(answer).toHaveAttribute("autocapitalize", "none");
  await expect(answer).toHaveAttribute("autocorrect", "off");
  await expect(answer).toHaveAttribute("spellcheck", "false");
  await expect(page.getByRole("heading", { name: "她有能力解决复杂问题。", exact: true })).toBeVisible();
  await expect(page.locator(".spelling-prompt > span")).toHaveCount(0);
  await expect(page.getByText("例句翻译", { exact: true })).toHaveCount(0);
});

test("听力题只保留小号播放键", async ({ page, request }) => {
  await enablePracticeModes(page, request);
  await page.goto("/");
  const listeningMode = page.getByRole("button", { name: /听力练习/ });
  await expect(listeningMode).toBeEnabled();
  await listeningMode.click();
  const player = page.locator(".practice-audio-row button");
  await expect(player).toHaveText("播放");
  await expect(player).toHaveClass(/px-3/);
  await expect(player).toHaveClass(/py-1/);
  await expect(page.locator(".practice-task-content > h1")).toHaveCount(0);
  await expect(page.locator(".practice-task-content > .h-20.w-20")).toHaveCount(0);
  await expect(page.getByText(/已加载真人发音|正在查找真人发音/)).toHaveCount(0);
});

test("听力题发音查询失败时展示错误并可重试", async ({ page, request }, info) => {
  await enablePracticeModes(page, request);
  let fail = true;
  await page.route("**/api/pronunciation**", route => fail
    ? route.fulfill({ status: 504, json: { detail: "Gemini TTS 响应超时，请检查网络或代理后重试" } })
    : route.fulfill({ json: { word: "ability", phonetics: [{ audio_url: "/__qa__/ability.wav", accent: "en-us" }] } }));
  await page.route("**/__qa__/ability.wav", route => route.fulfill({ body: recording(), contentType: "audio/wav" }));

  await page.goto("/");
  await page.getByRole("button", { name: /听力练习/ }).click();
  const player = page.locator(".practice-audio-row button");
  await expect(player).toHaveText("播放");
  await expect(page.getByText("Gemini TTS 响应超时，请检查网络或代理后重试", { exact: true })).toBeVisible();
  await evidence(page, info, "practice-listening-audio-error");

  fail = false;
  await player.click();
  await expect(page.getByText(/Gemini TTS 响应超时/)).toHaveCount(0);
  await expect(player).toBeEnabled();
});

test("练习揭晓词卡时自动播放单词真人发音", async ({ page, request, learner }) => {
  const { headers: auth } = learner;
  const created = await request.post("/api/items", { headers: auth, data: { text: "autoplayword", item_type: "word", meaning_zh: "自动播放词义", priority: "recognize", practice_skills: ["reading"] } });
  expect(created.status()).toBe(201);
  await page.addInitScript(() => {
    const state = window as typeof window & { __wordCardAudioPlays: string[] };
    state.__wordCardAudioPlays = [];
    HTMLMediaElement.prototype.play = function () {
      state.__wordCardAudioPlays.push(this.src);
      return Promise.resolve();
    };
  });
  await page.route("**/api/pronunciation**", route => route.fulfill({
    json: { word: "autoplayword", phonetics: [{ audio_url: "/word-card-pronunciation.mp3", accent: "en-us" }] },
  }));
  await page.goto("/"); await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 autoplayword 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  const promptWord = page.getByRole("button", { name: "autoplayword，点击播放发音", exact: true });
  await expect(promptWord).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __wordCardAudioPlays: string[] }).__wordCardAudioPlays)).toHaveLength(1);
  await page.evaluate(() => { (window as typeof window & { __wordCardAudioPlays: string[] }).__wordCardAudioPlays = []; });
  await page.getByRole("button", { name: /自动播放词义/ }).click();
  const dialog = page.getByRole("dialog", { name: "autoplayword单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "播放音频", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __wordCardAudioPlays: string[] }).__wordCardAudioPlays)).toHaveLength(1);
  expect(await page.evaluate(() => (window as typeof window & { __wordCardAudioPlays: string[] }).__wordCardAudioPlays[0])).toContain("word-card-pronunciation.mp3");
});

test("失败提交不推进，重试中重复按键只提交一次，正确后展示服务端分数", async ({ page, request, learner }, info) => {
  const { headers: auth } = learner;
  const created = await request.post("/api/items", { headers: auth, data: { text: "alignment", item_type: "word", meaning_zh: "对齐", priority: "recognize", practice_skills: ["reading"] } });
  expect(created.status()).toBe(201);
  const item = await created.json();
  await page.goto("/"); await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 alignment 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await expect(page.getByText("逐步展开", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/阅读识别 · 本轮完成/)).toHaveCount(0);
  let submits = 0;
  let fail = true;
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/practice/*/submit", async route => {
    submits++;
    if (fail) { fail = false; await route.abort("internetdisconnected"); }
    else { await held; await route.continue(); }
  });
  const option = page.getByRole("button", { name: /对齐/ });
  await option.focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "重试提交", exact: true })).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await page.getByRole("button", { name: "重试提交", exact: true }).click();
  await expect(page.locator("[aria-busy='true']")).toBeVisible();
  await expect(option).toBeDisabled();
  await page.keyboard.press("1"); await page.keyboard.press("1");
  expect(submits).toBe(2);
  release();
  const dialog = page.getByRole("dialog", { name: "alignment单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".practice-answer-option.is-correct")).toHaveCSS("background-color", "rgb(240, 240, 237)");
  await expect(page.locator(".practice-answer-option.is-correct")).toHaveCSS("color", "rgb(32, 32, 32)");
  await expect(page.locator(".practice-answer-option.unknown-choice")).toHaveClass(/is-muted/);
  await expect(page.locator(".practice-answer-option.unknown-choice kbd")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(dialog.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "12");
  const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
  expect((await saved.json()).skills.reading).toBe(12);
  expect(submits).toBe(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  await evidence(page, info, "practice-complete");
});

test("旧题缺少词卡快照时，快速作答复用题面正在读取的详情", async ({ page, request, learner }) => {
  const { headers } = learner;
  const created = await request.post("/api/items", { headers, data: {
    text: "fallbackword", item_type: "word", meaning_zh: "回退", priority: "recognize", practice_skills: ["reading"],
  } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  await page.route("**/api/practice/today**", async route => {
    const response = await route.fetch();
    const queue = await response.json();
    for (const task of queue.tasks) delete task.word_card_item;
    await route.fulfill({ response, json: queue });
  });
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/items/${id}`, async route => { reads++; await held; await route.continue(); });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: /阅读练习/ }).click();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await page.getByRole("button", { name: "回退", exact: true }).click();
    await expect(page.locator(".practice-answer-option.is-correct")).toBeVisible();
  } finally { release(); }
  const card = page.getByRole("dialog", { name: "fallbackword单词卡", exact: true });
  await expect(card.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "12");
  expect(reads).toBe(1);
  expect((await (await request.get(`/api/items/${id}`, { headers })).json()).skills.reading).toBe(12);
});

test("错误答案展示词卡但不计入完成，正确重试才推进", async ({ page, request, learner }, info) => {
  const { headers: auth } = learner;
  const created = await request.post("/api/items", { headers: auth, data: { text: "balance", item_type: "word", meaning_zh: "平衡", priority: "recognize", practice_skills: ["reading"] } });
  expect(created.status()).toBe(201);
  await page.goto("/"); await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 balance 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
  await page.getByRole("button", { name: /不知道/ }).click();
  const dialog = page.getByRole("dialog", { name: "balance单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-word-card-meaning]")).toHaveText("平衡");
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await expect(dialog.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "0");
  await evidence(page, info, "practice-wrong-result-card");
  await dialog.getByRole("button", { name: "我记住了，继续", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await page.getByRole("button", { name: "平衡", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "12");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
});
