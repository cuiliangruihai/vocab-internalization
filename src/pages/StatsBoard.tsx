import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  Layers3,
  Undo2,
} from "lucide-react";
import { UiButton } from "../components/primitives";
import { skillLabels } from "../constants";
import { LearningTabs } from "../components/LearningWorkbench";
import "./learning-workbench.css";
import "./learning-continuity.css";
import { request } from "../api/client";
import {
  BackButton,
  DailyPracticeChart,
  Heatmap,
  StatsPanel,
} from "../components/ui";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import {
  getCachedStatsBoardData,
  loadStatsBoardData,
} from "../lib/statsBoardCache";
import type {
  DeckPreview,
  SkillName,
  StatsActivity,
  LearningSet,
  View,
  WordBook,
} from "../types";

const WORD_BOOK_STORAGE_KEY = "selected-word-book";
const PROGRESS_COLLECTION_STORAGE_KEY = "selected-learning-progress-collection";
const DEFAULT_WORD_BOOK_ID = "cet4-6";
const DECK_LAYOUT_STORAGE_KEY = "deck-workbench-layout-v1";
const SKILL_ORDER: SkillName[] = [
  "reading",
  "listening",
  "spelling",
  "speaking",
  "usage",
];
const SKILL_MASTERY_LABELS: Record<SkillName, string> = {
  reading: "阅读掌握",
  listening: "听力掌握",
  spelling: "拼写掌握",
  speaking: "口语掌握",
  usage: "使用能力掌握",
};

type PersistedDeckTree =
  | { id: string; kind: "deck"; deck_id: string }
  | {
      id: string;
      kind: "group";
      operator: "union" | "intersection";
      children: PersistedDeckTree[];
    };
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
  return (
    node.kind === "group" &&
    (node.operator === "union" || node.operator === "intersection") &&
    Array.isArray(node.children) &&
    node.children.length >= 2 &&
    node.children.every(isPersistedDeckTree)
  );
}

function readPersistedDeckTree(): PersistedDeckTree | null {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(DECK_LAYOUT_STORAGE_KEY) || "null",
    );
    return isPersistedDeckTree(value) ? value : null;
  } catch {
    return null;
  }
}

function storedWordBookId() {
  return (
    window.localStorage.getItem(WORD_BOOK_STORAGE_KEY) || DEFAULT_WORD_BOOK_ID
  );
}

function storedProgressCollectionId() {
  const selected = window.localStorage.getItem(PROGRESS_COLLECTION_STORAGE_KEY);
  if (selected?.startsWith("book:") || selected?.startsWith("set:")) {
    return selected;
  }
  return `book:${storedWordBookId()}`;
}

function CollectionProgress({
  label,
  total,
  included,
  mastered,
  unit = "词",
  skill = "reading",
  threshold = 80,
}: {
  label: string;
  total: number;
  included: number;
  mastered: number;
  unit?: string;
  skill?: SkillName;
  threshold?: number;
}) {
  const maximum = Math.max(0, total);
  const current = Math.min(maximum, Math.max(0, included));
  const subset = Math.min(current, Math.max(0, mastered));
  const masteryLabel = SKILL_MASTERY_LABELS[skill];
  const scoreLabel = masteryLabel.replace("掌握", "");
  return (
    <div className="lp-collection-hero">
      <div className="lp-mastery-number">
        <span className="lp-kicker">{masteryLabel}</span>
        <strong>
          {maximum ? ((subset / maximum) * 100).toFixed(1) : "—"}
          <small>{maximum ? "%" : ""}</small>
        </strong>
        <p>{scoreLabel}分达到 {threshold} 分的{unit}占比</p>
      </div>
      <div className="lp-collection-bars">
        <ProgressMeter
          label={label}
          value={current}
          max={maximum}
          secondaryValue={subset}
          secondaryLabel={masteryLabel}
          variant="layered"
          compact
          valueText={`已纳入 ${current} 个${unit}，${masteryLabel} ${subset} 个，共 ${maximum} 个${unit}`}
        />
        <p>
          {(maximum - current).toLocaleString()} 个{unit}尚未纳入学习 ·{" "}
          {(current - subset).toLocaleString()} 个已纳入未{masteryLabel}
        </p>
      </div>
    </div>
  );
}

