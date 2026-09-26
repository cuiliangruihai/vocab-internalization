import { useEffect, useRef, useState } from "react";
import { Bot, Pause } from "lucide-react";
import { NeoBadge, NeoButton, NeoCard, NeoInput, NeoLabel, NeoSelect, NeoTextarea } from "../components/neo";
import { BackButton } from "../components/ui";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { request } from "../api/client";
import { skillLabels } from "../constants";
import { parseWordListInput } from "../lib/wordInput";
import type { Item, SkillName, View, WordBook, WordBookEntry, WordBookEnrichmentStatus } from "../types";



export const WORD_BOOK_STORAGE_KEY = "selected-word-book";

export const DEFAULT_WORD_BOOK_ID = "cet4-6";

export function storedWordBookId() {
  return window.localStorage.getItem(WORD_BOOK_STORAGE_KEY) || DEFAULT_WORD_BOOK_ID;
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
  const [skills, setSkills] = useState<Set<SkillName>>(new Set(["reading"]));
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

  async function loadEntries(nextPage = page, nextSearch = search, clearSelection = true, showLoading = true, nextBookId = bookId) {
    if (showLoading) setLoading(true);
    try {
      const query = new URLSearchParams({ page: String(nextPage), limit: "50" });
      query.set("book_id", nextBookId);
      if (nextSearch.trim()) query.set("search", nextSearch.trim());
      const data = await request<{ entries: WordBookEntry[]; total: number; pages: number }>(`/wordbook/entries?${query}`);
      setEntries(data.entries);
      setTotal(data.total);
      setPages(data.pages);
      if (clearSelection) setSelected(new Set());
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
          await loadEntries(page, search, false, false);
        } finally {
          silentRefreshInFlight.current = false;
        }
      }
    };
    poll();
    const timer = window.setInterval(poll, 1800);
    return () => { active = false; window.clearInterval(timer); };
  }, [bookId, page, search]);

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

  function toggleSkill(skill: SkillName) {
    setSkills((current) => {
      const next = new Set(current);
      if (next.has(skill)) next.delete(skill);
      else next.add(skill);
      return next;
    });
  }

  function toggleEntry(itemId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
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

  async function boostSelected() {
       if (!selected.size || !skills.size || saving) return;
       setSaving(true);
       try {
         const selectedEntries = entries.filter((entry) => selected.has(entry.text));
         const data = await request<{ updated_items: number; enrolled_items: number; skipped_texts: string[] }>("/wordbook/boost", {
           method: "POST",
           body: JSON.stringify({
             item_ids: selectedEntries.flatMap((entry) => entry.item_id ? [entry.item_id] : []),
             entry_texts: selectedEntries.filter((entry) => !entry.item_id).map((entry) => entry.text),
             skills: Array.from(skills),
             book_id: bookId,
           })
         });
         const skipped = data.skipped_texts?.length ? `，${data.skipped_texts.length} 个词因释义未准备好而跳过` : "";
         flash(`已处理 ${data.updated_items} 个词的${Array.from(skills).map((skill) => skillLabels[skill]).join("、")}，并提升到 60 分${skipped}`);
      await loadEntries(page, search);
    } finally {
      setSaving(false);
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
      }>("/wordbook/recognize", {
        method: "POST",
        body: JSON.stringify({ entry_texts: entryTexts, book_id: bookId }),
      });
      const missed = data.not_found_texts.length + data.incomplete_texts.length + data.skipped_texts.length;
      flash(`已标记 ${data.recognized_count} 个词，阅读已到 60 分${missed ? `，${missed} 个未处理` : ""}`);
      setRecognizedWords("");
      const refreshed = await request<{ word_book: WordBook }>(`/wordbook?book_id=${encodeURIComponent(bookId)}`);
      setWordBook(refreshed.word_book);
      await loadEntries(page, search, false, false);
    } finally {
      setRecognizing(false);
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
      await loadEntries(1, search, true, false, bookId);
      const skipped = data.skipped_count ? `，${data.skipped_count} 个词因资料未准备好而跳过` : "";
      setRandomMessage(data.added_count ? `已纳入 ${data.added_count} 个词条${skipped}` : `没有新增词条${skipped}`);
    } catch (error) {
      setRandomError(error instanceof Error ? error.message : "随机纳入失败，请稍后重试");
    } finally {
      setRandomAdding(false);
    }
  }

     const selectable = entries.map((entry) => entry.text);
     const allSelected = selectable.length > 0 && selectable.every((text) => selected.has(text));

  return (
    <section className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <NeoBadge color="secondary">{total.toLocaleString()} 个词条</NeoBadge>
      </div>
      <NeoCard className="mb-6 p-6" color="white">
        <NeoLabel className="mb-1 block text-neo-accent">词书选择</NeoLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">全部词汇</h1>
        <p className="mt-2 font-bold text-neo-black/60">浏览词书，选择词条后纳入学习，并把指定能力提升到 60 分。</p>
        <div className="mt-5 flex flex-wrap items-end gap-3">
          <label className="w-full max-w-xs">
            <span className="mb-1 block text-xs font-black uppercase tracking-widest text-neo-black/70">当前词书</span>
            <NeoSelect aria-label="选择词书" value={bookId} onChange={(event) => changeWordBook(event.target.value)}>
              {wordBooks.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
            </NeoSelect>
          </label>
          <NeoInput
            value={search}
            placeholder="搜索单词"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { setPage(1); loadEntries(1, search); } }}
            className="min-w-[240px] flex-1"
          />
          <NeoButton variant="outline" onClick={() => { setPage(1); loadEntries(1, search); }}>
            搜索
          </NeoButton>
          <NeoButton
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
          </NeoButton>
        </div>
        {wordBook && <p className="mt-3 text-sm font-black text-neo-black/60">{wordBook.name} · 共 {wordBook.total_words.toLocaleString()} 个词条</p>}
        {enrichment && enrichment.total > 0 && (
          <div className="mt-4 border-4 border-neo-black bg-neo-muted/30 p-3 text-sm font-black">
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
        <details className="mt-4 border-t border-neo-black/10 pt-3">
          <summary className="cursor-pointer text-sm font-black">随机纳入词条</summary>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="w-28">
              <span className="mb-1 block text-xs font-bold text-neo-black/60">数量（最多 200）</span>
              <NeoInput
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
            <NeoButton size="sm" onClick={() => { void addRandomWords(); }} disabled={randomAdding}>
              {randomAdding ? "纳入中..." : "随机纳入"}
            </NeoButton>
          </div>
          {randomMessage && <p className="mt-2 text-sm font-bold text-neo-accent" role="status" aria-live="polite">{randomMessage}</p>}
          {randomError && <p className="mt-2 text-sm font-bold text-rose-700" role="alert">{randomError}</p>}
        </details>
      </NeoCard>

      <NeoCard className="mb-6 p-5" color="secondary">
        <div className="mb-4 border-b-4 border-neo-black/15 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-lg font-black">快速标记我认识的词</strong>
            <span className="text-sm font-bold text-neo-black/60">不调用模型，不重复创建</span>
          </div>
          <p className="mt-1 text-sm font-bold text-neo-black/60">粘贴你已经会的单词，用空格、换行或逗号分隔；仅处理当前词书中的词，并把阅读识别提升到至少 60 分。</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end">
            <NeoTextarea
              value={recognizedWords}
              placeholder="例如：abandon abnormal absence"
              onChange={(event) => setRecognizedWords(event.target.value)}
              className="min-h-[96px] flex-1"
              aria-label="粘贴已认识的单词"
            />
            <NeoButton onClick={() => { void recognizePastedWords(); }} disabled={recognizing}>
              {recognizing ? "处理中..." : "标记认识并到 60"}
            </NeoButton>
          </div>
          <p className="mt-2 text-xs font-black text-neo-black/50">已识别 {parseWordListInput(recognizedWords).length} 个词</p>
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <strong className="text-lg font-black">批量提升到 60 分</strong>
          <span className="text-sm font-bold text-neo-black/60">已选择 {selected.size} 个词条</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {(["reading", "listening", "spelling", "speaking", "usage"] as SkillName[]).map((skill) => (
            <button
              key={skill}
              type="button"
              onClick={() => toggleSkill(skill)}
              className={`border-4 border-neo-black px-3 py-2 font-black shadow-neo-sm ${skills.has(skill) ? "bg-neo-accent text-white" : "bg-white"}`}
            >
              {skillLabels[skill]}
            </button>
          ))}
          <NeoButton onClick={boostSelected} disabled={!selected.size || !skills.size || saving}>
            {saving ? "处理中..." : "纳入并提升所选词"}
          </NeoButton>
        </div>
      </NeoCard>

      <NeoCard className="overflow-hidden p-0" color="white">
        <div className="flex items-center justify-between border-b-4 border-neo-black px-5 py-4">
          <label className="flex items-center gap-2 font-black">
            <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable))} />
               全选本页词汇
          </label>
          <span className="text-sm font-bold text-neo-black/60">第 {page} / {pages} 页</span>
        </div>
        {loading ? <p className="p-6 font-bold">加载中...</p> : (
          <div className="divide-y-2 divide-neo-black/10">
            {entries.map((entry) => {
              const isSelected = selected.has(entry.text);
              return (
                <div
                  key={entry.text}
                  className={`flex w-full items-stretch transition-colors ${isSelected ? "bg-neo-secondary" : "bg-white"}`}
                >
                  <button
                    type="button"
                    aria-label={`${isSelected ? "取消选择" : "选择"} ${entry.text}`}
                    aria-pressed={isSelected}
                    onClick={() => toggleEntry(entry.text)}
                    className="flex shrink-0 items-center px-5 transition-colors hover:bg-neo-muted/50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-neo-accent/40"
                  >
                    <span
                      aria-hidden="true"
                      className={`flex h-5 w-5 items-center justify-center border-2 border-neo-black text-xs font-black ${isSelected ? "bg-neo-accent text-white" : "bg-white text-transparent"}`}
                    >
                      ✓
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`打开 ${entry.text} 单词卡`}
                    disabled={wordCardLoading}
                    onClick={() => { void openWordBookEntry(entry); }}
                    className="flex min-w-0 flex-1 items-center gap-4 py-4 pr-5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-neo-muted/50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-neo-accent/40 disabled:cursor-wait disabled:opacity-70"
                  >
                    <span className="w-12 shrink-0 text-sm font-black text-neo-black/50">{entry.position}</span>
                    <span className="min-w-0 flex-1">
                      <strong className="block text-left text-lg font-black">{entry.text}</strong>
                      <span className="block text-left text-sm font-bold text-neo-black/60">{entry.meaning_zh || "未纳入学习"}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs font-black">
                      <span className={entry.item_id ? "block text-neo-accent" : "block text-neo-black/40"}>{entry.item_id ? "已纳入学习" : "未纳入"}</span>
                      <span className={entry.enrichment_status === "completed" ? "block text-neo-accent/70" : "block text-neo-black/40"}>
                        {entry.enrichment_status === "completed" ? "资料已补全" : entry.enrichment_status === "failed" ? "补全失败" : "待补全资料"}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center justify-between border-t-4 border-neo-black px-5 py-4">
          <NeoButton variant="outline" disabled={page <= 1 || loading} onClick={() => { const next = page - 1; setPage(next); loadEntries(next, search); }}>上一页</NeoButton>
          <span className="text-sm font-bold">共 {total.toLocaleString()} 个词条</span>
          <NeoButton variant="outline" disabled={page >= pages || loading} onClick={() => { const next = page + 1; setPage(next); loadEntries(next, search); }}>下一页</NeoButton>
        </div>
      </NeoCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={() => setWordCardItem(null)}
        onItemChange={setWordCardItem}
        onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
        closeLabel="关闭单词卡"
        footer={!wordCardItem.id ? <div className="grid grid-cols-2 gap-3">
          <NeoButton onClick={() => void addWordBookEntryToLearning()} disabled={wordCardSaving}>{wordCardSaving ? "加入中…" : "加入学习"}</NeoButton>
          <NeoButton variant="outline" onClick={() => setWordCardItem(null)}>关闭单词卡</NeoButton>
        </div> : undefined}
      />}
    </section>
  );
}
