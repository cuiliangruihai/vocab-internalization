import AxeBuilder from "@axe-core/playwright";
import catalog from "../../data/course-catalog.json";
import { test, expect, navigate, ready, evidenceElement } from "./fixtures";

const answers = new Map(catalog.flatMap(course => course.lessons.flatMap(lesson => lesson.cards.map(card => [card.id, card.answer] as const))));
const practicePath = "/api/learning/course-tasks/practice";

test("首页退场尚未结束时加入课程并返回，今日任务重新读取已保存的知识卡", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const registered = await request.post("/api/auth/register", {
    data: { email: `course-home-reentry-${Date.now()}@example.test`, password: "password123" },
  });
  expect(registered.ok()).toBeTruthy();
  const headers = { Authorization: `Bearer ${(await registered.json()).access_token}` };
  await page.context().setExtraHTTPHeaders(headers);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "课程练习，0 张知识卡", exact: true })).toBeEnabled();
  await ready(page);
  await page.evaluate(() => {
    // Hold only the outgoing route's native animation. This deterministically
    // exercises returning to the retained Dashboard instance before its exit ends.
    const home = document.querySelector<HTMLElement>(".studio-home")!;
    home.dataset.qaRetainedHome = "true";
    function holdExit() {
      const route = home.closest<HTMLElement>("[data-page-presence]");
      if (!home.isConnected || route?.dataset.pagePresence === "present" && route.dataset.qaWasExiting === "true") return;
      if (route?.dataset.pagePresence === "exiting") {
        route.dataset.qaWasExiting = "true";
        route.getAnimations().forEach(animation => animation.pause());
      }
      requestAnimationFrame(holdExit);
    }
    requestAnimationFrame(holdExit);
  });
  await navigate(page, "课程");
  await page.getByRole("button", { name: "自然拼读", exact: true }).click();
  const lesson = page.locator(".course-lesson-list > li").filter({ has: page.getByRole("button", { name: "短 a：CVC 拼读与 -at、-an、-ap 词族", exact: true }) });
  await lesson.getByRole("button", { name: "加入今日练习", exact: true }).click();
  await expect(lesson).toContainText("已加入今日练习");
  const saved = await (await request.get("/api/learning/course-tasks", { headers })).json();
  expect(saved.pending_card_count).toBeGreaterThan(0);
  await expect(page.locator('[data-page-presence="exiting"] [data-qa-retained-home="true"]')).toHaveCount(1);
  await navigate(page, "今日任务");
  await expect(page.locator('[data-page-presence="present"] [data-qa-retained-home="true"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^课程练习，/ })).toHaveAttribute("aria-label", `课程练习，${saved.pending_card_count} 张知识卡`);
});