function SkillMasteryChart({
  mastery,
}: {
  mastery: StatsActivity["skill_mastery"];
}) {
  if (!mastery) return <p className="lp-empty">能力掌握数据暂不可用</p>;
  const total = Math.max(0, mastery.total_items);
  const threshold = mastery.threshold ?? 80;
  const english: Record<SkillName, string> = {
    reading: "Reading",
    listening: "Listening",
    spelling: "Spelling",
    speaking: "Speaking",
    usage: "Usage",
  };
  return (
    <>
      <div className="lp-ability-caption">
        <span>单项分数达到 {threshold} 分的词数</span>
        <span>掌握比例 / 词数</span>
      </div>
      {SKILL_ORDER.map((skill, index) => {
        const count = Math.min(total, Math.max(0, mastery.counts[skill] ?? 0));
        const percent = total ? (count / total) * 100 : 0;
        return (
          <div className="lp-ability-row" key={skill}>
            <span className="lp-ability-index">0{index + 1}</span>
            <div className="lp-ability-name">
              <strong>
                {skill === "usage"
                  ? "使用"
                  : SKILL_MASTERY_LABELS[skill].replace("掌握", "")}
              </strong>
              <small>{english[skill]}</small>
            </div>
            <div
              className="lp-ability-track"
              role="progressbar"
              aria-label={`${skillLabels[skill]}掌握词数`}
              aria-valuemin={0}
              aria-valuemax={Math.max(1, total)}
              aria-valuenow={count}
              aria-valuetext={`${count} / ${total} 个词，单项能力分达到 ${threshold} 分`}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
            <div className="lp-ability-value">
              <strong>
                {total ? percent.toFixed(1) : "—"}
                <small>{total ? "%" : ""}</small>
              </strong>
              <span>{count.toLocaleString()} 个词</span>
            </div>
          </div>
        );
      })}
      <p className="lp-list-note">
        每项能力单独统计全部有效学习项，不随上方词表切换。阅读掌握状态仍由阅读分决定。
      </p>
    </>
  );
}

