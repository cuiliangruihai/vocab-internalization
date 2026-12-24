type HostedIdentity = Readonly<{ learnerId: string; email: string; owner: boolean }>;

declare global {
  interface Window {
    __VOCAB_HOSTED__?: HostedIdentity;
  }
}

export const isHosted = typeof window !== "undefined" && "__VOCAB_HOSTED__" in window;
const injected = isHosted ? window.__VOCAB_HOSTED__ : undefined;
const identity = injected && /^[0-9a-f]{32}$/.test(injected.learnerId) ? Object.freeze({ ...injected }) : null;
const hostedRequests = new AbortController();
export const hostedSessionCheckEvent = "vocab-hosted-session-check";

export const learnerStorage = {
  getItem(key: string) {
    if (!isHosted) return window.localStorage.getItem(key);
    if (!identity || hostedRequests.signal.aborted) return null;
    try { return window.localStorage.getItem(`vocab-hosted:${identity.learnerId}:${key}`); } catch { return null; }
  },
  setItem(key: string, value: string) {
    if (!isHosted) return window.localStorage.setItem(key, value);
    if (!identity || hostedRequests.signal.aborted) return;
    try { window.localStorage.setItem(`vocab-hosted:${identity.learnerId}:${key}`, value); } catch { return; }
  },
  removeItem(key: string) {
    if (!isHosted) return window.localStorage.removeItem(key);
    if (!identity || hostedRequests.signal.aborted) return;
    try { window.localStorage.removeItem(`vocab-hosted:${identity.learnerId}:${key}`); } catch { return; }
  },
};

export function bindHostedFetch() {
  if (!isHosted) return;
  const browserFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return browserFetch(input, init);
    if (!identity) throw new Error("无法确认当前账号");
    hostedRequests.signal.throwIfAborted();
    if (navigator.serviceWorker?.controller && navigator.serviceWorker.controller.scriptURL !== new URL("/hosted-session-worker.js", location.origin).href) throw new Error("旧的离线版本仍在控制此页面");
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("X-Vocab-Learner", identity.learnerId);
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const response = await browserFetch(input, {
      ...init,
      headers,
      cache: "no-store",
      credentials: "same-origin",
      mode: "same-origin",
      signal: callerSignal ? AbortSignal.any([callerSignal, hostedRequests.signal]) : hostedRequests.signal,
    });
    hostedRequests.signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) window.dispatchEvent(new Event(hostedSessionCheckEvent));
    return response;
  };
}

export function invalidateHostedPage() {
  hostedRequests.abort();
}

export async function verifyHostedIdentity(signal: AbortSignal) {
  if (!identity) return false;
  const response = await fetch("/account/identity", { cache: "no-store", credentials: "same-origin", redirect: "error", signal });
  if (response.status === 401) return false;
  if (!response.ok) throw new Error("无法核实当前账号");
  return (await response.json())?.id === identity.learnerId;
}

export async function detachHostedServiceWorker() {
  document.querySelectorAll('link[rel="manifest"], meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-capable"]').forEach((element) => element.remove());
  const serviceWorkers = navigator.serviceWorker;
  if (!serviceWorkers) return true;
  const registration = await serviceWorkers.getRegistration();
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing;
  if (registration && registration.scope === new URL("/", location.href).href
    && worker?.scriptURL === new URL("/sw.js", location.href).href) await registration.unregister();
  return !serviceWorkers.controller || serviceWorkers.controller.scriptURL === new URL("/hosted-session-worker.js", location.origin).href;
}
