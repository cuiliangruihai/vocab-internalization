export type SyncUser = { id: string; email: string };

export type SyncSession = {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  user: SyncUser;
};

const STORAGE_KEY = "learn-english-sync-session-v1";
const SESSION_EVENT = "learn-english-sync-session-changed";

export function getSyncSession(): SyncSession | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (!value) return null;
    const session = JSON.parse(value) as SyncSession;
    return session.access_token && session.refresh_token && session.user?.id ? session : null;
  } catch {
    return null;
  }
}

export function saveSyncSession(session: SyncSession) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  window.dispatchEvent(new Event(SESSION_EVENT));
}

export function clearSyncSession() {
  window.localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(SESSION_EVENT));
}

export function subscribeSyncSession(listener: () => void) {
  window.addEventListener(SESSION_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(SESSION_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

async function rawRequest<T>(path: string, options: RequestInit, accessToken: string | null): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type") && options.body) headers.set("Content-Type", "application/json");
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  let response: Response;
  try {
    response = await fetch(`/api/sync${path}`, { ...options, headers, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error("同步服务暂不可用，请检查网络后重试");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.detail || "同步请求失败") as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export async function syncRequest<T>(path: string, options: RequestInit = {}, authenticated = true): Promise<T> {
  const session = authenticated ? getSyncSession() : null;
  try {
    return await rawRequest<T>(path, options, session?.access_token ?? null);
  } catch (error) {
    const status = (error as Error & { status?: number }).status;
    if (!authenticated || !session?.refresh_token || status !== 401 || path === "/refresh") throw error;
    try {
      const refreshed = await rawRequest<SyncSession>(
        "/refresh",
        { method: "POST", body: JSON.stringify({ refresh_token: session.refresh_token }) },
        null,
      );
      if (!refreshed.access_token || !refreshed.refresh_token) throw new Error("登录状态已过期，请重新登录");
      saveSyncSession({ ...refreshed, user: refreshed.user ?? session.user });
      return await rawRequest<T>(path, options, refreshed.access_token);
    } catch (refreshError) {
      clearSyncSession();
      throw refreshError;
    }
  }
}
