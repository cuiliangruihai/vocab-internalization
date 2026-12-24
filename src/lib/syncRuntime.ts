import { notifyDataMutation, subscribeDataMutation } from "./dataEvents";
import { getSyncSession, subscribeSyncSession, syncRequest } from "./syncSession";

export type SyncRuntimeState = {
  phase: "signed-out" | "checking" | "needs-setup" | "syncing" | "ready" | "offline" | "error";
  message: string;
  pendingEvents: number;
  unmatchedEvents: number;
  lastSyncedAt: string | null;
};

const listeners = new Set<(state: SyncRuntimeState) => void>();
let state: SyncRuntimeState = {
  phase: "signed-out", message: "尚未登录", pendingEvents: 0, unmatchedEvents: 0, lastSyncedAt: null,
};
let running: Promise<void> | null = null;
let scheduleId = 0;
let pendingSyncDelay: number | null = null;
let started = false;
let cleanup: (() => void) | null = null;
let bootstrapCheckedAccountId: string | null = null;

function updateState(next: Partial<SyncRuntimeState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener(state);
}

export function getSyncRuntimeState() {
  return state;
}

export function subscribeSyncRuntime(listener: (state: SyncRuntimeState) => void) {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

function scheduleSync(delay = 1_500) {
  window.clearTimeout(scheduleId);
  if (!getSyncSession() || state.phase === "needs-setup") return;
  if (running) {
    pendingSyncDelay = pendingSyncDelay === null ? delay : Math.min(pendingSyncDelay, delay);
    return;
  }
  scheduleId = window.setTimeout(() => { void runSyncNow(); }, delay);
}

async function inspectLocalState() {
  const accountId = getSyncSession()?.user.id;
  if (!accountId) {
    bootstrapCheckedAccountId = null;
    updateState({ phase: "signed-out", message: "尚未登录" });
    return;
  }
  bootstrapCheckedAccountId = null;
  updateState({ phase: "checking", message: "正在检查同步状态" });
  try {
    const result = await syncRequest<{
      configured: boolean;
      account_id: string | null;
      bootstrapped: boolean;
      preview: { pending_events: number };
    }>("/status", {}, false);
    if (getSyncSession()?.user.id !== accountId) return;
    if (!result.configured) {
      updateState({ phase: "error", message: "本机尚未配置同步服务" });
      return;
    }
    if (result.account_id && result.account_id !== accountId) {
      updateState({ phase: "error", message: "这台设备已绑定另一个同步账户" });
      return;
    }
    if (!result.bootstrapped) {
      updateState({ phase: "needs-setup", message: "请先查看本机进度，再开始首次同步", pendingEvents: result.preview.pending_events });
      return;
    }
    bootstrapCheckedAccountId = accountId;
    await runSyncNow();
  } catch (error) {
    if (getSyncSession()?.user.id !== accountId) return;
    updateState({ phase: "error", message: error instanceof Error ? error.message : "同步状态检查失败" });
  }
}

export async function runSyncNow(allowFirstSync = false) {
  const accountId = getSyncSession()?.user.id;
  if (!accountId) {
    bootstrapCheckedAccountId = null;
    updateState({ phase: "signed-out", message: "尚未登录" });
    return;
  }
  if (!allowFirstSync && bootstrapCheckedAccountId !== accountId) {
    if (state.phase !== "checking") void inspectLocalState();
    return;
  }
  if (state.phase === "needs-setup" && !allowFirstSync) return;
  if (running) {
    pendingSyncDelay = pendingSyncDelay === null ? 0 : Math.min(pendingSyncDelay, 0);
    return running;
  }
  running = (async () => {
    updateState({ phase: "syncing", message: "正在同步学习进度" });
    try {
      const result = await syncRequest<{
        uploaded: number;
        received: number;
        pending_events: number;
        unmatched_events: number;
        has_more: boolean;
        bootstrapped_now: boolean;
      }>("/run", { method: "POST" });
      if (getSyncSession()?.user.id !== accountId) return;
      bootstrapCheckedAccountId = accountId;
      const message = result.unmatched_events
        ? `已同步，${result.unmatched_events} 条记录等待本机学习项或公共词库`
        : result.has_more
          ? "已同步一部分，稍后继续"
          : "学习进度已同步";
      updateState({
        phase: result.has_more ? "syncing" : "ready",
        message,
        pendingEvents: result.pending_events,
        unmatchedEvents: result.unmatched_events,
        lastSyncedAt: new Date().toISOString(),
      });
      notifyDataMutation("sync");
      if (result.has_more) scheduleSync(2_000);
    } catch (error) {
      if (getSyncSession()?.user.id !== accountId) return;
      const message = error instanceof Error ? error.message : "同步失败，请稍后重试";
      updateState({
        phase: navigator.onLine ? "error" : "offline",
        message: navigator.onLine ? message : "当前离线，学习记录已保存在本机",
      });
    } finally {
      running = null;
      if (pendingSyncDelay !== null) {
        const delay = pendingSyncDelay;
        pendingSyncDelay = null;
        scheduleSync(delay);
      }
    }
  })();
  return running;
}

export function startSyncRuntime() {
  if (started) return cleanup ?? (() => {});
  started = true;
  const onOnline = () => scheduleSync(0);
  const unsubscribeSession = subscribeSyncSession(() => { void inspectLocalState(); });
  const unsubscribeMutation = subscribeDataMutation(source => {
    if (source === "local") scheduleSync();
  });
  const interval = window.setInterval(() => scheduleSync(0), 60_000);
  window.addEventListener("online", onOnline);
  void inspectLocalState();
  cleanup = () => {
    started = false;
    window.clearTimeout(scheduleId);
    window.clearInterval(interval);
    window.removeEventListener("online", onOnline);
    unsubscribeSession();
    unsubscribeMutation();
    cleanup = null;
  };
  return cleanup;
}
