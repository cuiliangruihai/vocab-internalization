import { test, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

type QaSyncSession = {
  access_token: string;
  refresh_token: string;
  user: { id: string; email: string };
};

function qaSyncSession(suffix: string): QaSyncSession {
  const id = `qa-sync-account-${suffix}`;
  return { access_token: `qa-access-token-${suffix}`, refresh_token: `qa-refresh-token-${suffix}`, user: { id, email: `${id}@example.test` } };
}

const FIRST_SYNC_SESSION = qaSyncSession("first-sync");
const OFFLINE_PLAN_SESSION = qaSyncSession("offline-plan");
const OFFLINE_PLAN_OTHER_SESSION = qaSyncSession("offline-plan-other");
const TIMEOUT_SYNC_SESSION = qaSyncSession("timeout-retry");
const COURSE_SYNC_SESSION = qaSyncSession("course-offline");
const COURSE_OTHER_SESSION = qaSyncSession("course-offline-other");
let originalServiceWorkerSource: string | null = null;

test.afterEach(async () => {
  if (originalServiceWorkerSource === null) return;
  await writeFile(resolve(process.cwd(), "dist/sw.js"), originalServiceWorkerSource);
  originalServiceWorkerSource = null;
});

async function resetPwaQa(request: import("@playwright/test").APIRequestContext) {
  const response = await request.post("/__qa__/sync/reset");
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function bindQaSyncAccount(request: import("@playwright/test").APIRequestContext, session: QaSyncSession) {
  const response = await request.post("/api/sync/run", { headers: { Authorization: `Bearer ${session.access_token}` } });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function setQaSyncSession(page: import("@playwright/test").Page, session: QaSyncSession) {
  await page.evaluate((value) => {
    localStorage.setItem("learn-english-sync-session-v1", JSON.stringify(value));
    window.dispatchEvent(new Event("learn-english-sync-session-changed"));
  }, session);
}

async function pauseNextSyncStatusBody(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const qaWindow = window as typeof window & {
      __qaSyncStatusBodyPaused?: boolean;
      __qaSyncStatusFetchOriginal?: typeof window.fetch;
      __qaReleaseSyncStatusBody?: () => void;
    };
    const originalFetch = window.fetch.bind(window);
    qaWindow.__qaSyncStatusFetchOriginal = originalFetch;
    window.fetch = async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      if (new URL(rawUrl, window.location.origin).pathname !== "/api/sync/status") return originalFetch(input, init);
      const response = await originalFetch(input, init);
      const body = await response.arrayBuffer();
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          const signal = init?.signal;
          const onAbort = () => controller.error(new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
          qaWindow.__qaSyncStatusBodyPaused = true;
          qaWindow.__qaReleaseSyncStatusBody = () => {
            signal?.removeEventListener("abort", onAbort);
            controller.enqueue(new Uint8Array(body));
            controller.close();
          };
        },
      }), { status: response.status, statusText: response.statusText, headers: response.headers });
    };
  });
}

async function restoreQaFetch(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const qaWindow = window as typeof window & { __qaSyncStatusFetchOriginal?: typeof window.fetch };
    if (qaWindow.__qaSyncStatusFetchOriginal) window.fetch = qaWindow.__qaSyncStatusFetchOriginal;
  });
}

async function waitForCloudAcknowledgement(request: import("@playwright/test").APIRequestContext) {
  await expect.poll(async () => {
    const response = await request.get("/api/sync/preview");
    return (await response.json()).pending_events as number;
  }, { timeout: 30_000 }).toBe(0);
}

async function waitForPwaController(page: import("@playwright/test").Page) {
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === "activated";
  }), { timeout: 30_000 }).toBe(true);
  if (!await page.evaluate(() => Boolean(navigator.serviceWorker.controller))) await page.reload();
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === "activated" && Boolean(navigator.serviceWorker.controller);
  }), { timeout: 30_000 }).toBe(true);
}

