import { useEffect, useRef, useState } from "react";
import { BookOpen, Bot, Pause, RotateCcw } from "lucide-react";
import { UiBadge, UiButton, UiCard, UiInput, UiLabel, UiSelect, UiTextarea } from "../components/primitives";
import { BackButton } from "../components/ui";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { request } from "../api/client";
import { parseWordListInput } from "../lib/wordInput";
import type { Item, View, WordBook, WordBookEntry, WordBookEnrichmentStatus } from "../types";
import "./wordbook-recognition.css";



export const WORD_BOOK_STORAGE_KEY = "selected-word-book";

export const DEFAULT_WORD_BOOK_ID = "cet4-6";
const READING_MASTERY_THRESHOLD = 80;

export function storedWordBookId() {
  return window.localStorage.getItem(WORD_BOOK_STORAGE_KEY) || DEFAULT_WORD_BOOK_ID;
}

type QuickReviewQueue = "todo" | "reviewed" | "all";

function quickReviewQueueStorageKey(bookId: string) {
  return `word-book-quick-review-queue:${bookId}`;
}

function storedQuickReviewQueue(bookId: string): QuickReviewQueue {
  const value = window.localStorage.getItem(quickReviewQueueStorageKey(bookId));
  return value === "reviewed" || value === "all" ? value : "todo";
}

