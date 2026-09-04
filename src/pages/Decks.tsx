import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { GitBranch, Plus, Trash2, X } from "lucide-react";
import { request } from "../api/client";
import { NeoButton, NeoInput, NeoLabel, NeoTextarea } from "../components/neo";
import type { Deck, DeckColor, DeckTree, View } from "../types";

const colors: Array<{ value: DeckColor; label: string; borderClass: string; bgClass: string; textClass: string }> = [
  { value: "teal", label: "松绿", borderClass: "border-teal-600", bgClass: "bg-teal-100", textClass: "text-teal-700" },
  { value: "gold", label: "麦金", borderClass: "border-amber-500", bgClass: "bg-amber-100", textClass: "text-amber-700" },
  { value: "coral", label: "珊瑚", borderClass: "border-rose-500", bgClass: "bg-rose-100", textClass: "text-rose-700" },
  { value: "blue", label: "海蓝", borderClass: "border-sky-600", bgClass: "bg-sky-100", textClass: "text-sky-700" }
];

type Operator = "union" | "intersection";
type DropTarget = { id: string; operator: Operator } | null;
const DECK_LAYOUT_STORAGE_KEY = "deck-workbench-layout-v1";

type PersistedDeckTree =
  | { id: string; kind: "deck"; deck_id: string }
  | { id: string; kind: "group"; operator: Operator; children: PersistedDeckTree[] };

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

function toPersistedDeckTree(tree: DeckTree): PersistedDeckTree {
  if (tree.kind === "deck") return { id: tree.id, kind: "deck", deck_id: tree.deck_id };
  return {
    id: tree.id,
    kind: "group",
    operator: tree.operator,
    children: tree.children.map(toPersistedDeckTree)
  };
}

function restoreDeckTree(tree: PersistedDeckTree | null, decks: Deck[]): DeckTree | null {
  if (!tree) return null;
  if (tree.kind === "deck") {
    const deck = decks.find((candidate) => candidate.id === tree.deck_id);
    return deck ? leaf(deck) : null;
  }
  const children = tree.children
    .map((child) => restoreDeckTree(child, decks))
    .filter((child): child is DeckTree => Boolean(child));
  if (!children.length) return null;
  if (children.length === 1) return children[0];
  return { id: tree.id, kind: "group", operator: tree.operator, children };
}

function leaf(deck: Deck): Extract<DeckTree, { kind: "deck" }> {
  return { id: `deck-${deck.id}`, kind: "deck", deck_id: deck.id, deck };
}

function treeDeckIds(tree: DeckTree | null): string[] {
  if (!tree) return [];
  return tree.kind === "deck" ? [tree.deck_id] : tree.children.flatMap(treeDeckIds);
}

function hasNode(tree: DeckTree, nodeId: string): boolean {
  return tree.id === nodeId || (tree.kind === "group" && tree.children.some((child) => hasNode(child, nodeId)));
}

function getNode(tree: DeckTree | null, nodeId: string): DeckTree | null {
  if (!tree) return null;
  if (tree.id === nodeId) return tree;
  return tree.kind === "group" ? tree.children.map((child) => getNode(child, nodeId)).find(Boolean) ?? null : null;
}

function removeNode(tree: DeckTree | null, nodeId: string): DeckTree | null {
  if (!tree || tree.id === nodeId) return null;
  if (tree.kind === "deck") return tree;
  const children = tree.children.map((child) => removeNode(child, nodeId)).filter(Boolean) as DeckTree[];
  if (!children.length) return null;
  if (children.length === 1) return children[0];
  return { ...tree, children };
}

function replaceNode(tree: DeckTree, nodeId: string, replacement: DeckTree): DeckTree {
  if (tree.id === nodeId) return replacement;
  if (tree.kind === "deck") return tree;
  return { ...tree, children: tree.children.map((child) => replaceNode(child, nodeId, replacement)) };
}

function createGroup(operator: Operator, first: DeckTree, second: DeckTree, id: string): DeckTree {
  if (first.kind === "group" && first.operator === operator) return { ...first, children: [...first.children, second] };
  return { id, kind: "group", operator, children: [first, second] };
}

function combineTree(tree: DeckTree | null, source: DeckTree, targetId: string, operator: Operator, id: string): DeckTree {
  if (!tree) return source;
  const target = getNode(tree, targetId);
  if (!target || target.id === source.id || hasNode(source, targetId)) return tree;
  const withoutSource = removeNode(tree, source.id);
  if (!withoutSource) return source;
  const refreshedTarget = getNode(withoutSource, targetId);
  if (!refreshedTarget) return withoutSource;
  return replaceNode(withoutSource, targetId, createGroup(operator, refreshedTarget, source, id));
}

