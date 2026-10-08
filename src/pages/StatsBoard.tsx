import { useEffect, useState } from "react";
import { ArrowRight, Layers3, Undo2 } from "lucide-react";
import { UiButton, UiSelect } from "../components/primitives";
import { skillLabels } from "../constants";
import { request } from "../api/client";
import { BackButton, DailyPracticeChart, Heatmap, StatsPanel } from "../components/ui";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import { getCachedStatsBoardData, loadStatsBoardData } from "../lib/statsBoardCache";
import type { DeckPreview, SkillName, StatsActivity, View, WordBook } from "../types";

const WORD_BOOK_STORAGE_KEY = "selected-word-book";
const DEFAULT_WORD_BOOK_ID = "cet4-6";
const DECK_LAYOUT_STORAGE_KEY = "deck-workbench-layout-v1";
const SKILL_ORDER: SkillName[] = ["reading", "listening", "spelling", "speaking", "usage"];
const SKILL_MASTERY_LABELS: Record<SkillName, string> = {
  reading: "阅读掌握",
  listening: "听力掌握",
  spelling: "拼写掌握",
  speaking: "口语掌握",
  usage: "使用能力掌握",
};

type PersistedDeckTree =
  | { id: string; kind: "deck"; deck_id: string }
  | { id: string; kind: "group"; operator: "union" | "intersection"; children: PersistedDeckTree[] };
type PersistedDeckGroup = Extract<PersistedDeckTree, { kind: "group" }>;
type CompositionReviewWord = {
  text: string;
  item_id: string | null;
  meaning_zh: string | null;
  reading_score: number;
};
type CompositionReviewUndoAction = {
  text: string;
  item_id: string;
  created: boolean;
  previous_priority: "core" | "recognize" | "skip" | null;
  previous_reading_score: number;
};
type CompositionReviewUndo = {
  word: CompositionReviewWord;
  index: number;
  action: CompositionReviewUndoAction;
};

function isPersistedDeckTree(value: unknown): value is PersistedDeckTree {
  if (!value || typeof value !== "object") return false;
  const node = value as Record<string, unknown>;
  if (typeof node.id !== "string") return false;
  if (node.kind === "deck") return typeof node.deck_id === "string";
  return node.kind === "group"
    && (node.operator === "union" || node.operator === "intersection")
    && Array.isArray(node.children)
    && node.children.length >= 2
    && node.children.every(isPersistedDeckTree);
}

function readPersistedDeckTree(): PersistedDeckTree | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(DECK_LAYOUT_STORAGE_KEY) || "null");
    return isPersistedDeckTree(value) ? value : null;
  } catch {
    return null;
  }
}

function storedWordBookId() {
  return window.localStorage.getItem(WORD_BOOK_STORAGE_KEY) || DEFAULT_WORD_BOOK_ID;
}

function WordBookProgressBar({ wordBook }: { wordBook: WordBook }) {
  const totalWords = Math.max(0, wordBook.total_words);
  const includedWords = Math.min(totalWords, Math.max(0, wordBook.matched_items));
  const masteredItems = Math.min(includedWords, Math.max(0, wordBook.mastered_items));
  const includedNotMasteredItems = includedWords - masteredItems;
  const notIncludedItems = totalWords - includedWords;

  return (
    <div>
      <ProgressMeter label={`${wordBook.name}词汇进度`} value={includedWords} max={totalWords} secondaryValue={masteredItems} variant="layered"
        valueText={`未纳入 ${notIncludedItems} 个，已纳入未阅读掌握 ${includedNotMasteredItems} 个，阅读掌握 ${masteredItems} 个，共 ${totalWords} 个`} />
      <div className="mt-3 grid grid-cols-3 gap-2 text-xs font-bold text-ui-black/70">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="progress-swatch progress-swatch--empty" />未纳入</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="progress-swatch progress-swatch--included" />未阅读掌握</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="progress-swatch progress-swatch--mastered" />阅读掌握</span>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-3">
        <div className="border-t border-ui-black/10 py-2">
          <span className="block whitespace-nowrap text-[11px] font-bold text-ui-black/60 sm:text-xs">已纳入</span>
          <strong className="text-base font-black sm:text-lg">{includedWords}/{totalWords}</strong>
        </div>
        <div className="border-t border-ui-black/10 py-2 sm:border-l sm:pl-4">
          <span className="block whitespace-nowrap text-[11px] font-bold text-ui-black/60 sm:text-xs">未阅读掌握</span>
          <strong className="text-base font-black sm:text-lg">{includedNotMasteredItems}/{totalWords}</strong>
        </div>
        <div className="border-t border-ui-black/10 py-2 sm:border-l sm:pl-4">
          <span className="block whitespace-nowrap text-[11px] font-bold text-ui-black/60 sm:text-xs">阅读掌握</span>
          <strong className="text-base font-black sm:text-lg">{masteredItems}/{totalWords}</strong>
        </div>
      </div>
      <details className="mt-4 border-t border-ui-black/10 pt-3">
        <summary className="cursor-pointer text-sm font-black">阅读掌握标准</summary>
        <p className="mt-2 text-sm font-bold text-ui-black/70">阅读分达到 80 分后进入阅读掌握；到期后仍会继续复习。其他能力分别记录自己的分数。</p>
      </details>
    </div>
  );
}

