import { useEffect, useState } from "react";
import { ArrowRight, Layers3, Undo2 } from "lucide-react";
import { NeoBadge, NeoButton, NeoInput, NeoLabel, NeoSelect } from "../components/neo";
import { request } from "../api/client";
import { BackButton, DailyPracticeChart, Heatmap, StatsPanel } from "../components/ui";
import { getCachedStatsBoardData, loadStatsBoardData } from "../lib/statsBoardCache";
import type { Deck, DeckPreview, StatsActivity, View, WordBook } from "../types";

const WORD_BOOK_STORAGE_KEY = "selected-word-book";
const DEFAULT_WORD_BOOK_ID = "cet4-6";
const DECK_LAYOUT_STORAGE_KEY = "deck-workbench-layout-v1";
const COMPOSITION_BOOK_ID = "__composition__";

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
type CompositionReviewScore = 30 | 60 | 90;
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

function describePersistedDeckTree(tree: PersistedDeckTree, decks: Deck[]): string {
  if (tree.kind === "deck") return decks.find((deck) => deck.id === tree.deck_id)?.name || "未知卡组";
  const joiner = tree.operator === "intersection" ? " ∩ " : " ∪ ";
  const expression = tree.children.map((child) => describePersistedDeckTree(child, decks)).join(joiner);
  return tree.children.length > 2 ? `(${expression})` : expression;
}

function storedWordBookId() {
  return window.localStorage.getItem(WORD_BOOK_STORAGE_KEY) || DEFAULT_WORD_BOOK_ID;
}

function WordBookProgressBar({ wordBook }: { wordBook: WordBook }) {
  const enrolledPercent = Math.min(100, Math.max(0, wordBook.coverage_percent));
  const readingMasteredItems = wordBook.reading_mastered_items ?? 0;
  const fullyMasteredItems = wordBook.fully_mastered_items ?? wordBook.mastered_items;
  const readingMasteredPercent = Math.min(100, Math.max(0, wordBook.reading_mastery_percent ?? 0));
  const fullyMasteredPercent = Math.min(100, Math.max(0, wordBook.fully_mastery_percent ?? wordBook.mastery_percent));
  const readingWithinEnrolled = enrolledPercent > 0
    ? Math.min(100, (readingMasteredPercent / enrolledPercent) * 100)
    : 0;
  const fullyWithinEnrolled = enrolledPercent > 0
    ? Math.min(100, (fullyMasteredPercent / enrolledPercent) * 100)
    : 0;

  return (
    <div className="mb-4">
      <div
        className="h-4 w-full overflow-hidden border-4 border-neo-black bg-white"
        role="progressbar"
        aria-label={`${wordBook.name}掌握进度`}
        aria-valuemin={0}
        aria-valuemax={wordBook.total_words}
        aria-valuenow={fullyMasteredItems}
        aria-valuetext={`单阅读掌握 ${readingMasteredItems} 个，完全掌握 ${fullyMasteredItems} 个，已纳入 ${wordBook.matched_items} 个，共 ${wordBook.total_words} 个`}
      >
        <div className="h-full bg-neo-secondary" style={{ width: `${enrolledPercent}%` }}>
          <div className="flex h-full">
            <div className="h-full bg-neo-accent" style={{ width: `${readingWithinEnrolled}%` }} />
            <div className="h-full bg-neo-black" style={{ width: `${fullyWithinEnrolled}%` }} />
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs font-black text-neo-black/70">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border-2 border-neo-black bg-neo-secondary" />
          已纳入 {wordBook.matched_items}/{wordBook.total_words}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border-2 border-neo-black bg-neo-accent" />
          单阅读掌握 {readingMasteredItems}/{wordBook.total_words}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border-2 border-neo-black bg-neo-black" />
          完全掌握 {fullyMasteredItems}/{wordBook.total_words}
        </span>
      </div>
      <div className="mt-3 grid gap-2 text-xs font-bold text-neo-black/70 sm:grid-cols-2">
        <div className="border-2 border-neo-black/20 bg-neo-cream p-2">
          <strong className="mr-1">普通词汇</strong>
          默认按“核心掌握”学习，需要五项能力。
        </div>
        <div className="border-2 border-neo-black/20 bg-neo-cream p-2">
          <strong className="mr-1">识记型词汇</strong>
          选择“认识即可”，只要求阅读和听力。
        </div>
      </div>
    </div>
  );
}

