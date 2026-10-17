import { test, expect, navigate, evidence } from "./fixtures";
import type { StatsActivity } from "../../src/types";

test("词表切换使用各自的分母，全局能力统计保持独立，词书选择可以重新载入", async ({
  page,
  request,
}, info) => {
  await page.goto("/");
  await navigate(page, "学习进度");
  const abilities = page.getByRole("region", {
    name: "各项能力掌握",
    exact: true,
  });
  await expect(abilities).toBeVisible();
  const skillCounts = await abilities
    .getByRole("progressbar")
    .evaluateAll((elements) =>
      elements.map((element) => ({
        value: element.getAttribute("aria-valuenow"),
        maximum: element.getAttribute("aria-valuemax"),
      })),
    );
  await page.getByRole("tab", { name: "共同词表", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "管理卡组", exact: true }),
  ).toBeVisible();
  expect(
    await abilities.getByRole("progressbar").evaluateAll((elements) =>
      elements.map((element) => ({
        value: element.getAttribute("aria-valuenow"),
        maximum: element.getAttribute("aria-valuemax"),
      })),
    ),
  ).toEqual(skillCounts);
  await page.getByRole("tab", { name: "词书", exact: true }).click();
  const selector = page.getByRole("combobox", {
    name: "选择词书",
    exact: true,
  });
  const currentId = await selector.inputValue();
  const catalog: { word_books: Array<{ id: string; name: string }> } = await (
    await request.get("/api/wordbook/books")
  ).json();
  const otherBook = catalog.word_books.find((book) => book.id !== currentId);
  if (!otherBook) throw new Error("QA 词书目录需要至少两个词书");
  await selector.selectOption(otherBook.id);
  const expected: StatsActivity = await (
    await request.get(
      `/api/stats?book_id=${encodeURIComponent(otherBook.id)}&activity_only=true`,
    )
  ).json();
  const included = page.getByRole("progressbar", {
    name: `${expected.word_book.name}词汇进度`,
    exact: true,
  });
  await expect(included).toHaveAttribute(
    "aria-valuemax",
    String(expected.word_book.total_words),
  );
  await expect(included).toHaveAttribute(
    "aria-valuenow",
    String(expected.word_book.matched_items),
  );
  await page.reload();
  await navigate(page, "学习进度");
  await expect(selector).toHaveValue(otherBook.id);
  await expect(included).toBeVisible();
  await evidence(page, info, "learning-progress-selected-book");
});

test("视频集能切换五项掌握能力，条数按当前集合统计", async ({ page, request }, info) => {
  const registration = await request.post("/api/auth/register", { data: {
    email: `collection-skills-${Date.now()}@example.test`, password: "qa-only-password",
  } });
  expect(registration.ok()).toBeTruthy();
  const auth = { Authorization: `Bearer ${(await registration.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(auth);
  const imported = await request.post("/api/learning/videos/import", { headers: auth, data: {
    video_id: "collection-skills-video", title: "分项能力视频集", items: [
      { text: "kerning", meaning_zh: "字距", sentence: "Adjust the kerning.", start_seconds: 1 },
      { text: "rhythm", meaning_zh: "节奏", sentence: "Hear the rhythm.", start_seconds: 2 },
    ],
  } });
  expect(imported.status()).toBe(201);
  const collectionId: string = (await imported.json()).learning_set.id;
  expect((await request.post("/api/items", { headers: auth, data: {
    text: "outside collection", item_type: "phrase", meaning_zh: "集合外",
  } })).ok()).toBeTruthy();
  const stats: StatsActivity = await (await request.get(
    `/api/stats?learning_set_id=${encodeURIComponent(collectionId)}&activity_only=true`, { headers: auth },
  )).json();
  if (!stats.learning_set?.skill_mastery) throw new Error("视频集需要返回五项掌握数");

  await page.setViewportSize({ width: 589, height: 705 });
  await page.goto("/");
  await navigate(page, "学习进度");
  await page.getByRole("combobox", { name: "选择词书", exact: true }).selectOption(`set:${collectionId}`);
  const tabs = page.getByRole("tablist", { name: "当前词表掌握能力", exact: true });
  const panel = page.locator("#learning-progress-skill-panel");
  const skills = [
    ["reading", "阅读", "阅读掌握"], ["listening", "听力", "听力掌握"],
    ["spelling", "拼写", "拼写掌握"], ["speaking", "口语", "口语掌握"],
    ["usage", "使用", "使用能力掌握"],
  ] as const;
  for (const [skill, label, masteryLabel] of skills) {
    await tabs.getByRole("tab", { name: label, exact: true }).click();
    await expect(panel).toHaveAccessibleName(label);
    const mastered = panel.getByRole("progressbar", { name: `分项能力视频集学习集进度 · ${masteryLabel}`, exact: true });
    await expect(mastered).toHaveAttribute("aria-valuemax", "2");
    await expect(mastered).toHaveAttribute("aria-valuenow", String(stats.learning_set.skill_mastery.counts[skill]));
    await expect(panel.locator(".lp-kicker")).toHaveText(masteryLabel);
  }
  await tabs.getByRole("tab", { name: "使用", exact: true }).press("Home");
  await expect(tabs.getByRole("tab", { name: "阅读", exact: true })).toBeFocused();
  await tabs.getByRole("tab", { name: "阅读", exact: true }).press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "听力", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByRole("progressbar", { name: "分项能力视频集学习集进度", exact: true })).toHaveAttribute("aria-valuenow", "2");
  await evidence(page, info, "learning-progress-video-listening");
});
