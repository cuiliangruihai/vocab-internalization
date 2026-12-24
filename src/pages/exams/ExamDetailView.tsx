import { ProgressMeter } from "../../components/progress/ProgressMeter";
import { useState } from "react";
import { AlertTriangle, Check, Clock3, FileText, Headphones, Loader2, Play, RotateCcw, Save, Trash2, Upload } from "lucide-react";
import { UiButton, UiCard, UiLabel } from "../../components/primitives";
import { BackButton } from "../../components/ui";
import { request, upload } from "../../api/client";
import { answerStatusLabels, completionLabels, examCategoryLabels, jobProgress, paperCategory, statusLabels } from "./examsUtils";
import type { ExamAttempt, ExamPaper, ExamQuestion } from "../../types";
import { ExamPdfModal } from "./ExamPdfModal";

async function localAudioDuration(file: File): Promise<number> {
  if (file.size > 50 * 1024 * 1024) throw new Error("音频文件不能超过 50 MB");
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  try {
    return await new Promise<number>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("读取音频超时，请重试")), 15_000);
      audio.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        const duration = Math.round(audio.duration * 1000);
        if (!Number.isFinite(duration) || duration <= 0) reject(new Error("无法读取音频时长"));
        else resolve(duration);
      };
      audio.onerror = () => { window.clearTimeout(timeout); reject(new Error("无法播放此音频，请选择 MP3、M4A 或 WAV 文件")); };
      audio.preload = "metadata";
      audio.src = url;
    });
  } finally {
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}