function CompositionProgressBar({ preview }: { preview: DeckPreview }) {
  const totalWords = Math.max(0, preview.entry_count);
  const includedWords = Math.min(totalWords, Math.max(0, preview.learning_item_count));
  const masteredWords = Math.min(includedWords, Math.max(0, preview.mastered_item_count));
  const includedPercent = totalWords ? (includedWords / totalWords) * 100 : 0;
  const masteredWithinIncluded = includedWords ? (masteredWords / includedWords) * 100 : 0;

  return (
    <div className="mb-4">
      <div
        className="h-4 w-full overflow-hidden border-4 border-neo-black bg-white"
        role="progressbar"
        aria-label="共同词表学习进度"
        aria-valuemin={0}
        aria-valuemax={totalWords}
        aria-valuenow={includedWords}
        aria-valuetext={`已纳入学习 ${includedWords} 个，完全掌握 ${masteredWords} 个，共 ${totalWords} 个`}
      >
        <div className="h-full bg-neo-secondary" style={{ width: `${includedPercent}%` }}>
          <div className="h-full bg-neo-black" style={{ width: `${masteredWithinIncluded}%` }} />
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs font-black text-neo-black/70">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border-2 border-neo-black bg-neo-secondary" />
          已纳入 {includedWords}/{totalWords}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border-2 border-neo-black bg-neo-black" />
          完全掌握 {masteredWords}/{totalWords}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-3 w-3 border-2 border-neo-black bg-neo-accent" />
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
  const [deckCatalog, setDeckCatalog] = useState<Deck[]>([]);
  const [composition, setComposition] = useState<{ tree: PersistedDeckGroup; preview: DeckPreview } | null>(null);
  const [compositionLoading, setCompositionLoading] = useState(true);
  const [compositionError, setCompositionError] = useState("");
  const [showComposition, setShowComposition] = useState(false);
  const [compositionReviewMessage, setCompositionReviewMessage] = useState("");
  const [compositionReviewError, setCompositionReviewError] = useState("");
  const [compositionReviewWords, setCompositionReviewWords] = useState<CompositionReviewWord[]>([]);
  const [compositionReviewExcluded, setCompositionReviewExcluded] = useState<string[]>([]);
  const [compositionReviewRemaining, setCompositionReviewRemaining] = useState(0);
  const [compositionReviewLoading, setCompositionReviewLoading] = useState(false);
  const [compositionReviewing, setCompositionReviewing] = useState<string | null>(null);
  const [compositionReviewStarted, setCompositionReviewStarted] = useState(false);
  const [compositionReviewUndo, setCompositionReviewUndo] = useState<CompositionReviewUndo | null>(null);
  const [randomCount, setRandomCount] = useState("10");
  const [randomAdding, setRandomAdding] = useState(false);

  const [randomMessage, setRandomMessage] = useState("");
  const [randomError, setRandomError] = useState("");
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
    request<{ decks: Deck[] }>("/decks")
      .then((data) => {
        if (active) setDeckCatalog(data.decks ?? []);
      });
    return () => { active = false; };
  }, []);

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
              <NeoButton variant="outline" onClick={() => { setLoadError(""); setRetryToken((value) => value + 1); }}>
                重试
              </NeoButton>
            </div>
          ) : "数据加载中..."}
        </div>
      </section>
    );
  }

  const todayPractice = stats.heatmap[stats.heatmap.length - 1] ?? { count: 0, correct: 0, date: "" };
  const todayAccuracy = todayPractice.count ? Math.round((todayPractice.correct / todayPractice.count) * 100) : 0;
  const displayedBooks = wordBooks.length > 0
    ? wordBooks
    : [{ ...stats.word_book, sample_words: [], next_words: [] }];
  const selectedBookName = displayedBooks.find((book) => book.id === selectedBookId)?.name || stats.word_book.name;
  const fullyMasteryPercent = stats.word_book.fully_mastery_percent ?? stats.word_book.mastery_percent;
  const compositionName = composition ? describePersistedDeckTree(composition.tree, deckCatalog) : "";

  function changeWordBook(bookId: string) {
    if (bookId === COMPOSITION_BOOK_ID) {
      setShowComposition(true);
      setRandomMessage("");
      setRandomError("");
      setCompositionReviewMessage("");
      setCompositionReviewError("");
      setCompositionReviewStarted(false);
      setCompositionReviewWords([]);
      setCompositionReviewExcluded([]);
      setCompositionReviewRemaining(0);
      setCompositionReviewUndo(null);
      return;
    }
    setShowComposition(false);
    window.localStorage.setItem(WORD_BOOK_STORAGE_KEY, bookId);
    setRandomMessage("");
    setRandomError("");
    setCompositionReviewMessage("");
    setCompositionReviewError("");
    setCompositionReviewStarted(false);
    setCompositionReviewWords([]);
    setCompositionReviewExcluded([]);
    setCompositionReviewRemaining(0);
    setCompositionReviewUndo(null);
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
          target_score: 90,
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

  async function answerCompositionReview(word: CompositionReviewWord, score: CompositionReviewScore | null) {
    if (!composition || compositionReviewing) return;
    setCompositionReviewing(word.text);
    setCompositionReviewError("");
    const nextExcluded = [...compositionReviewExcluded, word.text];
    const wordIndex = compositionReviewWords.findIndex((current) => current.text === word.text);
    try {
      if (score !== null) {
        const data = await request<{
          recognized_count: number;
          created_count: number;
          incomplete_texts: string[];
          skipped_texts: string[];
          undo_actions: CompositionReviewUndoAction[];
        }>("/decks/tree/recognize", {
          method: "POST",
          body: JSON.stringify({
            tree: composition.tree,
            entry_texts: [word.text],
            target_score: score,
          }),
        });
        if (!data.recognized_count) {
          throw new Error(data.incomplete_texts.length ? "该词资料尚未准备好，暂时无法标记" : "该词暂时无法标记");
        }
        setCompositionReviewMessage(`已标记 ${word.text}，阅读已到 ${score} 分`);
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

  async function addRandomWords() {
    if (showComposition) return;
    const count = Number(randomCount);
    if (!Number.isInteger(count) || count < 1 || count > 200) {
      setRandomError("请输入 1–200 之间的整数");
      setRandomMessage("");
      return;
    }
    setRandomAdding(true);
    setRandomMessage("");
    setRandomError("");
    try {
      const data = await request<{ added_count: number; skipped_count: number; word_book: WordBook }>("/wordbook/add-random", {
        method: "POST",
        body: JSON.stringify({ count, book_id: selectedBookId }),
      });
      setStats((current) => current ? { ...current, word_book: data.word_book } : current);
      const skipped = data.skipped_count ? `，${data.skipped_count} 个词因资料未准备好跳过` : "";
      setRandomMessage(data.added_count ? `已从“${selectedBookName}”随机纳入 ${data.added_count} 个词条${skipped}` : `没有新增词条${skipped}`);
    } catch (error) {
      setRandomError(error instanceof Error ? error.message : "随机纳入失败，请稍后重试");
    } finally {
      setRandomAdding(false);
    }
  }

  return (
    <section className="mx-auto max-w-7xl px-4 py-8">
      <div className="grid grid-cols-1 gap-6">
        <StatsPanel title="词书进度" eyebrow="词书只记录进度，学习范围由卡组决定">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <NeoLabel className="mb-1 block text-neo-accent">当前词书</NeoLabel>
              <h2 className="text-2xl font-black">{showComposition ? "共同词表" : stats.word_book.name}</h2>
              <NeoSelect
                aria-label="选择词书或共同词表"
                value={showComposition ? COMPOSITION_BOOK_ID : selectedBookId}
                onChange={(event) => changeWordBook(event.target.value)}
                className="mt-3 min-w-[220px]"
              >
                <option value={COMPOSITION_BOOK_ID}>共同词表</option>
                {displayedBooks.map((book) => (
                  <option key={book.id} value={book.id}>{book.name}</option>
                ))}
              </NeoSelect>
              <p className="mt-2 text-xs font-bold text-neo-black/60">词书记录进度；共同词表来自卡组工作台的已保存组合。</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!showComposition && <NeoButton variant="outline" size="sm" onClick={() => setView({ name: "wordbook", bookId: selectedBookId })}>
                浏览词条 <ArrowRight size={16} />
              </NeoButton>}
              <NeoBadge color="secondary" className="text-base">
                {showComposition ? `${composition?.preview.entry_count ?? 0} 个共同词` : `${fullyMasteryPercent}% 完全掌握`}
              </NeoBadge>
            </div>
          </div>
          {showComposition ? (
            <div className="mt-5 border-t-4 border-neo-black/10 pt-5">
              {compositionLoading ? (
                <p className="border-2 border-neo-black/15 bg-neo-cream p-3 text-sm font-black" aria-live="polite">正在加载共同词表...</p>
              ) : compositionError ? (
                <p className="border-2 border-rose-500 bg-neo-cream p-3 text-sm font-black text-rose-700" role="alert">{compositionError}</p>
              ) : composition ? (
                <div>
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <NeoLabel className="mb-1 block text-neo-accent">当前组合</NeoLabel>
                      <h3 className="break-words text-xl font-black">{compositionName}</h3>
                      <p className="mt-1 text-sm font-bold text-neo-black/60">连接端取这些卡组的共同词。</p>
                    </div>
                    <NeoButton variant="outline" size="sm" onClick={() => setView({ name: "decks" })}>
                      <Layers3 size={16} />管理组合<ArrowRight size={16} />
                    </NeoButton>
                  </div>
                  <div className="mt-5 border-t-4 border-neo-black/10 pt-5">
                    <NeoLabel className="mb-2 block text-neo-accent">共同词进度</NeoLabel>
                    <CompositionProgressBar preview={composition.preview} />
                  </div>
                  <div className="mt-5 border-t-4 border-neo-black/10 pt-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <NeoLabel className="mb-1 block text-neo-accent">共同词审查</NeoLabel>
                        <div className="flex flex-wrap items-center gap-3">
                          <h4 className="text-xl font-black">每次 10 个</h4>
                        </div>
                        <p className="mt-1 text-sm font-bold text-neo-black/60">
                          逐个判断熟悉程度，直接选择这个词的阅读分数；不认识则跳过。
                        </p>
                      </div>
                      <NeoButton
                        variant={compositionReviewStarted ? "outline" : "secondary"}
                        onClick={() => { void startCompositionReview(); }}
                        disabled={compositionReviewLoading || compositionReviewing !== null}
                      >
                        {compositionReviewLoading ? "加载中..." : compositionReviewStarted ? "重新开始" : "开始审查"}
                      </NeoButton>
                    </div>
                    {compositionReviewStarted && (
                      <>
                        <p className="mt-3 text-sm font-black text-neo-black/60" aria-live="polite">
                          {compositionReviewLoading
                            ? "正在准备下一批..."
                            : compositionReviewWords.length
                              ? `本批剩余 ${compositionReviewWords.length} 个${compositionReviewRemaining ? ` · 还有 ${compositionReviewRemaining} 个待审查` : ""}`
                              : "审查完成，当前共同词表没有待审查词"}
                        </p>
                        {compositionReviewWords.length > 0 && (
                          <div className="mt-3 grid gap-2 sm:grid-cols-2">
                            {compositionReviewWords.map((word, index) => (
                              <div key={word.text} className="flex items-center justify-between gap-3 border-2 border-neo-black/15 bg-neo-cream p-3">
                                <div className="min-w-0">
                                  <span className="mr-2 text-xs font-black text-neo-black/50">{index + 1}</span>
                                  <strong className="font-black">{word.text}</strong>
                                  <p className="mt-1 text-sm font-bold text-neo-black/65">{word.meaning_zh || "释义暂时不可用"}</p>
                                </div>
                                <div className="flex shrink-0 flex-wrap justify-end gap-2">
                                  <NeoButton size="sm" onClick={() => { void answerCompositionReview(word, 30); }} disabled={compositionReviewing !== null}>
                                    30 分
                                  </NeoButton>
                                  <NeoButton size="sm" onClick={() => { void answerCompositionReview(word, 60); }} disabled={compositionReviewing !== null}>
                                    60 分
                                  </NeoButton>
                                  <NeoButton size="sm" onClick={() => { void answerCompositionReview(word, 90); }} disabled={compositionReviewing !== null}>
                                    90 分
                                  </NeoButton>
                                  <NeoButton size="sm" variant="outline" onClick={() => { void answerCompositionReview(word, null); }} disabled={compositionReviewing !== null}>
                                    不认识
                                  </NeoButton>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                    {compositionReviewMessage && (
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <p className="text-sm font-black text-neo-accent" role="status" aria-live="polite">{compositionReviewMessage}</p>
                        {compositionReviewUndo && (
                          <NeoButton variant="outline" size="sm" onClick={() => { void undoCompositionReview(); }} disabled={compositionReviewing !== null}>
                            <Undo2 size={15} />撤销
                          </NeoButton>
                        )}
                      </div>
                    )}
                    {compositionReviewError && <p className="mt-3 text-sm font-black text-rose-700" role="alert">{compositionReviewError}</p>}
                  </div>
                </div>
              ) : (
                <div className="border-2 border-neo-black/15 bg-neo-cream p-3">
                  <p className="font-black">还没有保存的共同词组合。</p>
                  <p className="mt-1 text-sm font-bold text-neo-black/60">去卡组工作台把卡组拖到“共同词”连接端，保存编排后就能在这里查看。</p>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="mt-4">
                <WordBookProgressBar wordBook={stats.word_book} />
              </div>
              <p className="mt-2 text-sm font-bold text-neo-black/60">
                词书提供固定词表与统计；本次具体学什么，请在“卡组”中决定。
              </p>
              <div className="mt-5 border-t-4 border-neo-black/10 pt-5">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <NeoLabel className="mb-1 block text-neo-accent">快速纳入</NeoLabel>
                    <h3 className="text-xl font-black">随机添加词条</h3>
                    <p className="mt-1 text-sm font-bold text-neo-black/60">从当前词书随机挑选尚未纳入学习的词条，单次最多 200 个。</p>
                  </div>
                  <div className="flex items-end gap-2">
                    <label className="w-28">
                      <span className="mb-1 block text-xs font-black text-neo-black/70">数量</span>
                      <NeoInput
                        aria-label="随机纳入数量"
                        type="number"
                        min={1}
                        max={200}
                        step={1}
                        value={randomCount}
                        onChange={(event) => setRandomCount(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Enter") addRandomWords(); }}
                      />
                    </label>
                    <NeoButton onClick={addRandomWords} disabled={randomAdding}>
                      {randomAdding ? "纳入中..." : "随机纳入"}
                    </NeoButton>
                  </div>
                </div>
                {randomMessage && <p className="mt-3 text-sm font-black text-neo-accent" role="status" aria-live="polite">{randomMessage}</p>}
                {randomError && <p className="mt-3 text-sm font-black text-rose-700" role="alert">{randomError}</p>}
              </div>
            </>
          )}
        </StatsPanel>

        <StatsPanel title="练习热力图" eyebrow="最近半年 · 每日练习次数" className="lg:col-span-2">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm font-black">
            <span>今天练习 <strong className="text-neo-accent">{todayPractice.count} 次</strong> · 正确率 <strong className="text-neo-accent">{todayAccuracy}%</strong></span>
            <span className="text-neo-black/60">连续学习 {stats.streak} 天</span>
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
