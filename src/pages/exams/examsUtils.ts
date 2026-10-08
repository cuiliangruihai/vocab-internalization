import { request } from "../../api/client";
import { createWordCardPreview } from "../../components/WordCardModal";
import type { ExamAnnotation, ExamAnnotationColor, ExamAudioSegment, ExamAttempt, ExamCategory, ExamPaper, ExamPaperSummary, ExamQuestion, ExamSection, Item, View } from "../../types";
export type Setter = (view: View) => void;
export type Screen = "library" | "detail" | "review" | "attempt" | "results";
export type PendingAnnotation = {
  contentBlockId: string;
  sectionId: string | null;
  startOffset: number;
  endOffset: number;
  selectedText: string;
  left: number;
  top: number;
  placement: "above" | "below";
};
export const annotationColors: Array<{ key: ExamAnnotationColor; label: string }> = [
  { key: "yellow", label: "黄色" },
  { key: "teal", label: "青色" },
  { key: "coral", label: "红色" },
  { key: "blue", label: "蓝色" },
  { key: "purple", label: "紫色" },
];
export const questionBindColors: ExamAnnotationColor[] = ["yellow", "teal", "coral", "blue", "purple"];
export const questionBindPalette: Record<ExamAnnotationColor, { background: string; border: string }> = {
  yellow: { background: "var(--studio-warning-soft)", border: "var(--studio-warning)" },
  teal: { background: "var(--studio-success-soft)", border: "var(--studio-success)" },
  coral: { background: "var(--studio-danger-soft)", border: "var(--studio-danger)" },
  blue: { background: "var(--studio-soft-green)", border: "var(--studio-green)" },
  purple: { background: "var(--studio-purple-soft)", border: "var(--studio-purple)" },
};
export function questionBindColor(position: number): ExamAnnotationColor {
  return questionBindColors[position % questionBindColors.length];
}
export function displayAnnotationColor(annotation: ExamAnnotation, questions: ExamQuestion[]): ExamAnnotationColor {
  if (!annotation.question_id) return annotation.color;
  const questionIndex = questions.findIndex((question) => question.id === annotation.question_id);
  return questionIndex >= 0 ? questionBindColor(questionIndex) : annotation.color;
}
export type SectionNavTone = "listening" | "cloze" | "reading" | "shared" | "translation" | "writing";
export function sectionNavTone(section: ExamSection, questions: ExamQuestion[]): SectionNavTone {
  const sectionQuestions = questions.filter((question) => question.section_id === section.id);
  const types = new Set(sectionQuestions.map((question) => question.question_type));
  if (/listening|听力/i.test(section.title)) return "listening";
  if (types.has("long_text")) return "writing";
  if (types.has("short_text") || types.has("short_answer")) return "translation";
  if (types.has("shared_choice")) return "shared";
  if (/reading|阅读|text\s*[1-4]/i.test(section.title)) return "reading";
  return "cloze";
}
export function selectedOptionText(question: ExamQuestion, value: string): string {
  const normalized = value.trim();
  if (!normalized) return "待选择";
  const option = question.options.find((item) => item.key.toUpperCase() === normalized.toUpperCase());
  return option ? `${option.key} ${option.text}` : normalized;
}
export function isInstructionNumber(content: string, match: RegExpExecArray): boolean {
  const before = content.slice(Math.max(0, match.index - 24), match.index);
  const after = content.slice(match.index + match[0].length, match.index + match[0].length + 24);
  return /(?:question|item|section|part)\s*$/i.test(before) || /^\s*(?:(?:points?|marks?|minutes?|questions?|blanks?|items?)\b|[题分])/.test(after);
}
export function getTextOffset(container: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(container);
  range.setEnd(node, offset);
  return range.toString().length;
}
export function getRangeBoundary(container: HTMLElement, offset: number): { node: Node; offset: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  let consumed = 0;
  let last: Node | null = null;
  while (current) {
    last = current;
    const length = current.textContent?.length || 0;
    if (offset <= consumed + length) return { node: current, offset: Math.max(0, offset - consumed) };
    consumed += length;
    current = walker.nextNode();
  }
  return last ? { node: last, offset: last.textContent?.length || 0 } : null;
}
export function createRangeFromOffsets(container: HTMLElement, startOffset: number, endOffset: number): Range | null {
  const start = getRangeBoundary(container, startOffset);
  const end = getRangeBoundary(container, endOffset);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}