export function ExamDetail({ paper, onBack, onReview, onAttempt, onResults, onRefresh, flash }: {
  paper: ExamPaper;
  onBack: () => void;
  onReview: () => void;
  onAttempt: (attempt: ExamAttempt) => void;
  onResults: (attemptId: string) => void;
  onRefresh: () => Promise<unknown>;
  flash: (message: string) => void;
}) {
  const [starting, setStarting] = useState<string | null>(null);
  const [keyText, setKeyText] = useState("");
  const [keyFile, setKeyFile] = useState<File | null>(null);
  const [keyLoading, setKeyLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [completionLoading, setCompletionLoading] = useState(false);
  const [learningLoading, setLearningLoading] = useState(false);
  const [audioSyncing, setAudioSyncing] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const reviewCount = paper.questions.filter((question) => question.issue_codes.length || question.confidence < 0.9).length;

  async function start(mode: "practice" | "mock", fresh = false) {
    setStarting(mode);
    try {
      const next = await request<ExamAttempt>(`/exams/${paper.id}/attempts`, { method: "POST", body: JSON.stringify({ mode, duration_seconds: 10_800, fresh }) });
      onAttempt(next);
    } catch (err) {
      flash(err instanceof Error ? err.message : "答卷启动失败");
    } finally { setStarting(null); }
  }

  async function submitKey() {
    if (!keyFile && !keyText.trim()) return;
    let answerText = keyText.trim();
    if (window.vocabMobile && keyFile?.name.toLowerCase().endsWith(".pdf") && !keyText.trim()) {
      setKeyLoading(true);
      try {
        if (!keyFile.size) throw new Error("答案文件为空");
        if (keyFile.size > 20 * 1024 * 1024) throw new Error("答案文件不能超过 20 MB");
        const { extractLocalPdfPages } = await import("../../lib/localPdf");
        const extracted = await extractLocalPdfPages(keyFile);
        if (extracted.scanned) {
          setKeyText(extracted.pages.join("\n"));
          setKeyFile(null);
          flash("扫描答案已识别，请核对文字后再次提交");
          return;
        }
        answerText = extracted.pages.join("\n").trim();
      } catch (err) {
        flash(err instanceof Error ? err.message : "无法读取答案文件");
        return;
      } finally { setKeyLoading(false); }
    }
    const form = new FormData();
    if (keyFile) form.append("file", keyFile);
    if (answerText) form.append("text", answerText);
    setKeyLoading(true);
    try {
      await upload(`/exams/${paper.id}/answer-key`, form);
      setKeyText(""); setKeyFile(null);
      flash(window.vocabMobile ? "答案已导入" : "答案已进入后台解析");
      await onRefresh();
    } catch (err) { flash(err instanceof Error ? err.message : "答案上传失败"); }
    finally { setKeyLoading(false); }
  }

  async function removePaper() {
    if (!window.confirm("确认删除这份试卷、原始 PDF 和所有答卷吗？")) return;
    setDeleting(true);
    try { await request(`/exams/${paper.id}`, { method: "DELETE" }); onBack(); flash("试卷已删除"); }
    catch (err) { flash(err instanceof Error ? err.message : "删除失败"); }
    finally { setDeleting(false); }
  }

  async function toggleCompletion() {
    const completed = paper.completion_status === "completed";
    setCompletionLoading(true);
    try {
      await request(`/exams/${paper.id}/completion`, { method: "PATCH", body: JSON.stringify({ completed: !completed }) });
      await onRefresh();
      flash(completed ? "已取消完成标记" : "试卷已标记完成");
    } catch (err) { flash(err instanceof Error ? err.message : "完成状态更新失败"); }
    finally { setCompletionLoading(false); }
  }

  async function toggleLearning() {
    const started = !paper.is_learning;
    setLearningLoading(true);
    try {
      await request(`/exams/${paper.id}/learning`, { method: "PATCH", body: JSON.stringify({ started }) });
      await onRefresh();
      flash(started ? "已选择这份试卷作为学习内容" : "已取消这份试卷的学习选择");
    } catch (err) { flash(err instanceof Error ? err.message : "学习状态更新失败"); }
    finally { setLearningLoading(false); }
  }

  async function syncAudio() {
    setAudioSyncing(true);
    try {
      await request(`/exams/${paper.id}/audio/sync`, { method: "POST" });
      await onRefresh();
      flash("真实听力音频已进入同步队列");
    } catch (err) { flash(err instanceof Error ? err.message : "听力音频同步失败"); }
    finally { setAudioSyncing(false); }
  }

  async function importAudio(file?: File) {
    if (!file) return;
    setAudioSyncing(true);
    try {
      const duration = await localAudioDuration(file);
      const form = new FormData();
      form.set("file", file);
      form.set("duration_ms", String(duration));
      await upload(`/exams/${paper.id}/audio/import`, form);
      await onRefresh();
      flash("录音已保存，请确认与试卷匹配");
    } catch (err) { flash(err instanceof Error ? err.message : "录音导入失败"); }
    finally { setAudioSyncing(false); }
  }

  const sectionTitleById = new Map(paper.sections.map((section) => [section.id, section.title.toLowerCase()]));
  const questionsIn = (predicate: (question: ExamQuestion, sectionTitle: string) => boolean) => paper.questions.filter((question) => predicate(question, sectionTitleById.get(question.section_id || "") || ""));
  const clozeQuestions = questionsIn((question, sectionTitle) => question.question_type === "single_choice" && (/use of english|完形/.test(sectionTitle) || (question.number >= 1 && question.number <= 20)));
  const readingQuestions = questionsIn((question, sectionTitle) => question.question_type === "single_choice" && (/reading|阅读|text\s*[1-4]/.test(sectionTitle) || (question.number >= 21 && question.number <= 40)));
  const category = paperCategory(paper);
  const isCet = category === "cet4" || category === "cet6";
  const isIeltsReading = /IELTS/i.test(paper.title);
  const detailCounts = isIeltsReading ? [
    ["阅读段落", paper.sections.filter((section) => paper.questions.some((question) => question.section_id === section.id)).length],
    ["选择/判断", paper.questions.filter((question) => question.question_type === "single_choice").length],
    ["填空/简答", paper.questions.filter((question) => question.question_type === "short_answer").length],
    ["试卷题数", paper.questions.length],
  ] as const : isCet ? [
    ["写作", paper.questions.filter((question) => question.question_type === "long_text").length],
    ["听力", paper.questions.filter((question) => question.question_type === "single_choice" && question.number <= 25).length],
    ["选词填空", paper.questions.filter((question) => question.question_type === "shared_choice" && question.number >= 26 && question.number <= 35).length],
    ["段落匹配", paper.questions.filter((question) => question.question_type === "shared_choice" && question.number >= 36 && question.number <= 45).length],
    ["阅读理解", paper.questions.filter((question) => question.question_type === "single_choice" && question.number >= 46 && question.number <= 55).length],
    ["翻译", paper.questions.filter((question) => question.question_type === "short_text").length],
    ["客观题", paper.questions.filter((question) => question.question_type === "single_choice" || question.question_type === "shared_choice").length],
  ] as const : [
    ["完形填空", clozeQuestions.length],
    ["阅读理解", readingQuestions.length],
    ["7 选 5", paper.questions.filter((question) => question.question_type === "shared_choice").length],
    ["翻译", paper.questions.filter((question) => question.question_type === "short_text").length],
    ["写作", paper.questions.filter((question) => question.question_type === "long_text").length],
  ] as const;
  const busy = ["queued", "converting", "extracting", "validating"].includes(paper.status);
  const completed = paper.completion_status === "completed";
  const audioBusy = paper.audio_status === "syncing" || ["queued", "running"].includes(paper.latest_job?.status || "") && paper.latest_job?.kind === "audio_sync";
  const canStart = paper.status === "ready" && (!isCet || paper.audio_status === "ready");

  const metaParts = [
    examCategoryLabels[category],
    paper.exam_year ? String(paper.exam_year) : null,
    completionLabels[paper.completion_status || "not_started"] || "未完成",
    `${paper.total_pages || "-"} 页`,
    `${paper.questions.length} 题`,
  ].filter(Boolean);

  return (
    <div className="exams-detail">
      <div className="exams-back-row">
        <BackButton onClick={onBack} />
      </div>

      <header className="exams-page-header">
        <div className="exams-page-header-copy">
          <p className="exams-eyebrow">试卷详情 · {metaParts.join(" · ")}</p>
          <h1>{paper.title}</h1>
          <p className="exams-subtitle">{paper.original_name}</p>
        </div>
        <div className="exams-detail-actions">
          <UiButton variant={paper.is_learning ? "secondary" : "primary"} onClick={toggleLearning} disabled={learningLoading}>
            <Check size={16} aria-hidden="true" />
            {learningLoading ? "更新中" : paper.is_learning ? "已选择学习 · 取消" : "选择开始学习"}
          </UiButton>
          <UiButton variant={completed ? "secondary" : "outline"} onClick={toggleCompletion} disabled={completionLoading}>
            <Check size={16} aria-hidden="true" />
            {completionLoading ? "更新中" : completed ? "取消完成" : "标记完成"}
          </UiButton>
          <UiButton variant="outline" onClick={removePaper} disabled={deleting} className="exams-danger-btn">
            <Trash2 size={16} aria-hidden="true" />
            {deleting ? "删除中" : "删除"}
          </UiButton>
        </div>
      </header>

      {busy && <ProgressPanel paper={paper} />}

      {paper.status === "failed" && (
        <div className="exams-callout exams-callout--danger" role="alert">
          <p className="exams-callout-title">{paper.last_error || "试卷处理失败"}</p>
          <UiButton onClick={() => request(`/exams/${paper.id}/retry`, { method: "POST" }).then(onRefresh).catch((err) => flash(err instanceof Error ? err.message : "重试失败"))}>
            <RotateCcw size={16} aria-hidden="true" />重试解析
          </UiButton>
        </div>
      )}

      {paper.status === "needs_review" && (
        <div className="exams-callout">
          <div>
            <p className="exams-callout-title">{reviewCount ? `有 ${reviewCount} 题需要校对` : "试卷识别结果需要检查"}</p>
            <p className="exams-callout-copy">请对照原卷检查题干和选项，再保存确认。</p>
          </div>
          <UiButton className="shrink-0 whitespace-nowrap" onClick={onReview}>
            <AlertTriangle size={16} aria-hidden="true" />开始校对
          </UiButton>
        </div>
      )}

      {isCet && <ExamAudioGate paper={paper} syncing={audioSyncing || audioBusy} onSync={syncAudio} onImport={importAudio} />}

      {canStart && (
        <>
          <div className="exams-detail-grid">
            <UiCard className="exams-panel" color="secondary" hover={false}>
              <UiLabel className="mb-2 block">开始答题</UiLabel>
              <h2 className="exams-panel-title">选择你的节奏</h2>
              <p className="exams-panel-copy">练习模式按小节提交并反馈；模考模式计时，最后统一交卷。答题会自动保存。</p>
              <div className="exams-panel-actions">
                <UiButton onClick={() => start("practice")} disabled={Boolean(starting)}>
                  <Play size={16} aria-hidden="true" />{starting === "practice" ? "准备中" : "开始练习"}
                </UiButton>
                <UiButton variant="outline" onClick={() => start("mock")} disabled={Boolean(starting)}>
                  <Clock3 size={16} aria-hidden="true" />{starting === "mock" ? "准备中" : "开始模考"}
                </UiButton>
                {paper.latest_attempt?.status === "in_progress" && (
                  <UiButton variant="secondary" onClick={() => start(paper.latest_attempt?.mode === "mock" ? "mock" : "practice")} disabled={Boolean(starting)}>
                    继续上次答卷
                  </UiButton>
                )}
              </div>
            </UiCard>

            <UiCard className="exams-panel" hover={false}>
              <UiLabel className="mb-2 block">参考答案</UiLabel>
              <h2 className="exams-panel-title">{answerStatusLabels[paper.answer_key_status] || "答案需检查"}</h2>
              <p className="exams-panel-copy">没有答案也可以作答；配置后客观题会自动判分。手工填写的答案优先保留。</p>
              <label className="exams-file-trigger">
                <Upload size={15} aria-hidden="true" />
                <span>{keyFile ? keyFile.name : "上传答案 PDF / 图片 / 文本"}</span>
                <input hidden type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.md" onChange={(event) => setKeyFile(event.target.files?.[0] || null)} />
              </label>
              <textarea
                value={keyText}
                onChange={(event) => setKeyText(event.target.value)}
                className="exams-answer-textarea"
                placeholder="或粘贴：1.C 2.A 3.B ..."
              />
              <UiButton size="sm" onClick={submitKey} disabled={keyLoading || (!keyFile && !keyText.trim())}>
                <Save size={15} aria-hidden="true" />{keyLoading ? "提交中" : "提交答案"}
              </UiButton>
            </UiCard>
          </div>

          <div className="exams-counts-strip">
            {detailCounts.map(([label, count]) => (
              <div key={label} className="exams-count-cell">
                <span>{label}</span>
                <strong>{count} <small>{isIeltsReading && label === "阅读段落" ? "篇" : "题"}</small></strong>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="exams-source-footer">
        <p className="exams-source-label">原始材料核对</p>
        <div className="exams-source-links">
          {window.vocabMobile ? (
            <button type="button" className="exams-text-link" onClick={() => setShowPdf(true)}>
              <FileText size={16} aria-hidden="true" />查看原始 PDF
            </button>
          ) : (
            <a className="exams-text-link" href={`/api/exams/${paper.id}/source`} target="_blank" rel="noreferrer">
              <FileText size={16} aria-hidden="true" />在新标签页打开原始 PDF
            </a>
          )}
          {canStart && paper.latest_attempt?.status === "submitted" && (
            <button type="button" onClick={() => onResults(paper.latest_attempt!.id!)} className="exams-text-link">
              查看最近一次结果
            </button>
          )}
        </div>
      </div>

      {showPdf && <ExamPdfModal paper={paper} onClose={() => setShowPdf(false)} />}
    </div>
  );
}

export function ExamAudioGate({ paper, syncing, onSync, onImport }: { paper: ExamPaper; syncing: boolean; onSync: () => void; onImport: (file?: File) => void }) {
  const ready = paper.audio_status === "ready" && (paper.audio_ready_count || 0) >= (paper.audio_required_count || 1);
  const asset = paper.audio_assets?.slice().reverse().find((item) => item.status === "ready") || paper.audio_assets?.[0];
  const localAudio = asset?.source_url?.startsWith("local:");
  const sectionCount = new Set((asset?.segments || []).map((segment) => segment.section).filter(Boolean)).size;
  const error = asset?.error || (paper.audio_status === "failed" ? paper.last_error : null);
  return (
    <div className={`exams-audio-gate${ready ? " is-ready" : ""}`}>
      <div className="exams-audio-gate-head">
        <div className="exams-audio-gate-lead">
          <div className="exams-audio-gate-icon"><Headphones size={20} aria-hidden="true" /></div>
          <div>
            <UiLabel className="mb-1 block">CET 听力理解</UiLabel>
            <h2>{ready ? localAudio ? "本机录音已保存" : "真实音频已就绪" : syncing ? window.vocabMobile ? "正在保存录音" : "正在同步真实音频" : "暂不能开始答题"}</h2>
            <p className="exams-audio-gate-copy">
              {ready
                ? localAudio ? "已保存本机录音，请确认与试卷匹配。录音未提供分节标记。" : `已匹配 ${paper.audio_ready_count || 0}/${paper.audio_required_count || 1} 个真题音频，${sectionCount || 3} 个 Section 可按片段定位。`
                : window.vocabMobile ? "请选择与试卷对应的听力录音，保存后即可作答。" : "CET4/CET6 的听力必须使用对应套次的真题录音；音频未完整校验前，整份试卷不可作答。"}
            </p>
          </div>
        </div>
        {window.vocabMobile ? (
          <label className={`exams-file-trigger exams-file-trigger--inline${syncing ? " opacity-50" : ""}`}>
            <Upload size={15} aria-hidden="true" />{syncing ? "保存中" : ready ? "更换本机录音" : "选择本机录音"}
            <input type="file" hidden accept=".mp3,.m4a,.mp4,.wav,audio/mpeg,audio/mp4,audio/wav" disabled={syncing} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; onImport(file); }} />
          </label>
        ) : (
          <UiButton size="sm" variant={ready ? "outline" : "primary"} onClick={onSync} disabled={syncing}>
            {syncing ? <Loader2 className="spin" size={15} aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}
            {syncing ? "同步中" : ready ? "重新同步" : "同步真题音频"}
          </UiButton>
        )}
      </div>
      {ready && asset && !localAudio && (
        <div className="exams-audio-sections">
          {(["A", "B", "C"] as const).map((section) => {
            const count = asset.segments.filter((segment) => segment.section === section).length;
            return <span key={section}>Section {section} · {count ? `${count} 篇` : "已包含"}</span>;
          })}
          <span>原文{asset.transcript.length ? "已同步" : "未提供"}</span>
        </div>
      )}
      {error && <p className="exams-alert" role="alert">{error}</p>}
    </div>
  );
}

export function ProgressPanel({ paper }: { paper: ExamPaper }) {
  return (
    <div className="exams-progress-panel">
      <div className="exams-progress-head">
        <div>
          <p className="exams-eyebrow">{statusLabels[paper.status] || "处理中"}</p>
          <h2>{paper.latest_job?.stage || "正在准备"}</h2>
        </div>
        <strong className="exams-progress-percent">{jobProgress(paper)}%</strong>
      </div>
      <ProgressMeter className="mt-4" label="试卷解析进度" value={jobProgress(paper)} />
      <p className="exams-progress-note">MinerU 在本机后台处理，不需要一直停留在当前页面。</p>
    </div>
  );
}
