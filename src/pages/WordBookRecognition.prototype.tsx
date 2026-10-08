import { useEffect, useMemo, useState } from "react";
import { Check, CheckCheck, RotateCcw, Search, X } from "lucide-react";
import { UiButton, UiInput } from "../components/primitives";
import "./wordbook-recognition.prototype.css";

// Prototype on the existing wordbook route; switch layouts with ?variant=A, B, or C.
type PrototypeVariant = "A" | "B" | "C";

type MockWord = {
  text: string;
  meaning: string;
};

const variants: Array<{ key: PrototypeVariant; title: string; hint: string }> = [
  { key: "A", title: "网格扫页", hint: "双列卡片 · 全选排例外" },
  { key: "B", title: "搜索收集", hint: "搜索结果 + 待标记清单" },
  { key: "C", title: "编号清单", hint: "编号行表 · 逐行扫读" },
];

const variantCopy: Record<PrototypeVariant, { headline: string; description: string }> = {
  A: {
    headline: "先全选本页，再点掉例外",
    description: "词条紧凑排列，默认只显示英文。点词看意思；已勾选的词会顺手取消勾选。",
  },
  B: {
    headline: "搜到的词，放进认识清单",
    description: "适合找零散词：从整本词书搜索，结果和待标记清单分开展示。",
  },
  C: {
    headline: "按序扫读，逐行快速判断",
    description: "每行显示词条与阅读分，适合按顺序快速扫过一整页。",
  },
};

const words: MockWord[] = [
  { text: "abandon", meaning: "放弃" },
  { text: "abnormal", meaning: "异常的" },
  { text: "absence", meaning: "缺席" },
  { text: "absolute", meaning: "绝对的" },
  { text: "absorb", meaning: "吸收" },
  { text: "abstract", meaning: "抽象的" },
  { text: "abundant", meaning: "充足的" },
  { text: "abuse", meaning: "滥用" },
  { text: "academic", meaning: "学术的" },
  { text: "accelerate", meaning: "加速" },
  { text: "access", meaning: "使用；接近" },
  { text: "accident", meaning: "事故" },
  { text: "accompany", meaning: "陪伴" },
  { text: "accomplish", meaning: "完成" },
  { text: "accurate", meaning: "准确的" },
  { text: "achieve", meaning: "实现" },
  { text: "acquire", meaning: "获得" },
  { text: "adapt", meaning: "适应" },
  { text: "adequate", meaning: "足够的" },
  { text: "adjust", meaning: "调整" },
  { text: "admire", meaning: "欣赏" },
  { text: "admission", meaning: "准许进入" },
  { text: "adopt", meaning: "采用" },
  { text: "advance", meaning: "进步；前进" },
  { text: "advantage", meaning: "优势" },
  { text: "adventure", meaning: "冒险" },
  { text: "advertise", meaning: "做广告" },
  { text: "advice", meaning: "建议" },
  { text: "affect", meaning: "影响" },
  { text: "agency", meaning: "机构" },
  { text: "agenda", meaning: "议程" },
  { text: "aggressive", meaning: "好斗的；强势的" },
  { text: "agriculture", meaning: "农业" },
  { text: "alarm", meaning: "警报" },
  { text: "album", meaning: "相册；专辑" },
  { text: "alcohol", meaning: "酒精" },
  { text: "alternative", meaning: "替代选择" },
  { text: "amaze", meaning: "使惊讶" },
  { text: "ambition", meaning: "抱负" },
  { text: "ancient", meaning: "古代的" },
  { text: "angle", meaning: "角度" },
  { text: "announce", meaning: "宣布" },
  { text: "annual", meaning: "每年的" },
  { text: "anxiety", meaning: "焦虑" },
  { text: "anxious", meaning: "焦虑的" },
  { text: "apparent", meaning: "明显的" },
  { text: "appeal", meaning: "呼吁；吸引" },
  { text: "appetite", meaning: "食欲" },
  { text: "apply", meaning: "申请；应用" },
  { text: "approach", meaning: "方法；接近" },
];

const initialScores: Record<string, number> = {
  absolute: 84,
  acquire: 91,
  approach: 83,
};

function readVariant(): PrototypeVariant {
  const value = new URLSearchParams(window.location.search).get("variant");
  return value === "B" || value === "C" ? value : "A";
}

function updateVariantUrl(variant: PrototypeVariant) {
  const url = new URL(window.location.href);
  url.searchParams.set("prototype", "wordbook-recognition");
  url.searchParams.set("variant", variant);
  window.history.replaceState({}, "", url);
}

