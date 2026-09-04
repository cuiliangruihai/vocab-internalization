import { useEffect, useState } from "react";
import { BookOpenCheck, Bot, Check, PenLine, Trash2, X } from "lucide-react";
import { NeoBadge, NeoButton, NeoCard, NeoLabel, NeoSelect } from "../components/neo";
import { BackButton, Field, ScoreBar, SelectField } from "../components/ui";
import { WordCardModal } from "../components/WordCardModal";
import { request } from "../api/client";
import { statusLabels, typeLabels } from "../constants";
import { fmtDate } from "../lib/format";
import type { Item, LookupResult, PracticeTask, View } from "../types";



export function NewItem({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [form, setForm] = useState({
    text: "",
    meaning_zh: "",
    item_type: "word",
    phonetic: "",
    example_sentence: "",
    example_translation: "",
    priority: "core",
    note: ""
  });
  const [saving, setSaving] = useState(false);

  function update(name: string, value: string | number) {
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  async function save(startPractice: boolean) {
    setSaving(true);
    try {
      const item = await request<Item>("/items", { method: "POST", body: JSON.stringify(form) });
      flash("学习项已保存");
      if (startPractice) {
        const result = await request<{ tasks: PracticeTask[] }>(`/items/${item.id}/practice`, { method: "POST" });
        setView({ name: "practice", tasks: result.tasks, itemId: item.id });
      } else {
        setView({ name: "detail", id: item.id });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <div className="mb-6">
        <NeoLabel className="mb-1 block text-neo-accent">新建</NeoLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">添加学习项</h1>
      </div>
      <NeoCard className="p-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="英文内容" required value={form.text} onChange={(value) => update("text", value)} />
          <Field label="中文意思" required value={form.meaning_zh} onChange={(value) => update("meaning_zh", value)} />
          <SelectField label="类型" value={form.item_type} onChange={(value) => update("item_type", value)} options={typeLabels} />
          <Field label="音标" value={form.phonetic} onChange={(value) => update("phonetic", value)} placeholder="/əˈproʊtʃ/" />
          <Field label="例句" value={form.example_sentence} onChange={(value) => update("example_sentence", value)} wide />
          <Field label="例句翻译" value={form.example_translation} onChange={(value) => update("example_translation", value)} wide />
          <SelectField label="优先级" value={form.priority} onChange={(value) => update("priority", value)} options={{ core: "核心掌握", recognize: "认识即可" }} />
          <Field label="备注" value={form.note} onChange={(value) => update("note", value)} wide textarea />
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <NeoButton disabled={saving || !form.text || !form.meaning_zh} onClick={() => save(false)}>
            <Check size={18} />
            保存
          </NeoButton>
          <NeoButton variant="outline" disabled={saving || !form.text || !form.meaning_zh} onClick={() => save(true)}>
            <PenLine size={18} />
            保存并练习
          </NeoButton>
        </div>
      </NeoCard>
    </section>
  );
}

export function ItemsList({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("recent");
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);

  useEffect(() => {
    const qs = new URLSearchParams();
    if (["learning", "recognized", "active", "internalized"].includes(filter)) qs.set("status", filter);
    if (["core", "recognize"].includes(filter)) qs.set("priority", filter);
    if (filter === "mistakes") qs.set("filter", "mistakes");
    qs.set("sort", sort);
    request<{ items: Item[] }>(`/items?${qs.toString()}`).then((data) => setItems(data.items));
  }, [filter, sort]);

  async function remove(id: string) {
    await request(`/items/${id}`, { method: "DELETE" });
    setItems((prev) => prev.filter((item) => item.id !== id));
    flash("已删除学习项");
  }

  async function openItemCard(item: Item) {
    try {
      setWordCardItem(await request<Item>(`/items/${item.id}`));
    } catch {
      setWordCardItem(item);
    }
  }

  return (
    <section className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <BackButton onClick={() => setView({ name: "dashboard" })} />
          <NeoLabel className="mb-1 block text-neo-accent">浏览</NeoLabel>
          <h1 className="text-3xl font-black uppercase tracking-tight">学习项列表</h1>
        </div>
        <div className="flex gap-3">
          <NeoSelect value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">全部</option>
            <option value="learning">学习中</option>
            <option value="recognized">已认识</option>
            <option value="active">可输出</option>
            <option value="internalized">已内化</option>
            <option value="mistakes">错误较多</option>
            <option value="core">核心掌握</option>
            <option value="recognize">认识即可</option>
          </NeoSelect>
          <NeoSelect value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="recent">最近添加</option>
            <option value="next_review">下次复习时间</option>
            <option value="lowest_score">掌握度最低</option>
            <option value="mistakes">错误最多</option>
          </NeoSelect>
        </div>
      </div>

      <NeoCard className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse">
            <thead>
              <tr className="border-b-4 border-neo-black bg-neo-secondary">
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">英文内容</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">中文意思</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">类型</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">优先级</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">状态</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">阅读</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">听力</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">拼写</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">口语</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">使用</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">下次复习</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} onClick={() => { void openItemCard(item); }} className="cursor-pointer border-b-2 border-neo-black/10 hover:bg-neo-muted/30">
                  <td className="px-4 py-3 font-black">{item.text}</td>
                  <td className="px-4 py-3 text-sm font-bold text-neo-black/80">{item.meaning_zh}</td>
                  <td className="px-4 py-3 text-sm font-bold">{typeLabels[item.item_type]}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.priority === "core" ? "核心" : "认识"}</td>
                  <td className="px-4 py-3 text-sm font-bold">{statusLabels[item.status]}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.reading ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.listening ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.spelling ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.speaking ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.usage ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{fmtDate(item.next_review_at)}</td>
                  <td className="px-4 py-3">
                    <button
                      title="删除"
                      className="flex h-10 w-10 items-center justify-center border-4 border-neo-black bg-white text-neo-accent shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none"
                      onClick={(event) => {
                        event.stopPropagation();
                        remove(item.id);
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!items.length && <div className="p-8 text-center font-bold text-neo-black/60">还没有学习项</div>}
      </NeoCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={() => setWordCardItem(null)}
        onItemChange={(nextItem) => {
          setWordCardItem(nextItem);
          setItems((current) => current.map((currentItem) => currentItem.id === nextItem.id ? nextItem : currentItem));
        }}
        onOpenDetails={() => setView({ name: "detail", id: wordCardItem.id })}
        closeLabel="关闭单词卡"
      />}
    </section>
  );
}

export function ItemDetail({ id, setView, flash }: { id: string; setView: (view: View) => void; flash: (message: string) => void }) {
  const [item, setItem] = useState<Item | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Record<string, string | number>>({});
  const [completingMeaning, setCompletingMeaning] = useState(false);

  useEffect(() => {
    request<Item>(`/items/${id}`).then((data) => {
      setItem(data);
      setForm(itemToForm(data));
    });
  }, [id]);

  async function practice() {
    const result = await request<{ tasks: PracticeTask[] }>(`/items/${id}/practice`, { method: "POST" });
    setView({ name: "practice", tasks: result.tasks, itemId: id });
  }

  async function remove() {
    await request(`/items/${id}`, { method: "DELETE" });
    flash("已删除学习项");
    setView({ name: "dashboard" });
  }

  async function saveEdit() {
    const updated = await request<Item>(`/items/${id}`, {
      method: "PUT",
      body: JSON.stringify(form)
    });
    setItem(updated);
    setForm(itemToForm(updated));
    setEditing(false);
    flash("学习项已更新");
  }

  async function completeMeaning() {
    if (!item || completingMeaning) return;
    setCompletingMeaning(true);
    try {
      const result = await request<LookupResult>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text: item.text, force_ai: true })
      });
      const lookup = result.lookup;
      if (lookup.meaning_zh === "待补充释义" && !lookup.example_sentence) {
        flash("AI 暂时没有补全成功");
        return;
      }
      const updated = await request<Item>(`/items/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          meaning_zh: lookup.meaning_zh,
          phonetic: lookup.phonetic || item.phonetic || null,
          phonetic_parts: lookup.phonetic_parts || item.phonetic_parts || null,
          example_sentence: lookup.example_sentence || item.example_sentence || null,
          example_translation: lookup.example_translation || item.example_translation || null,
          item_type: lookup.item_type || item.item_type
        })
      });
      setItem(updated);
      setForm(itemToForm(updated));
      flash("AI 已补全释义");
    } finally {
      setCompletingMeaning(false);
    }
  }

  if (!item) return <section className="page">加载中...</section>;

  return (
    <section className="mx-auto max-w-6xl px-4 py-8">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <NeoCard className="p-6 lg:col-span-2">
          <BackButton onClick={() => setView({ name: "dashboard" })} />
          <div className="mb-6 flex items-start justify-between gap-4">
            <div>
              <NeoLabel className="mb-1 block text-neo-accent">{typeLabels[item.item_type]} · {item.priority === "core" ? "核心掌握" : "认识即可"}</NeoLabel>
              <h1 className="text-3xl font-black uppercase tracking-tight">{item.text}</h1>
              {item.phonetic_parts && item.phonetic_parts.length > 0 ? (
                <div className="syllables-inline mt-2">
                  <div className="syllable-text">
                    {item.phonetic_parts.map((p, i) => (
                      <span key={i}>{i > 0 && <span className="syllable-dot"> · </span>}{p.syllable}</span>
                    ))}
                  </div>
                  <div className="syllable-phonetic">
                    {item.phonetic_parts.map((p, i) => (
                      <span key={i}>{p.phonetic}</span>
                    ))}
                  </div>
                </div>
              ) : item.phonetic ? (
                <p className="mt-2 text-lg font-bold text-neo-black/70">{item.phonetic}</p>
              ) : null}
            </div>
            <NeoBadge color="white">{statusLabels[item.status]}</NeoBadge>
          </div>

          {editing ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="英文内容" required value={String(form.text ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, text: value }))} />
              <Field label="中文意思" required value={String(form.meaning_zh ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, meaning_zh: value }))} />
              <SelectField label="类型" value={String(form.item_type ?? "word")} onChange={(value) => setForm((prev) => ({ ...prev, item_type: value }))} options={typeLabels} />
              <Field label="音标" value={String(form.phonetic ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, phonetic: value }))} />
              <Field label="例句" value={String(form.example_sentence ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, example_sentence: value }))} wide />
              <Field label="例句翻译" value={String(form.example_translation ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, example_translation: value }))} wide />
              <SelectField label="优先级" value={String(form.priority ?? "core")} onChange={(value) => setForm((prev) => ({ ...prev, priority: value }))} options={{ core: "核心掌握", recognize: "认识即可" }} />
              <Field label="备注" value={String(form.note ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, note: value }))} wide textarea />
            </div>
          ) : (
            <>
              <div className="mb-6 text-2xl font-black">{item.meaning_zh}</div>
              {item.example_sentence && (
                <div className="mb-6 border-l-4 border-neo-accent bg-white p-4 shadow-neo-sm">
                  <p className="mb-1 text-lg font-bold">{item.example_sentence}</p>
                  <span className="text-sm font-bold text-neo-black/70">{item.example_translation}</span>
                </div>
              )}
              {item.note && <p className="mb-6 font-bold text-neo-black/80">{item.note}</p>}
              {item.word_book && (
                <div className="mb-6 flex items-center gap-3 border-4 border-neo-black bg-neo-secondary/20 p-4">
                  <BookOpenCheck size={18} />
                  <div>
                    <strong className="block">{item.word_book.name}</strong>
                    <span className="text-sm font-bold text-neo-black/70">{item.word_book.is_active ? "当前词书学习中" : "已命中内置词表"}</span>
                  </div>
                </div>
              )}
            </>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            {editing ? (
              <>
                <NeoButton onClick={saveEdit} disabled={!form.text || !form.meaning_zh}>
                  <Check size={18} />
                  保存修改
                </NeoButton>
                <NeoButton variant="outline" onClick={() => { setForm(itemToForm(item)); setEditing(false); }}>
                  <X size={18} />
                  取消
                </NeoButton>
              </>
            ) : (
              <>
                <NeoButton onClick={practice}>
                  <PenLine size={18} />
                  练习这个词
                </NeoButton>
                <NeoButton variant={item.meaning_zh === "待补充释义" ? "primary" : "outline"} onClick={completeMeaning} disabled={completingMeaning}>
                  <Bot size={18} />
                  {completingMeaning ? "补全中" : "AI 补全释义"}
                </NeoButton>
                <NeoButton variant="outline" onClick={() => setEditing(true)}>
                  <PenLine size={18} />
                  编辑
                </NeoButton>
                <NeoButton variant="outline" className="text-neo-accent" onClick={remove}>
                  <Trash2 size={18} />
                  删除
                </NeoButton>
              </>
            )}
          </div>
        </NeoCard>
        <NeoCard className="h-fit p-6">
          <h2 className="mb-4 text-xl font-black uppercase tracking-tight">掌握度</h2>
          <div className="flex flex-col gap-3">
            <ScoreBar label="reading" score={item.skills.reading} />
            <ScoreBar label="listening" score={item.skills.listening} />
            <ScoreBar label="spelling" score={item.skills.spelling} />
            <ScoreBar label="speaking" score={item.skills.speaking} />
            <ScoreBar label="usage" score={item.skills.usage} />
          </div>
        </NeoCard>
      </div>
    </section>
  );
}

export function itemToForm(item: Item) {
  return {
    text: item.text ?? "",
    meaning_zh: item.meaning_zh ?? "",
    item_type: item.item_type ?? "word",
    phonetic: item.phonetic ?? "",
    example_sentence: item.example_sentence ?? "",
    example_translation: item.example_translation ?? "",
    priority: item.priority ?? "core",
    note: item.note ?? ""
  };
}
