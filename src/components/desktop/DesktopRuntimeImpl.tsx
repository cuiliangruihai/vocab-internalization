import { useEffect, useRef } from "react";
import { Database, Wifi, WifiOff } from "lucide-react";
import { UiButton } from "../primitives";
import { desktopNetworkFunctions, useDesktop } from "./DesktopContext";
import "./desktop.css";

export function DesktopDialogsImpl() {
  const desktop = useDesktop();
  const importDialog = useRef<HTMLDialogElement>(null);
  const busyDialog = useRef<HTMLDialogElement>(null);
  const bridge = window.vocabDesktop;
  const status = desktop?.status ?? null;
  const busy = desktop?.pending ?? false;
  const error = desktop?.error ?? "";
  const perform = desktop?.perform;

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

  if (!bridge || !perform) return null;

  return <>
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
  </>;
}

export function DesktopNetworkStatusImpl() {
  const desktop = useDesktop();
  if (!window.vocabDesktop || !desktop) return null;
  return <details className="desktop-network">
    <summary>{desktop.online ? <Wifi size={15} aria-hidden="true" /> : <WifiOff size={15} aria-hidden="true" />}{desktop.online ? "本机学习" : "离线 · 本地学习可用"}</summary>
    <div className="desktop-network-popover">
      <strong>联网功能</strong>
      {desktopNetworkFunctions.map(([name, note]) => <p key={name}><b>{name}</b><span>{note}</span></p>)}
      <p>词条、课程、已有材料、练习和进度可离线使用。</p>
    </div>
  </details>;
}
