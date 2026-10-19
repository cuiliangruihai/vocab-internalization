import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Database, Download, FolderOpen, RotateCcw, Wifi, WifiOff } from "lucide-react";
import { UiButton, UiCard } from "../primitives";
import "./desktop.css";

type DesktopContextValue = {
  status: DesktopStatus | null;
  online: boolean;
  pending: boolean;
  message: string;
  error: string;
  perform: (action: () => Promise<unknown>, success?: string) => Promise<void>;
};

const DesktopContext = createContext<DesktopContextValue | null>(null);

function useDesktop() { return useContext(DesktopContext); }

export function DesktopRuntime({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const importDialog = useRef<HTMLDialogElement>(null);
  const busyDialog = useRef<HTMLDialogElement>(null);
  const bridge = window.vocabDesktop;
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    bridge.status().then(value => { if (active) setStatus(value); }).catch(() => { if (active) setError("暂时无法读取桌面状态，请重启应用"); });
    const unsubscribe = bridge.subscribe(setStatus);
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { active = false; unsubscribe(); window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, [bridge]);
  const busy = !!status?.busy || pending;
  useEffect(() => {
    const dialog = importDialog.current;
    if (!dialog) return;
    if (status?.onboarding && !busy && !dialog.open) dialog.showModal();
    else if ((!status?.onboarding || busy) && dialog.open) dialog.close();
  }, [status?.onboarding, busy]);
  useEffect(() => {
    const dialog = busyDialog.current;
    if (!dialog) return;
    if (busy && !dialog.open) dialog.showModal();
    else if (!busy && dialog.open) dialog.close();
  }, [busy]);

  async function perform(action: () => Promise<unknown>, success = "") {
    if (busy) return;
    setPending(true); setError(""); setMessage("");
    try {
      const result = await action();
      if (!(result && typeof result === "object" && "cancelled" in result && result.cancelled)) setMessage(success);
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : "操作未完成，请重试";
      setError(text.replace(/^Error invoking remote method '[^']+': Error: /, ""));
    } finally { setPending(false); }
  }

  return <DesktopContext.Provider value={{ status, online, pending: busy, message, error, perform }}>
    {children}
    {bridge && <>
      <dialog ref={importDialog} className="desktop-dialog" aria-labelledby="desktop-import-title" onCancel={event => { event.preventDefault(); void perform(() => bridge.skipImport()); }}>
        <Database size={28} aria-hidden="true" />
        <h2 id="desktop-import-title">发现现有学习数据</h2>
        <p>将这台 Mac 上已有的词条、学习计划、进度和关联材料复制到桌面版，合为一个本地学习空间。</p>
        <p>原数据库和材料保留。当前桌面数据会先自动备份，再用导入的数据替换。</p>
        {status?.configCopied && <p>现有 AI 配置已自动带入，即使跳过数据导入也能保留。</p>}
        {error && <p role="alert" className="desktop-error">{error}</p>}
        <div className="desktop-actions">
          <UiButton type="button" variant="secondary" onClick={() => void perform(() => bridge.skipImport())}>暂不导入</UiButton>
          <UiButton type="button" onClick={() => void perform(() => bridge.importData(true))}>导入现有学习数据</UiButton>
        </div>
        <small>之后可在设置中导入。</small>
      </dialog>
      <dialog ref={busyDialog} className="desktop-dialog" aria-labelledby="desktop-busy-title" onCancel={event => event.preventDefault()}>
        <h2 id="desktop-busy-title">正在处理本地数据</h2>
        <p role="status">请等待操作完成。材料较多时会需要一些时间。</p>
      </dialog>
    </>}
  </DesktopContext.Provider>;
}

const networkFunctions = [
  ["AI 助手、释义补全、阅读讲解", "需要网络和已配置的服务密钥"],
  ["在线词典、真人发音录音", "查询和下载新内容需要网络，已有本地录音可离线播放"],
  ["远程链接、听力资源和云端语音识别", "获取远程材料或调用云端服务需要网络"],
  ["本地视频字幕转录", "首次下载模型需要网络，模型就绪后可离线转录"],
  ["应用更新", "检查与下载需要网络，学习数据保存在本机"],
];

export function DesktopNetworkStatus() {
  const desktop = useDesktop();
  if (!window.vocabDesktop || !desktop) return null;
  return <details className="desktop-network">
    <summary>{desktop.online ? <Wifi size={15} aria-hidden="true" /> : <WifiOff size={15} aria-hidden="true" />}{desktop.online ? "本机学习" : "离线 · 本地学习可用"}</summary>
    <div className="desktop-network-popover">
      <strong>联网功能</strong>
      {networkFunctions.map(([name, note]) => <p key={name}><b>{name}</b><span>{note}</span></p>)}
      <p>词条、课程、已有材料、练习和进度可离线使用。</p>
    </div>
  </details>;
}

export function DesktopSettings() {
  const desktop = useDesktop();
  const bridge = window.vocabDesktop;
  if (!bridge || !desktop) return null;
  const { status, pending, perform, message, error } = desktop;
  return <UiCard className="desktop-settings p-6">
    <h2>桌面版与本地数据</h2>
    <p>版本 {status?.version ?? "加载中"} · 学习数据保存在这台 Mac 上</p>
    <div className="desktop-actions">
      {status?.importAvailable && <UiButton type="button" disabled={pending} onClick={() => void perform(() => bridge.importData(true))}><Database size={16} />导入已发现的数据</UiButton>}
      <UiButton type="button" variant="secondary" disabled={pending} onClick={() => void perform(() => bridge.importData())}>选择数据库导入</UiButton>
      <UiButton type="button" variant="secondary" disabled={pending} onClick={() => void perform(() => bridge.exportBackup(), "学习数据和关联材料已导出备份") }><Download size={16} />导出备份</UiButton>
      <UiButton type="button" variant="secondary" disabled={pending} onClick={() => void perform(() => bridge.restoreBackup())}><RotateCcw size={16} />恢复备份</UiButton>
      <UiButton type="button" variant="secondary" disabled={pending} onClick={() => void perform(() => bridge.openDataFolder())}><FolderOpen size={16} />打开数据文件夹</UiButton>
    </div>
    <p>导入和恢复会替换当前学习数据，并先自动备份当前状态。音频、PDF、阅读和视频材料一起备份，AI 密钥单独保存在本机。</p>
    {status?.configCopied && <p>已自动迁入本机现有的 AI 服务配置。</p>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="desktop-error">{error}</p>}
    {status?.update.serviceError && <p role="alert" className="desktop-error">{status.update.serviceError}</p>}
    <div className="desktop-update">
      <h3>应用更新 <small>需要网络</small></h3>
      <p role="status">{status?.update.message}{status?.update.phase === "downloading" && status.update.percent !== undefined ? ` ${status.update.percent}%` : ""}</p>
      <div className="desktop-actions">
        <UiButton type="button" variant="secondary" disabled={pending || !status || ["disabled", "checking", "downloading"].includes(status.update.phase)} onClick={() => void perform(() => bridge.checkUpdates())}>检查更新</UiButton>
        {status?.update.phase === "ready" && <UiButton type="button" disabled={pending} onClick={() => void bridge.restart()}>重启并应用更新</UiButton>}
      </div>
    </div>
    <div className="desktop-services">
      <h3>哪些功能需要网络</h3>
      <dl>{networkFunctions.map(([name, note]) => <div key={name}><dt>{name}</dt><dd>{note}</dd></div>)}</dl>
      <p>音频、试卷、阅读和视频材料可在对应页面随时添加，添加材料无需更新应用。</p>
    </div>
  </UiCard>;
}
