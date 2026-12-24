import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeDataMutation } from "../../src/lib/dataEvents";
import { checkDesktopNetwork } from "../../src/lib/desktopNetwork";

const pwaMocks = vi.hoisted(() => ({
  cacheCoursePracticeSession: vi.fn(),
  enqueueOfflinePractice: vi.fn(),
  enqueueOfflineCoursePractice: vi.fn(),
  completePwaLocalRetry: vi.fn(),
  isPwaRuntimeEnabled: vi.fn(() => false),
  mergeOfflinePracticeTasks: vi.fn(async (_path: string, value: unknown) => value),
  resolvePwaPracticePath: vi.fn(async (path: string) => path),
}));

const syncMocks = vi.hoisted(() => ({
  getSyncSession: vi.fn<() => { user: { id: string } } | null>(() => null),
}));

vi.mock("../../src/lib/pwaRuntime", () => pwaMocks);
vi.mock("../../src/lib/syncSession", () => syncMocks);

import { request, requestBlob, upload } from "../../src/api/client";
import type { CoursePracticeSession, CoursePracticeSnapshot, OfflineCoursePracticeCard, PracticeTask } from "../../src/types";

describe("desktopNetwork", () => {
  const originalOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");

  afterEach(() => {
    delete window.vocabDesktop;
    if (originalOnline) {
      Object.defineProperty(navigator, "onLine", originalOnline);
    }
  });

  it("blocks offline non-GET requests to network-required endpoints only in desktop mode", () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    // Non-desktop mode never throws
    expect(() => checkDesktopNetwork("/agent/chat", "POST")).not.toThrow();

    window.vocabDesktop = {} as Window["vocabDesktop"];
    expect(() => checkDesktopNetwork("/agent/chat", "GET")).not.toThrow();
    expect(() => checkDesktopNetwork("/items", "POST")).not.toThrow();
    expect(() => checkDesktopNetwork("/agent/chat", "POST")).toThrow("此功能需要网络");
    expect(() => checkDesktopNetwork("/wordbook/enrich", "POST")).toThrow("此功能需要网络");
    expect(() => checkDesktopNetwork("/reading/import-url", "POST")).toThrow("此功能需要网络");
    expect(() => checkDesktopNetwork("/reading/explain", "POST")).toThrow("此功能需要网络");
    expect(() => checkDesktopNetwork("/reading/articles/abc-1/enrich", "POST")).toThrow("此功能需要网络");

    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    expect(() => checkDesktopNetwork("/agent/chat", "POST")).not.toThrow();
  });
});