function waitForCoursePracticeWarmup(page: import("@playwright/test").Page, courseId: string) {
  return page.waitForResponse((response) => {
    const request = response.request();
    if (new URL(response.url()).pathname !== "/api/learning/course-tasks/practice" || request.method() !== "POST") return false;
    const body = request.postDataJSON() as { course_id?: string; include_offline_materials?: boolean } | null;
    return response.ok() && body?.course_id === courseId && body.include_offline_materials === true;
  }, { timeout: 30_000 });
}

async function installUpdatedServiceWorker(page: import("@playwright/test").Page) {
  const workerPath = resolve(process.cwd(), "dist/sw.js");
  originalServiceWorkerSource = await readFile(workerPath, "utf8");
  await writeFile(workerPath, `${originalServiceWorkerSource}\n// QA update marker\n`);
  const updatedState = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) throw new Error("PWA Service Worker registration is missing");
    const controllerChanged = new Promise<void>((resolveController) => {
      navigator.serviceWorker.addEventListener("controllerchange", () => resolveController(), { once: true });
    });
    const updatedWorker = new Promise<ServiceWorker>((resolveWorker, rejectWorker) => {
      const timeout = window.setTimeout(() => rejectWorker(new Error("Service Worker update timed out")), 25_000);
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        if (!worker) {
          window.clearTimeout(timeout);
          rejectWorker(new Error("Updated Service Worker was not installed"));
          return;
        }
        worker.addEventListener("statechange", () => {
          if (worker.state === "activated") {
            window.clearTimeout(timeout);
            resolveWorker(worker);
          } else if (worker.state === "redundant") {
            window.clearTimeout(timeout);
            rejectWorker(new Error("Updated Service Worker became redundant"));
          }
        });
      }, { once: true });
    });
    await registration.update();
    const worker = await updatedWorker;
    await Promise.race([controllerChanged, new Promise((_, reject) => window.setTimeout(() => reject(new Error("Updated Service Worker did not take control")), 5_000))]);
    return worker.state;
  });
  expect(updatedState).toBe("activated");
}

type PracticeTask = {
  id: string;
  item_id: string;
  item_text?: string;
  skill: string;
  task_type: string;
  prompt: string;
  correct_answer: string;
  options?: string[];
  source_audio_url?: string | null;
};

test("首次同步预览可确认合并未登录时保存的手机离线结果", async ({ page, request, context }) => {
  await resetPwaQa(request);
  const created = await request.post("/api/items", {
    data: {
      text: "rhythm",
      item_type: "word",
      meaning_zh: "节奏",
      priority: "recognize",
      practice_skills: ["reading"],
    },
  });
  expect(created.status()).toBe(201);
  const item = await created.json() as { id: string };
  const started = await request.post(`/api/items/${item.id}/practice?skill=reading`);
  expect(started.status(), await started.text()).toBe(201);
  const planResponse = await request.get("/api/practice/today?skill=reading");
  const plan = await planResponse.json() as { tasks: PracticeTask[] };
  const task = plan.tasks.find((candidate) => candidate.item_id === item.id && candidate.options?.length);
  expect(task).toBeTruthy();
  const cloudBefore = await (await request.get(`/__qa__/sync/cloud?account_id=${FIRST_SYNC_SESSION.user.id}`)).json() as { event_count: number };

  await page.goto("/");
  await waitForPwaController(page);
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await expect(page.locator(".practice-answer-option").filter({ hasText: task!.correct_answer }).first()).toBeVisible();
  await context.setOffline(true);
  await page.locator(".practice-answer-option").filter({ hasNotText: task!.correct_answer }).first().click();
  await expect(page.getByRole("dialog").locator(".practice-submit-status")).toContainText("离线结果已保存在这台手机上");
  await page.reload();
  await expect(page.locator(".pwa-status")).toContainText("1 条练习已保存在手机");
  const unexpectedFirstSync = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/sync/run", { timeout: 2_500 })
    .then(() => true)
    .catch(() => false);
  await setQaSyncSession(page, FIRST_SYNC_SESSION);
  await context.setOffline(false);
  await expect(page.locator(".pwa-status")).toContainText("尚未关联账户");
  expect(await unexpectedFirstSync).toBe(false);

  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("dialog", { name: "更多页面" }).getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "首次同步前先看本机进度" })).toBeVisible();
  await expect(page.getByText("未关联账户的手机离线结果")).toBeVisible();
  await expect(page.getByText(/确认开始后，这 1 条退出登录或未登录时保存的手机结果/)).toBeVisible();
  await page.getByRole("button", { name: "开始合并并同步", exact: true }).click();
  await expect.poll(async () => {
    const response = await request.get(`/__qa__/sync/cloud?account_id=${FIRST_SYNC_SESSION.user.id}`);
    return ((await response.json()) as { event_count: number }).event_count;
  }, { timeout: 30_000 }).toBeGreaterThan(cloudBefore.event_count);
  await waitForCloudAcknowledgement(request);

  const replicaResponse = await request.post("/__qa__/sync/replica/run", { data: { term: "rhythm", account_id: FIRST_SYNC_SESSION.user.id, access_token: FIRST_SYNC_SESSION.access_token } });
  expect(replicaResponse.ok(), await replicaResponse.text()).toBeTruthy();
  const replica = await replicaResponse.json() as { sync: { applied: number }; practice_result_count: number };
  expect(replica.sync.applied).toBeGreaterThan(0);
  expect(replica.practice_result_count).toBe(1);
});

