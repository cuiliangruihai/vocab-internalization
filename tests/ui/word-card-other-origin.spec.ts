import { test as base, expect, ready, evidence } from "./fixtures";

// These settings belong to the isolated QA server, and are restored after every scenario.
const test = base.extend<{ originModes: void }>({ originModes: [async ({ request }, use) => {
  const original = await (await request.get("/api/settings")).json();
  const settings = { ...original, agent: { ...original.agent, api_key: null }, tts: { ...original.tts, api_key: null } };
  const enabled = await request.put("/api/settings", { data: { ...settings,
    practice: { ...original.practice, mixed_skills: ["reading", "listening", "spelling", "speaking"] },
  } });
  expect(enabled.ok()).toBeTruthy();
  try { await use(); } finally {
    expect((await request.put("/api/settings", { data: settings })).ok()).toBeTruthy();
  }
}, { auto: true }] });

for (const scenario of [
  { word: "navigation", meaning: "导航", prompt: "该应用提供实时导航。", fragments: ["导航"],
    sentence: "The app provides real-time navigation.", translation: "该应用提供实时导航。" },
  { word: "through", meaning: "通过；穿过；完成", prompt: "通过；穿过；完成", fragments: ["通过", "穿过", "完成"],
    sentence: "Learning through context helps vocabulary become useful.", translation: "" },
]) {
  for (const width of [904, 375]) {
    test(`拼写提示沿用整句字体，${scenario.word}，${width}px`, async ({ page, request }, info) => {
      await page.setViewportSize({ width, height: 890 });
      const registration = await request.post("/api/auth/register", { data: {
        email: `meaning-typography-${scenario.word}-${width}-${Date.now()}@example.test`, password: "qa-only-password",
      } });
      expect(registration.ok()).toBeTruthy();
      const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
      await page.context().setExtraHTTPHeaders(auth);
      expect((await request.post("/api/items", { headers: auth, data: {
        text: scenario.word, item_type: "word", meaning_zh: scenario.meaning, priority: "core", practice_skills: ["spelling"],
        example_sentence: scenario.sentence, example_translation: scenario.translation,
      } })).status()).toBe(201);
      await page.goto("/");
      await page.getByRole("button", { name: /拼写练习/ }).click();
      await ready(page);
      const prompt = page.locator(".spelling-prompt h1");
      await expect(prompt).toHaveText(scenario.prompt);
      await expect(prompt.locator("[data-origin-meaning]")).toHaveText(scenario.fragments);
      const typography = await prompt.evaluate(element => {
        const styles = (node: Element) => {
          const style = getComputedStyle(node);
          return { fontSize: style.fontSize, fontWeight: style.fontWeight, color: style.color,
            lineHeight: style.lineHeight, letterSpacing: style.letterSpacing };
        };
        return { sentence: styles(element), meanings: Array.from(element.querySelectorAll("[data-origin-meaning]")).map(styles) };
      });
      for (const meaning of typography.meanings) expect(meaning).toEqual(typography.sentence);
      await evidence(page, info, `${scenario.word}-prompt-${width}`);
    });
  }
}

