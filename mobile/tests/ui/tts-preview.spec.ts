import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { navigate } from "../../../tests/ui/fixtures";

test("mobile TTS preview reports missing provider credentials instead of rejecting the feature", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  expect(await page.evaluate(async () => (await fetch("/api/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent: { enabled: false }, tts: { provider: "gemini", enabled: true } }),
  })).status)).toBe(200);
  const result = await page.evaluate(async () => {
    const response = await fetch("/api/settings/tts/preview", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Have a wonderful day!" }),
    });
    return { status: response.status, body: await response.json() };
  });
  expect(result.status).toBe(409);
  expect(result.body.detail).toContain("API Key");
});

for (const provider of ["gemini", "elevenlabs"] as const) {
  test(`${provider} mobile preview decodes audio while a waiting provider leaves local grading available`, async ({ page, context }) => {
    const audio = readFileSync(fileURLToPath(new URL(`../fixtures/preview.${provider === "gemini" ? "wav" : "mp3"}`, import.meta.url)));
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    let providerCalls = 0;
    let submitted: Record<string, unknown> | undefined;
    const endpoint = provider === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/interactions" : "https://api.elevenlabs.io/v1/text-to-speech/**";
    await context.route(endpoint, async route => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      providerCalls++;
      expect(route.request().headers()[provider === "gemini" ? "x-goog-api-key" : "xi-api-key"]).toBe("qa-preview-key");
      submitted = route.request().postDataJSON();
      entered();
      await paused;
      if (provider === "elevenlabs" && providerCalls === 1) return route.fulfill({ status: 401, headers, json: { detail: "QA refused, retry available" } });
      if (provider === "gemini") return route.fulfill({ headers, json: { steps: [{ type: "model_output", content: [{ type: "audio", data: audio.toString("base64") }] }] } });
      return route.fulfill({ headers, contentType: "audio/mpeg", body: audio });
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
    const task = await page.evaluate(async provider => {
      const settings = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        agent: { enabled: false }, tts: { enabled: true, provider, api_key: "qa-preview-key" },
      }) });
      if (!settings.ok) throw new Error("QA speech settings failed");
      const item = await (await fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        text: "apple", meaning_zh: "苹果", item_type: "word", primary_skill: "reading", practice_skills: ["reading"],
      }) })).json();
      return (await (await fetch(`/api/items/${item.id}/practice`, { method: "POST" })).json()).tasks[0];
    }, provider);
    await navigate(page, "设置");
    await expect(page.getByRole("button", { name: "生成试听", exact: true })).toBeEnabled();
    await page.getByRole("textbox", { name: "试听文本", exact: true }).fill("Have a wonderful day!");
    await page.getByRole("button", { name: "生成试听", exact: true }).click();
    expect(await Promise.race([waiting.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 10_000))]), "preview must reach the external provider").toBe(true);
    try {
      const grading = page.evaluate(async task => {
        const response = await fetch(`/api/practice/${task.id}/submit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user_answer: task.correct_answer }) });
        return response.status;
      }, task);
      const result = await Promise.race([grading, new Promise<null>(resolve => setTimeout(() => resolve(null), 5_000))]);
      expect(result).toBe(200);
      await expect(page.getByRole("button", { name: "正在生成…", exact: true })).toBeDisabled();
    } finally { release(); }
    if (provider === "elevenlabs") {
      await expect(page.getByRole("alert")).toContainText("ElevenLabs TTS 请求失败（HTTP 401）");
      await expect(page.getByRole("textbox", { name: "试听文本", exact: true })).toHaveValue("Have a wonderful day!");
      await page.getByRole("button", { name: "生成试听", exact: true }).click();
    }
    const player = page.getByLabel("TTS 试听音频", { exact: true });
    await expect(player).toBeVisible();
    await expect.poll(() => player.evaluate(node => ({ duration: (node as HTMLAudioElement).duration > .5, error: (node as HTMLAudioElement).error?.code ?? null }))).toEqual({ duration: true, error: null });
    await player.evaluate(async node => { const audio = node as HTMLAudioElement; audio.muted = true; await audio.play(); });
    await expect.poll(() => player.evaluate(node => (node as HTMLAudioElement).currentTime)).toBeGreaterThan(.1);
    expect(submitted?.[provider === "gemini" ? "model" : "model_id"]).toBeTruthy();
    expect(providerCalls).toBe(provider === "gemini" ? 1 : 2);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
    const restored = await page.evaluate(async id => (await (await fetch(`/api/items/${id}`)).json()).skills.reading, task.item_id);
    expect(restored).toBe(12);
  });
}
