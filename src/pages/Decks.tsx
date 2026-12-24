import { learnerStorage } from "../lib/hostedMode";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { GitBranch, Plus, Trash2, X } from "lucide-react";
import { request } from "../api/client";
import { UiButton, UiInput, UiLabel, UiTextarea } from "../components/primitives";
import type { Deck, DeckColor, DeckTree, View } from "../types";
import "./decks.css";

const colors: Array<{ value: DeckColor; label: string }> = [
  { value: "teal", label: "松绿" },
  { value: "gold", label: "麦金" },
  { value: "coral", label: "珊瑚" },
  { value: "blue", label: "海蓝" },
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
    const value: unknown = JSON.parse(learnerStorage.getItem(DECK_LAYOUT_STORAGE_KEY) || "null");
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
    children: tree.children.map(toPersistedDeckTree),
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
  const colorKey = deck.color || "teal";
  const active = dropTarget?.id === node.id;
  return <div
    data-deck-node-id={node.id}
    data-deck-color={colorKey}
    className={`deck-expression-leaf deck-card-accent--${colorKey} ${draggingNodeId === node.id ? "is-dragging" : ""} ${active && dropTarget?.operator === "union" ? "deck-expression-leaf--drop-target" : ""}`}
    onPointerDown={(event) => onStartDrag(event, node.id)}
  >
    <div className="deck-card-head">
      <strong className="deck-card-title">{deck.name}</strong>
      {removable && (
        <button
          type="button"
          title={`移除 ${deck.name}`}
          aria-label={`移除 ${deck.name}`}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); onRemove(node.id); }}
          className="deck-card-icon-btn"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
    <div className="deck-card-meta">
      <span className="deck-card-count">{deck.entry_count.toLocaleString()} 词</span>
      <span className="deck-card-kind">{deck.is_system ? "系统词书" : "自建卡组"}</span>
    </div>
    {deletable && onDelete && (
      <button
        type="button"
        title={`删除卡组 ${deck.name}`}
        aria-label={`删除卡组 ${deck.name}`}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); onDelete(deck.id, deck.name); }}
        className="deck-card-icon-btn deck-card-icon-btn--delete"
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
    )}
    <button
      type="button"
      data-intersection-port-for={node.id}
      className={`deck-intersection-port ${draggingNodeId ? "deck-intersection-port--visible" : ""} ${active && dropTarget?.operator === "intersection" ? "deck-intersection-port--target" : ""}`}
      title="拖到连接点，保留两组共同词"
      aria-label={`与 ${deck.name} 建立共同词连接`}
      onPointerDown={(event) => event.stopPropagation()}
    ><GitBranch size={14} aria-hidden="true" /><span>共同词</span></button>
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
    className={`deck-tree-intersection ${draggingNodeId === node.id ? "is-dragging" : ""}`}
    onPointerDown={(event) => { if (!(event.target as HTMLElement).closest("[data-deck-node-id]")) onStartDrag(event, node.id); }}
  >
    {node.children.map((child, index) => <div className="deck-tree-intersection-part" key={child.id}>
      <TreeNode node={child} {...common} />
      {index < node.children.length - 1 && <span className="deck-intersection-link" aria-label="共同词连接"><i /></span>}
    </div>)}
    <button type="button" data-intersection-port-for={node.id} className={`deck-intersection-port deck-tree-port ${draggingNodeId ? "deck-intersection-port--visible" : ""} ${dropTarget?.id === node.id && dropTarget.operator === "intersection" ? "deck-intersection-port--target" : ""}`} title="拖到连接点，扩展共同词集合" onPointerDown={(event) => event.stopPropagation()}><GitBranch size={14} aria-hidden="true" /><span>共同词</span></button>
  </div>;
  return <div
    data-deck-node-id={node.id}
    className={`deck-tree-union ${draggingNodeId === node.id ? "is-dragging" : ""} ${dropTarget?.id === node.id && dropTarget.operator === "union" ? "deck-tree-union--target" : ""}`}
    onPointerDown={(event) => { if (event.target === event.currentTarget) onStartDrag(event, node.id); }}
  >
    <div className="deck-union-members">{node.children.map((child) => <TreeNode key={child.id} node={child} {...common} />)}</div>
    <button type="button" data-intersection-port-for={node.id} className={`deck-intersection-port deck-tree-port ${draggingNodeId ? "deck-intersection-port--visible" : ""} ${dropTarget?.id === node.id && dropTarget.operator === "intersection" ? "deck-intersection-port--target" : ""}`} title="拖到连接点，和整个组合取共同词" onPointerDown={(event) => event.stopPropagation()}><GitBranch size={14} aria-hidden="true" /><span>共同词</span></button>
  </div>;
}

