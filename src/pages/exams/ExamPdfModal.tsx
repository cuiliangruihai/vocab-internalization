import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { X } from "lucide-react";
import type { ExamPaper } from "../../types";
function MobilePdfPages({ source, initialPage }: { source: string; initialPage: number }) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [number, setNumber] = useState(initialPage);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let active = true;
    let loaded: PDFDocumentProxy | undefined;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(source, { signal: controller.signal });
        if (!response.ok) throw new Error("PDF 不可用");
        const bytes = new Uint8Array(await response.arrayBuffer());
        const { openLocalPdf } = await import("../../lib/localPdf");
        const next = await openLocalPdf(bytes);
        if (!active) { await next.loadingTask.destroy(); return; }
        loaded = next;
        setNumber(Math.max(1, Math.min(initialPage, next.numPages)));
        setDocument(next);
      } catch {
        if (active) { setError("原始 PDF 暂时无法打开，请重试"); setLoading(false); }
      }
    })();
    return () => { active = false; controller.abort(); if (loaded) void loaded.loadingTask.destroy(); };
  }, [source, initialPage]);

  useEffect(() => {
    if (!document) return;
    let active = true;
    let task: RenderTask | undefined;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const page = await document.getPage(number);
        if (!active || !canvasRef.current) { page.cleanup(); return; }
        const canvas = canvasRef.current;
        const base = page.getViewport({ scale: 1 });
        const width = Math.min(canvas.parentElement?.clientWidth || 375, 1024);
        const scale = Math.min(2, width * zoom * Math.min(window.devicePixelRatio || 1, 2) / base.width,
          Math.sqrt(16_000_000 / (base.width * base.height)));
        const viewport = page.getViewport({ scale });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        task = page.render({ canvas, viewport });
        try { await task.promise; } finally { page.cleanup(); }
        if (active) setLoading(false);
      } catch {
        if (active) { setError("原页暂时无法显示，请重试"); setLoading(false); }
      }
    })();
    return () => { active = false; task?.cancel(); };
  }, [document, number, zoom]);

  return <div className="flex min-h-0 flex-1 flex-col bg-white">
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-b border-ui-black p-3">
      <button type="button" className="border border-ui-black px-3 py-2 font-bold disabled:opacity-40" disabled={!document || number <= 1} onClick={() => setNumber(number - 1)}>上一页</button>
      <span aria-live="polite" className="text-sm font-bold">第 {number} / {document?.numPages || "—"} 页</span>
      <button type="button" className="border border-ui-black px-3 py-2 font-bold disabled:opacity-40" disabled={!document || number >= document.numPages} onClick={() => setNumber(number + 1)}>下一页</button>
      <div className="flex items-center gap-2" aria-label="原页缩放">
        <button type="button" aria-label="缩小原页" className="border border-ui-black px-3 py-2 font-bold disabled:opacity-40" disabled={zoom <= 1} onClick={() => setZoom(Math.max(1, zoom - 0.5))}>−</button>
        <span className="min-w-10 text-center text-sm font-bold">{Math.round(zoom * 100)}%</span>
        <button type="button" aria-label="放大原页" className="border border-ui-black px-3 py-2 font-bold disabled:opacity-40" disabled={zoom >= 3} onClick={() => setZoom(Math.min(3, zoom + 0.5))}>+</button>
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-auto p-2">
      {loading && <p role="status" className="p-3 font-bold">正在打开原页…</p>}
      {error && <p role="alert" className="p-3 font-bold text-red-700">{error}</p>}
      <canvas key={`${number}-${zoom}`} ref={canvasRef} role="img" aria-label={`原始试卷第 ${number} 页`} className="block h-auto max-w-none" style={{ width: `${zoom * 100}%` }} />
    </div>
  </div>;
}

export function ExamPdfModal({ paper, onClose, initialPage = 1 }: { paper: ExamPaper; onClose: () => void; initialPage?: number }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    const background = document.querySelector<HTMLElement>(".studio-root");
    const previousInert = background?.inert ?? false;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    if (background) background.inert = true;
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (background) background.inert = previousInert;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-ui-black/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={`${paper.title} PDF`} onClick={onClose}>
      <div className="flex h-[94vh] w-full max-w-6xl flex-col border border-ui-black bg-ui-cream shadow-soft-lg" onClick={(event) => event.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ui-black bg-white px-4 py-3">
          <div>
            <p className="font-black">完整 PDF</p>
            <p className="text-sm font-bold text-ui-black/55">{paper.title}</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="关闭 PDF" className="border border-ui-black bg-white p-2 font-black shadow-soft-sm">
            <X size={20} />
          </button>
        </div>
        {window.vocabMobile
          ? <MobilePdfPages source={paper.original_url} initialPage={initialPage} />
          : <iframe src={paper.original_url} title={`${paper.title} 完整 PDF`} className="min-h-0 flex-1 bg-white" />}
      </div>
    </div>, document.body
  );
}