describe("api/client", () => {
  const originalOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");

  beforeEach(() => {
    vi.useRealTimers();
    delete window.vocabDesktop;
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    pwaMocks.isPwaRuntimeEnabled.mockReturnValue(false);
    pwaMocks.resolvePwaPracticePath.mockImplementation(async (path: string) => path);
    pwaMocks.mergeOfflinePracticeTasks.mockImplementation(async (_path: string, value: unknown) => value);
    pwaMocks.cacheCoursePracticeSession.mockResolvedValue(true);
    pwaMocks.completePwaLocalRetry.mockResolvedValue(undefined);
    syncMocks.getSyncSession.mockReturnValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    delete window.vocabDesktop;
    if (originalOnline) {
      Object.defineProperty(navigator, "onLine", originalOnline);
    }
  });

  it("sends JSON headers, parses responses, handles 204, and fires data mutation events selectively", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ matched: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ synced: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const mutations: string[] = [];
    const unsubscribe = subscribeDataMutation((source) => mutations.push(source));

    try {
      expect(await request<{ ok: boolean }>("/items")).toEqual({ ok: true });
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "/api/items",
        expect.objectContaining({
          headers: { "Content-Type": "application/json" },
          signal: expect.any(AbortSignal),
        }),
      );
      expect(mutations).toEqual([]);

      expect(await request<void>("/items/1", { method: "DELETE" })).toBeUndefined();
      expect(mutations).toEqual(["local"]);

      // Excluded mutation endpoints: /items/matches and /sync/*
      await request("/items/matches", { method: "POST", body: "{}" });
      await request("/sync/run", { method: "POST" });
      expect(mutations).toEqual(["local"]);
    } finally {
      unsubscribe();
    }
  });

  it("extracts detail, error, and fallback messages from non-OK responses", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "词条不存在" }), { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "参数错误" }), { status: 400 }))
      .mockResolvedValueOnce(new Response("plain-error", { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(request("/items/missing")).rejects.toThrow("词条不存在");
    await expect(request("/items/bad")).rejects.toThrow("参数错误");
    await expect(request("/items/broken")).rejects.toThrow("请求失败");
  });

  it("aborts timed-out requests with a timeout error while propagating caller-initiated AbortError", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetchMock);

    const timedOut = request("/slow", { timeoutMs: 250 });
    const timedOutAssertion = expect(timedOut).rejects.toThrow("请求超时，请稍后重试");
    await vi.advanceTimersByTimeAsync(250);
    await timedOutAssertion;

    const external = new AbortController();
    const cancelled = request("/cancel-me", { signal: external.signal, timeoutMs: 5_000 });
    external.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  });

  it("maps network failures differently for web vs desktop runtime", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(request("/items")).rejects.toThrow("无法连接后端服务，请确认项目正在运行");

    window.vocabDesktop = {} as Window["vocabDesktop"];
    await expect(request("/items")).rejects.toThrow("本地学习服务暂不可用，请重启应用");
  });

  it("enqueues offline practice submissions in PWA mode on network failure and completes retries on success", async () => {
    pwaMocks.isPwaRuntimeEnabled.mockReturnValue(true);
    pwaMocks.resolvePwaPracticePath.mockResolvedValue("/practice/task-resolved/submit");
    pwaMocks.enqueueOfflinePractice.mockResolvedValue({ correct: true, offline_pending: true });

    const task: PracticeTask = {
      id: "task-1",
      item_id: "item-1",
      skill: "reading",
      task_type: "reading_choice",
      prompt: "p",
      correct_answer: "ans",
      options: ["ans", "other"],
    };

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const queued = await request("/practice/task-1/submit", {
      method: "POST",
      body: JSON.stringify({ user_answer: "ans" }),
      offlinePracticeTask: task,
    });
    expect(queued).toEqual({ correct: true, offline_pending: true });
    expect(pwaMocks.enqueueOfflinePractice).toHaveBeenCalledWith(task, { user_answer: "ans" });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ correct: true }), { status: 200 })));
    await request("/practice/task-1/submit", {
      method: "POST",
      body: JSON.stringify({ user_answer: "ans" }),
      offlinePracticeTask: task,
    });
    expect(pwaMocks.completePwaLocalRetry).toHaveBeenCalledWith("task-1");
  });

  it("caches course practice sessions and guards offline course submissions against account switches", async () => {
    pwaMocks.isPwaRuntimeEnabled.mockReturnValue(true);
    syncMocks.getSyncSession.mockReturnValue({ user: { id: "user-1" } });

    const sessionPayload = { course_id: "phonics", cards: [] } as unknown as CoursePracticeSession;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(sessionPayload), { status: 200 })));
    await request("/learning/course-tasks/practice", {
      method: "POST",
      body: JSON.stringify({ course_id: "phonics" }),
    });
    expect(pwaMocks.cacheCoursePracticeSession).toHaveBeenCalledWith(sessionPayload, "phonics", "user-1");

    // Account changes mid-flight on course practice load
    vi.stubGlobal("fetch", vi.fn(async () => {
      syncMocks.getSyncSession.mockReturnValue({ user: { id: "user-2" } });
      return new Response(JSON.stringify(sessionPayload), { status: 200 });
    }));
    await expect(
      request("/learning/course-tasks/practice", { method: "POST", body: JSON.stringify({ course_id: "phonics" }) }),
    ).rejects.toThrow("同步账户已切换，请重新载入课程练习");

    // Offline course answer submission checks account match and non-empty answer
    const offlineCard = {
      id: "c1",
      card_id: "card-1",
      course_id: "phonics",
      course_title: "Phonics",
      lesson_id: "l1",
      prompt: "q",
      options: ["A", "B"],
      title: "t",
      study_hint: "h",
      is_new: false,
      correct_answer: "A",
      explanation: "exp",
      examples: ["ex"],
    } satisfies OfflineCoursePracticeCard;
    const snapshot = { session: sessionPayload, courseId: "phonics", accountId: "user-2" } as unknown as CoursePracticeSnapshot;

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(
      request("/learning/course-tasks/c1/submit", {
        method: "POST",
        body: JSON.stringify({ user_answer: "A" }),
        offlineCourseTask: offlineCard,
        offlineCourseSnapshot: snapshot,
        offlineCourseAccountId: "user-1",
      }),
    ).rejects.toThrow("同步账户已切换，请重新载入课程练习后作答");

    await expect(
      request("/learning/course-tasks/c1/submit", {
        method: "POST",
        body: JSON.stringify({}),
        offlineCourseTask: offlineCard,
        offlineCourseSnapshot: snapshot,
        offlineCourseAccountId: "user-2",
      }),
    ).rejects.toThrow("请选择课程题目中的答案");

    pwaMocks.enqueueOfflineCoursePractice.mockResolvedValue({ correct: true });
    const offlineResult = await request("/learning/course-tasks/c1/submit", {
      method: "POST",
      body: JSON.stringify({ user_answer: "A" }),
      offlineCourseTask: offlineCard,
      offlineCourseSnapshot: snapshot,
      offlineCourseAccountId: "user-2",
    });
    expect(offlineResult).toEqual({ correct: true });
    expect(pwaMocks.enqueueOfflineCoursePractice).toHaveBeenCalledWith(offlineCard, "A", snapshot, "user-2");
  });

  it("requestBlob returns Blob data and maps timeout, network, and HTTP errors", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("audio-bytes", { status: 200, headers: { "Content-Type": "audio/mpeg" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "音频缺失" }), { status: 404 }))
      .mockRejectedValueOnce(new TypeError("network down"));
    vi.stubGlobal("fetch", fetchMock);

    const blob = await requestBlob("/pronunciation-audio/1");
    expect(blob.size).toBe("audio-bytes".length);
    await expect(requestBlob("/pronunciation-audio/missing")).rejects.toThrow("音频缺失");
    await expect(requestBlob("/pronunciation-audio/down")).rejects.toThrow("无法连接后端服务");

    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_r, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      })),
    );
    const timeoutReq = requestBlob("/pronunciation-audio/slow", { timeoutMs: 100 });
    const timeoutExpect = expect(timeoutReq).rejects.toThrow("请求超时，请稍后重试");
    await vi.advanceTimersByTimeAsync(100);
    await timeoutExpect;
  });

  it("upload sends FormData via POST, emits data mutation on success, and maps errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "exam-1" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "格式不支持" }), { status: 422 }))
      .mockRejectedValueOnce(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);

    const mutations: string[] = [];
    const unsub = subscribeDataMutation((s) => mutations.push(s));
    try {
      const form = new FormData();
      form.append("file", new Blob(["pdf"]), "exam.pdf");
      expect(await upload<{ id: string }>("/exams/import", form)).toEqual({ id: "exam-1" });
      expect(mutations).toEqual(["local"]);

      await expect(upload("/exams/import", form)).rejects.toThrow("格式不支持");
      await expect(upload("/exams/import", form)).rejects.toThrow("无法连接后端服务");
    } finally {
      unsub();
    }
  });
});