function DeckCard({ node, draggingNodeId, dropTarget, onStartDrag, onRemove, onDelete, deletable = false, removable = true }: {
  node: Extract<DeckTree, { kind: "deck" }>;
  draggingNodeId: string | null;
  dropTarget: DropTarget;
  onStartDrag: (event: ReactPointerEvent<HTMLElement>, nodeId: string) => void;
  onRemove: (nodeId: string) => void;
  onDelete?: (deckId: string, deckName: string) => void;
  deletable?: boolean;
  removable?: boolean;
}): ReactElement {
  const deck = node.deck!;
  const colorMeta = colors.find((color) => color.value === deck.color) ?? colors[0];
  const active = dropTarget?.id === node.id;
  return <div
    data-deck-node-id={node.id}
    className={`deck-expression-leaf relative w-[138px] cursor-grab border-4 ${colorMeta.borderClass} bg-white p-3 shadow-neo-sm active:cursor-grabbing ${draggingNodeId === node.id ? "opacity-50" : ""} ${active && dropTarget?.operator === "union" ? "deck-expression-leaf--drop-target" : ""}`}
    onPointerDown={(event) => onStartDrag(event, node.id)}
  >
    {removable && <button type="button" title={`移除 ${deck.name}`} onPointerDown={(event) => event.stopPropagation()} onPointerUp={(event) => event.stopPropagation()} onClick={(event) => { event.preventDefault(); event.stopPropagation(); onRemove(node.id); }} className="absolute right-2 top-2 z-10 flex h-6 w-6 items-center justify-center border-2 border-neo-black bg-white shadow-neo-sm"><X size={13} /></button>}
    {deletable && onDelete && <button type="button" title={`删除卡组 ${deck.name}`} aria-label={`删除卡组 ${deck.name}`} onPointerDown={(event) => event.stopPropagation()} onPointerUp={(event) => event.stopPropagation()} onClick={(event) => { event.preventDefault(); event.stopPropagation(); onDelete(deck.id, deck.name); }} className="absolute bottom-2 right-2 z-10 flex h-6 w-6 items-center justify-center border-2 border-neo-black bg-white text-neo-accent shadow-neo-sm"><Trash2 size={13} /></button>}
    <strong className="block pr-7 text-base leading-tight">{deck.name}</strong>
    <button
      data-intersection-port-for={node.id}
      className={`deck-intersection-port ${draggingNodeId ? "deck-intersection-port--visible" : ""} ${active && dropTarget?.operator === "intersection" ? "deck-intersection-port--target" : ""}`}
      title="拖到连接点，保留两组共同词"
      aria-label={`与 ${deck.name} 建立共同词连接`}
      onPointerDown={(event) => event.stopPropagation()}
    ><GitBranch size={15} /><span>共同词</span></button>
  </div>;
}

function TreeNode({ node, draggingNodeId, dropTarget, onStartDrag, onRemove, onDelete }: {
  node: DeckTree;
  draggingNodeId: string | null;
  dropTarget: DropTarget;
  onStartDrag: (event: ReactPointerEvent<HTMLElement>, nodeId: string) => void;
  onRemove: (nodeId: string) => void;
  onDelete?: (deckId: string, deckName: string) => void;
}): ReactElement {
  if (node.kind === "deck") return <DeckCard {...{ node, draggingNodeId, dropTarget, onStartDrag, onRemove, onDelete }} deletable={Boolean(onDelete && node.deck && !node.deck.is_system)} />;
  const common = { draggingNodeId, dropTarget, onStartDrag, onRemove, onDelete };
  if (node.operator === "intersection") return <div
    data-deck-node-id={node.id}
    className={`deck-tree-intersection ${draggingNodeId === node.id ? "opacity-50" : ""}`}
    onPointerDown={(event) => { if (!(event.target as HTMLElement).closest("[data-deck-node-id]")) onStartDrag(event, node.id); }}
  >
    {node.children.map((child, index) => <div className="deck-tree-intersection-part" key={child.id}>
      <TreeNode node={child} {...common} />
      {index < node.children.length - 1 && <span className="deck-intersection-link" aria-label="共同词连接"><i /></span>}
    </div>)}
    <button data-intersection-port-for={node.id} className={`deck-intersection-port deck-tree-port ${draggingNodeId ? "deck-intersection-port--visible" : ""} ${dropTarget?.id === node.id && dropTarget.operator === "intersection" ? "deck-intersection-port--target" : ""}`} title="拖到连接点，扩展共同词集合" onPointerDown={(event) => event.stopPropagation()}><GitBranch size={15} /><span>共同词</span></button>
  </div>;
  return <div
    data-deck-node-id={node.id}
    className={`deck-tree-union ${draggingNodeId === node.id ? "opacity-50" : ""} ${dropTarget?.id === node.id && dropTarget.operator === "union" ? "deck-tree-union--target" : ""}`}
    onPointerDown={(event) => { if (event.target === event.currentTarget) onStartDrag(event, node.id); }}
  >
    <div className="deck-union-members">{node.children.map((child) => <TreeNode key={child.id} node={child} {...common} />)}</div>
    <button data-intersection-port-for={node.id} className={`deck-intersection-port deck-tree-port ${draggingNodeId ? "deck-intersection-port--visible" : ""} ${dropTarget?.id === node.id && dropTarget.operator === "intersection" ? "deck-intersection-port--target" : ""}`} title="拖到连接点，和整个组合取共同词" onPointerDown={(event) => event.stopPropagation()}><GitBranch size={15} /><span>共同词</span></button>
  </div>;
}

