import { test, expect, navigate, ready } from "./fixtures";
import type { PracticeResult } from "../../src/types";

test("设置中的关联计分开关控制练习结果中的听力到口语分数", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", {
    data: { email: `cross-skill-${Date.now()}@example.test`, password: "qa-only-password" },
  });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);

  const initialSettings = await (await request.get("/api/settings", { headers: auth })).json();
  expect(initialSettings.practice.cross_skill_scoring_enabled).toBe(true);
  initialSettings.practice.mixed_skills = Array.from(new Set([
    ...initialSettings.practice.mixed_skills,
    "listening",
    "spelling",
  ]));
  const prepared = await request.put("/api/settings", {
    headers: auth,
    data: {
      agent: { enabled: initialSettings.agent.enabled },
      tts: { enabled: initialSettings.tts.enabled },
      practice: initialSettings.practice,
    },
  });
  expect(prepared.ok()).toBeTruthy();
  await page.goto("/");
  await navigate(page, "设置");
  const toggle = page.getByRole("checkbox", { name: "能力关联计分" });
  await expect(toggle).toBeChecked();
  const disabledResponse = page.waitForResponse(response =>
    response.url().includes("/api/settings") && response.request().method() === "PUT",
  );
  await toggle.uncheck();
  await disabledResponse;
  expect((await (await request.get("/api/settings", { headers: auth })).json()).practice.cross_skill_scoring_enabled).toBe(false);
  const enabledResponse = page.waitForResponse(response =>
    response.url().includes("/api/settings") && response.request().method() === "PUT",
  );
  await toggle.check();
  await enabledResponse;

  const created = await request.post("/api/items", {
    headers: auth,
    data: {
      text: "crosslink", item_type: "word", meaning_zh: "关联计分",
      primary_skill: "listening", practice_skills: ["listening"],
    },
  });
  expect(created.status()).toBe(201);
  const item = await created.json();
  const started = await request.post(`/api/items/${item.id}/practice`, { headers: auth });
  expect(started.status()).toBe(201);
  const practice = await started.json();
  expect(practice.tasks).toHaveLength(1);
  await page.route(`**/api/items/${item.id}/practice*`, route => route.fulfill({ json: practice }));
  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 crosslink 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  await ready(page);
  const resultResponse = page.waitForResponse(response =>
    response.url().includes("/submit") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: /关联计分/ }).click();
  const result: PracticeResult = await (await resultResponse).json();
  expect(result.score_change).toBe(12);
  expect(result.linked_skill).toBe("speaking");
  expect(result.linked_score_change).toBe(3);
  const resultPanel = page.locator(".practice-result-panel");
  await expect(resultPanel).toContainText("听力识别 +12");
  await expect(resultPanel).toContainText("口语输出 +3");
  const dialog = page.getByRole("dialog", { name: "crosslink单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("progressbar", { name: "听力识别", exact: true })).toHaveAttribute("aria-valuenow", "12");
  await expect(dialog.getByRole("progressbar", { name: "口语输出", exact: true })).toHaveAttribute("aria-valuenow", "3");
  await expect(dialog.getByText("本次 +3", { exact: true })).toBeVisible();
  await info.attach("cross-skill-result", { body: await page.screenshot(), contentType: "image/png" });
});