test("手机 PWA 缓存今日练习，离线作答后在重连时提交", async ({ page, request, context }) => {
  await resetPwaQa(request);
  await bindQaSyncAccount(request, OFFLINE_PLAN_SESSION);
  const created = await request.post("/api/items", {
    data: {
      text: "kerning",
      item_type: "word",
      meaning_zh: "字距调整",
      priority: "recognize",
      practice_skills: ["reading"],
    },
  });
  expect(created.status()).toBe(201);
  const item = await created.json() as { id: string };
  const started = await request.post(`/api/items/${item.id}/practice?skill=reading`);
  expect(started.status()).toBe(201);
  const audioItemResponse = await request.post("/api/items", {
    data: {
      text: "phoneme",
      item_type: "word",
      meaning_zh: "音素",
      priority: "recognize",
      primary_skill: "listening",
      practice_skills: ["listening"],
    },
  });
  expect(audioItemResponse.status()).toBe(201);
  const audioItem = await audioItemResponse.json() as { id: string };
  const audioFixtureResponse = await request.post("/__qa__/pronunciation/fixture", { data: { item_id: audioItem.id } });
  expect(audioFixtureResponse.ok()).toBeTruthy();
  const audioFixture = await audioFixtureResponse.json() as { pronunciation_url: string; audio_size: number };
  const startedListening = await request.post(`/api/items/${audioItem.id}/practice?skill=listening`);
  expect(startedListening.status(), await startedListening.text()).toBe(201);
  const listeningPlan = await request.get("/api/practice/today?skill=listening");
  expect(listeningPlan.ok()).toBeTruthy();
  const listeningTasks = await listeningPlan.json() as { tasks: PracticeTask[] };
  const listeningTask = listeningTasks.tasks.find((candidate) => candidate.item_id === audioItem.id);
  expect(listeningTask?.source_audio_url).toBeUndefined();
  expect(listeningTask?.task_type).toBe("listening_choice");
  const planResponse = await request.get("/api/practice/today?skill=reading");
  expect(planResponse.ok()).toBeTruthy();
  const plan = await planResponse.json() as { tasks: PracticeTask[] };
  const task = plan.tasks.find((candidate) => candidate.item_id === item.id
    && candidate.task_type === "reading_choice" && candidate.options?.length);
  expect(task, "隔离 QA 计划应提供至少一道阅读选择题").toBeTruthy();
  expect(task!.item_id).toBe(item.id);

  await page.addInitScript((session) => {
    const key = "learn-english-sync-session-v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(session));
  }, OFFLINE_PLAN_SESSION);
  const audioFetch = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.startsWith("/api/pronunciation-audio/") && response.ok();
  });
  await page.goto("/");
  await waitForPwaController(page);
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) return null;
    return fetch(link.href).then((response) => response.json());
  });
  expect(manifest?.display).toBe("standalone");
  expect(manifest?.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: "192x192", type: "image/png" }),
    expect.objectContaining({ sizes: "512x512", type: "image/png" }),
  ]));

  const listeningMode = page.getByRole("button", { name: /听力练习/ });
  await expect(listeningMode).toBeEnabled();
  await listeningMode.click();
  await expect(page.getByRole("button", { name: "播放", exact: true })).toBeVisible({ timeout: 15_000 });
  await audioFetch;
  const playPronunciation = page.getByRole("button", { name: "播放", exact: true });
  await expect(playPronunciation).toBeEnabled();
  await playPronunciation.click();
  await expect(page.getByRole("status").filter({ hasText: "正在播放发音" })).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("button", { name: /听力练习/ })).toBeVisible();
  await page.getByRole("button", { name: /听力练习/ }).click();
  await expect(page.getByRole("button", { name: "播放", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "播放", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "正在播放发音" })).toBeVisible();
  await page.getByRole("button", { name: "返回", exact: true }).click();

  await expect(page.getByRole("button", { name: /阅读练习/ })).toBeVisible();
  await page.getByRole("button", { name: /阅读练习/ }).click();
  const wrong = page.locator(".practice-answer-option").filter({ hasNotText: task!.correct_answer }).first();
  await expect(wrong).toBeVisible();
  await wrong.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".practice-submit-status")).toContainText("离线结果已保存在这台手机上");
  await expect(page.locator(".pwa-status")).toContainText("1 条练习已保存在手机");
  await dialog.getByRole("button", { name: "我记住了，继续", exact: true }).click();
  const retryAnswer = page.locator(".practice-answer-option").filter({ hasText: task!.correct_answer }).first();
  await expect(retryAnswer).toBeVisible();
  await retryAnswer.click();
  await expect(page.getByRole("dialog").locator(".practice-submit-status")).toContainText("离线结果已保存在这台手机上");
  await expect(page.locator(".pwa-status")).toContainText("2 条练习已保存在手机");

  await setQaSyncSession(page, OFFLINE_PLAN_OTHER_SESSION);
  await page.reload();
  await expect(page.locator(".pwa-status")).toContainText("另一个同步账户");
  await context.setOffline(false);
  await expect(page.locator(".pwa-status")).toContainText("另一个同步账户");
  await installUpdatedServiceWorker(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".pwa-status")).toContainText("另一个同步账户");
  await setQaSyncSession(page, OFFLINE_PLAN_SESSION);
  await page.reload();
  await expect(page.locator(".pwa-status")).toContainText("2 条练习已保存在手机");
  await context.setOffline(false);
  await expect(page.locator(".pwa-status")).toBeHidden({ timeout: 30_000 });

  const savedItem = await request.get(`/api/items/${task!.item_id}`);
  expect(savedItem.ok()).toBeTruthy();
  expect((await savedItem.json()).skills.reading).toBeGreaterThan(0);
  await waitForCloudAcknowledgement(request);
  const cloud = await (await request.get(`/__qa__/sync/cloud?account_id=${OFFLINE_PLAN_SESSION.user.id}`)).json() as { event_types: string[] };
  expect(cloud.event_types).toContain("practice.result.v1");
  const replicaResponse = await request.post("/__qa__/sync/replica/run", { data: { term: "kerning", account_id: OFFLINE_PLAN_SESSION.user.id, access_token: OFFLINE_PLAN_SESSION.access_token } });
  expect(replicaResponse.ok(), await replicaResponse.text()).toBeTruthy();
  const replica = await replicaResponse.json() as {
    sync: { received: number; applied: number };
    practice_progress: { score: number; review_count: number } | null;
    practice_result_count: number;
  };
  expect(replica.sync.received).toBeGreaterThan(0);
  expect(replica.sync.applied).toBeGreaterThan(0);
  expect(replica.practice_progress?.review_count, JSON.stringify(replica)).toBeGreaterThan(0);
  expect(replica.practice_result_count).toBeGreaterThan(0);
});

