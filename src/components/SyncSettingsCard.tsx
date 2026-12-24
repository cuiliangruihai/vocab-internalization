import { useEffect, useState, type FormEvent } from "react";
import { Check, Cloud, LogOut, RefreshCw } from "lucide-react";
import { UiButton, UiCard, UiInput } from "./primitives";
import { getSyncSession, saveSyncSession, clearSyncSession, subscribeSyncSession, syncRequest, type SyncSession } from "../lib/syncSession";
import { getSyncRuntimeState, runSyncNow, subscribeSyncRuntime, type SyncRuntimeState } from "../lib/syncRuntime";
import { adoptPwaUnboundSubmissions, getPwaUnboundSubmissionCount, subscribePwaRuntime } from "../lib/pwaRuntime";
import "../pages/settings.css";

type LocalSyncStatus = {
  configured: boolean;
  account_id: string | null;
  bootstrapped: boolean;
  preview: {
    public_items: number;
    local_items: number;
    local_only_items: number;
    course_cards: number;
    practice_results: number;
    pending_events: number;
  };
};

type AuthResult = Partial<SyncSession> & { user?: SyncSession["user"] | null };

export function SyncSettingsCard() {
  const [session, setSession] = useState(() => getSyncSession());
  const [localStatus, setLocalStatus] = useState<LocalSyncStatus | null>(null);
  const [runtime, setRuntime] = useState<SyncRuntimeState>(() => getSyncRuntimeState());
  const [pwaUnboundCount, setPwaUnboundCount] = useState(0);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const unsubscribeSession = subscribeSyncSession(() => setSession(getSyncSession()));
    const unsubscribeRuntime = subscribeSyncRuntime(setRuntime);
    const refreshPwaUnboundCount = () => {
      void getPwaUnboundSubmissionCount().then(setPwaUnboundCount).catch(() => setPwaUnboundCount(0));
    };
    const unsubscribePwa = subscribePwaRuntime(refreshPwaUnboundCount);
    refreshPwaUnboundCount();
    void syncRequest<LocalSyncStatus>("/status", {}, false)
      .then(setLocalStatus)
      .catch((requestError) => setError(requestError instanceof Error ? requestError.message : "同步状态读取失败"));
    return () => {
      unsubscribeSession();
      unsubscribeRuntime();
      unsubscribePwa();
    };
  }, []);

  async function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await syncRequest<AuthResult>(`/${mode}`, {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), password }),
      }, false);
      setPassword("");
      if (!result.access_token || !result.refresh_token || !result.user?.id || !result.user.email) {
        setMessage("注册请求已提交。请确认邮箱后再登录。若没有收到邮件，需要在 Supabase 配置邮件发送服务。");
        return;
      }
      saveSyncSession(result as SyncSession);
      setEmail(result.user.email);
      setMessage(mode === "signup" ? "账户已创建，正在准备首次同步。" : "已登录同步账户。");
      const next = await syncRequest<LocalSyncStatus>("/status", {}, false);
      setLocalStatus(next);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "登录失败");
    } finally {
      setBusy(false);
    }
  }

  async function refreshPreview() {
    setBusy(true);
    setError("");
    try {
      const next = await syncRequest<LocalSyncStatus>("/status", {}, false);
      setLocalStatus(next);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "本机进度读取失败");
    } finally {
      setBusy(false);
    }
  }

  async function startSync() {
    setError("");
    setBusy(true);
    try {
      const accountId = getSyncSession()?.user.id;
      if (accountId) await adoptPwaUnboundSubmissions(accountId);
      await runSyncNow(true);
      const next = await syncRequest<LocalSyncStatus>("/status", {}, false);
      setLocalStatus(next);
      setPwaUnboundCount(await getPwaUnboundSubmissionCount());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "同步失败");
    } finally {
      setBusy(false);
    }
  }

  async function adoptOfflineResults() {
    const accountId = getSyncSession()?.user.id;
    if (!accountId) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const adopted = await adoptPwaUnboundSubmissions(accountId);
      await runSyncNow();
      const next = await syncRequest<LocalSyncStatus>("/status", {}, false);
      setLocalStatus(next);
      setPwaUnboundCount(await getPwaUnboundSubmissionCount());
      if (adopted) setMessage(`已将 ${adopted} 条手机离线结果关联到当前账户。`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "同步失败");
    } finally {
      setBusy(false);
    }
  }

  async function syncNow() {
    setBusy(true);
    setError("");
    try {
      await runSyncNow();
      const next = await syncRequest<LocalSyncStatus>("/status", {}, false);
      setLocalStatus(next);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "同步失败");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await syncRequest<void>("/logout", { method: "POST" });
    } catch {
      // A revoked or expired session can still be removed from this device.
    } finally {
      clearSyncSession();
      setBusy(false);
      setMessage("已退出当前设备的同步账户。学习记录仍保留在本机。");
    }
  }

  const accountMismatch = Boolean(session && localStatus?.account_id && session.user.id !== localStatus.account_id);
  const firstSync = Boolean(session && localStatus && !localStatus.bootstrapped && !accountMismatch);

  return (
    <UiCard className="studio-settings-card" hover={false}>
      <div className="studio-settings-card-head">
        <div>
          <div className="sync-card-kicker"><Cloud size={15} aria-hidden="true" /><span>跨设备</span></div>
          <h2 className="studio-settings-card-title">学习进度同步</h2>
          <p className="studio-settings-card-desc">
            手机和 Mac 的离线练习先保存在本机，联网后自动同步到同一账户的其他设备。
          </p>
        </div>
        {session && !firstSync && !accountMismatch && (
          <span className="sync-card-badge">
            <Check size={14} aria-hidden="true" />{runtime.phase === "syncing" ? "同步中" : runtime.phase === "ready" ? "已连接" : "已登录"}
          </span>
        )}
      </div>

      {!localStatus && !error && (
        <p className="studio-settings-inline-note" role="status">
          正在读取本机同步状态…
        </p>
      )}

      {localStatus?.configured === false && (
        <p className="sync-card-callout" role="status">
          本机尚未配置 Supabase 连接。完成配置后可在这里登录。
        </p>
      )}

      {!localStatus && error && (
        <UiButton type="button" variant="outline" onClick={refreshPreview} disabled={busy}>
          重新读取同步状态
        </UiButton>
      )}

      {localStatus?.configured && !session && (
        <form className="sync-card-form" onSubmit={submitCredentials}>
          <label className="block">
            <span className="studio-settings-field-label">邮箱</span>
            <UiInput type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </label>
          <label className="block">
            <span className="studio-settings-field-label">密码</span>
            <UiInput type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"} minLength={8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} required />
          </label>
          <UiButton type="submit" disabled={busy}>{busy ? "请稍候…" : mode === "signup" ? "注册账户" : "登录"}</UiButton>
          <button type="button" className="sync-card-mode-switch" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); setMessage(""); }}>
            {mode === "login" ? "还没有账户？注册一个" : "已有账户？返回登录"}
          </button>
        </form>
      )}

      {session && localStatus && (
        <div className="grid gap-4">
          <div className="sync-card-account-row">
            <div>
              <div className="text-xs text-ui-black/60">当前同步账户</div>
              <div className="font-semibold">{session.user.email}</div>
            </div>
            <div className="flex flex-wrap gap-2">
              {!firstSync && !accountMismatch && <UiButton type="button" variant="outline" size="sm" onClick={syncNow} disabled={busy || runtime.phase === "syncing"}><RefreshCw size={14} aria-hidden="true" />立即同步</UiButton>}
              <UiButton type="button" variant="ghost" size="sm" onClick={signOut} disabled={busy}><LogOut size={14} aria-hidden="true" />退出</UiButton>
            </div>
          </div>

          {firstSync && (
            <div className="sync-card-callout">
              <h3 className="font-semibold">首次同步前先看本机进度</h3>
              <p className="mt-1 text-sm text-ui-black/75">
                开始后会先合并账户已有进度，再把本机可识别的学习进度加入账户。学习记录按事件去重。
              </p>
              <dl className="sync-card-preview-grid">
                <div><dt>公共词库学习项</dt><dd>{localStatus.preview.public_items}</dd></div>
                <div><dt>历史练习结果</dt><dd>{localStatus.preview.practice_results}</dd></div>
                <div><dt>课程知识卡</dt><dd>{localStatus.preview.course_cards}</dd></div>
                <div><dt>只保留在本机的词条</dt><dd>{localStatus.preview.local_only_items}</dd></div>
                <div><dt>未关联账户的手机离线结果</dt><dd>{pwaUnboundCount}</dd></div>
              </dl>
              {pwaUnboundCount > 0 && <p className="mt-3 text-sm text-ui-black/75">
                确认开始后，这 {pwaUnboundCount} 条退出登录或未登录时保存的手机结果会关联到当前账户，再逐条合并同步。
              </p>}
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <UiButton type="button" onClick={startSync} disabled={busy || runtime.phase === "syncing"}>{runtime.phase === "syncing" || busy ? "正在同步…" : "开始合并并同步"}</UiButton>
                <UiButton type="button" variant="outline" onClick={refreshPreview} disabled={busy}>刷新预览</UiButton>
              </div>
            </div>
          )}

          {!firstSync && <p className="text-sm tabular-nums text-ui-black/70" role="status">{runtime.message}。待上传 {runtime.pendingEvents} 条。</p>}
          <p className="text-xs text-ui-black/60">
            云端只保存学习结果、时间和公共内容引用。释义、例句、作答文本、音频、视频、PDF 与自建词条正文不会上传。
          </p>
        </div>
      )}

      {session && localStatus && !firstSync && !accountMismatch && pwaUnboundCount > 0 && (
        <div className="sync-card-callout mt-4">
          <h3 className="font-semibold">手机上有尚未关联账户的离线结果</h3>
          <p className="mt-1 text-sm text-ui-black/75">
            共 {pwaUnboundCount} 条。确认后会把它们关联到 {session.user.email}，再按学习结果事件同步。
          </p>
          <UiButton type="button" className="mt-3" onClick={adoptOfflineResults} disabled={busy || runtime.phase === "syncing"}>
            {busy ? "正在处理…" : "确认归入当前账户并同步"}
          </UiButton>
        </div>
      )}

      {accountMismatch && (
        <p className="sync-card-callout mt-3" role="alert">
          这份本机学习资料已经绑定另一个同步账户。请先在原账户中同步，避免把不同账户的进度合并。
        </p>
      )}
      {message && <p className="mt-3 text-sm font-medium" role="status">{message}</p>}
      {error && <p className="studio-settings-inline-error mt-3" role="alert">{error}</p>}
    </UiCard>
  );
}
