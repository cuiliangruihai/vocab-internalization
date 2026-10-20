import { test, expect, navigate, evidence } from "./fixtures";

// A local tone exercises actual HTMLAudioElement events, not external dictionary availability.
function recording() {
  const rate = 8000, samples = rate * 2;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 220 / rate) * 300), 44 + i * 2);
  return wav;
}

test("点击单词和键盘重播跟随真实音频状态，失败可重试且不提交答案", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", { data: { email: `audio-${Date.now()}@example.test`, password: "qa-only-password" } });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);
  const created = await request.post("/api/items", { headers: auth, data: { text: "resonance", item_type: "word", meaning_zh: "共鸣", priority: "recognize", practice_skills: ["reading"] } });
  expect(created.status()).toBe(201);
  const item = await created.json();
  await page.route("**/api/pronunciation**", route => route.fulfill({ json: { text: "resonance", phonetics: [{ audio_url: "/__qa__/pronunciation.wav", accent: "en-us" }] } }));
  let failAudio = false;
  await page.route("**/__qa__/pronunciation.wav", route => failAudio ? route.abort() : route.fulfill({ body: recording(), contentType: "audio/wav" }));
  let submits = 0;
  page.on("request", req => { if (req.url().includes("/submit")) submits++; });
  await page.goto("/"); await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 resonance 单词卡", exact: true }).click();
  const cardWord = page.getByRole("dialog").getByRole("button", { name: "resonance，点击播放发音", exact: true });
  await cardWord.click();
  await expect(cardWord).toHaveAttribute("data-playing", "true");
  expect(await cardWord.locator(".pronunciation-word__letter").first().evaluate(el => getComputedStyle(el).animationName)).toBe("pronunciation-word-wave");
  await evidence(page, info, "word-card-pronunciation");
  await expect(cardWord).toHaveAttribute("data-playing", "false");
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  const word = page.getByRole("button", { name: "resonance，点击播放发音", exact: true });
  await expect(word).toBeEnabled();
  await expect(page.getByRole("button", { name: "重播", exact: true })).toHaveCount(0);
  await word.click(); await expect(word).toHaveAttribute("data-playing", "true");
  await expect(word).toHaveAttribute("data-playing", "false");
  await word.focus(); await page.keyboard.press("Enter");
  await expect(word).toHaveAttribute("data-playing", "true");
  await expect(word).toHaveAttribute("data-playing", "false");
  await page.keyboard.press("Space"); await expect(word).toHaveAttribute("data-playing", "true");
  await expect(word).toHaveAttribute("data-playing", "false");
  failAudio = true;
  await page.keyboard.press("r");
  await expect(page.getByText(/发音播放失败/)).toBeVisible();
  await expect(word).toHaveAttribute("data-playing", "false");
  failAudio = false;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await word.click(); await expect(word).toHaveAttribute("data-playing", "true");
  await expect(page.getByText(/发音播放失败/)).toHaveCount(0);
  expect(await word.locator(".pronunciation-word__letter").first().evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  await page.setViewportSize({ width: 375, height: 812 });
  await evidence(page, info, "pronunciation-word-mobile");
  expect(submits).toBe(0);
  const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
  expect((await saved.json()).skills.reading).toBe(0);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(word).toHaveCount(0);
});

test("词卡展示发音来源、署名和许可链接", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", { data: { email: `attribution-${Date.now()}@example.test`, password: "qa-only-password" } });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);
  const created = await request.post("/api/items", { headers: auth, data: { text: "attribution", item_type: "word", meaning_zh: "署名", priority: "recognize", practice_skills: ["reading"] } });
  expect(created.status()).toBe(201);
  await page.route("**/api/pronunciation**", route => route.fulfill({ json: {
    text: "attribution",
    phonetics: [{
      audio_url: "/__qa__/pronunciation.wav",
      accent: "en-us",
      speaker: "测试录音者",
      source_url: "https://commons.wikimedia.org/wiki/File:Example.wav",
      license_name: "CC BY-SA 4.0",
      license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
    }],
  } }));
  await page.route("**/__qa__/pronunciation.wav", route => route.fulfill({ body: recording(), contentType: "audio/wav" }));

  await page.goto("/"); await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 attribution 单词卡", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "attribution，点击播放发音", exact: true }).click();
  await expect(dialog.getByText("发音来源：")).toBeVisible();
  await expect(dialog.getByText("测试录音者")).toBeVisible();
  const sourceLink = dialog.getByRole("link", { name: "音频来源", exact: true });
  await expect(sourceLink).toHaveAttribute("href", "https://commons.wikimedia.org/wiki/File:Example.wav");
  const licenseLink = dialog.getByRole("link", { name: "CC BY-SA 4.0", exact: true });
  await expect(licenseLink).toHaveAttribute("href", "https://creativecommons.org/licenses/by-sa/4.0/");
  await evidence(page, info, "word-card-attribution");
});