export function parseServerTimestamp(value: string) {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
}
export const statusLabels: Record<string, string> = {
  queued: "排队中", converting: "转换 PDF", extracting: "提取题目", validating: "后台校验",
  needs_review: "需要校对", needs_audio: "待补听力", ready: "可以作答", failed: "处理失败",
};
export const answerStatusLabels: Record<string, string> = {
  missing: "待补答案", processing: "正在解析答案", ready: "已有答案", partial: "答案不完整", invalid: "答案需检查", failed: "答案解析失败",
};
export const examCategoryLabels: Record<ExamCategory, string> = {
  cet4: "CET4",
  cet6: "CET6",
  kaoyan: "考研",
  ielts: "雅思",
  other: "其他",
};
export const completionLabels: Record<string, string> = {
  not_started: "未完成",
  in_progress: "进行中",
  completed: "已完成",
};
export type ExamListResponse = { papers: ExamPaperSummary[] };
export type ExamVocabProgress = NonNullable<ExamPaperSummary["vocab_progress"]>;
export type ExamVocabProgressResponse = { progress: Record<string, ExamVocabProgress> };
export let activeExamListRequest: Promise<ExamListResponse> | null = null;
export let activeExamVocabProgressRequest: Promise<ExamVocabProgressResponse> | null = null;
export function requestExamList() {
  if (!activeExamListRequest) {
    activeExamListRequest = request<ExamListResponse>("/exams?include_vocab_progress=false").finally(() => {
      activeExamListRequest = null;
    });
  }
  return activeExamListRequest;
}
export function requestExamVocabProgress() {
  if (!activeExamVocabProgressRequest) {
    activeExamVocabProgressRequest = request<ExamVocabProgressResponse>("/exams/vocab-progress").finally(() => {
      activeExamVocabProgressRequest = null;
    });
  }
  return activeExamVocabProgressRequest;
}
export const typeLabels: Record<string, string> = {
  single_choice: "单选题", shared_choice: "共用选项", short_answer: "填空/简答题", short_text: "翻译题", long_text: "写作题",
};
export function jobProgress(paper: ExamPaperSummary | ExamPaper | null) {
  return Math.max(0, Math.min(100, paper?.latest_job?.progress ?? (paper?.status === "ready" ? 100 : 0)));
}
export function answerMap(attempt: ExamAttempt) {
  return Object.fromEntries(attempt.answers.map((answer) => [answer.question_id, answer.answer || ""]));
}
export function paperCategory(paper: ExamPaperSummary | ExamPaper): ExamCategory {
  if (paper.exam_category) return paper.exam_category;
  const value = `${paper.title} ${paper.original_name}`;
  if (/CET\s*4|四级/i.test(value)) return "cet4";
  if (/CET\s*6|六级/i.test(value)) return "cet6";
  if (/考研|英语[（(]?[一二][）)]?|english[_ -]?(?:one|two)/i.test(value)) return "kaoyan";
  if (/IELTS|雅思/i.test(value)) return "ielts";
  return "other";
}
export function isCetPaper(paper: ExamPaperSummary | ExamPaper) {
  const category = paperCategory(paper);
  return category === "cet4" || category === "cet6";
}
export function isListeningSection(section: ExamSection | undefined) {
  return Boolean(section && /listening|听力/i.test(section.title));
}
export function examVocabCoverage(paper: ExamPaperSummary) {
  const progress = paper.vocab_progress;
  const fallbackLabels: Record<ExamCategory, string> = { cet4: "CET4", cet6: "CET6", kaoyan: "考研", ielts: "雅思", other: "考研" };
  return {
    label: progress?.coverage_label || fallbackLabels[paperCategory(paper)],
    words: progress?.coverage_words ?? progress?.kaoyan_words ?? 0,
    percent: progress?.coverage_percent ?? progress?.kaoyan_percent ?? 0,
  };
}
export function formatAudioTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function audioSegmentRange(segment: ExamAudioSegment) {
  if (segment.question_start && segment.question_end) return `第 ${segment.question_start}–${segment.question_end} 题`;
  if (segment.question_start) return `第 ${segment.question_start} 题`;
  return "按录音片段";
}
export type ExamLearningState = "known" | "learning" | "unfamiliar";
export type ExamLearningToken = { text: string; start: number; isWord: boolean };
export function normalizeExamLearningWord(value: string) {
  return value.toLowerCase().replace(/[’]/g, "'");
}
export const EXAM_MEANING_PLACEHOLDERS = new Set(["", "待补充释义", "正在补全释义…", "释义暂时不可用"]);
export function needsExamMeaning(item?: Pick<Item, "meaning_zh"> | null) {
  return EXAM_MEANING_PLACEHOLDERS.has((item?.meaning_zh || "").trim());
}
export function examLearningState(item?: Item): ExamLearningState {
  return item && (item.skills?.reading ?? 0) >= 8 ? "known" : item ? "learning" : "unfamiliar";
}
export function tokenizeExamLearningText(content: string): ExamLearningToken[] {
  const tokens: ExamLearningToken[] = [];
  const matcher = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(content))) {
    if (match.index > cursor) tokens.push({ text: content.slice(cursor, match.index), start: cursor, isWord: false });
    tokens.push({ text: match[0], start: match.index, isWord: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < content.length) tokens.push({ text: content.slice(cursor), start: cursor, isWord: false });
  return tokens;
}
export function sentenceAroundExamWord(content: string, start: number) {
  const before = content.slice(0, start);
  const after = content.slice(start);
  const sentenceStart = Math.max(before.lastIndexOf("."), before.lastIndexOf("!"), before.lastIndexOf("?")) + 1;
  const endMatch = after.search(/[.!?](?:\s|$)/);
  const sentenceEnd = endMatch >= 0 ? start + endMatch + 1 : content.length;
  return content.slice(sentenceStart, sentenceEnd).trim() || content.slice(start, start + 120).trim();
}
export function previewExamLearningItem(word: string): Item {
  return createWordCardPreview({ text: word });
}
export function readingMaterialOnly(content: string, questions: ExamQuestion[]) {
  const exactStarts = questions
    .map((question) => question.prompt ? content.indexOf(question.prompt) : -1)
    .filter((index) => index >= 0)
    .sort((left, right) => left - right);
  if (exactStarts.length > 0) {
    let cursor = 0;
    let material = "";
    for (const promptIndex of exactStarts) {
      const lineStart = content.lastIndexOf("\n", promptIndex) + 1;
      if (lineStart < cursor) continue;
      const afterQuestion = content.slice(lineStart);
      const nextTextHeading = afterQuestion.match(/\n\s*Text\s+\d+\s*(?=\n|$)/i);
      const end = nextTextHeading ? lineStart + (nextTextHeading.index ?? 0) : content.length;
      material += content.slice(cursor, lineStart);
      cursor = end;
    }
    return `${material}${content.slice(cursor)}`.replace(/\n{3,}/g, "\n\n").trimEnd();
  }

  const markers = questions
    .map((question) => ({ number: question.number, match: content.match(new RegExp(`(?:^|\\n)\\s*${question.number}\\s*[.)]\\s+`)) }))
    .filter((item) => item.match)
    .sort((left, right) => (left.match?.index ?? 0) - (right.match?.index ?? 0));
  if (markers.length === 0) return content;
  return content.slice(0, markers[0].match?.index ?? content.length).trimEnd();
}