test("手机 PWA 的同步状态响应体超时后仍会自动提交离线练习", async ({ page, request, context }) => {
  test.setTimeout(75_000);
  await resetPwaQa(request);
  await bindQaSyncAccount(request, TIMEOUT_SYNC_SESSION);
  const created = await request.post("/api/items", {
    data: {
      text: "contrast",
      item_type: "word",
      meaning_zh: "对比度",
      priority: "recognize",
      practice_skills: ["reading"],
    },
  });
  expect(created.status()).toBe(201);
  const item = await created.json() as { id: string };
  const started = await request.post(`/api/items/${item.id}/practice?skill=reading`);
  expect(started.status(), await started.text()).toBe(201);
  const planResponse = await request.get("/api/practice/today?skill=reading");
  expect(planResponse.ok()).toBeTruthy();
  const plan = await planResponse.json() as { tasks: PracticeTask[] };
  const task = plan.tasks.find((candidate) => candidate.item_id === item.id && candidate.options?.length);
  expect(task).toBeTruthy();
  const cloudBefore = await (await request.get(`/__qa__/sync/cloud?account_id=${TIMEOUT_SYNC_SESSION.user.id}`)).json() as { event_count: number };

  await page.addInitScript((session) => {
    const key = "learn-english-sync-session-v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(session));
  }, TIMEOUT_SYNC_SESSION);
  await page.goto("/");
  await waitForPwaController(page);
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await expect(page.locator(".practice-answer-option").filter({ hasText: task!.correct_answer }).first()).toBeVisible();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await context.setOffline(true);
  await page.getByRole("button", { name: /阅读练习/ }).click();
  await expect(page.locator(".practice-answer-option").filter({ hasText: task!.correct_answer }).first()).toBeVisible();
  await page.locator(".practice-answer-option").filter({ hasNotText: task!.correct_answer }).first().click();
  await expect(page.getByRole("dialog").locator(".practice-submit-status")).toContainText("离线结果已保存在这台手机上");
  await expect(page.locator(".pwa-status")).toContainText("1 条练习已保存在手机");

  await pauseNextSyncStatusBody(page);
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => Boolean((window as typeof window & { __qaSyncStatusBodyPaused?: boolean }).__qaSyncStatusBodyPaused))).toBe(true);
  await expect(page.locator(".pwa-status")).toContainText("暂时无法确认同步账户", { timeout: 15_000 });
  await restoreQaFetch(page);
  await expect.poll(async () => {
    const response = await request.get(`/__qa__/sync/cloud?account_id=${TIMEOUT_SYNC_SESSION.user.id}`);
    return ((await response.json()) as { event_count: number }).event_count;
  }, { timeout: 35_000 }).toBeGreaterThan(cloudBefore.event_count);
  await waitForCloudAcknowledgement(request);

  const replicaResponse = await request.post("/__qa__/sync/replica/run", { data: { term: "contrast", account_id: TIMEOUT_SYNC_SESSION.user.id, access_token: TIMEOUT_SYNC_SESSION.access_token } });
  expect(replicaResponse.ok(), await replicaResponse.text()).toBeTruthy();
  const replica = await replicaResponse.json() as {
    sync: { received: number; applied: number };
    practice_result_count: number;
  };
  expect(replica.sync.received).toBeGreaterThan(0);
  expect(replica.sync.applied).toBeGreaterThan(0);
  expect(replica.practice_result_count).toBe(1);
});