for (const mode of ["listening", "spelling"] as const) {
  for (const reduce of [false, true]) {
    test(`${mode === "listening" ? "听力释义" : "填空英文与句中中文"}接续到词卡${reduce ? "，减少动态效果直接展示" : "，精确落到对应文字"}`, async ({ page, request }, info) => {
      await page.setViewportSize({ width: reduce ? 375 : 904, height: 890 });
      await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
      const registration = await request.post("/api/auth/register", { data: {
        email: `other-origin-${mode}-${reduce}-${Date.now()}@example.test`, password: "qa-only-password",
      } });
      expect(registration.ok()).toBeTruthy();
      const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
      await page.context().setExtraHTTPHeaders(auth);
      const spelling = mode === "spelling", word = spelling ? "guitar" : "adapt", meaning = spelling ? "吉他" : "适应；改编";
      const created = await request.post("/api/items", { headers: auth, data: {
        text: word, item_type: "word", meaning_zh: meaning, priority: "core", practice_skills: [mode],
        example_sentence: spelling ? "She plays the guitar every day." : "We adapt to changes.",
        example_translation: spelling ? "她每天弹吉他。" : "我们适应变化。",
      } });
      expect(created.status()).toBe(201);
      const item = await created.json();
      await page.goto("/");
      await page.getByRole("button", { name: spelling ? /拼写练习/ : /听力练习/ }).click();
      await ready(page);
      if (spelling) {
        await expect(page.locator("[data-origin-meaning]")).toHaveText("吉他");
        await page.getByRole("textbox", { name: "请输入缺失的英文", exact: true }).fill(word);
        await page.getByRole("button", { name: "提交", exact: true }).click();
      } else {
        await expect(page.locator(".practice-task-content h1")).toHaveCount(0);
        await page.getByRole("button", { name: /适应；改编/ }).click();
      }
      const dialog = page.getByRole("dialog", { name: `${word}单词卡`, exact: true });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "本轮练习完成度", exact: true })).toHaveAttribute("aria-valuenow", "1");
      if (reduce) {
        await expect(dialog.locator(".word-card-origin-meaning, .word-card-origin-word")).toHaveCount(0);
      } else {
        await expect(dialog).toHaveAttribute("data-origin-motion", "true");
        await expect(dialog.locator(".word-card-origin-meaning")).toHaveText(spelling ? ["吉他"] : ["适应", "改编"]);
        await expect(dialog.locator(".word-card-origin-word")).toHaveCount(spelling ? 1 : 0);
        if (spelling) {
          await expect(dialog.locator(".word-card-origin-word")).toHaveText("guitar");
          // Only the Chinese word disappears from its sentence while travelling.
          await expect(page.locator(".spelling-prompt h1")).toHaveCSS("opacity", "1");
          await expect(page.locator("[data-origin-meaning]")).toHaveCSS("opacity", "0");
        }
        const landingError = await dialog.evaluate(async element => {
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          const ghosts = Array.from(element.querySelectorAll<HTMLElement>(".word-card-origin-word, .word-card-origin-meaning"));
          const animations = Array.from(element.querySelectorAll(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface"))
            .flatMap(node => node.getAnimations());
          animations.forEach(animation => { animation.pause(); animation.currentTime = Number(animation.effect!.getTiming().duration); });
          const errors = ghosts.map(ghost => {
            const target = ghost.classList.contains("word-card-origin-word")
              ? element.querySelector<HTMLElement>("h2 .pronunciation-word > span")!
              : Array.from(element.querySelectorAll<HTMLElement>("[data-word-card-meaning]")).find(node => node.textContent === ghost.textContent)!;
            const a = ghost.getBoundingClientRect(), b = target.getBoundingClientRect();
            return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
          });
          animations.forEach(animation => { animation.currentTime = 240; });
          return Math.max(...errors);
        });
        expect(landingError).toBeLessThan(2);
        await info.attach(`${mode}-origin-midpoint`, { body: await page.screenshot(), contentType: "image/png" });
        await dialog.evaluate(element => element.querySelectorAll(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface")
          .forEach(node => node.getAnimations().forEach(animation => animation.play())));
      }
      await ready(page);
      await evidence(page, info, `${mode}-origin-landed${reduce ? "-reduced" : ""}`);
      const saved = await request.get(`/api/items/${item.id}`, { headers: auth });
      expect((await saved.json()).skills[mode]).toBe(12);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.locator("#root")).not.toHaveAttribute("inert");
      await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
    });
  }
}

