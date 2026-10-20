import { test, expect, ready, navigate, evidence } from "./fixtures";

test("词卡限制焦点、保留底部操作并在 Escape 后恢复来源", async ({ page }, info) => {
  await page.goto("/");
  await navigate(page, "学习项");
  const source = page.getByRole("button", { name: "查看 kerning 单词卡", exact: true });
  await source.click();
  const dialog = page.getByRole("dialog", { name: "kerning单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "关闭单词卡", exact: true }).first()).toBeFocused();
  await expect(page.locator("#root")).toHaveAttribute("inert", "");
  const first = dialog.getByRole("button", { name: "kerning，点击播放发音", exact: true });
  const last = dialog.locator(".word-card-modal-footer").getByRole("button").last();
  await expect(dialog.getByRole("button", { name: "播放音频", exact: true })).toHaveCount(0);
  await first.focus(); await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();
  await page.keyboard.press("Tab"); await expect(first).toBeFocused();
  for (const width of [320, 375, 618]) {
    await page.setViewportSize({ width, height: 594 }); await ready(page);
    const footer = await dialog.locator(".word-card-modal-footer").boundingBox();
    expect(footer).not.toBeNull(); expect(footer!.y).toBeGreaterThanOrEqual(0);
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(594);
    await evidence(page, info, `word-card-${width}`);
  }
  await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
  await expect(source).toBeFocused(); await expect(page.locator("#root")).not.toHaveAttribute("inert");
});

test("每条例句保留各自来源，AI 不可点且文章来源可返回原文", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", {
    data: { email: `example-source-${Date.now()}@example.test`, password: "qa-only-password" },
  });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);

  const article = await request.post("/api/reading/articles", { headers: auth, data: {
    title: "Example Source Link QA",
    content: "The archive keeps a record of every annual meeting. An editor checks these notes before publication.",
    source_type: "paste",
  } });
  expect(article.status()).toBe(201);
  const articleId = (await article.json()).id as string;
  const created = await request.post("/api/items", { headers: auth, data: {
    text: "archive",
    item_type: "word",
    meaning_zh: "档案；存档",
    example_sentence: "The archive holds an older record.",
    example_translation: "档案里保存着较早的记录。",
    priority: "recognize",
    practice_skills: ["reading"],
  } });
  expect(created.status()).toBe(201);
  const savedExample = await request.post(`/api/reading/articles/${articleId}/events`, { headers: auth, data: {
    token: "archive",
    lemma: "archive",
    sentence: "The archive keeps a record of every annual meeting.",
    event_type: "save_example",
    translation: "档案保存每次年度会议的记录。",
  } });
  expect(savedExample.ok()).toBeTruthy();

  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 archive 单词卡", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "archive单词卡", exact: true });
  await expect(dialog.getByText("AI", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "打开来源：AI", exact: true })).toHaveCount(0);
  await dialog.locator("details.wordcard-more > summary").click();
  await dialog.getByRole("button", { name: "打开来源：文章", exact: true }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Example Source Link QA", exact: true })).toBeVisible();
  await ready(page);
  await evidence(page, info, "word-card-example-source-article");
});