export function StatsBoard({ setView }: { setView: (view: View) => void }) {
  const [scope, setScope] = useState<"book" | "common">("book");
  const [selectedCollectionSkill, setSelectedCollectionSkill] = useState<SkillName>("reading");
  const [selectedPracticeDate, setSelectedPracticeDate] = useState<
    string | null
  >(null);
  const [stats, setStats] = useState<StatsActivity | null>(null);
  const [selectedCollectionId, setSelectedCollectionId] = useState(() =>
    storedProgressCollectionId(),
  );
  const selectedSetId = selectedCollectionId.startsWith("set:")
    ? selectedCollectionId.slice("set:".length)
    : null;
  const selectedBookId = selectedCollectionId.startsWith("book:")
    ? selectedCollectionId.slice("book:".length)
    : DEFAULT_WORD_BOOK_ID;
  const collectionSelectValue = selectedSetId
    ? `set:${selectedSetId}`
    : selectedBookId;
  const [wordBooks, setWordBooks] = useState<WordBook[]>([]);
  const [videoLearningSets, setVideoLearningSets] = useState<LearningSet[]>([]);
  const [composition, setComposition] = useState<{
    tree: PersistedDeckGroup;
    preview: DeckPreview;
  } | null>(null);
  const [compositionLoading, setCompositionLoading] = useState(true);
  const [compositionError, setCompositionError] = useState("");
  const [compositionReviewMessage, setCompositionReviewMessage] = useState("");
  const [compositionReviewError, setCompositionReviewError] = useState("");
  const [compositionReviewWords, setCompositionReviewWords] = useState<
    CompositionReviewWord[]
  >([]);
  const [compositionReviewExcluded, setCompositionReviewExcluded] = useState<
    string[]
  >([]);
  const [compositionReviewRemaining, setCompositionReviewRemaining] =
    useState(0);
  const [compositionReviewLoading, setCompositionReviewLoading] =
    useState(false);
  const [compositionReviewing, setCompositionReviewing] = useState<
    string | null
  >(null);
  const [compositionReviewStarted, setCompositionReviewStarted] =
    useState(false);
  const [compositionReviewUndo, setCompositionReviewUndo] =
    useState<CompositionReviewUndo | null>(null);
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
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    request<{ learning_sets: LearningSet[] }>("/learning/sets")
      .then((data) => {
        if (active) {
          setVideoLearningSets(
            (data.learning_sets ?? []).filter((set) => set.source_kind === "video"),
          );
        }
      })
      .catch(() => {
        // Keep the wordbook selector usable if the learning-set catalog is unavailable.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const cached = getCachedStatsBoardData(selectedCollectionId);
    const hasFreshCache = Boolean(cached);

    if (cached) {
      setStats(cached.stats);
    } else {
      setStats(null);
    }
    setLoadError("");
    if (hasFreshCache)
      return () => {
        active = false;
      };

    let retryTimer: number | undefined;
    const load = (attempt: number) => {
      loadStatsBoardData(selectedCollectionId)
        .then((payload) => {
          if (!active) return;
          setStats(payload.stats);
        })
        .catch((error: unknown) => {
          if (!active) return;
          if (attempt < 3) {
            retryTimer = window.setTimeout(
              () => load(attempt + 1),
              1000 * (attempt + 1),
            );
            return;
          }
          if (!cached) setStats(null);
          setLoadError(
            error instanceof Error ? error.message : "看板加载失败，请稍后重试",
          );
        });
    };
    load(0);

    return () => {
      active = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [selectedCollectionId, retryToken]);

  useEffect(() => {
    let active = true;
    const tree = readPersistedDeckTree();
    setComposition(null);
    setCompositionError("");
    setCompositionLoading(Boolean(tree?.kind === "group"));
    if (!tree || tree.kind !== "group")
      return () => {
        active = false;
      };

    request<DeckPreview>("/decks/tree/preview", {
      method: "POST",
      body: JSON.stringify({ tree }),
    })
      .then((preview) => {
        if (active) setComposition({ tree, preview });
      })
      .catch((error) => {
        if (active)
          setCompositionError(
            error instanceof Error ? error.message : "共同词组合加载失败",
          );
      })
      .finally(() => {
        if (active) setCompositionLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  if (!stats) {
    return (
      <section className="page narrow">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <div className="empty">
          {loadError ? (
            <div className="flex flex-col items-center gap-3">
              <p>{loadError}</p>
              <UiButton
                variant="outline"
                onClick={() => {
                  setLoadError("");
                  setRetryToken((value) => value + 1);
                }}
              >
                重试
              </UiButton>
            </div>
          ) : (
            "数据加载中..."
          )}
        </div>
      </section>
    );
  }

  const todayPractice = stats.heatmap[stats.heatmap.length - 1] ?? {
    count: 0,
    correct: 0,
    date: "",
  };
  const todayAccuracy = todayPractice.count
    ? Math.round((todayPractice.correct / todayPractice.count) * 100)
    : null;
  const recentPracticeDays = stats.heatmap.slice(-7);
  const recentActiveDays = recentPracticeDays.filter(
    (day) => day.count > 0,
  ).length;
  const activePracticeDays = stats.heatmap.filter(
    (day) => day.count > 0,
  ).length;
  const displayedBooks =
    wordBooks.length > 0
      ? wordBooks
      : [{ ...stats.word_book, sample_words: [], next_words: [] }];
  const collectionProgress = selectedSetId
    ? stats.learning_set
    : stats.word_book;
  const collectionSkillMastery = collectionProgress?.skill_mastery;
  const collectionSkill = collectionSkillMastery ? selectedCollectionSkill : "reading";
  function changeCollection(collectionId: string) {
    const storedId = collectionId.startsWith("set:")
      ? collectionId
      : `book:${collectionId}`;
    window.localStorage.setItem(PROGRESS_COLLECTION_STORAGE_KEY, storedId);
    if (!collectionId.startsWith("set:")) {
      window.localStorage.setItem(
        WORD_BOOK_STORAGE_KEY,
        collectionId,
      );
    }
    setSelectedCollectionId(storedId);
  }

  async function loadCompositionReview(
    excludeTexts = compositionReviewExcluded,
  ) {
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
      setCompositionReviewRemaining(
        Math.max(0, data.remaining_count - data.words.length),
      );
      setCompositionReviewStarted(true);
    } catch (error) {
      setCompositionReviewError(
        error instanceof Error
          ? error.message
          : "共同词审查加载失败，请稍后重试",
      );
    } finally {
      setCompositionReviewLoading(false);
    }
  }

  async function startCompositionReview() {
    if (!composition || compositionReviewLoading || compositionReviewing)
      return;
    setCompositionReviewExcluded([]);
    setCompositionReviewWords([]);
    setCompositionReviewRemaining(0);
    setCompositionReviewMessage("");
    setCompositionReviewUndo(null);
    await loadCompositionReview([]);
  }

  async function answerCompositionReview(
    word: CompositionReviewWord,
    recognized: boolean,
  ) {
    if (!composition || compositionReviewing) return;
    setCompositionReviewing(word.text);
    setCompositionReviewError("");
    const nextExcluded = [...compositionReviewExcluded, word.text];
    const wordIndex = compositionReviewWords.findIndex(
      (current) => current.text === word.text,
    );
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
          body: JSON.stringify({
            tree: composition.tree,
            entry_texts: [word.text],
          }),
        });
        if (!data.recognized_count) {
          throw new Error(
            data.incomplete_texts.length
              ? "该词资料尚未准备好，暂时无法标记"
              : "该词暂时无法标记",
          );
        }
        setCompositionReviewMessage(
          `已标记 ${word.text} 认识，阅读自评已计入熟练度`,
        );
        const undoAction = data.undo_actions[0];
        if (undoAction)
          setCompositionReviewUndo({
            word,
            index: wordIndex,
            action: undoAction,
          });
        if (data.created_count) {
          setComposition((current) =>
            current
              ? {
                  ...current,
                  preview: {
                    ...current.preview,
                    learning_item_count:
                      current.preview.learning_item_count + data.created_count,
                  },
                }
              : current,
          );
        }
      } else {
        setCompositionReviewUndo(null);
        setCompositionReviewMessage(`已跳过 ${word.text}`);
      }

      setCompositionReviewExcluded(nextExcluded);
      const nextWords = compositionReviewWords.filter(
        (current) => current.text !== word.text,
      );
      if (nextWords.length) {
        setCompositionReviewWords(nextWords);
        return;
      }
      setCompositionReviewExcluded(nextExcluded);
      await loadCompositionReview(nextExcluded);
    } catch (error) {
      setCompositionReviewError(
        error instanceof Error ? error.message : "保存审查结果失败，请稍后重试",
      );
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
        body: JSON.stringify({
          tree: composition.tree,
          action: pending.action,
        }),
      });
      setCompositionReviewWords((current) => {
        if (current.some((word) => word.text === pending.word.text))
          return current;
        const next = [...current];
        next.splice(Math.min(pending.index, next.length), 0, pending.word);
        return next;
      });
      if (pending.action.created) {
        setComposition((current) =>
          current
            ? {
                ...current,
                preview: {
                  ...current.preview,
                  learning_item_count: Math.max(
                    0,
                    current.preview.learning_item_count - 1,
                  ),
                },
              }
            : current,
        );
      }
      setCompositionReviewUndo(null);
      setCompositionReviewMessage(`已撤销 ${pending.word.text}`);
    } catch (error) {
      setCompositionReviewError(
        error instanceof Error ? error.message : "撤销失败，请稍后重试",
      );
    } finally {
      setCompositionReviewing(null);
    }
  }

  const weekTotal = recentPracticeDays.reduce((sum, day) => sum + day.count, 0);
  const maxDailyCount = Math.max(
    1,
    ...recentPracticeDays.map((day) => day.count),
  );
  const selectedPracticeDay =
    recentPracticeDays.find((day) => day.date === selectedPracticeDate) ??
    recentPracticeDays.at(-1);
  const dayLabel = (date: string) =>
    new Date(`${date}T12:00:00`).toLocaleDateString("zh-CN", {
      month: "long",
      day: "numeric",
    });

  return (
    <section className="lp-page studio-stats-page studio-enter-sequence learning-continuity">
      <header className="lp-page-heading">
        <div>
          <p className="lp-eyebrow">
            LEARNING IN NUMBERS <span>02</span>
          </p>
          <h1 aria-label="学习进度">看得见的<em>积累。</em></h1>
        </div>
        <span className="lp-heading-note">按词表与能力查看</span>
      </header>
      <section className="lp-collection-section" aria-label="词表掌握进度">
        <div className="lp-collection-controls">
          <LearningTabs
            id="learning-progress-scope"
            label="进度范围"
            value={scope}
            onChange={setScope}
            collection
            tabs={[
              {
                value: "book",
                label: (
                  <>
                    <BookOpen size={15} aria-hidden="true" />
                    词书
                  </>
                ),
              },
              {
                value: "common",
                label: (
                  <>
                    <Layers3 size={15} aria-hidden="true" />
                    共同词表
                  </>
                ),
              },
            ]}
          />
          <span className="lp-scope-note">
            {scope === "book" ? "按词表查看" : "保存的卡组组合"}
          </span>
        </div>
        <div
          id="learning-progress-scope-panel"
          role="tabpanel"
          aria-labelledby={`learning-progress-scope-${scope}`}
        >
          {scope === "book" ? (
            <>
              <div className="lp-collection-title">
                <label className="lp-book-select">
                  <span className="sr-only">选择词书</span>
                  <select
                    aria-label="选择词书"
                    value={collectionSelectValue}
                    onChange={(event) => changeCollection(event.target.value)}
                  >
                    {displayedBooks.map((book) => (
                      <option key={book.id} value={book.id}>
                        {book.name}
                      </option>
                    ))}
                    {videoLearningSets.length > 0 && (
                      <optgroup label="视频学习集">
                        {videoLearningSets.map((learningSet) => (
                          <option key={learningSet.id} value={`set:${learningSet.id}`}>
                            {learningSet.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <ChevronDown size={17} aria-hidden="true" />
                </label>
                <button
                  type="button"
                  className="lp-text-button"
                  onClick={() =>
                    selectedSetId
                      ? setView({ name: "videos" })
                      : setView({ name: "wordbook", bookId: selectedBookId })
                  }
                >
                  {selectedSetId ? "打开视频学习" : "浏览词条"}
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </div>
              {collectionProgress ? (
                <>
                  {collectionSkillMastery && (
                    <div className="lp-collection-skills">
                      <LearningTabs
                        id="learning-progress-skill"
                        label="当前词表掌握能力"
                        value={collectionSkill}
                        onChange={setSelectedCollectionSkill}
                        tabs={SKILL_ORDER.map((skill) => ({
                          value: skill,
                          label: skill === "usage" ? "使用" : SKILL_MASTERY_LABELS[skill].replace("掌握", ""),
                        }))}
                      />
                    </div>
                  )}
                  <div
                    id="learning-progress-skill-panel"
                    role={collectionSkillMastery ? "tabpanel" : undefined}
                    aria-labelledby={collectionSkillMastery ? `learning-progress-skill-${collectionSkill}` : undefined}
                  >
                    <CollectionProgress
                      label={
                        selectedSetId
                          ? `${collectionProgress.name}学习集进度`
                          : `${stats.word_book.name}词汇进度`
                      }
                      total={selectedSetId
                        ? stats.learning_set?.total_entries ?? 0
                        : stats.word_book.total_words}
                      included={collectionProgress.matched_items}
                      mastered={collectionSkillMastery?.counts[collectionSkill] ?? collectionProgress.mastered_items}
                      unit={selectedSetId ? "词条" : "词"}
                      skill={collectionSkill}
                      threshold={collectionSkillMastery?.threshold}
                    />
                  </div>
                </>
              ) : (
                <p className="lp-empty" role="status">
                  视频学习集进度暂不可用。
                </p>
              )}
            </>
          ) : (
            <>
              <div className="lp-collection-title">
                <h2>
                  共同词表
                  {composition && (
                    <span>
                      {composition.preview.entry_count.toLocaleString()} 个词
                    </span>
                  )}
                </h2>
                <button
                  type="button"
                  className="lp-text-button"
                  onClick={() => setView({ name: "decks" })}
                >
                  管理卡组
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </div>
              {compositionLoading ? (
                <p className="lp-empty" role="status">
                  正在加载共同词表…
                </p>
              ) : compositionError ? (
                <p className="lp-panel-error" role="alert">
                  {compositionError}
                </p>
              ) : composition ? (
                <>
                  <CollectionProgress
                    label="共同词表学习进度"
                    total={composition.preview.entry_count}
                    included={composition.preview.learning_item_count}
                    mastered={composition.preview.mastered_item_count}
                  />
                  <p className="lp-list-note">
                    学习资料已备{" "}
                    {Math.min(
                      composition.preview.entry_count,
                      Math.max(0, composition.preview.ready_count),
                    ).toLocaleString()}{" "}
                    / {composition.preview.entry_count.toLocaleString()} 个词
                  </p>
                  <div className="border-t border-ui-black/10 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="font-black">共同词审查</span>
                      <UiButton
                        size="sm"
                        variant={
                          compositionReviewStarted ? "outline" : "secondary"
                        }
                        onClick={() => {
                          void startCompositionReview();
                        }}
                        disabled={
                          compositionReviewLoading ||
                          compositionReviewing !== null
                        }
                      >
                        {compositionReviewLoading
                          ? "加载中..."
                          : compositionReviewStarted
                            ? "重新开始"
                            : "开始审查"}
                      </UiButton>
                    </div>
                    {compositionReviewStarted && (
                      <>
                        <p
                          className="mt-3 text-sm font-bold text-ui-black/60"
                          aria-live="polite"
                        >
                          {compositionReviewLoading
                            ? "正在准备下一批..."
                            : compositionReviewWords.length
                              ? `本批剩余 ${compositionReviewWords.length} 个${compositionReviewRemaining ? ` · 还有 ${compositionReviewRemaining} 个待审查` : ""}`
                              : "审查完成，当前没有待审查词"}
                        </p>
                        {compositionReviewWords.length > 0 && (
                          <div className="mt-3 grid gap-2 sm:grid-cols-2">
                            {compositionReviewWords.map((word) => (
                              <div
                                key={word.text}
                                className="flex flex-wrap items-center justify-between gap-3 border border-ui-black/15 bg-ui-cream/60 p-3"
                              >
                                <div className="min-w-0">
                                  <strong className="font-black">
                                    {word.text}
                                  </strong>
                                  <p className="text-sm text-ui-black/60">
                                    {word.meaning_zh || "释义暂不可用"}
                                  </p>
                                </div>
                                <div className="flex shrink-0 flex-wrap gap-1.5">
                                  <UiButton
                                    size="sm"
                                    onClick={() => {
                                      void answerCompositionReview(word, true);
                                    }}
                                    disabled={compositionReviewing !== null}
                                  >
                                    我认识
                                  </UiButton>
                                  <UiButton
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      void answerCompositionReview(word, false);
                                    }}
                                    disabled={compositionReviewing !== null}
                                  >
                                    跳过
                                  </UiButton>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                    {compositionReviewMessage && (
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <p
                          className="text-sm font-bold text-ui-accent"
                          role="status"
                          aria-live="polite"
                        >
                          {compositionReviewMessage}
                        </p>
                        {compositionReviewUndo && (
                          <UiButton
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              void undoCompositionReview();
                            }}
                            disabled={compositionReviewing !== null}
                          >
                            <Undo2 size={15} />
                            撤销
                          </UiButton>
                        )}
                      </div>
                    )}
                    {compositionReviewError && (
                      <p
                        className="mt-3 text-sm font-bold text-rose-700"
                        role="alert"
                      >
                        {compositionReviewError}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <p className="lp-empty">
                  保存卡组组合后，这里会显示共同词和学习进度。
                </p>
              )}
            </>
          )}
        </div>
      </section>
      <section
        className="lp-abilities"
        aria-labelledby="learning-abilities-title"
      >
        <div className="lp-section-heading">
          <div>
            <p className="lp-eyebrow">YOUR SKILLS</p>
            <h2 id="learning-abilities-title">各项能力掌握</h2>
          </div>
          <span className="lp-scope-note">
            全部有效学习项 ·{" "}
            {(stats.skill_mastery?.total_items ?? 0).toLocaleString()} 个词
          </span>
        </div>
        <SkillMasteryChart mastery={stats.skill_mastery} />
      </section>
      <section className="lp-activity" aria-labelledby="learning-week-title">
        <div className="lp-section-heading">
          <div>
            <p className="lp-eyebrow">PRACTICE RECORD</p>
            <h2 id="learning-week-title">近 7 天练习</h2>
          </div>
          <span className="lp-week-total">
            <strong>{weekTotal.toLocaleString()}</strong> 次
            <span>{recentActiveDays} 天有练习</span>
          </span>
        </div>
        {recentPracticeDays.length ? (
          <div className="lp-week-content">
            <div className="lp-week-chart" aria-label="最近7天每日练习次数">
              {recentPracticeDays.map((day) => (
                <button
                  type="button"
                  key={day.date}
                  aria-label={`${dayLabel(day.date)}，${day.count}次练习`}
                  aria-pressed={day.date === selectedPracticeDay?.date}
                  onClick={() => setSelectedPracticeDate(day.date)}
                >
                  <span className="lp-week-column">
                    <i
                      style={{
                        height: `${(day.count / maxDailyCount) * 100}%`,
                      }}
                    />
                    {day.date === selectedPracticeDay?.date && (
                      <b>{day.count}</b>
                    )}
                  </span>
                  <small>{Number(day.date.slice(-2))}</small>
                </button>
              ))}
            </div>
            <div className="lp-week-selected" aria-live="polite">
              <span>
                {selectedPracticeDay && dayLabel(selectedPracticeDay.date)}
              </span>
              <strong>
                {selectedPracticeDay?.count ?? 0}
                <small> 次练习</small>
              </strong>
              <p>
                {selectedPracticeDay?.count
                  ? `正确率 ${Math.round((selectedPracticeDay.correct / selectedPracticeDay.count) * 100)}%`
                  : "当天还没有练习记录"}
              </p>
            </div>
          </div>
        ) : (
          <p className="lp-empty">暂时没有练习记录。</p>
        )}
      </section>
      <details className="lp-history">
        <summary>
          <span>
            查看完整练习记录<small>热力图与练习趋势</small>
          </span>
          <ArrowDown size={16} aria-hidden="true" />
        </summary>
        <div className="lp-history-content">
          <StatsPanel
            title="练习热力图"
            eyebrow="最近半年 · 每日练习次数"
            className="practice-activity-panel lg:col-span-2"
          >
            <div
              className="practice-activity-overview"
              role="group"
              aria-label="练习概览"
            >
              <div className="practice-activity-metric">
                <span>练习日</span>
                <strong>
                  {activePracticeDays}
                  <small> / {stats.heatmap.length} 天</small>
                </strong>
                <small>最近半年有练习的天数</small>
              </div>
              <div className="practice-activity-metric practice-activity-recent">
                <span>最近 7 天</span>
                <strong>
                  {recentActiveDays}
                  <small> / 7 天</small>
                </strong>
                <div
                  className="practice-activity-week-dots"
                  role="img"
                  aria-label={`最近 7 天有 ${recentActiveDays} 天练习`}
                >
                  {recentPracticeDays.map((day) => (
                    <i
                      key={day.date}
                      data-active={day.count > 0}
                      title={`${day.date}：${day.count} 次`}
                    />
                  ))}
                </div>
              </div>
              <div className="practice-activity-metric">
                <span>今天练习</span>
                <strong>
                  {todayPractice.count}
                  <small> 次</small>
                </strong>
                <small>
                  正确率 {todayAccuracy === null ? "—" : `${todayAccuracy}%`}
                </small>
              </div>
              <div className="practice-activity-metric">
                <span>连续学习</span>
                <strong>
                  {stats.streak}
                  <small> 天</small>
                </strong>
                <small>按每日练习记录计算</small>
              </div>
            </div>
            <Heatmap data={stats.heatmap} />
          </StatsPanel>

          <StatsPanel
            title="最近7日练习量"
            eyebrow="最近7天 · 每天完成的练习次数"
            className="lg:col-span-2"
          >
            <DailyPracticeChart data={stats.heatmap} />
          </StatsPanel>
        </div>
      </details>
    </section>
  );
}