test("关闭关联计分后不传递，开启后拼写影响阅读", async ({ page, request }) => {
  const registration = await request.post("/api/auth/register", {
    data: { email: `cross-skill-off-${Date.now()}@example.test`, password: "qa-only-password" },
  });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);

  const settings = await (await request.get("/api/settings", { headers: auth })).json();
  expect(settings.practice.cross_skill_scoring_enabled).toBe(true);
  settings.practice.mixed_skills = Array.from(new Set([...settings.practice.mixed_skills, "listening", "spelling"]));
  const prepared = await request.put("/api/settings", {
    headers: auth,
    data: {
      agent: { enabled: settings.agent.enabled },
      tts: { enabled: settings.tts.enabled },
      practice: settings.practice,
    },
  });
  expect(prepared.ok()).toBeTruthy();

  await page.goto("/");
  await navigate(page, "设置");
  const toggle = page.getByRole("checkbox", { name: "能力关联计分" });
  await expect(toggle).toBeChecked();
  const disabledSettings = page.waitForResponse(response =>
    response.url().includes("/api/settings") && response.request().method() === "PUT",
  );
  await toggle.uncheck();
  await disabledSettings;

  const disabledItemResponse = await request.post("/api/items", {
    headers: auth,
    data: {
      text: "disabled-crosslink", item_type: "word", meaning_zh: "关闭关联计分",
      primary_skill: "listening", practice_skills: ["listening"],
    },
  });
  const disabledItem = await disabledItemResponse.json();
  const disabledPractice = await (await request.post(`/api/items/${disabledItem.id}/practice`, { headers: auth })).json();
  await page.route(`**/api/items/${disabledItem.id}/practice*`, route => route.fulfill({ json: disabledPractice }));
  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 disabled-crosslink 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  await ready(page);
  const disabledResultResponse = page.waitForResponse(response =>
    response.url().includes("/submit") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: /关闭关联计分/ }).click();
  const disabledResult: PracticeResult = await (await disabledResultResponse).json();
  expect(disabledResult.score_change).toBe(12);
  expect(disabledResult.linked_skill).toBeNull();
  expect(disabledResult.linked_score_change).toBe(0);
  const disabledStates = (await (await request.get(`/api/items/${disabledItem.id}`, { headers: auth })).json()).skill_states;
  const speaking = disabledStates.find((state: { skill: string }) => state.skill === "speaking");
  expect(speaking.score).toBe(0);
  expect(speaking.linked_review_count).toBe(0);

  await page.goto("/");
  await navigate(page, "设置");
  const enabledSettings = page.waitForResponse(response =>
    response.url().includes("/api/settings") && response.request().method() === "PUT",
  );
  await page.getByRole("checkbox", { name: "能力关联计分" }).check();
  await enabledSettings;

  const spellingItemResponse = await request.post("/api/items", {
    headers: auth,
    data: {
      text: "spelling-crosslink", item_type: "word", meaning_zh: "拼写关联计分",
      primary_skill: "spelling", practice_skills: ["spelling"],
    },
  });
  const spellingItem = await spellingItemResponse.json();
  const spellingPractice = await (await request.post(`/api/items/${spellingItem.id}/practice`, { headers: auth })).json();
  expect(spellingPractice.tasks[0].task_type).toBe("spelling_input");
  await page.route(`**/api/items/${spellingItem.id}/practice*`, route => route.fulfill({ json: spellingPractice }));
  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 spelling-crosslink 单词卡", exact: true }).click();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await page.getByRole("button", { name: "练习这个词", exact: true }).click();
  await ready(page);
  const spellingResultResponse = page.waitForResponse(response =>
    response.url().includes("/submit") && response.request().method() === "POST",
  );
  await page.getByRole("textbox", { name: "请输入缺失的英文" }).fill("spelling-crosslink");
  await page.getByRole("button", { name: "提交", exact: true }).click();
  const spellingResult: PracticeResult = await (await spellingResultResponse).json();
  expect(spellingResult.score_change).toBe(12);
  expect(spellingResult.linked_skill).toBe("reading");
  expect(spellingResult.linked_score_change).toBe(3);
  const spellingResultPanel = page.locator(".practice-result-panel");
  await expect(spellingResultPanel).toContainText("拼写输出 +12");
  await expect(spellingResultPanel).toContainText("阅读识别 +3");
  const spellingDialog = page.getByRole("dialog", { name: "spelling-crosslink单词卡", exact: true });
  await expect(spellingDialog.getByRole("progressbar", { name: "阅读识别", exact: true })).toHaveAttribute("aria-valuenow", "3");
  await expect(spellingDialog.getByText("本次 +3", { exact: true })).toBeVisible();
});