test("词卡显示复核构词和关联词，查看关系不改变学习项或进度", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", {
    data: { email: `morphology-${Date.now()}@example.test`, password: "qa-only-password" },
  });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);

  const createItem = async (text: string, meaning_zh: string) => {
    const response = await request.post("/api/items", { headers: auth, data: {
      text,
      item_type: "word",
      meaning_zh,
      priority: "recognize",
      practice_skills: ["reading"],
    } });
    expect(response.status()).toBe(201);
    return response.json() as Promise<{ id: string }>;
  };
  const help = await createItem("help", "帮助；有帮助");
  const helpful = await createItem("helpful", "有帮助的");
  const go = await createItem("go", "去；走");

  const readLearningState = async () => {
    const listed = await request.get("/api/items", { headers: auth });
    expect(listed.ok()).toBeTruthy();
    const { items } = await listed.json() as { items: Array<{ id: string; text: string }> };
    const records = await Promise.all(items.map(async ({ id }) => {
      const response = await request.get(`/api/items/${id}`, { headers: auth });
      expect(response.ok()).toBeTruthy();
      const item = await response.json() as { id: string; text: string; status: string; skills: unknown; skill_states: unknown };
      return { id: item.id, text: item.text, status: item.status, skills: item.skills, skill_states: item.skill_states };
    }));
    return records.sort((left, right) => left.text.localeCompare(right.text));
  };
  const before = await readLearningState();
  const helpMorphologyResponse = await request.get("/api/morphology?text=help", { headers: auth });
  expect(helpMorphologyResponse.ok()).toBeTruthy();
  const helpMorphology = await helpMorphologyResponse.json() as {
    analysis: { root_only: boolean };
    groups: Array<{ key: string; items: Array<{ word: string; item_id: string | null }> }>;
  };
  expect(helpMorphology.analysis.root_only).toBe(true);
  expect(helpMorphology.groups.flatMap((group) => group.items).find((item) => item.word === "helpful")?.item_id).toBe(helpful.id);

  await page.goto("/");
  await navigate(page, "学习项");
  await page.getByRole("button", { name: "查看 help 单词卡", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "help单词卡", exact: true });
  await expect(dialog.locator(".word-card-modal-header .word-card-root-badge")).toHaveText("词根");
  await expect(dialog.locator(".wordcard-morphology-root-label")).toHaveCount(0);
  await expect(dialog.getByRole("heading", { name: "关联词", exact: true })).toBeVisible();
  await expect(dialog.locator("[data-morphology-word='helpful']")).toBeVisible();

  for (const width of [320, 375, 618, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await ready(page);
    if (width === 320 || width === 1280) await evidence(page, info, `word-card-morphology-help-${width}`);
  }

  await dialog.getByRole("tab", { name: /屈折/ }).click();
  await expect(dialog.locator("[data-morphology-word='helped']")).toBeVisible();
  await dialog.locator("[data-morphology-word='helped']").click();
  await expect(dialog.getByRole("complementary", { name: "helped 只读预览" })).toContainText("不创建学习项或进度");
  await dialog.getByRole("button", { name: "关闭关联词预览" }).click();

  await dialog.getByRole("tab", { name: /派生/ }).click();
  await dialog.locator("[data-morphology-word='helpful']").click();
  dialog = page.getByRole("dialog", { name: "helpful单词卡", exact: true });
  await expect(dialog.getByRole("button", { name: "← 返回 help" })).toBeVisible();
  await expect(dialog.locator(".word-card-root-badge")).toHaveCount(0);
  await expect(dialog.getByRole("complementary")).toHaveCount(0);
  await dialog.getByRole("button", { name: "← 返回 help" }).click();
  dialog = page.getByRole("dialog", { name: "help单词卡", exact: true });
  await expect(dialog.locator(".word-card-root-badge")).toHaveText("词根");
  await dialog.getByRole("tab", { name: /复合/ }).click();
  await expect(dialog.locator("[data-morphology-word='self-help']")).toBeVisible();

  await dialog.getByRole("button", { name: "关闭单词卡", exact: true }).first().click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "查看 go 单词卡", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "go单词卡", exact: true });
  await dialog.getByRole("tab", { name: /屈折/ }).click();
  await expect(dialog.locator("[data-morphology-word='went']")).toBeVisible();
  await dialog.locator("[data-morphology-word='went']").click();
  await expect(dialog.getByRole("complementary", { name: "went 只读预览" })).toContainText("不规则屈折形式");

  const wentMorphologyResponse = await request.get("/api/morphology?text=went", { headers: auth });
  expect(wentMorphologyResponse.ok()).toBeTruthy();
  const wentMorphology = await wentMorphologyResponse.json() as {
    groups: Array<{ key: string; items: Array<{ word: string; item_id: string | null }> }>;
  };
  expect(wentMorphology.groups.find((group) => group.key === "inflection")?.items.find((item) => item.word === "go")?.item_id).toBe(go.id);

  const after = await readLearningState();
  expect(after).toEqual(before);
  expect(after.map((item) => item.id)).toContain(help.id);
  expect(after.map((item) => item.id)).toContain(helpful.id);
  expect(after.map((item) => item.id)).toContain(go.id);
});

test("首页首次查词可打开词卡，关闭后仍可继续查询", async ({ page }, info) => {
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "输入单词或短语", exact: true });
  const submit = page.getByRole("button", { name: "查询单词或短语", exact: true });
  await input.fill("kerning");
  await submit.click();
  const dialog = page.getByRole("dialog", { name: "kerning单词卡", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-word-card-meaning]")).toContainText(["字距调整"]);
  await evidence(page, info, "dashboard-first-lookup-card");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#root")).not.toHaveAttribute("inert");
  await expect(submit).toBeEnabled();
  await input.fill("123");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("请输入英文单词或短语");
  await expect(submit).toBeEnabled();
});
