import { Database, Download, FolderOpen, RotateCcw } from "lucide-react";
import { UiButton, UiCard } from "../primitives";
import { desktopNetworkFunctions, useDesktop } from "./DesktopContext";
import "./desktop.css";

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
      <dl>{desktopNetworkFunctions.map(([name, note]) => <div key={name}><dt>{name}</dt><dd>{note}</dd></div>)}</dl>
      <p>音频、试卷、阅读和视频材料可在对应页面随时添加，添加材料无需更新应用。</p>
    </div>
  </UiCard>;
}
