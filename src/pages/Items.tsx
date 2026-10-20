import { useEffect, useState } from "react";
import { BookOpenCheck, Bot, Check, PenLine, Trash2, X } from "lucide-react";
import { UiBadge, UiButton, UiCard, UiLabel, UiSelect } from "../components/primitives";
import { BackButton, Field, ScoreBar, SelectField } from "../components/ui";
import { InflectionReview } from "../components/InflectionReview";
import { WordCardModal } from "../components/WordCardModal";
import { request } from "../api/client";
import { skillLabels, statusLabels, typeLabels } from "../constants";
import { fmtDate } from "../lib/format";
import type { Item, LookupResult, PracticeTask, SkillName, View } from "../types";

const skillOrder: SkillName[] = ["reading", "listening", "spelling", "speaking", "usage"];



export function NewItem({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [form, setForm] = useState({
    text: "",
    meaning_zh: "",
    item_type: "word",
    phonetic: "",
    example_sentence: "",
    example_translation: "",
    priority: "core",
    primary_skill: "reading" as SkillName,
    practice_skills: ["reading"] as SkillName[],
    note: ""
  });
  const [saving, setSaving] = useState(false);

  function update(name: string, value: string | number | SkillName[]) {
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  function togglePracticeSkill(skill: SkillName, checked: boolean) {
    setForm((current) => {
      const nextSkills = checked
        ? [...current.practice_skills, skill]
        : current.practice_skills.filter((value) => value !== skill);
      if (!nextSkills.length) return current;
      return {
        ...current,
        practice_skills: nextSkills,
        primary_skill: nextSkills.includes(current.primary_skill) ? current.primary_skill : nextSkills[0],
      };
    });
  }

  async function save(startPractice: boolean) {
    setSaving(true);
    try {
      const item = await request<Item>("/items", { method: "POST", timeoutMs: 70_000, body: JSON.stringify(form) });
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
        <UiLabel className="mb-1 block text-ui-accent">新建</UiLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">添加学习项</h1>
      </div>
      <UiCard className="p-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="英文内容" required value={form.text} onChange={(value) => update("text", value)} />
          <Field label="中文意思" required value={form.meaning_zh} onChange={(value) => update("meaning_zh", value)} />
          <SelectField label="类型" value={form.item_type} onChange={(value) => update("item_type", value)} options={typeLabels} />
          <Field label="音标" value={form.phonetic} onChange={(value) => update("phonetic", value)} placeholder="/əˈproʊtʃ/" />
          <Field label="例句" value={form.example_sentence} onChange={(value) => update("example_sentence", value)} wide />
          <Field label="例句翻译" value={form.example_translation} onChange={(value) => update("example_translation", value)} wide />
          <SelectField label="优先级" value={form.priority} onChange={(value) => update("priority", value)} options={{ core: "核心掌握", recognize: "认识即可" }} />
          <label className="flex flex-col gap-1 text-sm font-black">
            主练形式
            <select value={form.primary_skill} onChange={(event) => update("primary_skill", event.target.value as SkillName)} className="border border-ui-black bg-white px-3 py-2 text-base font-bold">
              {form.practice_skills.map((skill) => <option key={skill} value={skill}>{skillLabels[skill]}</option>)}
            </select>
          </label>
          <fieldset className="border border-ui-black/20 p-3 md:col-span-2">
            <legend className="px-1 text-sm font-black">练习形式（同一单词共用一个掌握分）</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {skillOrder.map((skill) => <label key={skill} className="flex items-center gap-2 text-sm font-bold">
                <input type="checkbox" checked={form.practice_skills.includes(skill)} onChange={(event) => togglePracticeSkill(skill, event.target.checked)} />{skillLabels[skill]}
              </label>)}
            </div>
          </fieldset>
          <Field label="备注" value={form.note} onChange={(value) => update("note", value)} wide textarea />
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <UiButton disabled={saving || !form.text || !form.meaning_zh} onClick={() => save(false)}>
            <Check size={18} />
            保存
          </UiButton>
          <UiButton variant="outline" disabled={saving || !form.text || !form.meaning_zh} onClick={() => save(true)}>
            <PenLine size={18} />
            保存并练习
          </UiButton>
        </div>
      </UiCard>
    </section>
  );
}

export function ItemsList({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const pageSize = 50;
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("recent");
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setListError("");
    const qs = new URLSearchParams();
    if (["new", "learning", "reading_mastered"].includes(filter)) qs.set("status", filter);
    if (["core", "recognize"].includes(filter)) qs.set("priority", filter);
    if (filter === "mistakes") qs.set("filter", "mistakes");
    qs.set("sort", sort);
    qs.set("limit", String(pageSize));
    qs.set("offset", String(page * pageSize));
    request<{ items: Item[]; total: number }>(`/items?${qs.toString()}`)
      .then((data) => { if (active) { setItems(data.items); setTotal(data.total); } })
      .catch((error) => { if (active) setListError(error instanceof Error ? error.message : "学习项加载失败"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [filter, sort, page, reloadKey]);

  async function remove(id: string) {
    try {
      await request(`/items/${id}`, { method: "DELETE" });
      if (items.length === 1 && page > 0) setPage(page - 1);
      else setReloadKey((key) => key + 1);
      flash("已删除学习项");
    } catch (error) {
      flash(error instanceof Error ? error.message : "删除失败，请重试");
    }
  }

  async function openItemCard(item: Item) {
    try {
      setWordCardItem(await request<Item>(`/items/${item.id}`));
    } catch {
      setWordCardItem(item);
    }
  }

  return (
    <section className="studio-items-page mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <BackButton onClick={() => setView({ name: "dashboard" })} />
          <UiLabel className="mb-1 block text-ui-accent">浏览</UiLabel>
          <h1 className="text-3xl font-black uppercase tracking-tight">学习项列表</h1>
        </div>
        <div className="studio-items-filters flex gap-3">
          <UiSelect aria-label="按状态或优先级筛选" value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }}>
            <option value="">全部</option>
            <option value="new">未开始</option>
            <option value="learning">学习中</option>
            <option value="reading_mastered">阅读掌握</option>
            <option value="mistakes">错误较多</option>
            <option value="core">核心掌握</option>
            <option value="recognize">认识即可</option>
          </UiSelect>
          <UiSelect aria-label="学习项排序" value={sort} onChange={(event) => { setSort(event.target.value); setPage(0); }}>
            <option value="recent">最近添加</option>
            <option value="next_review">下次复习时间</option>
            <option value="lowest_score">阅读分最低</option>
            <option value="mistakes">错误最多</option>
          </UiSelect>
        </div>
      </div>

      {listError && <div className="studio-items-message" role="alert">{listError}<button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button></div>}
      <UiCard className="studio-items-list overflow-hidden p-0">
        {!loading && !listError && <div className="studio-items-table-wrap overflow-x-auto">
          <table className="studio-items-table w-full min-w-[900px] border-collapse">
            <thead>
              <tr className="border-b border-ui-black bg-ui-secondary">
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">英文内容</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">中文意思</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">类型</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">优先级</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">状态</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">各能力分</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">下次复习</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} onClick={() => { void openItemCard(item); }} className="studio-items-row cursor-pointer border-b border-ui-black/10">
                  <td className="studio-items-word px-4 py-3 font-black"><button type="button" onClick={(event) => { event.stopPropagation(); void openItemCard(item); }} aria-label={`查看 ${item.text} 单词卡`}>{item.text}</button></td>
                  <td className="studio-items-meaning px-4 py-3 text-sm font-bold text-ui-black/80">{item.meaning_zh}</td>
                  <td className="studio-items-type px-4 py-3 text-sm font-bold">{typeLabels[item.item_type]}</td>
                  <td className="studio-items-priority px-4 py-3 text-sm font-bold">{item.priority === "core" ? "核心" : "认识"}</td>
                  <td className="studio-items-status px-4 py-3 text-sm font-bold">{statusLabels[item.status]}</td>
                  <td className="px-4 py-3 text-sm font-black">
                    <div className="flex flex-wrap gap-2">
                      {(item.practice_skills ?? [item.primary_skill ?? "reading"]).map((skill) => (
                        <span key={skill} className="whitespace-nowrap">{skillLabels[skill]} {item.skills?.[skill] ?? 0}</span>
                      ))}
                    </div>
                  </td>
                  <td className="studio-items-review px-4 py-3 text-sm font-bold">{fmtDate(item.next_review_at)}</td>
                  <td className="studio-items-delete px-4 py-3">
                    <button
                      title={`删除 ${item.text}`}
                      className="flex h-10 w-10 items-center justify-center border border-ui-black bg-white text-ui-accent shadow-soft-sm motion-interactive   active:shadow-none"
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
        </div>}
        {loading && <div className="p-8 text-center font-bold text-ui-black/60" role="status">正在加载学习项…</div>}
        {!loading && !listError && !items.length && <div className="p-8 text-center font-bold text-ui-black/60">还没有学习项</div>}
      </UiCard>
      {!loading && !listError && total > 0 && <nav aria-label="学习项分页" className="mt-4 flex items-center justify-between gap-3 text-sm font-bold">
        <UiButton variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</UiButton>
        <span>{page + 1} / {Math.max(1, Math.ceil(total / pageSize))} 页 · 共 {total} 项</span>
        <UiButton variant="outline" disabled={(page + 1) * pageSize >= total} onClick={() => setPage(page + 1)}>下一页</UiButton>
      </nav>}
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        setView={setView}
        onClose={() => setWordCardItem(null)}
        onItemChange={(nextItem) => {
          if (nextItem.id !== wordCardItem.id) setReloadKey((key) => key + 1);
          setWordCardItem(nextItem);
          setItems((current) => current.map((currentItem) => currentItem.id === nextItem.id ? nextItem : currentItem));
        }}
        onOpenDetails={() => setView({ name: "detail", id: wordCardItem.id })}
        onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
        closeLabel="关闭单词卡"
      />}
    </section>
  );
}

export function ItemDetail({ id, setView, flash }: { id: string; setView: (view: View) => void; flash: (message: string) => void }) {
  const [item, setItem] = useState<Item | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Record<string, string | number | SkillName[]>>({});
  const [completingMeaning, setCompletingMeaning] = useState(false);
  const [startingPractice, setStartingPractice] = useState(false);

  useEffect(() => {
    request<Item>(`/items/${id}`).then((data) => {
      setItem(data);
      setForm(itemToForm(data));
    });
  }, [id]);

  async function practice(skill?: SkillName) {
    if (startingPractice) return;
    const skillQuery = skill ? `?skill=${encodeURIComponent(skill)}` : "";
    setStartingPractice(true);
    try {
      const result = await request<{ tasks: PracticeTask[] }>(`/items/${id}/practice${skillQuery}`, { method: "POST" });
      if (!result.tasks.length) {
        flash("当前没有可开始的练习");
        return;
      }
      setView({ name: "practice", tasks: result.tasks, itemId: id });
    } catch (error) {
      flash(error instanceof Error ? error.message : "练习启动失败，请重试");
    } finally {
      setStartingPractice(false);
    }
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

  function toggleEditPracticeSkill(skill: SkillName, checked: boolean) {
    setForm((current) => {
      const existing = Array.isArray(current.practice_skills) ? current.practice_skills : [];
      const nextSkills = checked ? [...existing, skill] : existing.filter((value) => value !== skill);
      if (!nextSkills.length) return current;
      const primary = current.primary_skill as SkillName | undefined;
      return {
        ...current,
        practice_skills: nextSkills,
        primary_skill: primary && nextSkills.includes(primary) ? primary : nextSkills[0],
      };
    });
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
        <UiCard className="p-6 lg:col-span-2">
          <BackButton onClick={() => setView({ name: "dashboard" })} />
          <div className="mb-6 flex items-start justify-between gap-4">
            <div>
              <UiLabel className="mb-1 block text-ui-accent">{typeLabels[item.item_type]} · {item.priority === "core" ? "核心掌握" : "认识即可"}</UiLabel>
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
                <p className="mt-2 text-lg font-bold text-ui-black/70">{item.phonetic}</p>
              ) : null}
            </div>
            <UiBadge color="white">{statusLabels[item.status]}</UiBadge>
          </div>

          <InflectionReview key={item.id} item={item} onChange={(updated) => {
            if (updated.id !== id) setView({ name: "detail", id: updated.id });
            setItem(updated);
            setForm(itemToForm(updated));
          }} />
          {editing ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="英文内容" required value={String(form.text ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, text: value }))} />
              <Field label="中文意思" required value={String(form.meaning_zh ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, meaning_zh: value }))} />
              <SelectField label="类型" value={String(form.item_type ?? "word")} onChange={(value) => setForm((prev) => ({ ...prev, item_type: value }))} options={typeLabels} />
              <Field label="音标" value={String(form.phonetic ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, phonetic: value }))} />
              <Field label="例句" value={String(form.example_sentence ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, example_sentence: value }))} wide />
              <Field label="例句翻译" value={String(form.example_translation ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, example_translation: value }))} wide />
              <SelectField label="优先级" value={String(form.priority ?? "core")} onChange={(value) => setForm((prev) => ({ ...prev, priority: value }))} options={{ core: "核心掌握", recognize: "认识即可" }} />
              <label className="flex flex-col gap-1 text-sm font-black">
                主练形式
                <select value={String(form.primary_skill ?? "reading")} onChange={(event) => setForm((prev) => ({ ...prev, primary_skill: event.target.value as SkillName }))} className="border border-ui-black bg-white px-3 py-2 text-base font-bold">
                  {(Array.isArray(form.practice_skills) ? form.practice_skills : ["reading"]).map((skill) => <option key={skill} value={skill}>{skillLabels[skill as SkillName]}</option>)}
                </select>
              </label>
              <fieldset className="border border-ui-black/20 p-3 md:col-span-2">
                <legend className="px-1 text-sm font-black">练习形式</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {skillOrder.map((skill) => <label key={skill} className="flex items-center gap-2 text-sm font-bold">
                    <input type="checkbox" checked={Array.isArray(form.practice_skills) && form.practice_skills.includes(skill)} onChange={(event) => toggleEditPracticeSkill(skill, event.target.checked)} />{skillLabels[skill]}
                  </label>)}
                </div>
              </fieldset>
              <Field label="备注" value={String(form.note ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, note: value }))} wide textarea />
            </div>
          ) : (
            <>
              <div className="mb-6 text-2xl font-black">{item.meaning_zh}</div>
              {item.example_sentence && (
                <div className="mb-6 border-l border-ui-accent bg-white p-4 shadow-soft-sm">
                  <p className="mb-1 text-lg font-bold">{item.example_sentence}</p>
                  <span className="text-sm font-bold text-ui-black/70">{item.example_translation}</span>
                </div>
              )}
              {Boolean(item.video_contexts?.length) && <section className="mb-6 space-y-3" aria-label="视频语境">
                <h2 className="font-black">视频语境</h2>
                {item.video_contexts?.map((videoContext) => <div key={videoContext.video_id} className="flex flex-wrap items-start justify-between gap-3 border border-ui-black/15 bg-white p-4">
                  <div className="min-w-0 flex-1">
                    <p className="mb-1 text-xs font-black text-ui-black/55">{videoContext.video_title} · {Math.floor(videoContext.start_seconds / 60)}:{String(Math.floor(videoContext.start_seconds % 60)).padStart(2, "0")}</p>
                    <p className="font-bold">{videoContext.sentence}</p>
                    {!videoContext.replay_available && <p className="mt-1 text-xs font-bold text-amber-800">本地视频已删除，字幕例句仍保留。</p>}
                  </div>
                  <UiButton
                    variant="outline"
                    disabled={!videoContext.replay_available}
                    onClick={() => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
                  >
                    {videoContext.replay_available ? "回到视频" : "无法回放"}
                  </UiButton>
                </div>)}
              </section>}
              {item.note && <p className="mb-6 font-bold text-ui-black/80">{item.note}</p>}
              {item.word_book && (
                <div className="mb-6 flex items-center gap-3 border border-ui-black bg-ui-secondary/20 p-4">
                  <BookOpenCheck size={18} />
                  <div>
                    <strong className="block">{item.word_book.name}</strong>
                    <span className="text-sm font-bold text-ui-black/70">{item.word_book.is_active ? "当前词书学习中" : "已命中内置词表"}</span>
                  </div>
                </div>
              )}
            </>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            {editing ? (
              <>
                <UiButton onClick={saveEdit} disabled={!form.text || !form.meaning_zh}>
                  <Check size={18} />
                  保存修改
                </UiButton>
                <UiButton variant="outline" onClick={() => { setForm(itemToForm(item)); setEditing(false); }}>
                  <X size={18} />
                  取消
                </UiButton>
              </>
            ) : (
              <>
                <UiButton onClick={() => void practice()} disabled={startingPractice}>
                  <PenLine size={18} />
                  {startingPractice ? "准备中" : "练习这个词"}
                </UiButton>
                {(item.practice_skills ?? []).filter((skill) =>
                  (item.skill_states?.find((state) => state.skill === item.primary_skill)?.review_count ?? 0) > 0
                  && !item.practiced_today
                  && skill !== item.primary_skill
                  && (item.unlocked_practice_skills ?? []).includes(skill)
                  && (item.skill_states?.find((state) => state.skill === skill)?.review_count ?? 0) === 0
                  && (item.skill_states?.find((state) => state.skill === skill)?.linked_review_count ?? 0) === 0
                ).map((skill) => (
                  <UiButton key={skill} variant="outline" onClick={() => void practice(skill)} disabled={startingPractice}>
                    <PenLine size={18} />
                    {startingPractice ? "准备中" : `开始${skillLabels[skill]}练习`}
                  </UiButton>
                ))}
                <UiButton variant={item.meaning_zh === "待补充释义" ? "primary" : "outline"} onClick={completeMeaning} disabled={completingMeaning}>
                  <Bot size={18} />
                  {completingMeaning ? "补全中" : "AI 补全释义"}
                </UiButton>
                <UiButton variant="outline" onClick={() => setEditing(true)}>
                  <PenLine size={18} />
                  编辑
                </UiButton>
                <UiButton variant="outline" className="text-ui-accent" onClick={remove}>
                  <Trash2 size={18} />
                  删除
                </UiButton>
              </>
            )}
          </div>
        </UiCard>
        <UiCard className="h-fit p-6">
          <h2 className="mb-4 text-xl font-black uppercase tracking-tight">各能力分</h2>
          <div className="space-y-4">
            {skillOrder.map((skill) => (
              <ScoreBar key={skill} label={skillLabels[skill]} score={item.skills?.[skill] ?? 0} />
            ))}
          </div>
          <p className="mt-4 text-sm font-bold text-ui-black/70">主练：{skillLabels[item.primary_skill ?? "reading"]}</p>
          <p className="mt-2 text-sm font-bold text-ui-black/70">目标形式：{(item.practice_skills ?? []).map((skill) => skillLabels[skill]).join("、")}</p>
        </UiCard>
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
    primary_skill: item.primary_skill ?? "reading",
    practice_skills: item.practice_skills ?? ["reading"],
    note: item.note ?? ""
  };
}
