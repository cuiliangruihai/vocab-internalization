import { test, expect } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
});

test("an uncached mobile word can use device speech offline and stops when its card closes", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { get: () => false });
    const state = { spoken: [] as string[], stopped: 0 };
    (window as typeof window & { qaSpeech: typeof state }).qaSpeech = state;
    // Browser-native utterances reject plain mock SpeechSynthesisVoice objects.
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class {} });
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [{ default: true, lang: "en-US", localService: true, name: "Offline test voice", voiceURI: "qa-local" }],
      addEventListener: () => {}, removeEventListener: () => {},
      speak: (utterance: SpeechSynthesisUtterance) => {
        state.spoken.push(utterance.text);
        queueMicrotask(() => utterance.onstart?.(new SpeechSynthesisEvent("start", { utterance })));
      },
      cancel: () => { state.stopped++; },
    } });
  });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await page.getByPlaceholder("例如 approach").fill("abandon");
  await page.getByRole("button", { name: "查询单词或短语", exact: true }).click();
  const card = page.getByRole("dialog", { name: "abandon单词卡", exact: true });
  await expect(card).toContainText("放弃");
  await card.getByRole("button", { name: "abandon，点击播放发音", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as typeof window & { qaSpeech: { spoken: string[] } }).qaSpeech.spoken)).toEqual(["abandon"]);
  await expect(card).toContainText("设备语音");
  const before = await page.evaluate(() => (window as typeof window & { qaSpeech: { stopped: number } }).qaSpeech.stopped);
  await card.locator('button[aria-label="关闭单词卡"]').click();
  await expect.poll(() => page.evaluate(() => (window as typeof window & { qaSpeech: { stopped: number } }).qaSpeech.stopped)).toBeGreaterThan(before);
});

test("mobile pronunciation keeps a saved recording ahead of device speech after reopening", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const cached = await page.evaluate(async () => {
    const initial = await (await fetch("/api/pronunciation?text=orchard")).json();
    const wave = new ArrayBuffer(204);
    const header = new DataView(wave);
    const tag = (offset: number, text: string) => Array.from(text).forEach((value, index) => header.setUint8(offset + index, value.charCodeAt(0)));
    tag(0, "RIFF"); header.setUint32(4, 196, true); tag(8, "WAVE"); tag(12, "fmt ");
    header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
    header.setUint32(24, 8000, true); header.setUint32(28, 16000, true); header.setUint16(32, 2, true); header.setUint16(34, 16, true);
    tag(36, "data"); header.setUint32(40, 160, true);
    const form = new FormData();
    form.set("text", "orchard"); form.set("provider", "lingua_libre"); form.set("speaker", "QA fixture");
    form.set("audio", new Blob([wave], { type: "audio/wav" }), "qa.wav");
    const upload = await fetch("/api/pronunciation/cache", { method: "POST", body: form });
    return { initial, status: upload.status, saved: await upload.json() };
  });
  expect(cached.initial.provider).toBe("device_speech");
  expect(cached.status).toBe(200);
  expect(cached.saved.phonetics[0].audio_url).toMatch(/^\/api\/pronunciation-audio\//);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const restored = await page.evaluate(async () => {
    const result = await (await fetch("/api/pronunciation?text=orchard")).json();
    const audio = await fetch(result.phonetics[0].audio_url);
    return { result, status: audio.status, bytes: (await audio.arrayBuffer()).byteLength };
  });
  expect(restored.result.provider).toBe("lingua_libre");
  expect(restored.result.phonetics[0].speaker).toBe("QA fixture");
  expect(restored.status).toBe(200);
  expect(restored.bytes).toBe(204);
});