function PrototypeSwitcher({
  current,
  onChange,
}: {
  current: PrototypeVariant;
  onChange: (variant: PrototypeVariant) => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement
        && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) return;
      const index = variants.findIndex((variant) => variant.key === current);
      if (event.key === "ArrowLeft") onChange(variants[(index + variants.length - 1) % variants.length].key);
      if (event.key === "ArrowRight") onChange(variants[(index + 1) % variants.length].key);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current, onChange]);

  return (
    <nav className="wr-variant-switcher" aria-label="切换原型方案">
      <div className="wr-switcher-label"><strong>三种布局，选择方式不同</strong><span>点击卡片直接切换</span></div>
      <div className="wr-variant-options">
        {variants.map((variant) => (
          <button
            key={variant.key}
            type="button"
            className={"wr-variant-option" + (variant.key === current ? " is-active" : "")}
            aria-pressed={variant.key === current}
            onClick={() => onChange(variant.key)}
          >
            <span className="wr-variant-key">{variant.key}</span>
            <span className="wr-variant-copy"><strong>{variant.title}</strong><small>{variant.hint}</small></span>
            {variant.key === current && <Check size={16} aria-hidden="true" />}
          </button>
        ))}
      </div>
    </nav>
  );
}

function SearchField({
  value,
  onChange,
  large = false,
}: {
  value: string;
  onChange: (value: string) => void;
  large?: boolean;
}) {
  return (
    <label className={"wr-search-field" + (large ? " wr-search-field--large" : "")}>
      <Search size={19} aria-hidden="true" />
      <UiInput
        aria-label="搜索整本词书"
        placeholder="搜单词或中文释义"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && <button type="button" aria-label="清空搜索" onClick={() => onChange("")}><X size={17} /></button>}
    </label>
  );
}

function WordStatus({ score, selected }: { score: number; selected: boolean }) {
  if (selected) return <span className="wr-status wr-status--selected"><Check size={13} />准备标认识</span>;
  if (score >= 80) return <span className="wr-status wr-status--known">阅读 {score} 分</span>;
  return <span className="wr-status wr-status--pending">待判断</span>;
}