export function DecksPage({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [decks, setDecks] = useState<Deck[]>([]);
  const [tree, setTree] = useState<DeckTree | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [deletingDeckId, setDeletingDeckId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", description: "", color: "teal" as DeckColor, entries: "" });
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget>(null);
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number; name: string } | null>(null);
  const groupSequence = useRef(0);
  const pointerDrag = useRef<{ nodeId: string; startX: number; startY: number; active: boolean } | null>(null);

  async function loadDecks() {
    setLoading(true);
    try {
      const loadedDecks = (await request<{ decks: Deck[] }>("/decks")).decks;
      setDecks(loadedDecks);
      setTree(restoreDeckTree(readPersistedDeckTree(), loadedDecks));
      setLayoutReady(true);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { loadDecks(); }, []);

  useEffect(() => {
    if (!layoutReady) return;
    try {
      if (!tree) {
        window.localStorage.removeItem(DECK_LAYOUT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(DECK_LAYOUT_STORAGE_KEY, JSON.stringify(toPersistedDeckTree(tree)));
      }
    } catch {
      // The layout remains usable if local storage is unavailable.
    }
  }, [layoutReady, tree]);

  const treeDeckIdSet = useMemo(() => new Set(treeDeckIds(tree)), [tree]);
  const looseDecks = useMemo(() => decks.filter((deck) => !treeDeckIdSet.has(deck.id)), [decks, treeDeckIdSet]);
  const nextGroupId = () => `group-${Date.now()}-${++groupSequence.current}`;
  const resolveNode = (nodeId: string, currentTree: DeckTree | null) => getNode(currentTree, nodeId) ?? (() => {
    const deck = decks.find((candidate) => `deck-${candidate.id}` === nodeId);
    return deck ? leaf(deck) : null;
  })();
  function endDrag() { pointerDrag.current = null; setDraggingNodeId(null); setDropTarget(null); setDragGhost(null); }
  function startDrag(event: ReactPointerEvent<HTMLElement>, nodeId: string) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerDrag.current = { nodeId, startX: event.clientX, startY: event.clientY, active: false };
  }
  function targetFromPoint(clientX: number, clientY: number): DropTarget {
    const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const port = hit?.closest<HTMLElement>("[data-intersection-port-for]");
    if (port) return { id: port.dataset.intersectionPortFor!, operator: "intersection" };
    const node = hit?.closest<HTMLElement>("[data-deck-node-id]");
    return node ? { id: node.dataset.deckNodeId!, operator: "union" } : null;
  }
  function handlePointerMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = pointerDrag.current;
    if (!drag) return;
    if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
    drag.active = true;
    const source = resolveNode(drag.nodeId, tree);
    if (!source) return endDrag();
    setDraggingNodeId(drag.nodeId);
    setDragGhost({ x: event.clientX, y: event.clientY, name: source.kind === "deck" ? source.deck!.name : "组合卡组" });
    const target = targetFromPoint(event.clientX, event.clientY);
    setDropTarget(target && target.id !== source.id && !hasNode(source, target.id) ? target : null);
  }
  function handlePointerUp(event: ReactPointerEvent<HTMLElement>) {
    const drag = pointerDrag.current;
    if (!drag || !drag.active) return endDrag();
    const target = targetFromPoint(event.clientX, event.clientY);
    const source = resolveNode(drag.nodeId, tree);
    if (!source || !target || target.id === source.id || hasNode(source, target.id)) return endDrag();
    setTree((current) => {
      const liveSource = resolveNode(drag.nodeId, current);
      if (!liveSource) return current;
      const targetDeck = decks.find((deck) => `deck-${deck.id}` === target.id);
      if (targetDeck && !getNode(current, target.id)) {
        return current ? replaceNode(current, liveSource.id, createGroup(target.operator, leaf(targetDeck), liveSource, nextGroupId())) : createGroup(target.operator, liveSource, leaf(targetDeck), nextGroupId());
      }
      return combineTree(current, liveSource, target.id, target.operator, nextGroupId());
    });
    endDrag();
  }
  function handleCanvasPointerUp(event: ReactPointerEvent<HTMLElement>) {
    const drag = pointerDrag.current;
    if (!drag || !drag.active) return endDrag();
    const target = targetFromPoint(event.clientX, event.clientY);
    if (!target && (document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null)?.closest("[data-loose-canvas]")) {
      setTree((current) => removeNode(current, drag.nodeId));
      endDrag();
      return;
    }
    handlePointerUp(event);
  }
  function removeFromTree(nodeId: string) { setTree((current) => removeNode(current, nodeId)); }
  function deleteDeck(deckId: string, deckName: string) {
    const deck = decks.find((candidate) => candidate.id === deckId);
    if (!deck || deck.is_system) return;
    setPendingDelete({ id: deckId, name: deckName });
  }
  async function confirmDeleteDeck() {
    if (!pendingDelete || deletingDeckId) return;
    const { id: deckId, name: deckName } = pendingDelete;
    setDeletingDeckId(deckId);
    try {
      await request(`/decks/${deckId}`, { method: "DELETE" });
      setDecks((current) => current.filter((candidate) => candidate.id !== deckId));
      setTree((current) => removeNode(current, `deck-${deckId}`));
      flash(`已删除卡组：${deckName}`);
    } catch (error) {
      flash(error instanceof Error ? error.message : "删除卡组失败");
    } finally {
      setDeletingDeckId(null);
      setPendingDelete(null);
    }
  }
  async function createDeck() {
    if (!form.name.trim()) return;
    const entries = form.entries.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => { const [text, meaning] = line.split(/\s*[-：:\s]\s*/, 2); return { text, meaning_zh: meaning || undefined }; });
    try { const response = await request<{ deck: Deck }>("/decks", { method: "POST", body: JSON.stringify({ name: form.name, description: form.description, color: form.color, entries }) }); setDecks((current) => [...current, response.deck]); setForm({ name: "", description: "", color: "teal", entries: "" }); setShowCreate(false); flash("卡组已创建，已放入画布"); } catch (error) { flash(error instanceof Error ? error.message : "创建卡组失败"); }
  }

  return <section className="mx-auto max-w-6xl px-4 py-8">
    <header className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between"><div><NeoLabel className="mb-1 block text-neo-accent">学习系统</NeoLabel><h1 className="text-3xl font-black uppercase tracking-tight">卡组工作台</h1><p className="mt-1 max-w-xl font-bold text-neo-black/70">拖入卡组形成合并框，拖到连接端保留共同词。组合框也能继续参与下一次编排。</p></div><NeoButton onClick={() => setShowCreate(true)}><Plus size={18} />新建卡组</NeoButton></header>
    <div className="border-4 border-neo-black bg-white p-5 shadow-neo"><div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between"><div><NeoLabel className="mb-1 block text-neo-accent">集合画布</NeoLabel><h2 className="text-xl font-black">{tree ? "正在编排你的学习路径" : "从游离卡组开始"}</h2></div><span className="text-sm font-bold text-neo-black/60">按住卡面拖动 · 拖到连接端取共同词 · 点击右下角删除</span></div>
      <div className="deck-graph-stage"><div className="deck-path-canvas bg-neo-cream" onPointerMove={handlePointerMove} onPointerUp={handleCanvasPointerUp} onPointerCancel={endDrag}>
        <div data-loose-canvas className="deck-floating-decks" aria-label={loading ? "卡组加载中" : "游离卡组"}>
          {looseDecks.map((deck, index) => <div key={deck.id} className={`deck-loose-node deck-loose-node--${index % 4}`}><DeckCard node={leaf(deck)} draggingNodeId={draggingNodeId} dropTarget={dropTarget} onStartDrag={startDrag} onRemove={() => undefined} onDelete={deleteDeck} deletable={!deck.is_system} removable={false} /></div>)}
          {!looseDecks.length && <span className="deck-loose-empty">所有卡组都已进入编排</span>}
        </div>
        {tree && <div className="deck-path-track"><TreeNode node={tree} draggingNodeId={draggingNodeId} dropTarget={dropTarget} onStartDrag={startDrag} onRemove={removeFromTree} onDelete={deleteDeck} /></div>}
        {!tree && <div className="deck-seed-target">把一张游离卡组拖到另一张卡面，即可开始合并。</div>}
        {dragGhost && <div className="deck-pointer-ghost" style={{ left: dragGhost.x, top: dragGhost.y }}>{dragGhost.name}</div>}
      </div></div>
    </div></div>
    {pendingDelete && <div className="fixed inset-0 z-40 flex items-center justify-center bg-neo-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="delete-deck-title" onPointerDown={() => { if (!deletingDeckId) setPendingDelete(null); }}><div className="w-full max-w-md border-4 border-neo-black bg-white p-6 shadow-neo-lg" onPointerDown={(event) => event.stopPropagation()}><NeoLabel className="mb-1 block text-rose-700">删除卡组</NeoLabel><h2 id="delete-deck-title" className="text-xl font-black">确定删除“{pendingDelete.name}”？</h2><p className="mt-3 font-bold text-neo-black/70">卡组中的词条也会被删除，此操作无法撤销。</p><div className="mt-5 flex justify-end gap-3"><NeoButton variant="outline" onClick={() => setPendingDelete(null)} disabled={Boolean(deletingDeckId)}>取消</NeoButton><NeoButton onClick={confirmDeleteDeck} disabled={Boolean(deletingDeckId)}>{deletingDeckId ? "删除中..." : "确认删除"}</NeoButton></div></div></div>}
    {showCreate && <div className="fixed inset-0 z-30 flex items-center justify-center bg-neo-black/60 p-4" onMouseDown={() => setShowCreate(false)}><div className="w-full max-w-lg border-4 border-neo-black bg-white p-6 shadow-neo-lg" onMouseDown={(event) => event.stopPropagation()}><div className="mb-4 flex items-center justify-between"><div><NeoLabel className="mb-1 block text-neo-accent">新卡组</NeoLabel><h2 className="text-xl font-black">把一组词变成可组合的学习材料</h2></div><button onClick={() => setShowCreate(false)} className="flex h-10 w-10 items-center justify-center border-4 border-neo-black bg-white shadow-neo-sm"><X size={18} /></button></div><div className="flex flex-col gap-4"><label className="flex flex-col gap-1"><span className="text-xs font-black uppercase tracking-widest text-neo-black/70">卡组名称</span><NeoInput autoFocus value={form.name} placeholder="例如：商务英语会议" onChange={(event) => setForm({ ...form, name: event.target.value })} /></label><label className="flex flex-col gap-1"><span className="text-xs font-black uppercase tracking-widest text-neo-black/70">说明</span><NeoInput value={form.description} placeholder="这组词适合什么场景？" onChange={(event) => setForm({ ...form, description: event.target.value })} /></label><fieldset><legend className="text-xs font-black uppercase tracking-widest text-neo-black/70">卡组颜色</legend><div className="mt-2 flex flex-wrap gap-3">{colors.map((color) => <button key={color.value} onClick={() => setForm({ ...form, color: color.value })} className={`flex items-center gap-2 border-4 px-3 py-2 font-black shadow-neo-sm ${form.color === color.value ? `border-neo-black ${color.bgClass}` : "border-neo-black/20 bg-white"}`}><span className={`h-3 w-3 rounded-full ${color.borderClass.replace("border-", "bg-")}`} />{color.label}</button>)}</div></fieldset><label className="flex flex-col gap-1"><span className="text-xs font-black uppercase tracking-widest text-neo-black/70">词条</span><NeoTextarea value={form.entries} placeholder={"每行一个词。可选：apple - 苹果"} onChange={(event) => setForm({ ...form, entries: event.target.value })} /></label><div className="flex gap-3"><NeoButton variant="outline" onClick={() => setShowCreate(false)}>取消</NeoButton><NeoButton onClick={createDeck} disabled={!form.name.trim()}><Plus size={18} />创建卡组</NeoButton></div></div></div></div>}
  </section>;
}
