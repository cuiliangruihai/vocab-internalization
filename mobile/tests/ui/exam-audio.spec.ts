import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { navigate } from "../../../tests/ui/fixtures";

test("mobile keeps a local CET recording and limits whole-recording mock playback", async ({ page, context }) => {
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") await route.abort();
    else if (url.pathname.startsWith("/api/")) throw new Error(`Local API escaped the worker: ${url.pathname}`);
    else await route.continue();
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const fixture = readFileSync(fileURLToPath(new URL("../fixtures/exam-mobile.pdf", import.meta.url))).toString("base64");
  const paperId = await page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const form = new FormData();
    form.set("file", new File([bytes], "CET4-2022.pdf", { type: "application/pdf" }));
    const imported = await fetch("/api/exams/import", { method: "POST", body: form });
    if (!imported.ok) throw new Error(await imported.text());
    const paper = await imported.json();
    const detail = await (await fetch(`/api/exams/${paper.id}`)).json();
    for (const question of detail.questions) {
      if (!question.issue_codes.length) continue;
      const updated = await fetch(`/api/exams/${paper.id}/questions/${question.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ issue_codes: [] }),
      });
      if (!updated.ok) throw new Error(await updated.text());
    }
    return paper.id as string;
  }, fixture);
  await navigate(page, "试卷");
  await page.getByRole("button").filter({ has: page.getByRole("heading", { name: "CET4-2022", exact: true }) }).click();
  await expect(page.getByText("请选择与试卷对应的听力录音，保存后即可作答。")).toBeVisible();
  await page.locator('input[type="file"][accept*="audio/mpeg"]').setInputFiles(fileURLToPath(new URL("../fixtures/preview.wav", import.meta.url)));
  await expect(page.getByText("本机录音已保存", { exact: true })).toBeVisible({ timeout: 30_000 });
  const asset = await page.evaluate(async id => (await (await fetch(`/api/exams/${id}`)).json()).audio_assets.at(-1), paperId);
  const recording = await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], asset.audio_url);
  expect(Buffer.from(recording)).toEqual(readFileSync(fileURLToPath(new URL("../fixtures/preview.wav", import.meta.url))));
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "试卷");
  await page.getByRole("button").filter({ has: page.getByRole("heading", { name: "CET4-2022", exact: true }) }).click();
  await expect(page.getByText("本机录音已保存", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "开始模考", exact: true }).click();
  await page.getByRole("button", { name: /Part II 听力理解/ }).click();
  const audio = page.getByLabel("CET 真题听力音频");
  await audio.evaluate(node => { (node as HTMLAudioElement).muted = true; node.addEventListener("play", () => node.setAttribute("data-played", "yes")); });
  await page.getByRole("button", { name: "播放完整录音" }).click();
  await expect(audio).toHaveAttribute("data-played", "yes");
  await expect(page.getByRole("button", { name: "录音已播放" })).toBeDisabled();
});
