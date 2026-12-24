import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncRuntimeState } from "../../src/lib/syncRuntime";
import type { SyncSession } from "../../src/lib/syncSession";

const SESSION_A: SyncSession = {
  access_token: "tok-a",
  refresh_token: "ref-a",
  user: { id: "acc-a", email: "a@example.test" },
};

async function loadFreshSyncRuntime() {
  vi.resetModules();
  const dataEvents = await import("../../src/lib/dataEvents");
  const syncSession = await import("../../src/lib/syncSession");
  const syncRuntime = await import("../../src/lib/syncRuntime");
  return { dataEvents, syncSession, syncRuntime };
}

describe("syncRuntime", () => {
  const originalOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    if (originalOnline) {
      Object.defineProperty(navigator, "onLine", originalOnline);
    }
  });

  it("transitions to needs-setup when signed in but local sync has not been bootstrapped", async () => {
    const { syncSession, syncRuntime } = await loadFreshSyncRuntime();
    syncSession.saveSyncSession(SESSION_A);

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/sync/status") {
        return new Response(
          JSON.stringify({
            configured: true,
            account_id: null,
            bootstrapped: false,
            preview: { pending_events: 7 },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected request to ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const states: SyncRuntimeState[] = [];
    const unsub = syncRuntime.subscribeSyncRuntime((s) => states.push(s));
    const stop = syncRuntime.startSyncRuntime();
    try {
      await vi.waitFor(() => {
        expect(syncRuntime.getSyncRuntimeState().phase).toBe("needs-setup");
      });
      expect(syncRuntime.getSyncRuntimeState().pendingEvents).toBe(7);

      // Ordinary runSyncNow without allowFirstSync re-checks /status and stays in needs-setup without calling /run
      await syncRuntime.runSyncNow(false);
      await vi.waitFor(() => {
        expect(syncRuntime.getSyncRuntimeState().phase).toBe("needs-setup");
      });
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/sync/run")).toBe(false);
    } finally {
      stop();
      unsub();
    }
  });

  it("reports configuration and bound-account mismatch errors from /status", async () => {
    const { syncSession, syncRuntime } = await loadFreshSyncRuntime();
    syncSession.saveSyncSession(SESSION_A);

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ configured: false, account_id: null, bootstrapped: false, preview: { pending_events: 0 } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ configured: true, account_id: "other-acc", bootstrapped: true, preview: { pending_events: 0 } }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const stop = syncRuntime.startSyncRuntime();
    try {
      await vi.waitFor(() => {
        expect(syncRuntime.getSyncRuntimeState()).toMatchObject({
          phase: "error",
          message: "本机尚未配置同步服务",
        });
      });

      syncSession.saveSyncSession({ ...SESSION_A, access_token: "tok-a2" });
      await vi.waitFor(() => {
        expect(syncRuntime.getSyncRuntimeState()).toMatchObject({
          phase: "error",
          message: "这台设备已绑定另一个同步账户",
        });
      });
    } finally {
      stop();
    }
  });

  it("bootstraps into syncing/ready, continues when has_more is true, and schedules debounced sync on local mutations", async () => {
    const { dataEvents, syncSession, syncRuntime } = await loadFreshSyncRuntime();
    syncSession.saveSyncSession(SESSION_A);

    let runCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/sync/status") {
        return new Response(
          JSON.stringify({ configured: true, account_id: "acc-a", bootstrapped: true, preview: { pending_events: 2 } }),
          { status: 200 },
        );
      }
      if (url === "/api/sync/run") {
        runCalls += 1;
        if (runCalls === 1) {
          return new Response(
            JSON.stringify({ uploaded: 1, received: 1, pending_events: 1, unmatched_events: 0, has_more: true, bootstrapped_now: false }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ uploaded: 1, received: 0, pending_events: 0, unmatched_events: 2, has_more: false, bootstrapped_now: false }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const receivedMutations: string[] = [];
    const unsubMutation = dataEvents.subscribeDataMutation((source) => receivedMutations.push(source));
    const stop = syncRuntime.startSyncRuntime();
    try {
      // First /run returns has_more: true -> stays in syncing and schedules follow-up at 2000ms
      await vi.waitFor(() => expect(runCalls).toBe(1));
      expect(syncRuntime.getSyncRuntimeState()).toMatchObject({
        phase: "syncing",
        message: "已同步一部分，稍后继续",
        pendingEvents: 1,
      });
      expect(receivedMutations).toEqual(["sync"]);

      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(runCalls).toBe(2));
      expect(syncRuntime.getSyncRuntimeState()).toMatchObject({
        phase: "ready",
        message: "已同步，2 条记录等待本机学习项或公共词库",
        pendingEvents: 0,
        unmatchedEvents: 2,
      });
      expect(syncRuntime.getSyncRuntimeState().lastSyncedAt).toBeTruthy();

      // Local data mutation triggers debounced sync after 1500ms; "sync" mutation must NOT loop
      dataEvents.notifyDataMutation("local");
      await vi.advanceTimersByTimeAsync(1_499);
      expect(runCalls).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(runCalls).toBe(3));
    } finally {
      stop();
      unsubMutation();
    }
  });

  it("marks state as offline when /run fails while offline, and retries immediately on online event", async () => {
    const { syncSession, syncRuntime } = await loadFreshSyncRuntime();
    syncSession.saveSyncSession(SESSION_A);

    let failRun = true;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/sync/status") {
        return new Response(
          JSON.stringify({ configured: true, account_id: "acc-a", bootstrapped: true, preview: { pending_events: 0 } }),
          { status: 200 },
        );
      }
      if (failRun) {
        Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
        throw new TypeError("network lost");
      }
      return new Response(
        JSON.stringify({ uploaded: 0, received: 0, pending_events: 0, unmatched_events: 0, has_more: false, bootstrapped_now: false }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const stop = syncRuntime.startSyncRuntime();
    try {
      await vi.waitFor(() => {
        expect(syncRuntime.getSyncRuntimeState()).toMatchObject({
          phase: "offline",
          message: "当前离线，学习记录已保存在本机",
        });
      });

      failRun = false;
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(0);

      await vi.waitFor(() => {
        expect(syncRuntime.getSyncRuntimeState()).toMatchObject({
          phase: "ready",
          message: "学习进度已同步",
        });
      });
    } finally {
      stop();
    }
  });

  it("re-runs cleanly after signing out and handles allowFirstSync directly", async () => {
    const { syncSession, syncRuntime } = await loadFreshSyncRuntime();
    const stop = syncRuntime.startSyncRuntime();
    try {
      expect(syncRuntime.getSyncRuntimeState().phase).toBe("signed-out");
      await syncRuntime.runSyncNow(true);
      expect(syncRuntime.getSyncRuntimeState().phase).toBe("signed-out");

      // Starting twice returns the same cleanup function without duplicating listeners
      const stopAgain = syncRuntime.startSyncRuntime();
      expect(stopAgain).toBe(stop);

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({ uploaded: 3, received: 0, pending_events: 0, unmatched_events: 0, has_more: false, bootstrapped_now: true }),
            { status: 200 },
          ),
        ),
      );
      window.localStorage.setItem("learn-english-sync-session-v1", JSON.stringify(SESSION_A));
      await syncRuntime.runSyncNow(true);
      expect(syncRuntime.getSyncRuntimeState().phase).toBe("ready");

      syncSession.clearSyncSession();
      await vi.waitFor(() => expect(syncRuntime.getSyncRuntimeState().phase).toBe("signed-out"));
    } finally {
      stop();
    }
  });
});
