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
let started = false;
let cleanup: (() => void) | null = null;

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
  if (!getSyncSession() || running || state.phase === "needs-setup" || state.phase === "syncing") return;
  scheduleId = window.setTimeout(() => { void runSyncNow(); }, delay);
}

async function inspectLocalState() {
  if (!getSyncSession()) {
    updateState({ phase: "signed-out", message: "尚未登录" });
    return;
  }
  updateState({ phase: "checking", message: "正在检查同步状态" });
  try {
    const result = await syncRequest<{
      configured: boolean;
      account_id: string | null;
      bootstrapped: boolean;
      preview: { pending_events: number };
    }>("/status", {}, false);
    if (!result.configured) {
      updateState({ phase: "error", message: "本机尚未配置同步服务" });
      return;
    }
    if (!result.bootstrapped) {
      updateState({ phase: "needs-setup", message: "请先查看本机进度，再开始首次同步", pendingEvents: result.preview.pending_events });
      return;
    }
    await runSyncNow();
  } catch (error) {
    updateState({ phase: "error", message: error instanceof Error ? error.message : "同步状态检查失败" });
  }
}

export async function runSyncNow(allowFirstSync = false) {
  if (!getSyncSession()) {
    updateState({ phase: "signed-out", message: "尚未登录" });
    return;
  }
  if (state.phase === "needs-setup" && !allowFirstSync) return;
  if (running) return running;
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
      const message = result.unmatched_events
        ? `已同步，${result.unmatched_events} 条记录等待对应公共词库`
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
      notifyDataMutation();
      if (result.has_more) scheduleSync(2_000);
    } catch (error) {
      const message = error instanceof Error ? error.message : "同步失败，请稍后重试";
      updateState({
        phase: navigator.onLine ? "error" : "offline",
        message: navigator.onLine ? message : "当前离线，学习记录已保存在本机",
      });
    } finally {
      running = null;
    }
  })();
  return running;
}

export function startSyncRuntime() {
  if (started) return cleanup ?? (() => {});
  started = true;
  const onOnline = () => scheduleSync(0);
  const unsubscribeSession = subscribeSyncSession(() => { void inspectLocalState(); });
  const unsubscribeMutation = subscribeDataMutation(() => scheduleSync());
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