function MobileTreeNode({ node, onRemove }: { node: DeckTree; onRemove: (nodeId: string) => void }): ReactElement {
  if (node.kind === "deck") return <li className="studio-deck-tree-leaf">
    <span>{node.deck?.name ?? "卡组"}</span>
    <button type="button" onClick={() => onRemove(node.id)} aria-label={`从组合移出 ${node.deck?.name ?? "卡组"}`}>移出</button>
  </li>;
  return <li className="studio-deck-tree-group">
    <strong>{node.operator === "union" ? "合并" : "共同词"}</strong>
    <ul>{node.children.map((child) => <MobileTreeNode key={child.id} node={child} onRemove={onRemove} />)}</ul>
  </li>;
}

export function DecksPage({ setView: _setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [decks, setDecks] = useState<Deck[]>([]);
  const [tree, setTree] = useState<DeckTree | null>(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [deckError, setDeckError] = useState("");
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
    setDeckError("");
    try {
      const loadedDecks = (await request<{ decks: Deck[] }>("/decks")).decks;
      setDecks(loadedDecks);
      setTree(restoreDeckTree(readPersistedDeckTree(), loadedDecks));
      setLayoutReady(true);
    } catch (error) {
      setDeckError(error instanceof Error ? error.message : "卡组加载失败");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void loadDecks(); }, []);

  useEffect(() => {
    if (!showCreate && !pendingDelete) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pendingDelete && !deletingDeckId) {
        setPendingDelete(null);
      } else if (showCreate) {
        setShowCreate(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showCreate, pendingDelete, deletingDeckId]);

  useEffect(() => {
    if (!layoutReady) return;
    try {
      if (!tree) {
        learnerStorage.removeItem(DECK_LAYOUT_STORAGE_KEY);
      } else {
        learnerStorage.setItem(DECK_LAYOUT_STORAGE_KEY, JSON.stringify(toPersistedDeckTree(tree)));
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
  function addToMobileTree(deck: Deck, operator: Operator) {
    setTree((current) => current ? createGroup(operator, current, leaf(deck), nextGroupId()) : leaf(deck));
  }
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
    try {
      const response = await request<{ deck: Deck }>("/decks", { method: "POST", body: JSON.stringify({ name: form.name, description: form.description, color: form.color, entries }) });
      setDecks((current) => [...current, response.deck]);
      setForm({ name: "", description: "", color: "teal", entries: "" });
      setShowCreate(false);
      flash("卡组已创建，已放入画布");
    } catch (error) {
      flash(error instanceof Error ? error.message : "创建卡组失败");
    }
  }

  return <section className="studio-decks-page decks-page studio-enter-sequence">
    <header className="decks-header">
      <div className="decks-header-copy">
        <p className="decks-eyebrow">学习集 · 卡组</p>
        <h1>卡组工作台</h1>
        <p className="studio-deck-desktop-hint decks-subtitle">拖入卡组形成合并框，拖到连接端保留共同词。组合框也能继续参与下一次编排。</p>
        <p className="studio-deck-mobile-hint decks-subtitle">把卡组加入组合，选择合并全部词或只保留共同词。</p>
      </div>
      <div className="decks-header-actions">
        <span className="decks-count-badge">{decks.length} 组</span>
        <UiButton onClick={() => setShowCreate(true)}><Plus size={17} aria-hidden="true" />新建卡组</UiButton>
      </div>
    </header>

    {deckError && <div className="studio-items-message" role="alert">{deckError}<button type="button" onClick={() => void loadDecks()}>重试</button></div>}

    {!deckError && <>
      <div className="studio-decks-canvas decks-workbench-panel">
        <div className="decks-workbench-bar">
          <div>
            <p className="decks-panel-eyebrow">集合画布</p>
            <h2>{tree ? "正在编排你的学习路径" : "从游离卡组开始"}</h2>
          </div>
          <div className="decks-workbench-bar-meta">
            <span>按住卡面拖动 · 拖到连接端取共同词</span>
            {tree && <button type="button" className="decks-clear-btn" onClick={() => setTree(null)}>清空编排</button>}
          </div>
        </div>
        <div className="deck-graph-stage">
          <div className="deck-path-canvas" onPointerMove={handlePointerMove} onPointerUp={handleCanvasPointerUp} onPointerCancel={endDrag}>
            <div data-loose-canvas className="deck-floating-decks" aria-label={loading ? "卡组加载中" : "游离卡组"}>
              {looseDecks.map((deck, index) => <div key={deck.id} className={`deck-loose-node deck-loose-node--${index % 4}`}>
                <DeckCard node={leaf(deck)} draggingNodeId={draggingNodeId} dropTarget={dropTarget} onStartDrag={startDrag} onRemove={() => undefined} onDelete={deleteDeck} deletable={!deck.is_system} removable={false} />
              </div>)}
              {!looseDecks.length && <span className="deck-loose-empty">所有卡组都已进入编排</span>}
            </div>
            {tree && <div className="deck-path-track"><TreeNode node={tree} draggingNodeId={draggingNodeId} dropTarget={dropTarget} onStartDrag={startDrag} onRemove={removeFromTree} onDelete={deleteDeck} /></div>}
            {!tree && <div className="deck-seed-target">把一张游离卡组拖到另一张卡面，即可开始合并。</div>}
            {dragGhost && <div className="deck-pointer-ghost" style={{ left: dragGhost.x, top: dragGhost.y }}>{dragGhost.name}</div>}
          </div>
        </div>
      </div>

      <div className="studio-decks-mobile">
        <section className="studio-deck-composition" aria-labelledby="studio-deck-composition-title">
          <div className="studio-deck-mobile-heading">
            <div><span>当前组合</span><h2 id="studio-deck-composition-title">{tree ? "正在编排学习路径" : "从一张卡组开始"}</h2></div>
            {tree && <button type="button" onClick={() => setTree(null)}>清空</button>}
          </div>
          {tree ? <ul className="studio-deck-tree"><MobileTreeNode node={tree} onRemove={removeFromTree} /></ul> : <p>选择下方卡组开始编排。加入后可以继续合并，或只保留共同词。</p>}
        </section>
        <section className="studio-deck-library-mobile" aria-labelledby="studio-deck-library-title">
          <div className="studio-deck-mobile-heading">
            <div><span>卡组库</span><h2 id="studio-deck-library-title">可加入的卡组</h2></div>
            <small>{looseDecks.length} 组</small>
          </div>
          {loading ? <p className="studio-deck-mobile-empty">正在加载卡组…</p> : looseDecks.length ? <div className="studio-deck-mobile-list">{looseDecks.map((deck) => <article key={deck.id} className={`studio-deck-mobile-card deck-card-accent--${deck.color || "teal"}`}>
            <div className="studio-deck-mobile-card-top">
              <div><strong>{deck.name}</strong><p>{deck.description || (deck.is_system ? "系统词书" : "自建卡组")}</p></div>
              <span>{deck.entry_count.toLocaleString()} 词</span>
            </div>
            <div className="studio-deck-mobile-actions">
              <button type="button" onClick={() => addToMobileTree(deck, "union")}>{tree ? "合并进来" : "放入编排"}</button>
              {tree && <button type="button" onClick={() => addToMobileTree(deck, "intersection")}>取共同词</button>}
              {!deck.is_system && <button type="button" className="studio-deck-mobile-delete" onClick={() => deleteDeck(deck.id, deck.name)} aria-label={`删除卡组 ${deck.name}`}><Trash2 size={16} aria-hidden="true" /></button>}
            </div>
          </article>)}</div> : <p className="studio-deck-mobile-empty">所有卡组都已进入当前组合。</p>}
        </section>
      </div>
    </>}

    {pendingDelete && (
      <div
        className="decks-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-deck-title"
        onPointerDown={() => { if (!deletingDeckId) setPendingDelete(null); }}
      >
        <div className="decks-modal decks-modal--sm" onPointerDown={(event) => event.stopPropagation()}>
          <div className="decks-modal-header">
            <div>
              <UiLabel className="block decks-modal-eyebrow-danger">删除卡组</UiLabel>
              <h2 id="delete-deck-title">确定删除“{pendingDelete.name}”？</h2>
            </div>
            <button
              type="button"
              aria-label="关闭"
              onClick={() => { if (!deletingDeckId) setPendingDelete(null); }}
              className="decks-modal-close"
              disabled={Boolean(deletingDeckId)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <p className="decks-modal-copy">卡组中的词条也会被删除，此操作无法撤销。</p>
          <div className="decks-modal-footer">
            <UiButton variant="outline" onClick={() => setPendingDelete(null)} disabled={Boolean(deletingDeckId)}>取消</UiButton>
            <UiButton onClick={confirmDeleteDeck} disabled={Boolean(deletingDeckId)}>{deletingDeckId ? "删除中..." : "确认删除"}</UiButton>
          </div>
        </div>
      </div>
    )}

    {showCreate && (
      <div
        className="decks-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-deck-title"
        onMouseDown={() => setShowCreate(false)}
      >
        <div className="decks-modal decks-modal--lg" onMouseDown={(event) => event.stopPropagation()}>
          <div className="decks-modal-header">
            <div>
              <UiLabel className="block">新卡组</UiLabel>
              <h2 id="create-deck-title">把一组词变成可组合的学习材料</h2>
            </div>
            <button
              type="button"
              aria-label="关闭"
              onClick={() => setShowCreate(false)}
              className="decks-modal-close"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="decks-modal-form">
            <label className="decks-field">
              <span>卡组名称</span>
              <UiInput autoFocus value={form.name} placeholder="例如：商务英语会议" onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <label className="decks-field">
              <span>说明</span>
              <UiInput value={form.description} placeholder="这组词适合什么场景？" onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </label>
            <fieldset className="decks-color-fieldset">
              <legend>卡组标记色</legend>
              <div className="decks-color-options">
                {colors.map((color) => (
                  <button
                    key={color.value}
                    type="button"
                    aria-pressed={form.color === color.value}
                    onClick={() => setForm({ ...form, color: color.value })}
                    className={`decks-color-chip decks-color-chip--${color.value}${form.color === color.value ? " is-selected" : ""}`}
                  >
                    <span className="decks-color-swatch" aria-hidden="true" />
                    {color.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="decks-field">
              <span>词条</span>
              <UiTextarea value={form.entries} placeholder={"每行一个词。可选：apple - 苹果"} onChange={(event) => setForm({ ...form, entries: event.target.value })} />
            </label>
            <div className="decks-modal-footer">
              <UiButton variant="outline" onClick={() => setShowCreate(false)}>取消</UiButton>
              <UiButton onClick={createDeck} disabled={!form.name.trim()}><Plus size={17} aria-hidden="true" />创建卡组</UiButton>
            </div>
          </div>
        </div>
      </div>
    )}
  </section>;
}
