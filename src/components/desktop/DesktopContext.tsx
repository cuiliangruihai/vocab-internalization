import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type DesktopContextValue = {
  status: DesktopStatus | null;
  online: boolean;
  pending: boolean;
  message: string;
  error: string;
  perform: (action: () => Promise<unknown>, success?: string) => Promise<void>;
};

export const desktopNetworkFunctions = [
  ["AI 助手、释义补全、阅读讲解", "需要网络和已配置的服务密钥"],
  ["在线词典、真人发音录音", "查询和下载新内容需要网络，已有本地录音可离线播放"],
  ["远程链接、听力资源和云端语音识别", "获取远程材料或调用云端服务需要网络"],
  ["本地视频字幕转录", "首次下载模型需要网络，模型就绪后可离线转录"],
  ["应用更新", "检查与下载需要网络，学习数据保存在本机"],
] as const;

const DesktopContext = createContext<DesktopContextValue | null>(null);

export function useDesktop() {
  return useContext(DesktopContext);
}

export function DesktopProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const bridge = window.vocabDesktop;

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    bridge.status()
      .then((value) => { if (active) setStatus(value); })
      .catch(() => { if (active) setError("暂时无法读取桌面状态，请重启应用"); });
    const unsubscribe = bridge.subscribe(setStatus);
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, [bridge]);

  const busy = !!status?.busy || pending;

  async function perform(action: () => Promise<unknown>, success = "") {
    if (busy) return;
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = await action();
      if (!(result && typeof result === "object" && "cancelled" in result && result.cancelled)) setMessage(success);
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : "操作未完成，请重试";
      setError(text.replace(/^Error invoking remote method '[^']+': Error: /, ""));
    } finally {
      setPending(false);
    }
  }

  return (
    <DesktopContext.Provider value={{ status, online, pending: busy, message, error, perform }}>
      {children}
    </DesktopContext.Provider>
  );
}
