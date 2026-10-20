import { test, expect, navigate, evidence } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";

test.describe.configure({ timeout: 90_000 });

async function learner(page: Page, request: APIRequestContext) {
  const registration = await request.post("/api/auth/register", { data: {
    email: `inflections-${Date.now()}-${Math.random()}@example.test`, password: "qa-only-password",
  } });
  expect(registration.ok()).toBeTruthy();
  const headers = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(headers);
  return headers;
}

test("不确定的词形先选择基础形式，确认后归并真实进度并保留原句", async ({ page, request }, info) => {
  const headers = await learner(page, request);
  const base = await (await request.post("/api/items", { headers, data: { text: "axis", item_type: "word", meaning_zh: "轴" } })).json();
  const form = await (await request.post("/api/items", { headers, data: {
    text: "axes", item_type: "word", meaning_zh: "轴（复数）", example_sentence: "The axes intersect.",
  } })).json();
  expect(form.text).toBe("axes");
  expect(form.inflection_review.candidates).toContain("axis");
  const boosted = await (await request.post(`/api/items/${form.id}/skills/reading/boost`, { headers })).json();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 axes 单词卡", exact: true }).click();
  const card = page.getByRole("dialog", { name: "axes单词卡", exact: true });
  const review = card.getByRole("region", { name: "学习项词形", exact: true });
  await expect(review.getByRole("button", { name: "确认归并进度", exact: true })).toBeDisabled();
  await expect(review.getByText("The axes intersect.", { exact: true })).toBeVisible();
  await evidence(page, info, "inflection-candidates-before-confirmation");
  await review.getByRole("combobox", { name: "基础形式", exact: true }).selectOption("axis");
  await review.getByRole("button", { name: "确认归并进度", exact: true }).click();
  const mergedCard = page.getByRole("dialog", { name: "axis单词卡", exact: true });
  await expect(mergedCard).toBeVisible();
  await expect(mergedCard.getByRole("button", { name: "保留独立学习项", exact: true })).toHaveCount(0);
  await expect(mergedCard.getByText("遇到的形式：axes。与 axis 共用学习进度。", { exact: true })).toBeVisible();
  const saved = await (await request.get(`/api/items/${form.id}`, { headers })).json();
  expect(saved.id).toBe(base.id);
  expect(saved.skills.reading).toBe(boosted.skills.reading);
  expect((await (await request.get("/api/items", { headers })).json()).total).toBe(1);
  await evidence(page, info, "inflection-confirmed-shared-progress");
  await mergedCard.getByRole("button", { name: "关闭单词卡", exact: true }).first().click();
  await page.reload();
  await navigate(page, "学习项");
  await expect(page.getByRole("button", { name: "查看 axis 单词卡", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "查看 axes 单词卡", exact: true })).toHaveCount(0);
});

test("视频中的屈折形式保持字幕标记，共用基础形式的学习项", async ({ page, request }, info) => {
  const headers = await learner(page, request);
  const uploaded = await request.post("/api/learning/video-library", { headers, multipart: { file: {
    name: "inflection-video.mp4", mimeType: "video/mp4", buffer: Buffer.from("QA fixture"),
  } } });
  const clip = await uploaded.json();
  expect(uploaded.status()).toBe(201);
  expect((await request.put(`/api/learning/video-library/${clip.id}`, { headers, data: {
    sentences: [{ id: "s1", text: "Working work.", start: 0, end: 4 }], learned_words: [],
  } })).ok()).toBeTruthy();
  await page.goto("/");
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "inflection-video" }).click();
  await page.getByRole("button", { name: "提取全部单词", exact: true }).click();
  const preview = page.getByRole("region", { name: "自动提取学习项预览", exact: true });
  await preview.getByRole("button", { name: "加入 2 项到视频学习集", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.locator(".studio-toast[role=status]")).toContainText("新建 1 项，复用 1 项");
  await expect(page.getByRole("button", { name: "查询 Working", exact: true })).toHaveClass(/is-learned/);
  const items = await (await request.get("/api/items", { headers })).json();
  expect(items.total).toBe(1);
  expect(items.items[0].text).toBe("work");
  const saved = await (await request.get(`/api/learning/video-library/${clip.id}`, { headers })).json();
  expect(saved.learnedWords.sort()).toEqual(["work", "working"]);
  await page.reload();
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "inflection-video" }).click();
  await expect(page.getByRole("button", { name: "查询 Working", exact: true })).toHaveClass(/is-learned/);
  await evidence(page, info, "inflection-video-surface-retained");
});