for (const width of [320, 375, 618, 1280]) {
  test(`${width}px 按技能练一练中的课程逐张出选择题，答错重试并保存每张卡的进度`, async ({ page, request }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: width >= 1000 ? 800 : 812 });
    const registered = await request.post("/api/auth/register", {
      data: { email: `course-cards-${width}-${Date.now()}@example.com`, password: "password123" },
    });
    const headers = { Authorization: `Bearer ${(await registered.json()).access_token}` };
    await page.route("**/api/**", async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), ...headers } });
      await route.fulfill({ response });
    });
    await page.goto("/");
    const courseMode = page.getByRole("button", { name: /^课程练习，/ });
    await expect(courseMode).toBeEnabled();
    await expect(page.getByRole("heading", { name: "今日课程", exact: true })).toHaveCount(0);
    if (width === 320 || width === 1280) await evidenceElement(page, info, "course-skill-entry", ".studio-modes");
    await courseMode.click();
    await expect(page.getByRole("heading", { name: "选择课程开始练习" })).toBeVisible();
    await page.getByRole("button", { name: /构词法.*知识卡/ }).click();
    await expect(page.getByRole("heading", { name: "选出正确答案" })).toBeVisible();
    const initial = await (await request.post(practicePath, { headers, data: {} })).json();
    expect(initial.tasks.length).toBeGreaterThan(1);
    const first = initial.tasks[0];
    const correct = answers.get(first.card_id)!;
    const wrong = first.options.find((option: string) => option !== correct)!;
    const options = page.getByRole("group", { name: "课程题目选项" });
    await options.getByText(wrong, { exact: true }).click();
    await expect(page.getByRole("status")).toContainText("这张卡片会再次出现");
    await expect(page.getByRole("region", { name: "知识点讲解" })).toContainText("正确答案");
    expect((await (await request.get("/api/learning/course-tasks", { headers })).json()).completed_card_count).toBe(0);
    await page.getByRole("button", { name: "继续", exact: true }).click();
    await expect(page.locator(".course-memory-prompt")).not.toHaveText(first.prompt);

    // Reload after a wrong answer: that card is still unfinished on the real server.
    await page.reload();
    await courseMode.click();
    await expect(page.locator(".course-memory-prompt")).toHaveText(first.prompt);
    if (width === 320 || width === 1280) {
      await evidenceElement(page, info, "course-choice-card", ".course-memory-card");
      const audit = await new AxeBuilder({ page }).include(".course-memory-card").withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(audit.violations).toEqual([]);
    }
    await options.getByText(correct, { exact: true }).click();
    await expect(page.getByRole("status")).toContainText("答对了");
    expect((await (await request.get("/api/learning/course-tasks", { headers })).json()).completed_card_count).toBe(1);
    if (width === 320 || width === 1280) await evidenceElement(page, info, "course-choice-feedback", ".course-memory-card");
    await page.getByRole("button", { name: "继续", exact: true }).click();
    for (const task of initial.tasks.slice(1)) {
      await expect(page.locator(".course-memory-prompt")).toHaveText(task.prompt);
      await options.getByText(answers.get(task.card_id)!, { exact: true }).click();
      await expect(page.getByRole("status")).toContainText("答对了");
      await page.getByRole("button", { name: "继续", exact: true }).click();
    }
    await expect(page.getByRole("heading", { name: "本轮知识卡已完成" })).toBeVisible();
    const saved = await (await request.get("/api/learning/course-tasks", { headers })).json();
    expect(saved.completed_card_count).toBe(initial.tasks.length);
    expect(saved.pending_card_count).toBe(0);
    await page.reload();
    await expect(courseMode).toHaveAttribute("aria-label", "课程练习，0 张知识卡");
    await expect(page.getByRole("heading", { name: "今日任务已完成" })).toBeVisible();
    await ready(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await navigate(page, "课程");
    await page.getByRole("button", { name: "自然拼读", exact: true }).click();
    const lesson = page.locator(".course-lesson-list > li").filter({ has: page.getByRole("button", { name: "短 a：CVC 拼读与 -at、-an、-ap 词族", exact: true }) });
    await lesson.getByRole("button", { name: "加入今日练习", exact: true }).click();
    await expect(lesson).toContainText("已加入今日练习");
    const pending = await (await request.get("/api/learning/course-tasks", { headers })).json();
    expect(pending.pending_card_count).toBeGreaterThan(0);
    await navigate(page, "今日任务");
    await expect(courseMode).toHaveAttribute("aria-label", `课程练习，${pending.pending_card_count} 张知识卡`);
    await page.getByRole("button", { name: "开始今日练习", exact: true }).click();
    await expect(page.getByRole("heading", { name: "选出正确答案" })).toBeVisible();
    await expect(page.getByRole("button", { name: "完成学习", exact: true })).toHaveCount(0);
  });
}

test("课程选择题提交失败保留题目，重试后只完成当前卡片", async ({ page, request }) => {
  const registered = await request.post("/api/auth/register", {
    data: { email: `course-answer-retry-${Date.now()}@example.com`, password: "password123" },
  });
  const headers = { Authorization: `Bearer ${(await registered.json()).access_token}` };
  let rejectAnswer = true;
  await page.route("**/api/**", async route => {
    if (rejectAnswer && route.request().method() === "POST" && /\/course-tasks\/practice\/[^/]+\/submit$/.test(new URL(route.request().url()).pathname)) {
      await route.fulfill({ status: 503, json: { detail: "课程答案暂时无法保存" } });
      return;
    }
    const response = await route.fetch({ headers: { ...route.request().headers(), ...headers } });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^课程练习，/ }).click();
  await page.getByRole("button", { name: /自然拼读.*知识卡/ }).click();
  await expect(page.getByRole("heading", { name: "选出正确答案" })).toBeVisible();
  const initial = await (await request.post(practicePath, { headers, data: {} })).json();
  const first = initial.tasks[0];
  const answer = page.getByRole("group", { name: "课程题目选项" }).getByText(answers.get(first.card_id)!, { exact: true });
  await answer.click();
  await expect(page.getByRole("alert")).toContainText("课程答案暂时无法保存");
  expect((await (await request.get("/api/learning/course-tasks", { headers })).json()).completed_card_count).toBe(0);
  rejectAnswer = false;
  await answer.click();
  await expect(page.getByRole("status")).toContainText("答对了");
  const saved = await (await request.get("/api/learning/course-tasks", { headers })).json();
  expect(saved.completed_card_count).toBe(1);
  expect(saved.pending_card_count).toBe(initial.tasks.length - 1);
});