function SkillMasteryChart({ mastery }: { mastery: StatsActivity["skill_mastery"] }) {
  if (!mastery) {
    return <p className="text-sm font-bold text-ui-black/60">能力掌握数据暂不可用</p>;
  }

  const total = Math.max(0, mastery.total_items);
  const threshold = mastery.threshold ?? 80;

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-xs font-bold text-ui-black/55">单项分数达到 {threshold} 分的学习词条</p>
        <span className="text-xs font-bold text-ui-black/55">全部有效词条 {total.toLocaleString()}</span>
      </div>
      <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {SKILL_ORDER.map((skill) => {
          const count = Math.min(total, Math.max(0, mastery.counts[skill] ?? 0));
          const percent = total ? (count / total) * 100 : 0;
          return (
            <div key={skill} className="min-w-0">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-bold text-ui-black/70">{SKILL_MASTERY_LABELS[skill]}</span>
                <strong className="shrink-0 text-xs font-black tabular-nums">
                  {count.toLocaleString()}<span className="font-bold text-ui-black/50">/{total.toLocaleString()}</span>
                </strong>
              </div>
              <div
                className="mt-1.5 h-2 overflow-hidden rounded-full bg-ui-black/10"
                role="progressbar"
                aria-label={`${skillLabels[skill]}掌握词数`}
                aria-valuemin={0}
                aria-valuemax={Math.max(1, total)}
                aria-valuenow={count}
                aria-valuetext={`${count} 个，共 ${total} 个有效学习词条`}
              >
                <div className="h-full rounded-full bg-ui-accent" style={{ width: `${percent}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs font-bold leading-5 text-ui-black/55">
        统计全部已纳入、未跳过且未归档的学习词条。各能力按自己的分数单独统计，不合并平均；词条的“阅读掌握”状态仍由阅读分决定。
      </p>
    </div>
  );
}

function CompositionProgressBar({ preview }: { preview: DeckPreview }) {
  const totalWords = Math.max(0, preview.entry_count);
  const includedWords = Math.min(totalWords, Math.max(0, preview.learning_item_count));
  const masteredWords = Math.min(includedWords, Math.max(0, preview.mastered_item_count));

  return (
    <div className="mb-4">
      <ProgressMeter label="共同词表学习进度" value={includedWords} max={totalWords} secondaryValue={masteredWords} variant="layered"
        valueText={`已纳入学习 ${includedWords} 个，阅读掌握 ${masteredWords} 个，共 ${totalWords} 个`} />
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold text-ui-black/65">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="progress-swatch progress-swatch--included" />
          已纳入 {includedWords}/{totalWords}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="progress-swatch progress-swatch--mastered" />
          阅读掌握 {masteredWords}/{totalWords}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border border-ui-black bg-ui-accent" />
          学习资料 {Math.min(totalWords, Math.max(0, preview.ready_count))}/{totalWords}
        </span>
      </div>
    </div>
  );
}

export function StatsBoard({ setView }: { setView: (view: View) => void }) {
  const [stats, setStats] = useState<StatsActivity | null>(null);
  const [selectedBookId, setSelectedBookId] = useState(() => storedWordBookId());
  const [wordBooks, setWordBooks] = useState<WordBook[]>([]);
  const [composition, setComposition] = useState<{ tree: PersistedDeckGroup; preview: DeckPreview } | null>(null);
  const [compositionLoading, setCompositionLoading] = useState(true);
  const [compositionError, setCompositionError] = useState("");
  const [compositionReviewMessage, setCompositionReviewMessage] = useState("");
  const [compositionReviewError, setCompositionReviewError] = useState("");
  const [compositionReviewWords, setCompositionReviewWords] = useState<CompositionReviewWord[]>([]);
  const [compositionReviewExcluded, setCompositionReviewExcluded] = useState<string[]>([]);
  const [compositionReviewRemaining, setCompositionReviewRemaining] = useState(0);
  const [compositionReviewLoading, setCompositionReviewLoading] = useState(false);
  const [compositionReviewing, setCompositionReviewing] = useState<string | null>(null);
  const [compositionReviewStarted, setCompositionReviewStarted] = useState(false);
  const [compositionReviewUndo, setCompositionReviewUndo] = useState<CompositionReviewUndo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let active = true;
    request<{ word_books: WordBook[] }>("/wordbook/books")
      .then((data) => {
        if (active) setWordBooks(data.word_books ?? []);
      })
      .catch(() => {
        // The selected book is still shown from the stats response if the catalog is unavailable.
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const cached = getCachedStatsBoardData(selectedBookId);
    const hasFreshCache = Boolean(cached);

    if (cached) {
      setStats(cached.stats);
    } else {
      setStats(null);
    }
    setLoadError("");
    if (hasFreshCache) return () => { active = false; };

    let retryTimer: number | undefined;
    const load = (attempt: number) => {
      loadStatsBoardData(selectedBookId).then((payload) => {
        if (!active) return;
        setStats(payload.stats);
      }).catch((error: unknown) => {
        if (!active) return;
        if (attempt < 3) {
          retryTimer = window.setTimeout(() => load(attempt + 1), 1000 * (attempt + 1));
          return;
        }
        if (!cached) setStats(null);
        setLoadError(error instanceof Error ? error.message : "看板加载失败，请稍后重试");
      });
    };
    load(0);

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [selectedBookId, retryToken]);

  useEffect(() => {
    let active = true;
    const tree = readPersistedDeckTree();
    setComposition(null);
    setCompositionError("");
    setCompositionLoading(Boolean(tree?.kind === "group"));
    if (!tree || tree.kind !== "group") return () => { active = false; };

    request<DeckPreview>("/decks/tree/preview", {
      method: "POST",
      body: JSON.stringify({ tree }),
    }).then((preview) => {
      if (active) setComposition({ tree, preview });
    }).catch((error) => {
      if (active) setCompositionError(error instanceof Error ? error.message : "共同词组合加载失败");
    }).finally(() => {
      if (active) setCompositionLoading(false);
    });

    return () => { active = false; };
  }, []);

  if (!stats) {
    return (
      <section className="page narrow">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <div className="empty">
          {loadError ? (
            <div className="flex flex-col items-center gap-3">
              <p>{loadError}</p>
              <UiButton variant="outline" onClick={() => { setLoadError(""); setRetryToken((value) => value + 1); }}>
                重试
              </UiButton>
            </div>
          ) : "数据加载中..."}
        </div>
      </section>
    );
  }

  const todayPractice = stats.heatmap[stats.heatmap.length - 1] ?? { count: 0, correct: 0, date: "" };
  const todayAccuracy = todayPractice.count ? Math.round((todayPractice.correct / todayPractice.count) * 100) : null;
  const recentPracticeDays = stats.heatmap.slice(-7);
  const recentActiveDays = recentPracticeDays.filter((day) => day.count > 0).length;
  const activePracticeDays = stats.heatmap.filter((day) => day.count > 0).length;
  const displayedBooks = wordBooks.length > 0
    ? wordBooks
    : [{ ...stats.word_book, sample_words: [], next_words: [] }];
  function changeWordBook(bookId: string) {
    window.localStorage.setItem(WORD_BOOK_STORAGE_KEY, bookId);
    setSelectedBookId(bookId);
  }

  async function loadCompositionReview(excludeTexts = compositionReviewExcluded) {
    if (!composition) return;
    setCompositionReviewLoading(true);
    setCompositionReviewError("");
    try {
      const data = await request<{
        words: CompositionReviewWord[];
        remaining_count: number;
      }>("/decks/tree/review", {
        method: "POST",
        body: JSON.stringify({
          tree: composition.tree,
          limit: 10,
          exclude_texts: excludeTexts,
        }),
      });
      setCompositionReviewWords(data.words);
      setCompositionReviewRemaining(Math.max(0, data.remaining_count - data.words.length));
      setCompositionReviewStarted(true);
    } catch (error) {
      setCompositionReviewError(error instanceof Error ? error.message : "共同词审查加载失败，请稍后重试");
    } finally {
      setCompositionReviewLoading(false);
    }
  }

  async function startCompositionReview() {
    if (!composition || compositionReviewLoading || compositionReviewing) return;
    setCompositionReviewExcluded([]);
    setCompositionReviewWords([]);
    setCompositionReviewRemaining(0);
    setCompositionReviewMessage("");
    setCompositionReviewUndo(null);
    await loadCompositionReview([]);
  }

  async function answerCompositionReview(word: CompositionReviewWord, recognized: boolean) {
    if (!composition || compositionReviewing) return;
    setCompositionReviewing(word.text);
    setCompositionReviewError("");
    const nextExcluded = [...compositionReviewExcluded, word.text];
    const wordIndex = compositionReviewWords.findIndex((current) => current.text === word.text);
    try {
      if (recognized) {
        const data = await request<{
          recognized_count: number;
          created_count: number;
          incomplete_texts: string[];
          skipped_texts: string[];
          undo_actions: CompositionReviewUndoAction[];
        }>("/decks/tree/recognize", {
          method: "POST",
          body: JSON.stringify({ tree: composition.tree, entry_texts: [word.text] }),
        });
        if (!data.recognized_count) {
          throw new Error(data.incomplete_texts.length ? "该词资料尚未准备好，暂时无法标记" : "该词暂时无法标记");
        }
        setCompositionReviewMessage(`已标记 ${word.text} 认识，阅读自评已计入熟练度`);
        const undoAction = data.undo_actions[0];
        if (undoAction) setCompositionReviewUndo({ word, index: wordIndex, action: undoAction });
        if (data.created_count) {
          setComposition((current) => current ? {
            ...current,
            preview: {
              ...current.preview,
              learning_item_count: current.preview.learning_item_count + data.created_count,
            },
          } : current);
        }
      } else {
        setCompositionReviewUndo(null);
        setCompositionReviewMessage(`已跳过 ${word.text}`);
      }

      setCompositionReviewExcluded(nextExcluded);
      const nextWords = compositionReviewWords.filter((current) => current.text !== word.text);
      if (nextWords.length) {
        setCompositionReviewWords(nextWords);
        return;
      }
      setCompositionReviewExcluded(nextExcluded);
      await loadCompositionReview(nextExcluded);
    } catch (error) {
      setCompositionReviewError(error instanceof Error ? error.message : "保存审查结果失败，请稍后重试");
    } finally {
      setCompositionReviewing(null);
    }
  }

  async function undoCompositionReview() {
    if (!composition || !compositionReviewUndo || compositionReviewing) return;
    const pending = compositionReviewUndo;
    setCompositionReviewing(pending.word.text);
    setCompositionReviewError("");
    try {
      await request("/decks/tree/review/undo", {
        method: "POST",
        body: JSON.stringify({ tree: composition.tree, action: pending.action }),
      });
      setCompositionReviewWords((current) => {
        if (current.some((word) => word.text === pending.word.text)) return current;
        const next = [...current];
        next.splice(Math.min(pending.index, next.length), 0, pending.word);
        return next;
      });
      if (pending.action.created) {
        setComposition((current) => current ? {
          ...current,
          preview: {
            ...current.preview,
            learning_item_count: Math.max(0, current.preview.learning_item_count - 1),
          },
        } : current);
      }
      setCompositionReviewUndo(null);
      setCompositionReviewMessage(`已撤销 ${pending.word.text}`);
    } catch (error) {
      setCompositionReviewError(error instanceof Error ? error.message : "撤销失败，请稍后重试");
    } finally {
      setCompositionReviewing(null);
    }
  }

  return (
    <section className="studio-stats-page mx-auto max-w-7xl px-4 py-8">
      <div className="studio-enter-sequence grid grid-cols-1 gap-6">
        <StatsPanel title="词书进度">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="w-full max-w-sm">
              <span className="mb-1 block text-xs font-bold text-ui-black/60">选择词书</span>
              <UiSelect aria-label="选择词书" value={selectedBookId} onChange={(event) => changeWordBook(event.target.value)}>
                {displayedBooks.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
              </UiSelect>
            </label>
            <UiButton variant="outline" size="sm" onClick={() => setView({ name: "wordbook", bookId: selectedBookId })}>
              浏览词条 <ArrowRight size={16} />
            </UiButton>
          </div>
          <div className="mt-5">
            <WordBookProgressBar wordBook={stats.word_book} />
          </div>
        </StatsPanel>

        <StatsPanel title="各项能力掌握">
          <SkillMasteryChart mastery={stats.skill_mastery} />
        </StatsPanel>

        <StatsPanel title="共同词表" className="lg:self-start">
          {compositionLoading ? (
            <p className="text-sm font-bold text-ui-black/60" aria-live="polite">正在加载...</p>
          ) : compositionError ? (
            <p className="text-sm font-bold text-rose-700" role="alert">{compositionError}</p>
          ) : composition ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-ui-black/60">{composition.preview.entry_count.toLocaleString()} 个词</p>
                </div>
                <UiButton variant="outline" size="sm" onClick={() => setView({ name: "decks" })}>
                  <Layers3 size={16} />管理卡组<ArrowRight size={16} />
                </UiButton>
              </div>
              <div className="mt-4">
                <CompositionProgressBar preview={composition.preview} />
              </div>
              <div className="border-t border-ui-black/10 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="font-black">共同词审查</span>
                  <UiButton
                    size="sm"
                    variant={compositionReviewStarted ? "outline" : "secondary"}
                    onClick={() => { void startCompositionReview(); }}
                    disabled={compositionReviewLoading || compositionReviewing !== null}
                  >
                    {compositionReviewLoading ? "加载中..." : compositionReviewStarted ? "重新开始" : "开始审查"}
                  </UiButton>
                </div>
                {compositionReviewStarted && (
                  <>
                    <p className="mt-3 text-sm font-bold text-ui-black/60" aria-live="polite">
                      {compositionReviewLoading
                        ? "正在准备下一批..."
                        : compositionReviewWords.length
                          ? `本批剩余 ${compositionReviewWords.length} 个${compositionReviewRemaining ? ` · 还有 ${compositionReviewRemaining} 个待审查` : ""}`
                          : "审查完成，当前没有待审查词"}
                    </p>
                    {compositionReviewWords.length > 0 && (
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        {compositionReviewWords.map((word) => (
                          <div key={word.text} className="flex flex-wrap items-center justify-between gap-3 border border-ui-black/15 bg-ui-cream/60 p-3">
                            <div className="min-w-0">
                              <strong className="font-black">{word.text}</strong>
                              <p className="text-sm text-ui-black/60">{word.meaning_zh || "释义暂不可用"}</p>
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-1.5">
                              <UiButton size="sm" onClick={() => { void answerCompositionReview(word, true); }} disabled={compositionReviewing !== null}>我认识</UiButton>
                              <UiButton size="sm" variant="outline" onClick={() => { void answerCompositionReview(word, false); }} disabled={compositionReviewing !== null}>跳过</UiButton>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {compositionReviewMessage && (
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <p className="text-sm font-bold text-ui-accent" role="status" aria-live="polite">{compositionReviewMessage}</p>
                    {compositionReviewUndo && (
                      <UiButton variant="outline" size="sm" onClick={() => { void undoCompositionReview(); }} disabled={compositionReviewing !== null}>
                        <Undo2 size={15} />撤销
                      </UiButton>
                    )}
                  </div>
                )}
                {compositionReviewError && <p className="mt-3 text-sm font-bold text-rose-700" role="alert">{compositionReviewError}</p>}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-bold text-ui-black/60">保存卡组组合后，这里会显示它们的共同词和学习进度。</p>
              <UiButton variant="outline" size="sm" onClick={() => setView({ name: "decks" })}>
                <Layers3 size={16} />管理卡组<ArrowRight size={16} />
              </UiButton>
            </div>
          )}
        </StatsPanel>

        <StatsPanel title="练习热力图" eyebrow="最近半年 · 每日练习次数" className="practice-activity-panel lg:col-span-2">
          <div className="practice-activity-overview" role="group" aria-label="练习概览">
            <div className="practice-activity-metric">
              <span>练习日</span>
              <strong>{activePracticeDays}<small> / {stats.heatmap.length} 天</small></strong>
              <small>最近半年有练习的天数</small>
            </div>
            <div className="practice-activity-metric practice-activity-recent">
              <span>最近 7 天</span>
              <strong>{recentActiveDays}<small> / 7 天</small></strong>
              <div className="practice-activity-week-dots" role="img" aria-label={`最近 7 天有 ${recentActiveDays} 天练习`}>
                {recentPracticeDays.map((day) => (
                  <i key={day.date} data-active={day.count > 0} title={`${day.date}：${day.count} 次`} />
                ))}
              </div>
            </div>
            <div className="practice-activity-metric">
              <span>今天练习</span>
              <strong>{todayPractice.count}<small> 次</small></strong>
              <small>正确率 {todayAccuracy === null ? "—" : `${todayAccuracy}%`}</small>
            </div>
            <div className="practice-activity-metric">
              <span>连续学习</span>
              <strong>{stats.streak}<small> 天</small></strong>
              <small>按每日练习记录计算</small>
            </div>
          </div>
          <Heatmap data={stats.heatmap} />
        </StatsPanel>

        <StatsPanel title="最近7日练习量" eyebrow="最近7天 · 每天完成的练习次数" className="lg:col-span-2">
          <DailyPracticeChart data={stats.heatmap} />
        </StatsPanel>
      </div>
    </section>
  );
}
