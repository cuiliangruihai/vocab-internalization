import { useEffect, useState } from "react";
import { Cloud, WifiOff } from "lucide-react";
import { getPwaMobilePlatform, getPwaRuntimeState, retryBlockedPwaSubmissions, subscribePwaRuntime, type PwaRuntimeState } from "../../lib/pwaRuntime";
import "./pwa-status.css";

export function PwaStatus() {
  const [state, setState] = useState<PwaRuntimeState>(getPwaRuntimeState);
  useEffect(() => subscribePwaRuntime(setState), []);
  if (!state.enabled || (state.online && state.pendingCount === 0 && state.phase !== "needs-attention" && state.phase !== "account-paused")) return null;

  const message = state.phase === "needs-attention"
    ? state.message
    : state.phase === "account-paused"
      ? state.message
    : state.phase === "syncing"
      ? `正在提交离线练习${state.pendingCount ? ` · ${state.pendingCount} 条待处理` : ""}`
      : !state.online
        ? `离线模式${state.pendingCount ? ` · ${state.pendingCount} 条练习已保存在手机` : " · 今日计划可继续练习"}`
        : `${state.pendingCount} 条离线练习等待同步`;

  return <div className={`pwa-status${state.phase === "needs-attention" || state.phase === "account-paused" ? " pwa-status--attention" : ""}`} role="status" aria-live="polite">
    {state.online ? <Cloud size={16} aria-hidden="true" /> : <WifiOff size={16} aria-hidden="true" />}
    <span>{message}</span>
    {state.phase === "needs-attention" && <button type="button" onClick={() => void retryBlockedPwaSubmissions()}>重试同步</button>}
  </div>;
}

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export function PwaInstallControl() {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    const platform = getPwaMobilePlatform();
    if (!platform) return;
    setIos(platform === "ios");
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches
      || ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    setStandalone(isStandalone);
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => { setStandalone(true); setInstallEvent(null); };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (standalone) return null;
  if (installEvent) {
    return <button className="pwa-install-button" type="button" onClick={async () => {
      await installEvent.prompt();
      await installEvent.userChoice;
      setInstallEvent(null);
    }}>安装到主屏幕</button>;
  }
  return ios ? <details className="pwa-install-help">
    <summary>安装到主屏幕</summary>
    <p>在 Safari 中打开分享菜单，再点“添加到主屏幕”。</p>
  </details> : null;
}
