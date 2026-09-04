import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { annotationColors, createRangeFromOffsets, displayAnnotationColor, getTextOffset, isInstructionNumber, questionBindColor, questionBindPalette, readingMaterialOnly, selectedOptionText, typeLabels, type PendingAnnotation } from "../examsUtils";
import { renderAnnotatedText } from "../AnnotatedText";
import type { ExamAnnotation, ExamAnnotationColor, ExamContentBlock, ExamQuestion } from "../../../types";
export function installExamHighlights(root: HTMLElement, annotations: ExamAnnotation[]) {
  type HighlightHandle = { add: (range: Range) => void };
  type HighlightApi = { set: (name: string, highlight: HighlightHandle) => void; delete: (name: string) => void };
  type HighlightWindow = { CSS?: { highlights?: HighlightApi }; Highlight?: new () => HighlightHandle };
  const highlightWindow = window as unknown as HighlightWindow;
  const highlights = highlightWindow.CSS?.highlights;
  const HighlightConstructor = highlightWindow.Highlight;
  const names = annotationColors.map((color) => `exam-highlight-${color.key}`);
  names.forEach((name) => highlights?.delete(name));
  const removeFallbackMarks = () => {
    root.querySelectorAll<HTMLElement>("mark[data-exam-highlight-fallback]").forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
      parent.normalize();
    });
  };
  removeFallbackMarks();
  if (!highlights || !HighlightConstructor) {
    for (const annotation of annotations) {
      const block = root.querySelector<HTMLElement>(`[data-annotation-block-id="${annotation.content_block_id}"]`);
      // Cloze passages contain interactive answer buttons. Keep their DOM intact in
      // browsers without Custom Highlight support; plain reading passages can use
      // a mark element safely as a visual fallback.
      if (!block || block.querySelector("[data-question-id]")) continue;
      const range = createRangeFromOffsets(block, annotation.start_offset, annotation.end_offset);
      if (!range) continue;
      try {
        const mark = document.createElement("mark");
        mark.dataset.examHighlightFallback = "true";
        mark.className = `exam-annotation-fallback exam-highlight-${annotation.color}`;
        range.surroundContents(mark);
      } catch {
        // A selection crossing a nested element cannot be wrapped safely. The
        // annotation remains persisted and editable from the marker list.
      }
    }
    return removeFallbackMarks;
  }

  const byColor = new Map<ExamAnnotationColor, HighlightHandle>();
  for (const color of annotationColors) byColor.set(color.key, new HighlightConstructor());
  for (const annotation of annotations) {
    const block = root.querySelector<HTMLElement>(`[data-annotation-block-id="${annotation.content_block_id}"]`);
    const range = block && createRangeFromOffsets(block, annotation.start_offset, annotation.end_offset);
    if (range) byColor.get(annotation.color)?.add(range);
  }
  for (const color of annotationColors) highlights.set(`exam-highlight-${color.key}`, byColor.get(color.key)!);
  return () => {
    names.forEach((name) => highlights.delete(name));
    removeFallbackMarks();
  };
}
export function SectionBlocks({ blocks, questions, answers, activeQuestionId, annotations, onCreateAnnotation, onDeleteAnnotation, onQuestionFocus }: {
  blocks: ExamContentBlock[];
  questions: ExamQuestion[];
  answers: Record<string, string>;
  activeQuestionId: string;
  annotations: ExamAnnotation[];
  onCreateAnnotation: (values: Omit<ExamAnnotation, "id" | "paper_id" | "user_id" | "created_at" | "updated_at">) => Promise<ExamAnnotation | null>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
  onQuestionFocus: (questionId: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [pendingSelection, setPendingSelection] = useState<PendingAnnotation | null>(null);
  const instructionBlocks = blocks.filter((block) => block.block_type === "instruction");
  const passageBlocks = blocks.filter((block) => block.block_type === "passage" || block.block_type === "reading_passage");
  const imageBlocks = blocks.filter((block) => block.block_type === "image");
  const optionBlocks = blocks.filter((block) => block.block_type === "option_group");
  const answerSlotQuestions = questions.filter((question) => question.question_type === "shared_choice" || question.question_type === "short_answer");
  const answerSlotNumbers = [...new Set(answerSlotQuestions.map((question) => question.number))].sort((left, right) => right - left).map(String).join("|");
  const answerSlotMatcher = answerSlotNumbers ? new RegExp(`(?<!\\d)(?:${answerSlotNumbers})(?!\\d)`) : null;
  const answeredSlotCount = answerSlotQuestions.filter((question) => Boolean(answers[question.id]?.trim())).length;
  const blockKey = blocks.map((block) => block.id).join("|");
  const visibleAnnotations = annotations.filter((annotation) => blocks.some((block) => block.id === annotation.content_block_id));
  const renderedAnnotations = visibleAnnotations.map((annotation) => ({ ...annotation, color: displayAnnotationColor(annotation, questions) }));

  useEffect(() => {
    if (!rootRef.current) return;
    return installExamHighlights(rootRef.current, renderedAnnotations);
  }, [blockKey, renderedAnnotations]);

  function handleTextSelection(event: React.MouseEvent<HTMLElement>, contentBlockId: string) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const container = event.currentTarget;
    if (!container.contains(range.commonAncestorContainer)) return;
    const rawText = selection.toString();
    const selectedText = rawText.trim();
    if (!selectedText) return;
    const leadingWhitespace = rawText.length - rawText.trimStart().length;
    const startOffset = getTextOffset(container, range.startContainer, range.startOffset) + leadingWhitespace;
    const endOffset = getTextOffset(container, range.endContainer, range.endOffset) - (rawText.length - rawText.trimEnd().length);
    if (endOffset <= startOffset) return;
    const rect = range.getBoundingClientRect();
    const toolbarHeight = 140;
    const placement = rect.top > toolbarHeight + 12 ? "above" : "below";
    setPendingSelection({
      contentBlockId,
      sectionId: blocks.find((block) => block.id === contentBlockId)?.section_id || null,
      startOffset,
      endOffset,
      selectedText,
      left: Math.max(12, Math.min(window.innerWidth - 332, rect.left)),
      top: placement === "above"
        ? Math.max(12, rect.top - 8)
        : Math.max(12, Math.min(window.innerHeight - 190, rect.bottom + 8)),
      placement,
    });
  }

  function handleAnnotationDoubleClick(event: React.MouseEvent<HTMLElement>, contentBlockId: string) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const container = event.currentTarget;
    if (!container.contains(range.commonAncestorContainer)) return;
    const selectedText = selection.toString().trim();
    if (!selectedText) return;
    const startOffset = getTextOffset(container, range.startContainer, range.startOffset);
    const endOffset = getTextOffset(container, range.endContainer, range.endOffset);
    const annotation = annotations.find((item) => item.content_block_id === contentBlockId && item.start_offset < endOffset && item.end_offset > startOffset);
    if (!annotation) return;
    event.preventDefault();
    setPendingSelection(null);
    void onDeleteAnnotation(annotation.id);
    selection.removeAllRanges();
  }

  async function saveHighlight(color: ExamAnnotationColor, questionId: string | null = null) {
    if (!pendingSelection) return;
    const saved = await onCreateAnnotation({
      content_block_id: pendingSelection.contentBlockId,
      section_id: pendingSelection.sectionId,
      question_id: questionId,
      start_offset: pendingSelection.startOffset,
      end_offset: pendingSelection.endOffset,
      selected_text: pendingSelection.selectedText,
      color,
    });
    if (saved) {
      setPendingSelection(null);
      window.getSelection()?.removeAllRanges();
    }
  }

  return (
    <div ref={rootRef} className="relative mb-5">
      <article className="border-4 border-neo-black bg-white p-5 shadow-neo-sm">
        {answerSlotQuestions.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-2 border-2 border-neo-accent bg-neo-secondary p-3 text-xs font-black" aria-label="原文作答区域提示">
            <span className="border-2 border-neo-black bg-white px-2 py-1">作答区域</span>
            <span className="bg-yellow-200 px-2 py-1">黄色题号：待作答</span>
            <span className="bg-neo-secondary px-2 py-1 ring-2 ring-neo-accent">绿色题号：已填写</span>
            <span className="text-neo-black/60">点击题号可定位右侧答案</span>
            <span className="ml-auto">已填写 {answeredSlotCount}/{answerSlotQuestions.length}</span>
          </div>
        )}
        {instructionBlocks.length > 0 && (
          <div className="border-b-2 border-neo-black/10 pb-4 text-sm font-bold leading-6 text-neo-black/70">
            {instructionBlocks.map((block) => {
              const blockAnnotations = renderedAnnotations.filter((annotation) => annotation.content_block_id === block.id);
              if (answerSlotMatcher?.test(block.content)) {
                return <PassageWithBlanks key={block.id} content={block.content} blockId={block.id} questions={answerSlotQuestions} answers={answers} activeQuestionId={activeQuestionId} annotations={blockAnnotations} onQuestionFocus={onQuestionFocus} onTextSelection={handleTextSelection} onAnnotationDoubleClick={handleAnnotationDoubleClick} />;
              }
              return <p key={block.id}>{block.content}</p>;
            })}
          </div>
        )}
        {passageBlocks.length > 0 && (
          <div className={`${instructionBlocks.length > 0 ? "pt-5" : ""} space-y-5`}>
            {passageBlocks.map((block) => {
              const blockAnnotations = renderedAnnotations.filter((annotation) => annotation.content_block_id === block.id);
              const materialContent = block.block_type === "reading_passage" ? readingMaterialOnly(block.content, questions) : block.content;
              const hasAnswerSlots = block.block_type !== "reading_passage" || Boolean(answerSlotMatcher?.test(materialContent));
              if (block.block_type === "reading_passage" && !hasAnswerSlots) {
                return <div key={block.id} data-annotation-block-id={block.id} onMouseUp={(event) => handleTextSelection(event, block.id)} onDoubleClick={(event) => handleAnnotationDoubleClick(event, block.id)} className="whitespace-pre-wrap font-serif text-sm leading-6">{renderAnnotatedText(materialContent, blockAnnotations)}</div>;
              }
              const slotQuestions = block.block_type === "reading_passage" ? answerSlotQuestions : questions;
              return <PassageWithBlanks key={block.id} content={materialContent} blockId={block.id} questions={slotQuestions} answers={answers} activeQuestionId={activeQuestionId} annotations={blockAnnotations} onQuestionFocus={onQuestionFocus} onTextSelection={handleTextSelection} onAnnotationDoubleClick={handleAnnotationDoubleClick} />;
            })}
          </div>
        )}
        {imageBlocks.filter((block) => block.image_url).map((block) => <img key={block.id} src={block.image_url!} alt={block.title || "试卷图片"} className="mt-5 max-h-[360px] max-w-full object-contain" />)}
      </article>
      {optionBlocks.map((block) => (
        <div key={block.id} className="mt-4 border-4 border-neo-black bg-neo-secondary p-5 shadow-neo-sm">
          <p className="mb-3 font-black">共用选项池</p>
          <div className="whitespace-pre-wrap font-serif text-sm leading-6">{block.content}</div>
        </div>
      ))}
      {pendingSelection && (
        <div
          className="fixed z-40 w-[320px] border-4 border-neo-black bg-neo-cream/85 p-3 shadow-neo-lg backdrop-blur-md"
          style={{ left: pendingSelection.left, top: pendingSelection.top, transform: pendingSelection.placement === "above" ? "translateY(-100%)" : undefined }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-black">荧光标记</p>
            <button type="button" onClick={() => setPendingSelection(null)} className="text-xs font-black text-neo-black/55">取消</button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" aria-label="选择绑定题目">
            <button type="button" title="不绑定题目" aria-label="不绑定题目" onClick={() => { void saveHighlight("yellow"); }} className="exam-bind-question-button exam-bind-question-unbound min-w-9 border-2 px-2 py-1 text-xs font-black shadow-neo-sm">—</button>
            {questions.map((question, index) => {
              const color = questionBindColor(index);
              const palette = questionBindPalette[color];
              return <button key={question.id} type="button" title={`绑定第 ${question.number} 题`} aria-label={`绑定第 ${question.number} 题`} onClick={() => { void saveHighlight(color, question.id); }} className={`exam-bind-question-button exam-bind-question-${color} min-w-9 border-2 px-2 py-1 text-xs font-black shadow-neo-sm`} style={{ backgroundColor: palette.background, borderColor: palette.border }}>{question.number}</button>;
            })}
          </div>
        </div>
      )}
    </div>
  );
}
export function PassageWithBlanks({ content, blockId, questions, answers, activeQuestionId, annotations, onQuestionFocus, onTextSelection, onAnnotationDoubleClick }: {
  content: string;
  blockId: string;
  questions: ExamQuestion[];
  answers: Record<string, string>;
  activeQuestionId: string;
  annotations: ExamAnnotation[];
  onQuestionFocus: (questionId: string) => void;
  onTextSelection: (event: React.MouseEvent<HTMLElement>, contentBlockId: string) => void;
  onAnnotationDoubleClick: (event: React.MouseEvent<HTMLElement>, contentBlockId: string) => void;
}) {
  const questionByNumber = new Map(questions.map((question) => [question.number, question]));
  const numbers = [...questionByNumber.keys()].sort((left, right) => right - left).map(String).join("|");
  if (!numbers) return <div data-annotation-block-id={blockId} onMouseUp={(event) => onTextSelection(event, blockId)} onDoubleClick={(event) => onAnnotationDoubleClick(event, blockId)} className="whitespace-pre-wrap font-serif text-sm leading-6">{renderAnnotatedText(content, annotations)}</div>;

  const matcher = new RegExp(`(?<!\\d)(?:\\\\_\\s*)?(${numbers})(?!\\d)`, "g");
  const pieces: ReactNode[] = [];
  let cursor = 0;
  let displayCursor = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(content))) {
    if (isInstructionNumber(content, match)) continue;
    const question = questionByNumber.get(Number(match[1]));
    if (!question) continue;
    const before = content.slice(cursor, match.index);
    pieces.push(...renderAnnotatedText(before, annotations, displayCursor));
    displayCursor += before.length;
    const selected = answers[question.id] || "";
    const label = selectedOptionText(question, selected);
    const answered = Boolean(selected.trim());
    const active = activeQuestionId === question.id;
    const buttonTextLength = `${question.number}${label}`.length;
    const boundAnnotation = annotations.find((annotation) => annotation.start_offset <= displayCursor && annotation.end_offset >= displayCursor + buttonTextLength);
    pieces.push(
      <button
        key={`${question.id}-${match.index}`}
        type="button"
        title={`第 ${question.number} 题：${answered ? `已填写 ${label}` : "待作答"}`}
        aria-label={`第 ${question.number} 题${answered ? `，已填写 ${label}` : "，待作答"}`}
        data-question-id={question.id}
        onClick={() => onQuestionFocus(question.id)}
        className={`mx-1 inline-flex max-w-full items-center gap-1 border-4 px-2 py-1 align-middle text-left font-sans text-sm font-black leading-tight transition ${active ? "border-neo-accent ring-4 ring-neo-accent/30" : answered ? "border-neo-accent" : "border-neo-black"} ${answered ? "bg-neo-secondary" : "bg-yellow-200"} ${boundAnnotation ? `exam-annotation-fallback exam-highlight-${boundAnnotation.color}` : ""}`}
      >
        <span className="shrink-0 border-2 border-neo-black bg-white px-1.5 py-0.5 text-xs">{question.number}</span>
        <span className="min-w-0 break-words">{label}</span>
      </button>,
    );
    displayCursor += buttonTextLength;
    cursor = match.index + match[0].length;
  }
  const after = content.slice(cursor);
  pieces.push(...renderAnnotatedText(after, annotations, displayCursor));
  return <div data-annotation-block-id={blockId} onMouseUp={(event) => onTextSelection(event, blockId)} onDoubleClick={(event) => onAnnotationDoubleClick(event, blockId)} className="whitespace-pre-wrap font-serif text-sm leading-6">{pieces}</div>;
}
export function QuestionCard({ question, value, locked, feedback, active, annotationColor, onFocus, onChange, onBlur = () => {} }: { question: ExamQuestion; value: string; locked: boolean; feedback?: string | null; active: boolean; annotationColor?: ExamAnnotationColor | null; onFocus: () => void; onChange: (value: string) => void; onBlur?: () => void }) {
  const choice = question.question_type === "single_choice" || question.question_type === "shared_choice";
  const answered = Boolean(value.trim());
  const answerSummary = choice ? selectedOptionText(question, value) : answered ? `已填写 ${value.trim().length} 字` : "待作答";
  return (
    <article id={`exam-question-${question.id}`} data-question-id={question.id} onFocus={onFocus} className={`mb-4 border-4 border-neo-black bg-white p-4 shadow-neo-sm ${active ? "ring-4 ring-neo-secondary" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div><span className={`exam-question-number-badge ${annotationColor ? `exam-question-number-${annotationColor}` : ""} border-2 border-neo-black px-2 py-1 text-sm font-black`}>{question.number}</span><span className="ml-2 text-xs font-black text-neo-black/50">{typeLabels[question.question_type]}</span></div>
        <span className={`text-xs font-black ${answered ? "text-neo-accent" : "text-neo-black/50"}`}>{answered ? "已填写" : "待作答"}</span>
      </div>
      {question.prompt ? <p className="mt-3 whitespace-pre-wrap font-serif text-sm font-bold leading-6">{question.prompt}</p> : null}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-2 border-neo-accent bg-neo-secondary px-3 py-2 text-xs font-black" aria-label="作答区域">
        <span>{answerSummary}</span>
      </div>
      {choice ? (
        <div className="mt-3 grid gap-2">
          {question.options.map((option) => <label key={option.key} className={`flex cursor-pointer items-start gap-2 border-2 border-neo-black p-2 text-sm font-bold leading-6 ${value.toUpperCase() === option.key.toUpperCase() ? "bg-neo-secondary ring-2 ring-neo-accent" : "bg-white"} ${locked ? "cursor-not-allowed opacity-70" : ""}`}><input type="radio" name={`question-${question.id}`} value={option.key} checked={value.toUpperCase() === option.key.toUpperCase()} disabled={locked} onClick={() => { if (value.toUpperCase() === option.key.toUpperCase()) onChange(""); }} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} className="mt-1 h-3.5 w-3.5 shrink-0" /><span><b>{option.key}</b> {option.text}</span></label>)}
        </div>
      ) : <textarea value={value} disabled={locked} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} className="mt-3 min-h-[160px] w-full border-4 border-neo-black bg-neo-cream p-3 font-serif text-base leading-7 disabled:opacity-70" placeholder={question.question_type === "long_text" ? "在这里写下你的作文..." : question.question_type === "short_answer" ? "在这里输入答案..." : "在这里输入译文..."} />}
      {feedback && <div className={`mt-4 border-4 border-neo-black p-3 font-black ${feedback === "回答正确" ? "bg-neo-secondary" : "bg-neo-cream"}`}>{feedback}</div>}
    </article>
  );
}
