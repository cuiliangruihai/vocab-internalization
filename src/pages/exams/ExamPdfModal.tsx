import { useEffect } from "react";
import { X } from "lucide-react";
import type { ExamPaper } from "../../types";
export function ExamPdfModal({ paper, onClose }: { paper: ExamPaper; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-neo-black/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={`${paper.title} PDF`} onClick={onClose}>
      <div className="flex h-[94vh] w-full max-w-6xl flex-col border-4 border-neo-black bg-neo-cream shadow-neo-lg" onClick={(event) => event.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b-4 border-neo-black bg-white px-4 py-3">
          <div>
            <p className="font-black">完整 PDF</p>
            <p className="text-sm font-bold text-neo-black/55">{paper.title}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭 PDF" className="border-4 border-neo-black bg-white p-2 font-black shadow-neo-sm">
            <X size={20} />
          </button>
        </div>
        <iframe src={paper.original_url} title={`${paper.title} 完整 PDF`} className="min-h-0 flex-1 bg-white" />
      </div>
    </div>
  );
}