export function parseWordBookPhoneticParts(value?: string | null): Item["phonetic_parts"] {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function WordBookPage({ bookId: initialBookId, setView, flash }: { bookId?: string; setView: (view: View) => void; flash: (message: string) => void }) {
  const [bookId, setBookId] = useState(() => initialBookId || storedWordBookId());
  const [wordBook, setWordBook] = useState<WordBook | null>(null);
  const [wordBooks, setWordBooks] = useState<WordBook[]>([]);
  const [entries, setEntries] = useState<WordBookEntry[]>([]);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [revealedMeanings, setRevealedMeanings] = useState<Set<string>>(new Set());
  const [queue, setQueue] = useState<QuickReviewQueue>(() => storedQuickReviewQueue(initialBookId || storedWordBookId()));
  const [recognizedWords, setRecognizedWords] = useState("");
  const [recognizing, setRecognizing] = useState(false);
  const [randomCount, setRandomCount] = useState("10");
  const [randomAdding, setRandomAdding] = useState(false);
  const [randomMessage, setRandomMessage] = useState("");
  const [randomError, setRandomError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);
  const [wordCardLoading, setWordCardLoading] = useState(false);
  const [wordCardSaving, setWordCardSaving] = useState(false);
  const [enrichment, setEnrichment] = useState<WordBookEnrichmentStatus | null>(null);
  const silentRefreshInFlight = useRef(false);

  async function loadEntries(nextPage = page, nextSearch = search, clearSelection = true, showLoading = true, nextBookId = bookId, nextQueue = queue) {
    if (showLoading) setLoading(true);
    try {
      const query = new URLSearchParams({ page: String(nextPage), limit: "50" });
      query.set("book_id", nextBookId);
      query.set("queue", nextQueue);
      if (nextSearch.trim()) query.set("search", nextSearch.trim());
      const data = await request<{ entries: WordBookEntry[]; total: number; pages: number }>(`/wordbook/entries?${query}`);
      const lastPage = Math.max(1, data.pages);
      if (nextPage > lastPage) {
        await loadEntries(lastPage, nextSearch, clearSelection, false, nextBookId, nextQueue);
        return;
      }
      setPage(Math.max(1, nextPage));
      setEntries(data.entries);
      setTotal(data.total);
      setPages(lastPage);
      if (clearSelection) {
        setSelected(nextQueue === "todo" ? new Set(data.entries.map((entry) => entry.text)) : new Set());
        setRevealedMeanings(new Set());
      }
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    request<{ word_book: WordBook; word_books: WordBook[] }>(`/wordbook?book_id=${encodeURIComponent(bookId)}`).then((data) => {
      setWordBook(data.word_book);
      setWordBooks(data.word_books ?? [data.word_book]);
    });
    loadEntries(1, "", true, true, bookId);
  }, [bookId]);

  function changeWordBook(nextBookId: string) {
    window.localStorage.setItem(WORD_BOOK_STORAGE_KEY, nextBookId);
    setBookId(nextBookId);
    setSearch("");
    setPage(1);
    setQueue("todo");
    window.localStorage.setItem(quickReviewQueueStorageKey(nextBookId), "todo");
    setSelected(new Set());
    setRevealedMeanings(new Set());
    setEnrichment(null);
    setWordCardItem(null);
  }

  useEffect(() => {
    let active = true;
    const poll = async () => {
      const status = await request<WordBookEnrichmentStatus>(`/wordbook/enrich/status?book_id=${encodeURIComponent(bookId)}`);
      if (active) setEnrichment(status);
      if (active && status.status === "running" && !silentRefreshInFlight.current) {
        silentRefreshInFlight.current = true;
        try {
        await loadEntries(page, search, false, false, bookId, queue);
        } finally {
          silentRefreshInFlight.current = false;
        }
      }
    };
    poll();
    const timer = window.setInterval(poll, 1800);
    return () => { active = false; window.clearInterval(timer); };
  }, [bookId, page, search, queue]);

  async function enrichWordBook() {
    if (enrichment?.status === "running" || enrichment?.status === "pausing") return;
    setEnrichment(await request<WordBookEnrichmentStatus>("/wordbook/enrich", {
      method: "POST",
      body: JSON.stringify({ batch_size: 20, book_id: bookId })
    }));
  }

  async function pauseWordBookEnrichment() {
    if (enrichment?.status !== "running") return;
    setEnrichment(await request<WordBookEnrichmentStatus>(`/wordbook/enrich/pause?book_id=${encodeURIComponent(bookId)}`, { method: "POST" }));
  }

  function toggleEntry(text: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(text)) next.delete(text);
      else next.add(text);
      return next;
    });
  }

  function toggleEntryMeaning(entry: WordBookEntry) {
    if (selected.has(entry.text)) {
      setSelected((current) => {
        const next = new Set(current);
        next.delete(entry.text);
        return next;
      });
    }
    setRevealedMeanings((current) => {
      const next = new Set(current);
      if (next.has(entry.text)) next.delete(entry.text);
      else next.add(entry.text);
      return next;
    });
  }

  async function openWordBookEntry(entry: WordBookEntry) {
    if (wordCardLoading) return;
    setWordCardLoading(true);
    try {
      const nextItem = entry.item_id
        ? await request<Item>(`/items/${entry.item_id}`)
        : createWordCardPreview({
            text: entry.text,
            meaning_zh: entry.meaning_zh || undefined,
            phonetic: entry.phonetic || undefined,
            phonetic_parts: parseWordBookPhoneticParts(entry.phonetic_parts),
            example_sentence: entry.example_sentence || undefined,
            example_translation: entry.example_translation || undefined,
            note: `来自 ${wordBook?.name || "词书"}`,
          });
      setWordCardItem(nextItem);
    } catch {
      setWordCardItem(createWordCardPreview({ text: entry.text, meaning_zh: entry.meaning_zh || undefined }));
    } finally {
      setWordCardLoading(false);
    }
  }

  async function addWordBookEntryToLearning() {
    if (!wordCardItem || wordCardItem.id || wordCardSaving) return;
    setWordCardSaving(true);
    try {
      const created = await request<Item>("/items", {
        method: "POST",
        body: JSON.stringify({
          text: wordCardItem.text,
          item_type: ["word", "phrase", "collocation", "sentence_pattern"].includes(wordCardItem.item_type) ? wordCardItem.item_type : "word",
          meaning_zh: wordCardItem.meaning_zh || "待补充释义",
          phonetic: wordCardItem.phonetic || null,
          phonetic_parts: wordCardItem.phonetic_parts || null,
          example_sentence: wordCardItem.example_sentence || null,
          example_translation: wordCardItem.example_translation || null,
          priority: "core",
          note: wordCardItem.note || `由 ${wordBook?.name || "词书"} 添加`,
        }),
      });
      setWordCardItem(created);
      await loadEntries(page, search, false, false);
      flash("已加入学习");
    } finally {
      setWordCardSaving(false);
    }
  }

  async function recognizePastedWords() {
    const entryTexts = parseWordListInput(recognizedWords);
    if (!entryTexts.length || recognizing) {
      if (!entryTexts.length) flash("请先粘贴要标记的单词");
      return;
    }
    setRecognizing(true);
    try {
      const data = await request<{
        recognized_count: number;
        created_count: number;
        already_enrolled_count: number;
        not_found_texts: string[];
        incomplete_texts: string[];
        skipped_texts: string[];
        already_at_target_count: number;
      }>("/wordbook/recognize", {
        method: "POST",
        body: JSON.stringify({ entry_texts: entryTexts, book_id: bookId }),
      });
      const missed = data.not_found_texts.length + data.incomplete_texts.length + data.skipped_texts.length;
      flash(`已将 ${data.recognized_count} 个词标记为阅读掌握（至少 80 分）${missed ? `，${missed} 个未处理` : ""}`);
      setRecognizedWords("");
      const refreshed = await request<{ word_book: WordBook }>(`/wordbook?book_id=${encodeURIComponent(bookId)}`);
      setWordBook(refreshed.word_book);
      await loadEntries(page, search, false, false);
    } finally {
      setRecognizing(false);
    }
  }

  async function markSelectedAsReadingMastered() {
    const entryTexts = Array.from(selected);
    if (queue !== "todo" || !entryTexts.length || saving) return;
    setSaving(true);
    try {
      const data = await request<{
        recognized_count: number;
        not_found_texts: string[];
        incomplete_texts: string[];
        skipped_texts: string[];
      }>("/wordbook/recognize", {
        method: "POST",
        body: JSON.stringify({ entry_texts: entryTexts, book_id: bookId }),
      });
      const missed = data.not_found_texts.length + data.incomplete_texts.length + data.skipped_texts.length;
      flash(`已将 ${data.recognized_count} 个词标记为阅读掌握（至少 80 分）${missed ? `，${missed} 个未处理` : ""}`);
      await loadEntries(page, search, true, false, bookId, queue);
    } finally {
      setSaving(false);
    }
  }

  async function addRandomWords() {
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
        body: JSON.stringify({ count, book_id: bookId }),
      });
      setWordBook(data.word_book);
      setPage(1);
      await loadEntries(1, search, true, false, bookId, queue);
      const skipped = data.skipped_count ? `，${data.skipped_count} 个词因资料未准备好而跳过` : "";
      setRandomMessage(data.added_count ? `已纳入 ${data.added_count} 个词条${skipped}` : `没有新增词条${skipped}`);
    } catch (error) {
      setRandomError(error instanceof Error ? error.message : "随机纳入失败，请稍后重试");
    } finally {
      setRandomAdding(false);
    }
  }

  async function completeCurrentPage() {
    if (queue !== "todo" || !entries.length || saving) return;
    const candidates = entries.filter((entry) => entry.reading_score < READING_MASTERY_THRESHOLD && !entry.quick_reviewed);
    const recognizedTexts = candidates.filter((entry) => selected.has(entry.text)).map((entry) => entry.text);
    const notKnownTexts = candidates.filter((entry) => !selected.has(entry.text)).map((entry) => entry.text);
    if (!recognizedTexts.length && !window.confirm(`本页 ${notKnownTexts.length} 个词都未勾选，确定记录为“暂不认识”吗？`)) return;

    setSaving(true);
    try {
      const data = await request<{
        recognized_count: number;
        not_known_count: number;
        already_at_target_count: number;
        not_found_texts: string[];
        incomplete_texts: string[];
        skipped_texts: string[];
      }>("/wordbook/recognize", {
        method: "POST",
        body: JSON.stringify({
          entry_texts: recognizedTexts,
          not_known_texts: notKnownTexts,
          book_id: bookId,
        }),
      });
      const missed = data.not_found_texts.length + data.incomplete_texts.length + data.skipped_texts.length;
      flash(`已将 ${data.recognized_count} 个词标记为阅读掌握（至少 80 分），记录 ${data.not_known_count} 个暂不认识${data.already_at_target_count ? `，其中 ${data.already_at_target_count} 个原已达到掌握分` : ""}${missed ? `，${missed} 个未处理` : ""}`);
      setSelected(new Set());
      setPage(1);
      await loadEntries(1, search, true, false, bookId, queue);
    } finally {
      setSaving(false);
    }
  }

  async function restoreSelectedWords() {
    if (queue !== "reviewed" || !selected.size || saving) return;
    setSaving(true);
    try {
      const data = await request<{ restored_count: number }>("/wordbook/quick-review/restore", {
        method: "POST",
        body: JSON.stringify({ entry_texts: Array.from(selected), book_id: bookId }),
      });
      flash(`已恢复 ${data.restored_count} 个词，重新放回待处理队列`);
      setSelected(new Set());
      setPage(1);
      await loadEntries(1, search, true, false, bookId, queue);
    } finally {
      setSaving(false);
    }
  }

  function changeQueue(nextQueue: QuickReviewQueue) {
    window.localStorage.setItem(quickReviewQueueStorageKey(bookId), nextQueue);
    setQueue(nextQueue);
    setPage(1);
    setSelected(new Set());
    void loadEntries(1, search, true, true, bookId, nextQueue);
  }

  const selectable = queue === "all" ? [] : entries.map((entry) => entry.text);
  const allSelected = selectable.length > 0 && selectable.every((text) => selected.has(text));

  return (
    <section className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <UiBadge color="secondary">{total.toLocaleString()} 个词条</UiBadge>
      </div>
      <UiCard className="mb-6 p-6" color="white">
        <UiLabel className="mb-1 block text-ui-accent">词书选择</UiLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">全部词汇</h1>
        <p className="mt-2 font-bold text-ui-black/60">浏览词书，快速同步阅读识别进度；这里只处理阅读识别，不修改其他能力。</p>
        <div className="mt-5 flex flex-wrap items-end gap-3">
          <label className="w-full max-w-xs">
            <span className="mb-1 block text-xs font-black uppercase tracking-widest text-ui-black/70">当前词书</span>
            <UiSelect aria-label="选择词书" value={bookId} onChange={(event) => changeWordBook(event.target.value)}>
              {wordBooks.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
            </UiSelect>
          </label>
          <UiInput
            value={search}
            placeholder="搜索单词"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { setPage(1); loadEntries(1, search); } }}
            className="min-w-[240px] flex-1"
          />
          <UiButton variant="outline" onClick={() => { setPage(1); loadEntries(1, search); }}>
            搜索
          </UiButton>
          <UiButton
            variant={enrichment?.status === "running" || enrichment?.status === "pausing" ? "outline" : "secondary"}
            onClick={enrichment?.status === "running" ? pauseWordBookEnrichment : enrichWordBook}
            disabled={enrichment?.status === "pausing" || enrichment?.pending_total === 0}
          >
            {enrichment?.status === "running" || enrichment?.status === "pausing" ? <Pause size={18} /> : <Bot size={18} />}
            {enrichment?.status === "running"
              ? `暂停补全 · 累计 ${enrichment.completed_total}/${enrichment.total || "..."}`
              : enrichment?.status === "pausing"
                ? "正在暂停..."
                : enrichment?.pending_total
                  ? "继续补全词书信息"
                  : "词书信息已补全"}
          </UiButton>
        </div>
        {wordBook && <p className="mt-3 text-sm font-black text-ui-black/60">{wordBook.name} · 共 {wordBook.total_words.toLocaleString()} 个词条</p>}
        {enrichment && enrichment.total > 0 && (
          <div className="mt-4 border border-ui-black bg-ui-muted/30 p-3 text-sm font-black">
            {enrichment.status === "completed"
              ? `累计已补全 ${enrichment.completed_total} / ${enrichment.total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`
              : enrichment.status === "failed"
                ? `补全失败：${enrichment.last_error || "请稍后重试"}`
                : enrichment.status === "running" || enrichment.status === "pausing"
                  ? `本次已补 ${enrichment.completed} 个；累计已补全 ${enrichment.completed_total} / ${enrichment.total || "..."}，待补 ${enrichment.pending_total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`
                  : enrichment.status === "paused"
                    ? `已暂停；累计已补全 ${enrichment.completed_total} / ${enrichment.total}，待补 ${enrichment.pending_total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`
                    : `累计已补全 ${enrichment.completed_total} / ${enrichment.total}，待补 ${enrichment.pending_total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`}
          </div>
        )}
        <details className="mt-4 border-t border-ui-black/10 pt-3">
          <summary className="cursor-pointer text-sm font-black">随机纳入词条</summary>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="w-28">
              <span className="mb-1 block text-xs font-bold text-ui-black/60">数量（最多 200）</span>
              <UiInput
                aria-label="随机纳入数量"
                type="number"
                min={1}
                max={200}
                step={1}
                value={randomCount}
                onChange={(event) => setRandomCount(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void addRandomWords(); }}
              />
            </label>
            <UiButton size="sm" onClick={() => { void addRandomWords(); }} disabled={randomAdding}>
              {randomAdding ? "纳入中..." : "随机纳入"}
            </UiButton>
          </div>
          {randomMessage && <p className="mt-2 text-sm font-bold text-ui-accent" role="status" aria-live="polite">{randomMessage}</p>}
          {randomError && <p className="mt-2 text-sm font-bold text-rose-700" role="alert">{randomError}</p>}
        </details>
      </UiCard>

      <UiCard className="mb-6 p-5" color="secondary">
        <div className="mb-4 border-b border-ui-black/15 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-lg font-black">快速标记阅读掌握</strong>
            <span className="text-sm font-bold text-ui-black/60">只提升阅读识别 · 不调用模型 · 不重复创建</span>
          </div>
          <p className="mt-1 text-sm font-bold text-ui-black/60">粘贴你已能通过阅读识别的单词；只更新阅读分，标记后至少达到 80 分，已有更高分会保留。</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end">
            <UiTextarea
              value={recognizedWords}
              placeholder="例如：abandon abnormal absence"
              onChange={(event) => setRecognizedWords(event.target.value)}
              className="min-h-[96px] flex-1"
              aria-label="粘贴已认识的单词"
            />
            <UiButton onClick={() => { void recognizePastedWords(); }} disabled={recognizing}>
              {recognizing ? "处理中..." : "标记为阅读掌握（≥80 分）"}
            </UiButton>
          </div>
          <p className="mt-2 text-xs font-black text-ui-black/50">已识别 {parseWordListInput(recognizedWords).length} 个词</p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <strong className="text-lg font-black">本页快速阅读自评</strong>
            <p className="mt-1 text-sm font-bold text-ui-black/60">待处理词默认全选。勾选表示已能阅读识别；标记后阅读分至少为 80，点词看意思会取消该词勾选。完成本页判断会把未选中的词暂记为不认识。</p>
          </div>
          {queue === "todo" && <div className="flex flex-wrap gap-2">
            <UiButton onClick={() => void markSelectedAsReadingMastered()} disabled={!selected.size || saving}>
              {saving ? "处理中..." : `标记选中 ${selected.size} 个为阅读掌握（≥80）`}
            </UiButton>
            <UiButton variant="outline" onClick={() => void completeCurrentPage()} disabled={!entries.length || saving}>
              {saving ? "处理中..." : "完成本页判断"}
            </UiButton>
          </div>}
          {queue === "reviewed" && <UiButton onClick={() => void restoreSelectedWords()} disabled={!selected.size || saving}>
            <RotateCcw size={18} />{saving ? "恢复中..." : `恢复选中的 ${selected.size} 个词`}
          </UiButton>}
        </div>
      </UiCard>

      <UiCard className="overflow-hidden p-0" color="white">
        <div className="flex flex-col gap-3 border-b border-ui-black px-5 py-4 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap gap-2">
            {([["todo", "待处理"], ["reviewed", "已检查、暂不认识"], ["all", "全部"]] as Array<[QuickReviewQueue, string]>).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={queue === value}
                onClick={() => changeQueue(value)}
                className={`border border-ui-black px-3 py-2 text-sm font-black shadow-soft-sm ${queue === value ? "bg-ui-accent text-white" : "bg-white"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            {queue !== "all" && <label className="flex items-center gap-2 text-sm font-black">
              <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable))} />
              全选本页
            </label>}
            <span className="text-sm font-bold text-ui-black/60">第 {page} / {pages} 页</span>
          </div>
        </div>
        {loading ? <p className="p-6 font-bold">加载中...</p> : (
          <div className="wordbook-recognition-grid">
            {entries.length ? entries.map((entry) => {
              const isSelected = selected.has(entry.text);
              const isMeaningRevealed = revealedMeanings.has(entry.text);
              return (
                <div
                  key={entry.text}
                  className={`wordbook-recognition-entry${isSelected ? " is-selected" : ""}`}
                  title={[entry.item_id ? "已纳入学习" : "未纳入学习", entry.enrichment_status === "completed" ? "资料已补全" : entry.enrichment_status === "failed" ? "补全失败" : "待补全资料"].join(" · ")}
                >
                  {queue !== "all" && <button
                      type="button"
                      aria-label={`${isSelected ? "取消选择" : "选择"} ${entry.text}`}
                      aria-pressed={isSelected}
                      onClick={() => toggleEntry(entry.text)}
                      className="wordbook-recognition-check"
                    >
                      <span aria-hidden="true" className={`wordbook-recognition-check-mark${isSelected ? " is-selected" : ""}`}>
                        {isSelected && "✓"}
                      </span>
                    </button>}
                  <button
                    type="button"
                    aria-label={`${isMeaningRevealed ? "隐藏" : "查看"} ${entry.text} 的中文意思${isSelected ? "并取消认识勾选" : ""}`}
                    aria-expanded={isMeaningRevealed}
                    onClick={() => toggleEntryMeaning(entry)}
                    className="wordbook-recognition-word"
                  >
                    <strong>{entry.text}</strong>
                    {isMeaningRevealed && <span className="wordbook-recognition-meaning">{entry.meaning_zh || "暂无释义"}</span>}
                  </button>
                  <span className={`wordbook-recognition-status${entry.quick_reviewed ? " is-reviewed" : entry.reading_score >= READING_MASTERY_THRESHOLD ? " is-known" : ""}`}>
                    {entry.quick_reviewed ? "暂不认识" : entry.reading_score >= READING_MASTERY_THRESHOLD ? `掌握 ${entry.reading_score}` : entry.reading_score > 0 ? `阅读 ${entry.reading_score}/${READING_MASTERY_THRESHOLD}` : "待评"}
                  </span>
                  <button
                    type="button"
                    aria-label={`打开 ${entry.text} 单词卡`}
                    disabled={wordCardLoading}
                    onClick={() => { void openWordBookEntry(entry); }}
                    className="wordbook-recognition-open-card"
                  >
                    <BookOpen size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            }) : <p className="wordbook-recognition-empty-state" role="status">
              {queue === "todo"
                ? "当前没有待判断的词。可以切换到“已检查、暂不认识”或“全部”继续浏览。"
                : queue === "reviewed"
                  ? "没有暂不认识的待恢复词。"
                  : "这本词书暂无词条。"}
            </p>}
          </div>
        )}
        <div className="flex items-center justify-between border-t border-ui-black px-5 py-4">
          <UiButton variant="outline" disabled={page <= 1 || loading} onClick={() => { const next = page - 1; setPage(next); loadEntries(next, search); }}>上一页</UiButton>
          <span className="text-sm font-bold">共 {total.toLocaleString()} 个词条</span>
          <UiButton variant="outline" disabled={page >= pages || loading} onClick={() => { const next = page + 1; setPage(next); loadEntries(next, search); }}>下一页</UiButton>
        </div>
      </UiCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        setView={setView}
        onClose={() => setWordCardItem(null)}
        onItemChange={setWordCardItem}
        onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
        onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
        closeLabel="关闭单词卡"
        footer={!wordCardItem.id ? <div className="grid grid-cols-2 gap-3">
          <UiButton onClick={() => void addWordBookEntryToLearning()} disabled={wordCardSaving}>{wordCardSaving ? "加入中…" : "加入学习"}</UiButton>
          <UiButton variant="outline" onClick={() => setWordCardItem(null)}>关闭单词卡</UiButton>
        </div> : undefined}
      />}
    </section>
  );
}