for (const scenario of [
  { word: "navigation", meaning: "导航", fragments: ["导航"], width: 904, reduce: false, keyboard: false, interrupt: false },
  { word: "adapt", meaning: "适应；改编", fragments: ["适应", "改编"], width: 375, reduce: false, keyboard: true, interrupt: true },
  { word: "navigation", meaning: "导航", fragments: ["导航"], width: 375, reduce: true, keyboard: true, interrupt: false },
]) {
  test(`口语英文与释义接续，${scenario.word}，${scenario.reduce ? "减少动态效果" : scenario.interrupt ? "中途关闭" : "精确落点"}`, async ({ page, request }, info) => {
    await page.setViewportSize({ width: scenario.width, height: 890 });
    await page.emulateMedia({ reducedMotion: scenario.reduce ? "reduce" : "no-preference" });
    const registration = await request.post("/api/auth/register", { data: {
      email: `speaking-origin-${scenario.word}-${Date.now()}@example.test`, password: "qa-only-password",
    } });
    expect(registration.ok()).toBeTruthy();
    const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
    await page.context().setExtraHTTPHeaders(auth);
    const created = await request.post("/api/items", { headers: auth, data: {
      text: scenario.word, item_type: "word", meaning_zh: scenario.meaning, priority: "core", practice_skills: ["speaking"],
    } });
    expect(created.status()).toBe(201);
    const item = await created.json();
    await page.goto("/");
    await page.getByRole("button", { name: /口语练习/ }).click();
    await ready(page);
    const prompt = page.locator(".practice-speaking-prompt");
    await expect(prompt).toHaveText(scenario.meaning);
    await expect(page.locator(".practice-speaking-answer")).toHaveCount(0);
    const fontSize = await prompt.evaluate(element => getComputedStyle(element).fontSize);
    for (const fragment of await prompt.locator("[data-origin-meaning]").all()) await expect(fragment).toHaveCSS("font-size", fontSize);
    await evidence(page, info, `speaking-prompt-${scenario.word}${scenario.reduce ? "-reduced" : ""}`);
    if (scenario.keyboard) await page.keyboard.press("Enter");
    else await page.getByRole("button", { name: "显示答案", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `${scenario.word}单词卡`, exact: true });
    await expect(dialog).toBeVisible();
    const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await expect(dialog.locator(".ed-ruler-delta")).toHaveCount(0);
    expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.speaking).toBe(0);
    if (scenario.reduce) {
      await expect(dialog.locator(".word-card-origin-word, .word-card-origin-meaning")).toHaveCount(0);
    } else {
      await expect(dialog).toHaveAttribute("data-origin-motion", "true");
      await expect(dialog.locator(".word-card-origin-word")).toHaveText(scenario.word);
      await expect(dialog.locator(".word-card-origin-meaning")).toHaveText(scenario.fragments);
      const geometry = await dialog.evaluate(async element => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const ghosts = Array.from(element.querySelectorAll<HTMLElement>(".word-card-origin-word, .word-card-origin-meaning"));
        const animations = Array.from(element.querySelectorAll(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface"))
          .flatMap(node => node.getAnimations());
        const distance = (a: DOMRect, b: DOMRect) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
        animations.forEach(animation => { animation.pause(); animation.currentTime = 0; });
        const origins = ghosts.map(ghost => {
          const source = ghost.classList.contains("word-card-origin-word")
            ? document.querySelector<HTMLElement>(".practice-speaking-answer > span")!
            : Array.from(document.querySelectorAll<HTMLElement>(".practice-speaking-prompt [data-origin-meaning]"))
              .find(node => node.textContent === ghost.textContent)!;
          const range = document.createRange(); range.selectNodeContents(source);
          return distance(ghost.getBoundingClientRect(), range.getBoundingClientRect());
        });
        animations.forEach(animation => { animation.currentTime = Number(animation.effect!.getTiming().duration); });
        const landings = ghosts.map(ghost => {
          const target = ghost.classList.contains("word-card-origin-word")
            ? element.querySelector<HTMLElement>("h2 .pronunciation-word > span")!
            : Array.from(element.querySelectorAll<HTMLElement>("[data-word-card-meaning]")).find(node => node.textContent === ghost.textContent)!;
          return distance(ghost.getBoundingClientRect(), target.getBoundingClientRect());
        });
        animations.forEach(animation => { animation.currentTime = 240; });
        return { origin: Math.max(...origins), landing: Math.max(...landings) };
      });
      expect(geometry.origin).toBeLessThan(2);
      expect(geometry.landing).toBeLessThan(2);
      await info.attach(`speaking-${scenario.word}-midpoint`, { body: await page.screenshot(), contentType: "image/png" });
      if (!scenario.interrupt) await dialog.evaluate(element => element.querySelectorAll(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface")
        .forEach(node => node.getAnimations().forEach(animation => animation.play())));
    }
    if (!scenario.interrupt) {
      await ready(page);
      await evidence(page, info, `speaking-${scenario.word}-landed${scenario.reduce ? "-reduced" : ""}`);
      await page.keyboard.press("1");
      await expect(progress).toHaveAttribute("aria-valuenow", "1");
      await expect(dialog.getByRole("progressbar", { name: "口语输出", exact: true }).locator(".ed-ruler-delta")).toHaveText("本次 +8");
      expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.speaking).toBe(8);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".word-card-origin-word, .word-card-origin-meaning")).toHaveCount(0);
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
    if (scenario.interrupt) {
      await expect(progress).toHaveAttribute("aria-valuenow", "0");
      await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "显示答案", exact: true })).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
    }
  });
}

test("拼写错误后完整重打才从已输入英文接续，中途关闭还原来源", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", { data: {
    email: `retype-origin-${Date.now()}@example.test`, password: "qa-only-password",
  } });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);
  expect((await request.post("/api/items", { headers: auth, data: {
    text: "guitar", item_type: "word", meaning_zh: "吉他", priority: "core", practice_skills: ["spelling"],
    example_sentence: "She plays the guitar every day.", example_translation: "她每天弹吉他。",
  } })).status()).toBe(201);
  await page.goto("/");
  await page.getByRole("button", { name: /拼写练习/ }).click();
  const input = page.getByRole("textbox", { name: "请输入缺失的英文", exact: true });
  await input.fill("guiter");
  await page.getByRole("button", { name: "提交", exact: true }).click();
  await expect(page.getByRole("button", { name: "在原位置打一遍正确答案", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await input.fill("guita");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await input.fill("guitar");
  const dialog = page.getByRole("dialog", { name: "guitar单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".word-card-origin-word")).toHaveText("guitar");
  await expect(page.locator(".cloze-display > span:first-child")).toHaveText("guitar");
  await dialog.evaluate(element => element.querySelectorAll(".word-card-origin-word, .word-card-origin-meaning, .word-card-origin-surface")
    .forEach(node => node.getAnimations().forEach(animation => { animation.pause(); animation.currentTime = 160; })));
  await info.attach("spelling-retype-origin-midpoint", { body: await page.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".word-card-origin-word, .word-card-origin-meaning")).toHaveCount(0);
  await expect(page.locator("#root")).not.toHaveAttribute("inert");
});
