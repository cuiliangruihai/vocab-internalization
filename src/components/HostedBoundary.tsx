import { useLayoutEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { detachHostedServiceWorker, hostedSessionCheckEvent, invalidateHostedPage, verifyHostedIdentity } from "../lib/hostedMode";
import { pauseAudioPlayback } from "../lib/audio";

type Status = "checking" | "ready" | "expired" | "unavailable" | "worker";

export function HostedBoundary({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("checking");

  useLayoutEffect(() => {
    let current: AbortController | undefined;
    let ready = false;
    let stopped = false;

    function conceal() {
      document.documentElement.toggleAttribute("data-hosted-suspended", true);
      document.body.inert = true;
      document.querySelectorAll<HTMLMediaElement>("audio, video").forEach((media) => media.pause());
      pauseAudioPlayback();
    }

    function reveal() {
      document.documentElement.removeAttribute("data-hosted-suspended");
      document.body.inert = false;
    }

    function suspend() {
      current?.abort();
      current = undefined;
      if (ready) conceal();
    }

    function finish(next: Status) {
      if (next === "expired" || next === "worker") {
        stopped = true;
        invalidateHostedPage();
      }
      ready = next === "ready";
      flushSync(() => setStatus(next));
      reveal();
    }

    async function verify() {
      if (stopped || current || document.visibilityState === "hidden") return;
      if (ready) conceal();
      const check = new AbortController();
      current = check;
      const timeout = window.setTimeout(() => {
        check.abort();
        if (current === check) {
          current = undefined;
          finish("unavailable");
        }
      }, 30_000);
      try {
        const detached = await detachHostedServiceWorker();
        if (check.signal.aborted) return;
        if (!detached) { finish("worker"); return; }
        const matches = await verifyHostedIdentity(check.signal);
        if (!check.signal.aborted) finish(matches ? "ready" : "expired");
      } catch {
        if (current === check) finish("unavailable");
      } finally {
        window.clearTimeout(timeout);
        if (current === check) current = undefined;
      }
    }

    function onVisibility() {
      if (document.visibilityState === "hidden") suspend();
      else void verify();
    }

    function onControllerChange() {
      if (!navigator.serviceWorker.controller || stopped) return;
      suspend();
      void verify();
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", verify);
    window.addEventListener("focus", verify);
    window.addEventListener("online", verify);
    window.addEventListener("popstate", verify);
    window.addEventListener(hostedSessionCheckEvent, verify);
    navigator.serviceWorker?.addEventListener("controllerchange", onControllerChange);
    void verify();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", verify);
      window.removeEventListener("focus", verify);
      window.removeEventListener("online", verify);
      window.removeEventListener("popstate", verify);
      window.removeEventListener(hostedSessionCheckEvent, verify);
      navigator.serviceWorker?.removeEventListener("controllerchange", onControllerChange);
      suspend();
      reveal();
    };
  }, []);

  if (status === "ready") return children;
  return <main className="studio-loading" role="status">
    {status === "checking" ? "正在核实账号…" : <>
      <p>{status === "expired" ? "此标签页的登录已失效或账号已切换。"
        : status === "worker" ? "此标签页仍在使用旧的离线版本。请重新载入。"
          : "暂时无法核实当前账号。"}</p>
      <a href="/account">我的账号</a>{" · "}<a href="/">重新载入学习工作台</a>
    </>}
  </main>;
}
