import { useEffect, useRef, useState } from "react";
import { request, upload } from "../api/client";
import { requestExamList, requestExamVocabProgress, type Screen } from "./exams/examsUtils";
import { ExamLibrary } from "./exams/ExamLibraryView";
import { ExamDetail } from "./exams/ExamDetailView";
import { ExamReview } from "./exams/ExamReviewView";
import { ExamResults } from "./exams/ExamResultsView";
import { ExamAttemptView } from "./exams/ExamAttemptView";
import type { ExamAttempt, ExamPaper, ExamPaperSummary, View } from "../types";
import "./exams/exams.css";

export function ExamsPage({ flash, setView, paperId, sourceRequestKey }: { flash: (message: string) => void; setView: (view: View) => void; paperId?: string; sourceRequestKey?: number }) {
  const [papers, setPapers] = useState<ExamPaperSummary[]>([]);
  const [paper, setPaper] = useState<ExamPaper | null>(null);
  const [screen, setScreen] = useState<Screen>("library");
  const [attempt, setAttempt] = useState<ExamAttempt | null>(null);
  const [resultAttemptId, setResultAttemptId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<{ completed: number; total: number } | null>(null);
  const usedOcr = useRef(false);
  const [vocabProgressLoading, setVocabProgressLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onProgress = (event: Event) => {
      usedOcr.current = true;
      setOcrProgress((event as CustomEvent<{ completed: number; total: number }>).detail);
    };
    window.addEventListener("vocab-pdf-ocr-progress", onProgress);
    return () => window.removeEventListener("vocab-pdf-ocr-progress", onProgress);
  }, []);

  async function refreshList() {
    const data = await requestExamList();
    setPapers(data.papers);
    if (!data.papers.length) {
      setVocabProgressLoading(false);
      return;
    }
    setVocabProgressLoading(true);
    void requestExamVocabProgress()
      .then(({ progress }) => {
        setPapers((current) => current.map((item) => progress[item.id] ? { ...item, vocab_progress: progress[item.id] } : item));
      })
      .catch(() => {})
      .finally(() => setVocabProgressLoading(false));
  }

  async function loadPaper(id: string) {
    const data = await request<ExamPaper>(`/exams/${id}`);
    setPaper(data);
    setSelectedId(id);
    setError("");
    return data;
  }

  useEffect(() => {
    refreshList().catch((err) => setError(err instanceof Error ? err.message : "试卷库加载失败")).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!paperId) return;
    let active = true;
    request<ExamPaper>(`/exams/${paperId}`)
      .then((nextPaper) => {
        if (!active) return;
        setPaper(nextPaper);
        setSelectedId(paperId);
        setError("");
        setScreen("detail");
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "试卷打开失败");
      });
    return () => { active = false; };
  }, [paperId, sourceRequestKey]);

  useEffect(() => {
    if (!selectedId || !paper) return;
    const busy = ["queued", "converting", "extracting", "validating"].includes(paper.status)
      || ["queued", "running"].includes(paper.latest_job?.status ?? "")
      || paper.answer_key_status === "processing";
    if (!busy) return;
    const timer = window.setInterval(() => {
      loadPaper(selectedId).then(refreshList).catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [selectedId, paper?.status, paper?.latest_job?.status, paper?.answer_key_status]);

  async function choosePdf(file?: File) {
    if (!file) return;
    usedOcr.current = false;
    setOcrProgress(null);
    const form = new FormData();
    form.append("file", file);
    setUploading(true);
    try {
      const created = await upload<ExamPaperSummary>("/exams/import", form);
      await refreshList();
      await loadPaper(created.id);
      setScreen("detail");
      flash(usedOcr.current ? "扫描试卷已识别，请核对题目" : window.vocabMobile ? "试卷已导入" : "试卷已进入后台解析");
    } catch (err) {
      flash(err instanceof Error ? err.message : "试卷上传失败");
    } finally {
      setUploading(false);
      setOcrProgress(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function openPaper(id: string) {
    try {
      await loadPaper(id);
      setScreen("detail");
    } catch (err) {
      flash(err instanceof Error ? err.message : "试卷打开失败");
    }
  }

  async function togglePaperLearning(id: string, started: boolean) {
    try {
      const updated = await request<ExamPaperSummary>(`/exams/${id}/learning`, { method: "PATCH", body: JSON.stringify({ started }) });
      setPapers((current) => current.map((item) => item.id === id ? { ...item, is_learning: updated.is_learning } : item));
      flash(started ? "已加入开始学习" : "已取消开始学习");
    } catch (err) {
      flash(err instanceof Error ? err.message : "学习状态更新失败");
    }
  }

  function openResults(id: string) {
    setResultAttemptId(id);
    setScreen("results");
  }

  return (
    <section className="page max-w-7xl studio-exams-page studio-enter-sequence">
      {screen === "library" && (
        <ExamLibrary
          papers={papers}
          loading={loading}
          uploading={uploading}
          ocrProgress={ocrProgress}
          vocabProgressLoading={vocabProgressLoading}
          error={error}
          fileRef={fileRef}
          onChoose={choosePdf}
          onOpen={openPaper}
          onToggleLearning={togglePaperLearning}
        />
      )}
      {screen === "detail" && paper && (
        <ExamDetail
          paper={paper}
          onBack={() => { setScreen("library"); refreshList().catch(() => {}); }}
          onReview={() => setScreen("review")}
          onAttempt={(next) => { setAttempt(next); setScreen("attempt"); }}
          onResults={openResults}
          onRefresh={() => loadPaper(paper.id)}
          flash={flash}
        />
      )}
      {screen === "review" && paper && (
        <ExamReview
          paper={paper}
          onBack={() => setScreen("detail")}
          onSaved={(next) => setPaper(next)}
          flash={flash}
        />
      )}
      {screen === "attempt" && paper && attempt && (
        <ExamAttemptView
          paper={paper}
          initialAttempt={attempt}
          onExit={() => setScreen("detail")}
          onSubmitted={openResults}
          flash={flash}
          setView={setView}
        />
      )}
      {screen === "results" && resultAttemptId && (
        <ExamResults attemptId={resultAttemptId} onBack={() => setScreen("detail")} />
      )}
    </section>
  );
}
