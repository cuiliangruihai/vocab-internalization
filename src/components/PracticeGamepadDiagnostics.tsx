import { useState } from "react";
import { createPortal } from "react-dom";
import type { GamepadDiagnosticEntry } from "../lib/useGamepad";

export function PracticeGamepadDiagnostics({ entries, onClear }: {
  entries: GamepadDiagnosticEntry[];
  onClear: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const trace = JSON.stringify(entries, null, 2);

  async function copyTrace() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(trace);
      setCopyStatus("诊断记录已复制");
    } catch {
      setCopyStatus("复制不可用，可手动选择下方记录");
    }
  }

  return createPortal(
    <aside className="practice-gamepad-debug" aria-label="手柄诊断（本地）" data-gamepad-diagnostics>
      <details>
        <summary>手柄诊断（本地） · {entries.length}</summary>
        <div className="practice-gamepad-debug-content">
          <p>仅保存在当前页面内存，不会发送到服务器。</p>
          <div className="practice-gamepad-debug-actions">
            <button type="button" onClick={() => void copyTrace()}>复制记录</button>
            <button type="button" onClick={() => { onClear(); setCopyStatus(""); }}>清空</button>
          </div>
          {copyStatus && <p role="status">{copyStatus}</p>}
          <pre role="log" aria-label="手柄诊断记录" aria-live="off">
            {entries.length ? trace : "等待手柄事件…"}
          </pre>
        </div>
      </details>
    </aside>,
    document.body,
  );
}
