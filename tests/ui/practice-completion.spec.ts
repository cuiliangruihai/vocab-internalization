import { test as base, expect, evidence } from "./fixtures";

const test = base.extend<{ speakingMode: void }>({ speakingMode: [async ({ request }, use) => {
  const original = await (await request.get("/api/settings")).json();
  const settings = { ...original, agent: { ...original.agent, api_key: null }, tts: { ...original.tts, api_key: null } };
  expect((await request.put("/api/settings", { data: {
    ...settings, practice: { ...settings.practice, mixed_skills: ["reading", "speaking"] },
  } })).ok()).toBeTruthy();
  try { await use(); } finally {
    expect((await request.put("/api/settings", { data: settings })).ok()).toBeTruthy();
  }
}, { auto: true }] });

for (const action of ["close", "unknown"] as const) {
  test(`口语${action === "close" ? "未自评关闭词卡" : "自评不会"}后保持 0/1 并继续练习`, async ({ page, request }, info) => {
    const registration = await request.post("/api/auth/register", { data: {
      email: `speaking-completion-${action}-${Date.now()}@example.test`, password: "qa-only-password",
    } });
    expect(registration.ok()).toBeTruthy();
    const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
    await page.context().setExtraHTTPHeaders(auth);
    const created = await request.post("/api/items", { headers: auth, data: {
      text: "guitar", item_type: "word", meaning_zh: "吉他", priority: "core", practice_skills: ["speaking"],
    } });
    expect(created.status()).toBe(201);
    const item = await created.json();
    await page.goto("/");
    await page.getByRole("button", { name: /口语练习/ }).click();
    const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await page.getByRole("button", { name: "显示答案", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "guitar单词卡", exact: true });
    await expect(dialog).toBeVisible();
    if (action === "unknown") {
      await page.keyboard.press("2");
      await expect(dialog.locator(".ed-ruler-delta")).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "显示答案", exact: true })).toBeVisible();
    await evidence(page, info, `speaking-${action}-incomplete`);
    await page.getByRole("button", { name: "显示答案", exact: true }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("1");
    await expect(progress).toHaveAttribute("aria-valuenow", "1");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
    await expect(progress).toHaveAttribute("aria-valuemax", "1");
    expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.speaking).toBe(8);
    await evidence(page, info, `speaking-${action}-complete`);
  });
}

test("口语提交尚未返回时关闭词卡，等待保存成功才结束", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", { data: {
    email: `speaking-pending-${Date.now()}@example.test`, password: "qa-only-password",
  } });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);
  const created = await request.post("/api/items", { headers: auth, data: {
    text: "guitar", item_type: "word", meaning_zh: "吉他", priority: "core", practice_skills: ["speaking"],
  } });
  expect(created.status()).toBe(201);
  const item = await created.json();
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let submits = 0;
  await page.route("**/api/practice/*/submit", async route => {
    submits++;
    await held;
    await route.continue();
  });
  await page.goto("/");
  await page.getByRole("button", { name: /口语练习/ }).click();
  await page.getByRole("button", { name: "显示答案", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "guitar单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("1");
  await expect.poll(() => submits).toBe(1);
  await page.keyboard.press("Escape");
  // Wait for the close animation callback while the network remains held.
  await expect(page.locator(".word-card-modal-backdrop")).toHaveCSS("opacity", "0");
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const progress = page.getByRole("progressbar", { name: "本轮练习完成度", exact: true });
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toHaveCount(0);
  expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.speaking).toBe(0);
  release();
  await expect(page.getByRole("heading", { name: "这一轮，完成了。", exact: true })).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  expect(submits).toBe(1);
  expect((await (await request.get(`/api/items/${item.id}`, { headers: auth })).json()).skills.speaking).toBe(8);
  await evidence(page, info, "speaking-close-during-submit-complete");
});
