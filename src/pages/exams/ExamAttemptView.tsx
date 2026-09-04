import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, Clock3, FileText } from "lucide-react";
import { NeoButton, NeoLabel } from "../../components/neo";
import { request } from "../../api/client";
import { answerMap, isListeningSection, parseServerTimestamp, questionBindColor, sectionNavTone } from "./examsUtils";
import { ExamLearningMaterial } from "./ExamLearningMaterial";
import { ExamPdfModal } from "./ExamPdfModal";
import { ListeningSectionView } from "./attempt/ListeningSectionView";
import { SharedChoiceOptions, SharedChoiceQuestionList } from "./attempt/SharedChoice";
import { QuestionCard, SectionBlocks } from "./attempt/SectionBlocks";
import { WritingEditor, WritingQuestionList } from "./attempt/Writing";
import type { ExamAnnotation, ExamAttempt, ExamPaper } from "../../types";
export function ExamAttemptView({ paper, initialAttempt, onExit, onSubmitted, flash }: { paper: ExamPaper; initialAttempt: ExamAttempt; onExit: () => void; onSubmitted: (attemptId: string) => void; flash: (message: string) => void }) {
  const [attempt, setAttempt] = useState(initialAttempt);
  const [answers, setAnswers] = useState<Record<string, string>>(() => answerMap(initialAttempt));
  const [learningMode, setLearningMode] = useState(false);
  const [learningModalOpen, setLearningModalOpen] = useState(false);
  const questionSections = useMemo(() => paper.sections.filter((section) => paper.questions.some((question) => question.section_id === section.id)), [paper]);
  const [sectionId, setSectionId] = useState(questionSections[0]?.id || paper.questions[0]?.section_id || "");
  const [activeQuestionId, setActiveQuestionId] = useState(paper.questions.find((question) => question.section_id === sectionId)?.id || paper.questions[0]?.id || "");
  const [saving, setSaving] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const [annotations, setAnnotations] = useState<ExamAnnotation[]>([]);
  const [playedMockAudioSections, setPlayedMockAudioSections] = useState<string[]>(() => (initialAttempt.audio_plays || []).map((play) => play.scope_key));
  const [remaining, setRemaining] = useState<number | null>(() => attempt.mode === "mock" && attempt.duration_seconds ? Math.max(0, attempt.duration_seconds - Math.floor((Date.now() - parseServerTimestamp(attempt.started_at)) / 1000)) : null);
  const answersRef = useRef<Record<string, string>>({});
  const timers = useRef<Record<string, number>>({});
  const submittedRef = useRef(false);
  const materialPaneRef = useRef<HTMLElement | null>(null);
  const answerPaneRef = useRef<HTMLElement | null>(null);

  answersRef.current = answers;

  const currentQuestions = paper.questions.filter((question) => question.section_id === sectionId);
  const currentSection = paper.sections.find((section) => section.id === sectionId);
  const currentAudio = paper.audio_assets?.find((asset) => asset.section_id === sectionId && asset.status === "ready")
    || paper.audio_assets?.find((asset) => asset.status === "ready");
  const listeningSection = isListeningSection(currentSection);
  const sharedQuestions = currentQuestions.filter((question) => question.question_type === "shared_choice");
  const isSharedChoiceSection = sharedQuestions.length > 0 && sharedQuestions.length === currentQuestions.length;
  const sharedMaterialBlocks = paper.blocks.filter((block) =>
    block.section_id === sectionId && (block.block_type === "instruction" || block.block_type === "passage" || block.block_type === "reading_passage"),
  );
  const isWritingSection = currentQuestions.length > 0 && currentQuestions.every((question) => question.question_type === "long_text");
  const activeSharedQuestion = sharedQuestions.find((question) => question.id === activeQuestionId) || sharedQuestions[0] || null;
  const activeWritingQuestion = currentQuestions.find((question) => question.id === activeQuestionId) || currentQuestions[0] || null;
  const writingImageUrl = isWritingSection ? paper.blocks.find((block) => block.section_id === sectionId && block.block_type === "image" && block.image_url)?.image_url : null;
  const submittedSections = new Set(attempt.answers.filter((answer) => answer.submitted_at).map((answer) => paper.questions.find((question) => question.id === answer.question_id)?.section_id));
  const locked = submittedSections.has(sectionId);

  useEffect(() => {
    request<{ annotations: ExamAnnotation[] }>(`/exams/${paper.id}/annotations`)
      .then((result) => setAnnotations(result.annotations))
      .catch(() => setAnnotations([]));
  }, [paper.id]);

  useEffect(() => {
    materialPaneRef.current?.scrollTo({ top: 0 });
  }, [sectionId]);

  useEffect(() => {
    if (listeningSection || isWritingSection) setLearningMode(false);
  }, [listeningSection, isWritingSection]);

  function focusQuestion(questionId: string) {
    setActiveQuestionId(questionId);
    window.requestAnimationFrame(() => {
      const materialContainer = materialPaneRef.current;
      const materialTarget = materialContainer?.querySelector<HTMLElement>(`[data-question-id="${questionId}"]`);
      if (materialContainer && materialTarget) {
        const targetRect = materialTarget.getBoundingClientRect();
        const containerRect = materialContainer.getBoundingClientRect();
        const nextTop = materialContainer.scrollTop + targetRect.top - containerRect.top - (materialContainer.clientHeight - targetRect.height) / 2;
        materialContainer.scrollTo({ top: Math.max(0, nextTop), behavior: "smooth" });
      }
      const answerTarget = answerPaneRef.current?.querySelector<HTMLElement>(`[data-question-id="${questionId}"]`);
      if (answerTarget) answerTarget.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  async function createAnnotation(values: Omit<ExamAnnotation, "id" | "paper_id" | "user_id" | "created_at" | "updated_at">): Promise<ExamAnnotation | null> {
    try {
      const created = await request<ExamAnnotation>(`/exams/${paper.id}/annotations`, { method: "POST", body: JSON.stringify(values) });
      setAnnotations((current) => [...current, created]);
      return created;
    } catch (err) {
      flash(err instanceof Error ? err.message : "批注保存失败");
      return null;
    }
  }

  async function deleteAnnotation(annotationId: string) {
    try {
      await request(`/exams/${paper.id}/annotations/${annotationId}`, { method: "DELETE" });
      setAnnotations((current) => current.filter((annotation) => annotation.id !== annotationId));
    } catch (err) {
      flash(err instanceof Error ? err.message : "批注删除失败");
    }
  }

  useEffect(() => {
    if (attempt.mode !== "mock" || attempt.status !== "in_progress" || remaining === null) return;
    const timer = window.setInterval(() => {
      const next = Math.max(0, (attempt.duration_seconds || 0) - Math.floor((Date.now() - parseServerTimestamp(attempt.started_at)) / 1000));
      setRemaining(next);
      if (next === 0 && !submittedRef.current) submitAll(true);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [attempt.id, attempt.status, attempt.started_at, attempt.duration_seconds, remaining === null]);

  useEffect(() => () => {
    Object.values(timers.current).forEach((timer) => window.clearTimeout(timer));
    void flushAnswers();
  }, []);

  async function persist(questionId: string, value: string) {
    try { await request(`/exam-attempts/${attempt.id}/answers/${questionId}`, { method: "PUT", body: JSON.stringify({ answer: value }) }); }
    catch (err) { flash(err instanceof Error ? err.message : "答案保存失败"); }
  }

  async function recordMockAudioPlay(scopeKey: string) {
    const asset = paper.audio_assets?.find((item) => item.status === "ready");
    if (!asset) return false;
    try {
      const result = await request<{ allowed: boolean }>(`/exam-attempts/${attempt.id}/audio/${asset.id}/plays`, { method: "POST", body: JSON.stringify({ scope_key: scopeKey }) });
      setPlayedMockAudioSections((current) => current.includes(scopeKey) ? current : [...current, scopeKey]);
      return result.allowed;
    } catch (err) {
      flash(err instanceof Error ? err.message : "听力播放记录失败");
      return false;
    }
  }

  function changeAnswer(questionId: string, value: string) {
    if (locked || attempt.status !== "in_progress") return;
    setAnswers((current) => ({ ...current, [questionId]: value }));
    if (timers.current[questionId]) window.clearTimeout(timers.current[questionId]);
    timers.current[questionId] = window.setTimeout(() => {
      void persist(questionId, value).finally(() => { delete timers.current[questionId]; });
    }, 500);
  }

  async function flushAnswers() {
    Object.values(timers.current).forEach((timer) => window.clearTimeout(timer));
    await Promise.all(Object.entries(answersRef.current).map(([questionId, value]) => persist(questionId, value)));
  }

  async function reloadAttempt() {
    const next = await request<ExamAttempt>(`/exam-attempts/${attempt.id}`);
    setAttempt(next); setAnswers(answerMap(next));
  }

  async function submitSection() {
    if (!currentSection || locked) return;
    if (!window.confirm(`确认提交 ${currentSection.title}？提交后本节会显示结果并锁定。`)) return;
    setSaving(true);
    try { await flushAnswers(); await request(`/exam-attempts/${attempt.id}/sections/${currentSection.id}/submit`, { method: "POST" }); await reloadAttempt(); flash("本节已提交"); }
    catch (err) { flash(err instanceof Error ? err.message : "提交失败"); }
    finally { setSaving(false); }
  }

  async function submitAll(auto = false) {
    if (submittedRef.current || attempt.status !== "in_progress") return;
    submittedRef.current = true; setSaving(true);
    try { await flushAnswers(); await request(`/exam-attempts/${attempt.id}/submit`, { method: "POST" }); onSubmitted(attempt.id); }
    catch (err) { submittedRef.current = false; flash(err instanceof Error ? err.message : "交卷失败"); }
    finally { setSaving(false); if (auto) flash("时间到，系统已提交答卷"); }
  }

  async function navigateSection(id: string) {
    await flushAnswers();
    setSectionId(id);
    setActiveQuestionId(paper.questions.find((question) => question.section_id === id)?.id || "");
  }

  function goToQuestion(offset: -1 | 1) {
    const currentIndex = paper.questions.findIndex((question) => question.id === activeQuestionId);
    const targetQuestion = currentIndex >= 0 ? paper.questions[currentIndex + offset] : paper.questions[offset === 1 ? 0 : paper.questions.length - 1];
    if (!targetQuestion) return;
    if (targetQuestion.section_id && targetQuestion.section_id !== sectionId) {
      void navigateSection(targetQuestion.section_id).then(() => {
        window.setTimeout(() => focusQuestion(targetQuestion.id), 0);
      });
      return;
    }
    focusQuestion(targetQuestion.id);
  }

  function formatTime(value: number | null) {
    if (value === null) return "练习模式 · 自动保存";
    return `${String(Math.floor(value / 3600)).padStart(2, "0")}:${String(Math.floor((value % 3600) / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }

  return (
    <div className="py-5">
      <div className="border-4 border-neo-black bg-neo-cream p-3 shadow-neo-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button onClick={onExit} className="inline-flex items-center gap-2 font-black">
            <ArrowLeft size={18} />
            退出答题
          </button>
          <div className="flex items-center gap-3">
            <span className="border-2 border-neo-black bg-white px-3 py-1 text-sm font-black">
              {attempt.mode === "mock" ? "模考" : "练习"}
            </span>
            <button
              type="button"
              aria-pressed={learningMode}
              disabled={listeningSection || isWritingSection}
              onClick={() => setLearningMode((current) => !current)}
              title={listeningSection || isWritingSection ? "听力和写作暂不支持学习模式" : "切换材料学习模式"}
              className={`border-2 border-neo-black px-3 py-1 text-sm font-black transition ${learningMode ? "bg-neo-accent text-white" : "bg-white"} disabled:cursor-not-allowed disabled:opacity-40`}
            >
              {learningMode ? "退出学习模式" : "学习模式"}
            </button>
            <strong className={remaining !== null && remaining < 300 ? "text-neo-accent" : ""}>
              <Clock3 className="mr-1 inline" size={17} />
              {formatTime(remaining)}
            </strong>
            {currentSection && (
              <button onClick={submitSection} disabled={locked || saving} className="border-2 border-neo-black bg-white px-3 py-1 text-sm font-black disabled:opacity-50">
                {locked ? "本节已提交" : "提交本节"}
              </button>
            )}
            <NeoButton size="sm" onClick={() => submitAll()} disabled={saving || attempt.status !== "in_progress"}>
              {saving ? "保存中" : "交卷"}
            </NeoButton>
          </div>
        </div>
      </div>

      <aside className="mt-5 w-full border-2 border-neo-black bg-white p-2 shadow-neo-sm">
        <div className="flex flex-wrap gap-1.5">
          {questionSections.map((section) => {
            const tone = sectionNavTone(section, paper.questions);
            return (
              <button
                key={section.id}
                onClick={() => { void navigateSection(section.id); }}
                title={section.title}
                className={`section-nav-item section-nav-${tone} ${section.id === sectionId ? "section-nav-item-active" : ""} inline-flex w-auto min-h-0 flex-none items-center gap-2 border-2 px-2 py-1 text-left text-xs font-black leading-tight transition`}
              >
                <span className="shrink-0 whitespace-nowrap">{section.title}</span>
                <ChevronRight size={14} strokeWidth={3} className="shrink-0" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </aside>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-2 border-neo-black bg-neo-secondary px-3 py-2 text-xs font-black" aria-label="统一答题方式">
        <span className="border-2 border-neo-black bg-white px-2 py-1">答题方式</span>
        <span>{listeningSection ? "左侧播放听力，右侧选择答案" : isWritingSection ? "左侧查看题目/图表，右侧完成写作" : isSharedChoiceSection ? "左侧选择题号和查看材料，右侧选择答案" : "左侧查看材料，右侧选择或填写答案"}</span>
        <span className="text-neo-black/60">答案自动保存</span>
      </div>

      <div className="mt-5 grid gap-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section ref={materialPaneRef} className="scrollbar-hidden min-w-0 sm:sticky sm:top-[80px] sm:max-h-[calc(100vh-100px)] sm:self-start sm:overflow-y-auto sm:pr-1">
          <div className="mb-4 border-b-4 border-neo-black bg-neo-cream pb-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <NeoLabel className="mb-1 block text-neo-accent">{listeningSection ? "听力音频" : isWritingSection ? "写作题目" : isSharedChoiceSection ? "题目" : "材料正文"}</NeoLabel>
              </div>
              <button type="button" onClick={() => setShowPdf(true)} className="inline-flex items-center gap-2 border-2 border-neo-black bg-white px-3 py-2 text-sm font-black shadow-neo-sm">
                <FileText size={16} />
                查看全部 PDF
              </button>
            </div>
          </div>
          {listeningSection ? (
            <ListeningSectionView asset={currentAudio} mode={attempt.mode} locked={locked} playedMockSections={playedMockAudioSections} onMockPlay={recordMockAudioPlay} />
          ) : isWritingSection ? (
            <WritingQuestionList
              questions={currentQuestions}
              answers={answers}
              activeQuestionId={activeQuestionId}
              imageUrl={writingImageUrl}
              onSelect={setActiveQuestionId}
            />
          ) : learningMode ? (
            <div className="space-y-4">
              {isSharedChoiceSection && (
                <SharedChoiceQuestionList
                  questions={sharedQuestions}
                  answers={answers}
                  activeQuestionId={activeQuestionId}
                  onSelect={setActiveQuestionId}
                />
              )}
              <ExamLearningMaterial
                blocks={paper.blocks.filter((block) => block.section_id === sectionId)}
                flash={flash}
                onModalChange={setLearningModalOpen}
              />
            </div>
          ) : isSharedChoiceSection ? (
            <div className="space-y-4">
              <SharedChoiceQuestionList
                questions={sharedQuestions}
                answers={answers}
                activeQuestionId={activeQuestionId}
                onSelect={setActiveQuestionId}
              />
              <SectionBlocks
                blocks={sharedMaterialBlocks}
                questions={sharedQuestions}
                answers={answers}
                activeQuestionId={activeQuestionId}
                annotations={annotations}
                onCreateAnnotation={createAnnotation}
                onDeleteAnnotation={deleteAnnotation}
                onQuestionFocus={focusQuestion}
              />
            </div>
          ) : (
            <SectionBlocks
              blocks={paper.blocks.filter((block) => block.section_id === sectionId)}
              questions={paper.questions.filter((question) => question.section_id === sectionId)}
              answers={answers}
              activeQuestionId={activeQuestionId}
                annotations={annotations}
                onCreateAnnotation={createAnnotation}
                onDeleteAnnotation={deleteAnnotation}
                onQuestionFocus={focusQuestion}
              />
          )}
        </section>

        <section ref={answerPaneRef} className="min-w-0 sm:pr-1" aria-label="答题区">
          <div className="mb-3 flex items-center justify-between gap-3 border-b-2 border-neo-black/10 pb-2">
            <NeoLabel className="text-neo-accent">右侧作答</NeoLabel>
            <span className="text-xs font-black text-neo-black/50">选择或填写后自动保存</span>
          </div>
          {isWritingSection ? (
            activeWritingQuestion ? (
              <WritingEditor
                question={activeWritingQuestion}
                value={answers[activeWritingQuestion.id] || ""}
                locked={locked || Boolean(attempt.answers.find((answer) => answer.question_id === activeWritingQuestion.id)?.submitted_at) || attempt.status !== "in_progress"}
                feedback={attempt.answers.find((answer) => answer.question_id === activeWritingQuestion.id)?.feedback || null}
                onChange={(value) => changeAnswer(activeWritingQuestion.id, value)}
                onBlur={() => { void flushAnswers(); }}
              />
            ) : null
          ) : isSharedChoiceSection ? (
            activeSharedQuestion ? (
              <SharedChoiceOptions
                question={activeSharedQuestion}
                value={answers[activeSharedQuestion.id] || ""}
                locked={locked || Boolean(attempt.answers.find((answer) => answer.question_id === activeSharedQuestion.id)?.submitted_at) || attempt.status !== "in_progress"}
                feedback={attempt.answers.find((answer) => answer.question_id === activeSharedQuestion.id)?.feedback || null}
                onChange={(value) => changeAnswer(activeSharedQuestion.id, value)}
                onBlur={() => { void flushAnswers(); }}
              />
            ) : null
          ) : currentQuestions.map((question, questionIndex) => {
            const saved = attempt.answers.find((answer) => answer.question_id === question.id);
            const isActive = question.id === activeQuestionId;
            return (
              <QuestionCard
                key={question.id}
                question={question}
                value={answers[question.id] || ""}
                locked={locked || Boolean(saved?.submitted_at) || attempt.status !== "in_progress"}
                feedback={saved?.submitted_at ? saved.feedback : null}
                active={isActive}
                annotationColor={annotations.some((annotation) => annotation.question_id === question.id) ? questionBindColor(questionIndex) : null}
                onFocus={() => focusQuestion(question.id)}
                onChange={(value) => changeAnswer(question.id, value)}
                onBlur={() => { void flushAnswers(); }}
              />
            );
          })}
        </section>
      </div>

      {!learningModalOpen && (() => {
        const currentIndex = paper.questions.findIndex((question) => question.id === activeQuestionId);
        const hasPrevious = currentIndex > 0;
        const hasNext = currentIndex >= 0 && currentIndex < paper.questions.length - 1;
        return (
          <nav aria-label="题目导航" className="sticky bottom-3 z-20 mt-5 flex items-center justify-between gap-3 border-4 border-neo-black bg-neo-cream/95 p-3 shadow-neo backdrop-blur">
            <button
              type="button"
              onClick={() => goToQuestion(-1)}
              disabled={!hasPrevious || saving}
              className="inline-flex items-center gap-2 border-2 border-neo-black bg-white px-4 py-2 text-sm font-black shadow-neo-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowLeft size={16} strokeWidth={3} />
              上一题
            </button>
            <span className="text-center text-xs font-black text-neo-black/60">第 {currentIndex >= 0 ? currentIndex + 1 : "—"} / {paper.questions.length} 题</span>
            <button
              type="button"
              onClick={() => goToQuestion(1)}
              disabled={!hasNext || saving}
              className="inline-flex items-center gap-2 border-2 border-neo-black bg-white px-4 py-2 text-sm font-black shadow-neo-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              下一题
              <ArrowRight size={16} strokeWidth={3} />
            </button>
          </nav>
        );
      })()}

      {showPdf && <ExamPdfModal paper={paper} onClose={() => setShowPdf(false)} />}
    </div>
  );
}
