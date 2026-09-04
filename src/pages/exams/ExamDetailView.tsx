import { useState } from "react";
import { AlertTriangle, Check, Clock3, FileText, Headphones, Loader2, Play, RotateCcw, Save, Trash2, Upload } from "lucide-react";
import { NeoButton, NeoCard, NeoLabel } from "../../components/neo";
import { BackButton } from "../../components/ui";
import { request, upload } from "../../api/client";
import { answerStatusLabels, completionLabels, examCategoryLabels, jobProgress, paperCategory, statusLabels } from "./examsUtils";
import type { ExamAttempt, ExamPaper, ExamQuestion } from "../../types";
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
    const form = new FormData();
    if (keyFile) form.append("file", keyFile);
    if (keyText.trim()) form.append("text", keyText.trim());
    setKeyLoading(true);
    try {
      await upload(`/exams/${paper.id}/answer-key`, form);
      setKeyText(""); setKeyFile(null);
      flash("答案已进入后台解析");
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
  return (
    <div className="py-8">
      <BackButton onClick={onBack} />
      <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
        <div><NeoLabel className="mb-2 block text-neo-accent">试卷详情</NeoLabel><h1 className="max-w-3xl text-4xl font-black tracking-tight md:text-6xl">{paper.title}</h1><p className="mt-3 font-bold text-neo-black/60">{paper.original_name} · {paper.total_pages || "-"} 页 · {paper.questions.length} 题</p><div className="mt-3 flex flex-wrap gap-2"><span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-xs font-black">{examCategoryLabels[paperCategory(paper)]}</span>{paper.exam_year && <span className="border-2 border-neo-black bg-white px-2 py-1 text-xs font-black">{paper.exam_year}</span>}<span className="border-2 border-neo-black bg-neo-muted px-2 py-1 text-xs font-black">{completionLabels[paper.completion_status || "not_started"] || "未完成"}</span></div></div>
        <div className="flex flex-wrap items-center gap-3"><NeoButton variant={paper.is_learning ? "secondary" : "primary"} onClick={toggleLearning} disabled={learningLoading}><Check size={17} />{learningLoading ? "更新中" : paper.is_learning ? "已选择学习 · 取消" : "选择开始学习"}</NeoButton><NeoButton variant={completed ? "secondary" : "outline"} onClick={toggleCompletion} disabled={completionLoading}><Check size={17} />{completionLoading ? "更新中" : completed ? "取消完成" : "标记完成"}</NeoButton><button onClick={removePaper} disabled={deleting} className="inline-flex items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 font-black text-neo-accent shadow-neo-sm disabled:opacity-50"><Trash2 size={17} />{deleting ? "删除中" : "删除"}</button></div>
      </div>
      {busy && <ProgressPanel paper={paper} />}
      {paper.status === "failed" && <div className="mt-6 border-4 border-neo-black bg-neo-secondary p-5"><p className="font-black text-neo-accent">{paper.last_error || "试卷处理失败"}</p><NeoButton className="mt-4" onClick={() => request(`/exams/${paper.id}/retry`, { method: "POST" }).then(onRefresh).catch((err) => flash(err instanceof Error ? err.message : "重试失败"))}><RotateCcw size={17} />重试解析</NeoButton></div>}
      {paper.status === "needs_review" && <div className="mt-6 flex items-center justify-between gap-4 border-4 border-neo-black bg-neo-secondary p-5"><div><p className="font-black text-neo-accent">有 {paper.issues.length || paper.questions.filter((q) => q.issue_codes.length).length} 个识别问题</p><p className="mt-1 text-sm font-bold">只需修正异常题目，不需要重新校对整份试卷。</p></div><NeoButton onClick={onReview}><AlertTriangle size={17} />开始校对</NeoButton></div>}
      {isCet && <ExamAudioGate paper={paper} syncing={audioSyncing || audioBusy} onSync={syncAudio} />}
      {canStart && <>
        <div className="mt-5 grid gap-5 lg:grid-cols-[1.3fr_0.7fr]">
          <NeoCard className="p-6" color="secondary"><NeoLabel className="mb-2 block">开始答题</NeoLabel><h2 className="text-3xl font-black">选择你的节奏</h2><p className="mt-2 max-w-xl font-bold text-neo-black/60">练习模式按小节提交并反馈；模考模式计时，最后统一交卷。答题会自动保存。</p><div className="mt-6 flex flex-wrap gap-3"><NeoButton onClick={() => start("practice")} disabled={Boolean(starting)}><Play size={17} />{starting === "practice" ? "准备中" : "开始练习"}</NeoButton><NeoButton variant="outline" onClick={() => start("mock")} disabled={Boolean(starting)}><Clock3 size={17} />{starting === "mock" ? "准备中" : "开始模考"}</NeoButton>{paper.latest_attempt?.status === "in_progress" && <NeoButton variant="secondary" onClick={() => start(paper.latest_attempt?.mode === "mock" ? "mock" : "practice")} disabled={Boolean(starting)}>继续上次答卷</NeoButton>}</div></NeoCard>
          <NeoCard className="p-6" hover={false}><NeoLabel className="mb-2 block">参考答案</NeoLabel><h2 className="text-2xl font-black">{answerStatusLabels[paper.answer_key_status] || "答案需检查"}</h2><p className="mt-2 text-sm font-bold text-neo-black/60">没有答案也可以作答；配置后客观题会自动判分。手工填写的答案优先保留。</p><label className="mt-4 flex cursor-pointer items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 font-black"><Upload size={16} />{keyFile ? keyFile.name : "上传答案 PDF / 图片 / 文本"}<input hidden type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.md" onChange={(event) => setKeyFile(event.target.files?.[0] || null)} /></label><textarea value={keyText} onChange={(event) => setKeyText(event.target.value)} className="mt-3 min-h-[72px] w-full border-4 border-neo-black bg-white p-3 font-bold" placeholder="或粘贴：1.C 2.A 3.B ..." /><NeoButton className="mt-3" onClick={submitKey} disabled={keyLoading || (!keyFile && !keyText.trim())}><Save size={16} />{keyLoading ? "提交中" : "提交答案"}</NeoButton></NeoCard>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">{detailCounts.map(([label, count]) => <div key={label} className="border-4 border-neo-black bg-white p-2.5 shadow-neo-sm"><span className="text-[11px] font-black text-neo-black/60">{label}</span><strong className="mt-0.5 block text-xl font-black">{count} <small className="text-xs text-neo-black/55">{isIeltsReading && label === "阅读段落" ? "篇" : "题"}</small></strong></div>)}</div>
      </>}
      <div className="mt-8 border-t-4 border-neo-black pt-5"><p className="text-sm font-bold text-neo-black/50">原始材料核对</p><a className="mt-2 inline-flex items-center gap-2 font-black text-neo-accent underline" href={`/api/exams/${paper.id}/source`} target="_blank" rel="noreferrer"><FileText size={17} />在新标签页打开原始 PDF</a></div>
      {canStart && paper.latest_attempt?.status === "submitted" && <button onClick={() => onResults(paper.latest_attempt!.id!)} className="mt-4 font-black text-neo-accent underline">查看最近一次结果</button>}
    </div>
  );
}
export function ExamAudioGate({ paper, syncing, onSync }: { paper: ExamPaper; syncing: boolean; onSync: () => void }) {
  const ready = paper.audio_status === "ready" && (paper.audio_ready_count || 0) >= (paper.audio_required_count || 1);
  const asset = paper.audio_assets?.find((item) => item.status === "ready") || paper.audio_assets?.[0];
  const sectionCount = new Set((asset?.segments || []).map((segment) => segment.section).filter(Boolean)).size;
  const error = asset?.error || (paper.audio_status === "failed" ? paper.last_error : null);
  return (
    <div className={`mt-6 border-4 border-neo-black p-5 shadow-neo-sm ${ready ? "bg-white" : "bg-neo-secondary"}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="border-2 border-neo-black bg-neo-cream p-2"><Headphones size={22} /></div>
          <div>
            <NeoLabel className="mb-1 block text-neo-accent">CET 听力理解</NeoLabel>
            <h2 className="text-2xl font-black">{ready ? "真实音频已就绪" : syncing ? "正在同步真实音频" : "暂不能开始答题"}</h2>
            <p className="mt-1 max-w-2xl text-sm font-bold text-neo-black/65">
              {ready
                ? `已匹配 ${paper.audio_ready_count || 0}/${paper.audio_required_count || 1} 个真题音频，${sectionCount || 3} 个 Section 可按片段定位。`
                : "CET4/CET6 的听力必须使用对应套次的真题录音；音频未完整校验前，整份试卷不可作答。"}
            </p>
          </div>
        </div>
        <NeoButton size="sm" variant={ready ? "outline" : "primary"} onClick={onSync} disabled={syncing}>
          {syncing ? <Loader2 className="spin" size={16} /> : <RotateCcw size={16} />}
          {syncing ? "同步中" : ready ? "重新同步" : "同步真题音频"}
        </NeoButton>
      </div>
      {ready && asset && <div className="mt-4 flex flex-wrap gap-2 text-xs font-black">
        {(["A", "B", "C"] as const).map((section) => {
          const count = asset.segments.filter((segment) => segment.section === section).length;
          return <span key={section} className="border-2 border-neo-black bg-neo-cream px-2 py-1">Section {section} · {count ? `${count} 篇` : "已包含"}</span>;
        })}
        <span className="border-2 border-neo-black bg-neo-cream px-2 py-1">原文{asset.transcript.length ? "已同步" : "未提供"}</span>
      </div>}
      {error && <p className="mt-3 border-2 border-neo-black bg-white p-3 text-sm font-bold text-neo-accent">{error}</p>}
    </div>
  );
}
export function ProgressPanel({ paper }: { paper: ExamPaper }) {
  return <div className="mt-8 border-4 border-neo-black bg-white p-6 shadow-neo"><div className="flex items-center justify-between gap-4"><div><p className="font-black text-neo-accent">{statusLabels[paper.status] || "处理中"}</p><h2 className="mt-1 text-2xl font-black">{paper.latest_job?.stage || "正在准备"}</h2></div><strong className="text-3xl font-black">{jobProgress(paper)}%</strong></div><div className="mt-5 h-5 border-4 border-neo-black bg-neo-cream"><i className="block h-full bg-neo-accent transition-all" style={{ width: `${jobProgress(paper)}%` }} /></div><p className="mt-3 text-sm font-bold text-neo-black/55">MinerU 在本机后台处理，不需要一直停留在当前页面。</p></div>;
}