export function WordBookRecognitionPrototype() {
  const [variant, setVariant] = useState<PrototypeVariant>(readVariant);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [revealedMeanings, setRevealedMeanings] = useState<Set<string>>(() => new Set());
  const [scores, setScores] = useState<Map<string, number>>(() => new Map(Object.entries(initialScores)));
  const [recentlyMarked, setRecentlyMarked] = useState<Set<string>>(() => new Set());
  const [message, setMessage] = useState("");
  const copy = variantCopy[variant];
  const knownCount = words.filter((word) => (scores.get(word.text) ?? 0) >= 80).length;

  const visibleWords = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return words;
    return words.filter((word) =>
      word.text.toLocaleLowerCase().includes(normalized) || word.meaning.includes(normalized)
    );
  }, [query]);

  const selectedWords = words.filter((word) => selected.has(word.text));
  const allVisibleSelected = visibleWords.length > 0 && visibleWords.every((word) => selected.has(word.text));

  useEffect(() => {
    const onPopState = () => setVariant(readVariant());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function changeVariant(next: PrototypeVariant) {
    setVariant(next);
    updateVariantUrl(next);
  }

  function toggleWord(text: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(text)) next.delete(text);
      else next.add(text);
      return next;
    });
    setMessage("");
  }

  function toggleWordMeaning(text: string) {
    if (selected.has(text)) {
      setSelected((current) => {
        const next = new Set(current);
        next.delete(text);
        return next;
      });
    }
    setRevealedMeanings((current) => {
      const next = new Set(current);
      if (next.has(text)) next.delete(text);
      else next.add(text);
      return next;
    });
  }

  function toggleVisibleWords() {
    setSelected((current) => {
      const next = new Set(current);
      if (allVisibleSelected) visibleWords.forEach((word) => next.delete(word.text));
      else visibleWords.forEach((word) => next.add(word.text));
      return next;
    });
    setMessage("");
  }

  function markSelected() {
    if (!selected.size) return;
    const wordsToMark = new Set(selected);
    setScores((current) => {
      const next = new Map(current);
      wordsToMark.forEach((text) => next.set(text, Math.max(next.get(text) ?? 0, 80)));
      return next;
    });
    setRecentlyMarked(wordsToMark);
    setSelected(new Set());
    setMessage("原型中已标记 " + wordsToMark.size + " 个词：低于 80 分的提升到 80，已有高分保留。没有写入学习记录。");
  }

  function resetPrototype() {
    setQuery("");
    setSelected(new Set());
    setRevealedMeanings(new Set());
    setScores(new Map(Object.entries(initialScores)));
    setRecentlyMarked(new Set());
    setMessage("");
  }

  const bulkButton = (
    <UiButton variant="secondary" onClick={toggleVisibleWords} disabled={!visibleWords.length}>
      <CheckCheck size={17} aria-hidden="true" />
      {allVisibleSelected ? "取消当前全选" : query ? "全选搜索结果" : "本页全部认识"}
    </UiButton>
  );

  const commitButton = (
    <UiButton onClick={markSelected} disabled={!selected.size}>
      标记 {selected.size} 个词为已认识
    </UiButton>
  );

  function wordButton(word: MockWord, compact = false) {
    const isSelected = selected.has(word.text);
    const score = scores.get(word.text) ?? 0;
    const justMarked = recentlyMarked.has(word.text);
    return (
      <button
        key={word.text}
        type="button"
        className={"wr-word-tile" + (compact ? " wr-word-tile--compact" : "") + (isSelected ? " is-selected" : "") + (justMarked ? " is-recent" : "")}
        aria-pressed={isSelected}
        onClick={() => toggleWord(word.text)}
      >
        <span className="wr-word-main">
          <strong>{word.text}</strong>
          <span>{word.meaning}</span>
        </span>
        <WordStatus score={score} selected={isSelected} />
      </button>
    );
  }

  function recognitionGridWord(word: MockWord) {
    const isSelected = selected.has(word.text);
    const score = scores.get(word.text) ?? 0;
    const isMeaningRevealed = revealedMeanings.has(word.text);
    return (
      <div key={word.text} className={"wr-word-tile wr-word-tile--recognition" + (isSelected ? " is-selected" : "")}>
        <button
          type="button"
          className="wr-word-tile-check"
          aria-label={(isSelected ? "取消认识" : "标记认识") + " " + word.text}
          aria-pressed={isSelected}
          onClick={() => toggleWord(word.text)}
        >
          <span aria-hidden="true">{isSelected ? <Check size={13} /> : null}</span>
        </button>
        <button
          type="button"
          className="wr-word-tile-content"
          aria-label={`${isMeaningRevealed ? "隐藏" : "查看"} ${word.text} 的中文意思${isSelected ? "并取消认识勾选" : ""}`}
          aria-expanded={isMeaningRevealed}
          onClick={() => toggleWordMeaning(word.text)}
        >
          <span className="wr-word-main">
            <strong>{word.text}</strong>
            {isMeaningRevealed && <span>{word.meaning}</span>}
          </span>
        </button>
        <WordStatus score={score} selected={isSelected} />
      </div>
    );
  }

  return (
    <section className="wr-prototype-page">
      <div className="wr-prototype-notice">
        <span>交互原型 · 使用虚构词条</span>
        <button type="button" onClick={resetPrototype}><RotateCcw size={15} /> 重置演示</button>
      </div>
      <PrototypeSwitcher current={variant} onChange={changeVariant} />
      <header className="wr-prototype-heading">
        <div>
          <p className="wr-eyebrow">CET4/6 词汇表 <span>·</span> 阅读自评</p>
          <h1>{copy.headline}</h1>
          <p className="wr-intro">{copy.description} 没选中的词保持原状态。</p>
        </div>
        <div className="wr-book-meta">
          <span className="wr-book-mark" aria-hidden="true">A</span>
          <span><strong>当前批次</strong><small>50 个示例词条</small></span>
        </div>
      </header>
      <div className="wr-prototype-summary">
        <div><span>本批词条</span><strong>50</strong></div>
        <div><span>当前搜索结果</span><strong>{visibleWords.length}</strong></div>
        <div><span>已选为认识</span><strong>{selected.size}</strong></div>
        <p>只模拟阅读自评：目标至少 80 分，已有更高分保留。</p>
      </div>

      {variant === "A" && (
        <section className="wr-panel wr-panel--grid" aria-label="批次网格方案">
          <div className="wr-panel-heading">
            <div><span className="wr-step">01 · 批次网格</span><h2>全页标认识，点词看意思</h2></div>
            <SearchField value={query} onChange={setQuery} />
          </div>
          <div className="wr-bulk-toolbar">
            <div><strong>{query ? "搜索结果" : "当前页"}</strong><span>点左侧方框单独勾选；点单词看释义</span></div>
            <div className="wr-action-group">{bulkButton}{commitButton}</div>
          </div>
          <div className="wr-word-grid wr-word-grid--recognition">
            {visibleWords.map(recognitionGridWord)}
            {!visibleWords.length && <p className="wr-empty">没有找到这个词。试试单词拼写或中文释义。</p>}
          </div>
        </section>
      )}

      {variant === "B" && (
        <section className="wr-panel wr-panel--search" aria-label="搜索收集方案">
          <div className="wr-search-focus">
            <div><span className="wr-step">02 · 搜索收集</span><h2>先找词，再一批标记</h2></div>
            <SearchField value={query} onChange={setQuery} large />
            <div className="wr-bulk-toolbar">
              <span>{query ? "把搜索结果加入已认识清单" : "把当前页加入已认识清单"}</span>
              {bulkButton}
            </div>
          </div>
          <div className="wr-collection-layout">
            <div className="wr-search-results">
              <div className="wr-subheading"><strong>词书搜索结果</strong><span>{visibleWords.length} 个</span></div>
              <div className="wr-word-list">
                {visibleWords.map((word) => wordButton(word, true))}
                {!visibleWords.length && <p className="wr-empty">没有找到这个词。试试单词拼写或中文释义。</p>}
              </div>
            </div>
            <aside className="wr-selection-tray" aria-label="已选认识词">
              <div className="wr-subheading"><strong>已认识清单</strong><span>{selectedWords.length}</span></div>
              {selectedWords.length
                ? <ul>{selectedWords.map((word) => <li key={word.text}>
                  <span><strong>{word.text}</strong><small>{word.meaning}</small></span>
                  <button type="button" aria-label={"从清单移除 " + word.text} onClick={() => toggleWord(word.text)}><X size={16} /></button>
                </li>)}</ul>
                : <p className="wr-tray-empty">点“本页全部认识”，再从搜索结果里移除例外。</p>}
              <div className="wr-tray-footer"><span>未加入清单的词保持原状态</span>{commitButton}</div>
            </aside>
          </div>
        </section>
      )}

      {variant === "C" && (
        <section className="wr-panel wr-panel--list" aria-label="快速清单方案">
          <div className="wr-list-header">
            <div><span className="wr-step">03 · 快速清单</span><h2>连续扫词，快速排除例外</h2></div>
            <SearchField value={query} onChange={setQuery} />
          </div>
          <div className="wr-list-toolbar">
            <span><strong>第 1 页</strong> · {visibleWords.length} 个词</span>
            <div className="wr-action-group">{bulkButton}{commitButton}</div>
          </div>
          <div className="wr-word-table">
            <div className="wr-list-progress">
              <div><span>本页阅读分已到 80</span><strong>{knownCount} / 50 个词</strong></div>
              <span className="wr-progress-track"><span style={{ width: ((knownCount / words.length) * 100) + "%" }} /></span>
            </div>
            <div className="wr-table-heading"><span>#</span><span>自评</span><span>词条</span><span>阅读状态</span></div>
            {visibleWords.map((word, index) => {
              const isSelected = selected.has(word.text);
              const score = scores.get(word.text) ?? 0;
              return (
                <button key={word.text} type="button" className={"wr-table-row" + (isSelected ? " is-selected" : "")} aria-pressed={isSelected} onClick={() => toggleWord(word.text)}>
                  <span className="wr-row-number">{String(index + 1).padStart(2, "0")}</span>
                  <span className={"wr-check-box" + (isSelected ? " is-checked" : "")}>{isSelected && <Check size={15} />}</span>
                  <span className="wr-table-word"><strong>{word.text}</strong><small>{word.meaning}</small></span>
                  <WordStatus score={score} selected={isSelected} />
                </button>
              );
            })}
            {!visibleWords.length && <p className="wr-empty">没有找到这个词。试试单词拼写或中文释义。</p>}
          </div>
          <div className="wr-list-footer"><span>未勾选的词不会被判为“不认识”</span>{commitButton}</div>
        </section>
      )}

      {message && <p className="wr-prototype-message" role="status">{message}</p>}
      <div className="wr-prototype-footnote">这是仅供交互比较的演示，所有点击只保存在当前页面内存中。</div>
    </section>
  );
}