test("手机 PWA 缓存课程知识卡，离线答题在重开后保留并于重连时同步", async ({ page, request, context }) => {
  await resetPwaQa(request);
  await bindQaSyncAccount(request, COURSE_SYNC_SESSION);
  const added = await request.post("/api/learning/course-tasks", {
    data: { course_id: "morphology", lesson_id: "prefix-un" },
  });
  expect(added.status()).toBe(201);
  const sessionResponse = await request.post("/api/learning/course-tasks/practice", { data: { include_offline_materials: true } });
  expect(sessionResponse.ok()).toBeTruthy();
  const session = await sessionResponse.json() as { tasks: { id: string; card_id: string; prompt: string; options: string[]; correct_answer: string }[] };
  expect(session.tasks.length).toBeGreaterThan(1);
  const first = session.tasks[0]!;
  const second = session.tasks[1]!;
  const wrongAnswer = first.options.find((option) => option !== first.correct_answer)!;

  await page.addInitScript((syncSession) => {
    const key = "learn-english-sync-session-v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(syncSession));
  }, COURSE_SYNC_SESSION);
  const courseWarmup = waitForCoursePracticeWarmup(page, "morphology");
  await page.goto("/");
  await waitForPwaController(page);
  await courseWarmup;
  await page.evaluate(() => {
    const qaWindow = window as typeof window & {
      __qaPauseNextCoursePractice?: boolean;
      __qaCoursePracticePaused?: boolean;
      __qaReleaseCoursePractice?: () => void;
      __qaPauseNextCourseSubmit?: boolean;
      __qaCourseSubmitPaused?: boolean;
      __qaReleaseCourseSubmit?: () => void;
    };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      const url = new URL(rawUrl, window.location.origin);
      if (url.pathname === "/api/learning/course-tasks/practice" && qaWindow.__qaPauseNextCoursePractice) {
        qaWindow.__qaPauseNextCoursePractice = false;
        qaWindow.__qaCoursePracticePaused = true;
        await new Promise<void>((resolve) => { qaWindow.__qaReleaseCoursePractice = resolve; });
      }
      if (/^\/api\/learning\/course-tasks\/practice\/[^/]+\/submit$/.test(url.pathname) && qaWindow.__qaPauseNextCourseSubmit) {
        qaWindow.__qaPauseNextCourseSubmit = false;
        qaWindow.__qaCourseSubmitPaused = true;
        await new Promise<void>((resolve) => { qaWindow.__qaReleaseCourseSubmit = resolve; });
      }
      return originalFetch(input, init);
    };
  });
  const courseMode = page.getByRole("button", { name: /^课程练习，/ });
  await expect(courseMode).toBeEnabled();
  await page.evaluate(() => { (window as typeof window & { __qaPauseNextCoursePractice?: boolean }).__qaPauseNextCoursePractice = true; });
  await courseMode.click();
  await expect.poll(() => page.evaluate(() => Boolean((window as typeof window & { __qaCoursePracticePaused?: boolean }).__qaCoursePracticePaused))).toBe(true);
  await setQaSyncSession(page, COURSE_OTHER_SESSION);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("learn-english-sync-session-v1") || "{}").user?.id)).toBe(COURSE_OTHER_SESSION.user.id);
  await expect(page.getByRole("alert")).toContainText("同步账户已切换");
  await expect(page.locator(".course-memory-prompt")).toHaveCount(0);
  await page.evaluate(() => (window as typeof window & { __qaReleaseCoursePractice?: () => void }).__qaReleaseCoursePractice?.());
  await expect(page.locator(".course-memory-prompt")).toHaveCount(0);

  await context.setOffline(true);
  await page.reload();
  await waitForPwaController(page);
  await expect(courseMode).toBeVisible();
  await courseMode.click();
  await expect(page.locator(".course-memory-prompt")).toHaveCount(0);
  await expect(page.getByRole("alert")).toBeVisible();

  await context.setOffline(false);
  await page.getByRole("button", { name: "重新载入练习" }).click();
  await expect(page.locator(".course-memory-prompt")).toHaveText(first.prompt);
  await context.setOffline(true);
  await page.reload();
  await waitForPwaController(page);
  await expect(courseMode).toBeVisible();
  await courseMode.click();
  await expect(page.locator(".course-memory-prompt")).toHaveCount(0);
  await expect(page.getByRole("alert")).toBeVisible();

  await setQaSyncSession(page, COURSE_SYNC_SESSION);
  await page.getByRole("button", { name: "重新载入练习" }).click();
  await expect(page.locator(".course-memory-prompt")).toHaveText(first.prompt);
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await page.evaluate(() => {
    const qaWindow = window as typeof window & {
      __qaPauseNextCourseSubmit?: boolean;
      __qaCourseSubmitPaused?: boolean;
      __qaReleaseCourseSubmit?: () => void;
    };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input);
      if (/^\/api\/learning\/course-tasks\/practice\/[^/]+\/submit$/.test(new URL(rawUrl, window.location.origin).pathname) && qaWindow.__qaPauseNextCourseSubmit) {
        qaWindow.__qaPauseNextCourseSubmit = false;
        qaWindow.__qaCourseSubmitPaused = true;
        await new Promise<void>((resolve) => { qaWindow.__qaReleaseCourseSubmit = resolve; });
      }
      return originalFetch(input, init);
    };
  });

  const options = page.getByRole("group", { name: "课程题目选项" });
  await page.evaluate(() => { (window as typeof window & { __qaPauseNextCourseSubmit?: boolean }).__qaPauseNextCourseSubmit = true; });
  await options.getByText(wrongAnswer, { exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as typeof window & { __qaCourseSubmitPaused?: boolean }).__qaCourseSubmitPaused))).toBe(true);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await setQaSyncSession(page, COURSE_OTHER_SESSION);
  await page.evaluate(() => (window as typeof window & { __qaReleaseCourseSubmit?: () => void }).__qaReleaseCourseSubmit?.());
  await expect(page.getByRole("alert")).toContainText("同步账户已切换");
  await expect(page.locator(".course-memory-feedback")).toHaveCount(0);
  await expect(page.locator(".pwa-status")).not.toContainText("条练习已保存在手机");

  await context.setOffline(false);
  await setQaSyncSession(page, COURSE_SYNC_SESSION);
  await page.getByRole("button", { name: "重新载入练习" }).click();
  await expect(page.locator(".course-memory-prompt")).toHaveText(first.prompt);

  await context.setOffline(true);
  await options.getByText(wrongAnswer, { exact: true }).click();
  await expect(page.locator(".course-memory-feedback [role='status']")).toContainText("已保存在本机，联网后同步");
  await expect(page.locator(".pwa-status")).toContainText("1 条练习已保存在手机");

  await page.reload();
  await setQaSyncSession(page, COURSE_OTHER_SESSION);
  await page.reload();
  await page.getByRole("button", { name: /^课程练习，/ }).click();
  await expect(page.locator(".course-memory-prompt")).toHaveCount(0);
  await expect(page.getByRole("alert")).toBeVisible();
  await setQaSyncSession(page, COURSE_SYNC_SESSION);
  await page.getByRole("button", { name: "重新载入练习" }).click();
  await expect(page.locator(".course-memory-prompt")).toHaveText(first.prompt);
  await expect(page.getByRole("region", { name: "知识点讲解" })).toContainText("再记一遍");
  await expect(page.locator(".course-memory-feedback [role='status']")).toContainText("已保存在本机，联网后同步");
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect(page.locator(".course-memory-prompt")).toHaveText(second.prompt);
  await page.getByRole("group", { name: "课程题目选项" }).getByText(second.correct_answer, { exact: true }).click();
  await expect(page.locator(".course-memory-feedback [role='status']")).toContainText("答对了");
  await expect(page.locator(".pwa-status")).toContainText("2 条练习已保存在手机");

  await context.setOffline(false);
  await expect.poll(async () => {
    const response = await request.get("/api/learning/course-tasks");
    return (await response.json()).completed_card_count as number;
  }, { timeout: 30_000 }).toBe(1);

  const saved = await (await request.get("/api/learning/course-tasks")).json();
  expect(saved.completed_card_count).toBe(1);
  expect(saved.pending_card_count).toBeGreaterThan(0);
  await waitForCloudAcknowledgement(request);
  const cloud = await (await request.get(`/__qa__/sync/cloud?account_id=${COURSE_SYNC_SESSION.user.id}`)).json() as { event_types: string[] };
  expect(cloud.event_types).toContain("course.result.v1");
  const replicaResponse = await request.post("/__qa__/sync/replica/run", { data: { account_id: COURSE_SYNC_SESSION.user.id, access_token: COURSE_SYNC_SESSION.access_token } });
  expect(replicaResponse.ok(), await replicaResponse.text()).toBeTruthy();
  const replica = await replicaResponse.json() as {
    sync: { received: number; applied: number };
    completed_course_cards: number;
  };
  expect(replica.sync.received).toBeGreaterThan(0);
  expect(replica.sync.applied).toBeGreaterThan(0);
  expect(replica.completed_course_cards).toBeGreaterThan(0);
});