test("详情只显示一个词形确认区，保留独立项后重新读取不再提示", async ({ page, request }) => {
  const headers = await learner(page, request);
  await page.goto("/");
  await page.getByRole("button", { name: "添加学习项", exact: true }).filter({ visible: true }).first().click();
  await page.getByRole("textbox", { name: /英文内容/ }).fill("axes");
  await page.getByRole("textbox", { name: /中文意思/ }).fill("斧头或轴");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const review = page.getByRole("region", { name: "学习项词形", exact: true });
  await expect(review).toHaveCount(1);
  await review.getByRole("button", { name: "保留独立学习项", exact: true }).click();
  await expect(review).toHaveCount(0);
  const saved = await (await request.get("/api/items", { headers })).json();
  expect(saved.total).toBe(1);
  expect(saved.items[0].text).toBe("axes");
  expect((await (await request.get(`/api/items/${saved.items[0].id}`, { headers })).json()).inflection_review).toBeNull();
});

test("视频中的待确认同形词保留名词进度，确认后保存动词语境", async ({ page, request }) => {
  const headers = await learner(page, request);
  const noun = await (await request.post("/api/items", { headers, data: {
    text: "saw", item_type: "word", meaning_zh: "锯子", example_sentence: "This saw is sharp.",
  } })).json();
  await request.post(`/api/items/${noun.id}/resolve-inflection`, { headers, data: {
    decision_id: noun.inflection_review.id, keep_separate: true,
  } });
  const boosted = await (await request.post(`/api/items/${noun.id}/skills/reading/boost`, { headers })).json();
  const clip = await (await request.post("/api/learning/video-library", { headers, multipart: { file: {
    name: "homograph-video.mp4", mimeType: "video/mp4", buffer: Buffer.from("QA fixture"),
  } } })).json();
  await request.put(`/api/learning/video-library/${clip.id}`, { headers, data: {
    sentences: [{ id: "s1", text: "I saw it yesterday.", start: 0, end: 4 }], learned_words: [],
  } });
  await page.goto("/");
  await navigate(page, "视频学习");
  await page.locator(".video-library-open").filter({ hasText: "homograph-video" }).click();
  await page.getByRole("button", { name: "查询 saw", exact: true }).click();
  await page.route("**/api/learning/videos/import", async (route) => {
    // A provider may answer after the generic twelve-second request budget.
    await new Promise((resolve) => setTimeout(resolve, 13_000));
    await route.continue();
  }, { times: 1 });
  await page.getByRole("button", { name: "加入视频学习集", exact: true }).click();
  const review = page.getByRole("region", { name: "学习项词形", exact: true });
  await expect(review).toContainText("I saw it yesterday.", { timeout: 25_000 });
  await review.getByRole("combobox", { name: "基础形式", exact: true }).selectOption("see");
  await review.getByRole("button", { name: "确认归并进度", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "see单词卡", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "已在视频学习集", exact: true })).toBeVisible();
  const savedNoun = await (await request.get(`/api/items/${noun.id}`, { headers })).json();
  expect(savedNoun.text).toBe("saw");
  expect(savedNoun.skills.reading).toBe(boosted.skills.reading);
  const savedClip = await (await request.get(`/api/learning/video-library/${clip.id}`, { headers })).json();
  expect(savedClip.learnedWords).toContain("saw");
});
