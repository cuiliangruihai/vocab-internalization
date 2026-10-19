// Approved single visual direction, three interactive scenes. Disposable prototype; all data is in memory.
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "framer-motion";
import { ArrowDown, ArrowLeft, ArrowRight, Check, RotateCcw, Volume2, X } from "lucide-react";
import { AnimatedNumber } from "../../motion/AnimatedNumber";
import { motionCssVariables, motionTokens } from "../../motion/tokens";
import { motionPresets, motionSeconds } from "../../motion/presets";
import { useMotionPreference } from "../../motion/useMotionPreference";
import WakeSlider from "../reactbits/WakeSlider";
import { LetterAssembly } from "./LetterAssembly.prototype";
import { FoldProgress, ScoreRuler, TwinProgress } from "./EditorialProgress.prototype";
import "./editorial-prototype.css";

type Scene = "home" | "practice" | "assets";
type Result = "idle" | "pending" | "correct" | "wrong" | "failed";
const scenes: { key: Scene; label: string; number: string }[] = [{ key: "home", label: "今日学习", number: "01" }, { key: "practice", label: "练习与词卡", number: "02" }, { key: "assets", label: "进度资产", number: "03" }];
const questions = [
  { word: "reverse", phonetic: "/rɪˈvɜːrs/", meaning: "相反的；逆转；倒车", options: ["复发；重现；循环", "食物", "相反的；逆转；倒车", "态度"], correct: 2, sentence: "The car went into reverse.", translation: "汽车倒退了。" },
  { word: "enroll", phonetic: "/ɪnˈroʊl/", meaning: "登记；注册；使加入", options: ["登记；注册；使加入", "租赁；租金", "威胁；恐吓", "逻辑；推理"], correct: 0, sentence: "I enrolled in an English course.", translation: "我报名参加了一门英语课程。" },
  { word: "threaten", phonetic: "/ˈθretn/", meaning: "威胁；恐吓", options: ["团结；统一", "集成电路", "诽谤；损害名誉", "威胁；恐吓"], correct: 3, sentence: "He threatened to leave.", translation: "他威胁要离开。" },
  { word: "logically", phonetic: "/ˈlɑːdʒɪkli/", meaning: "合乎逻辑地", options: ["突然地", "合乎逻辑地", "缓慢地", "向后地"], correct: 1, sentence: "Think logically about the problem.", translation: "合乎逻辑地思考这个问题。" },
  { word: "rental", phonetic: "/ˈrentl/", meaning: "租赁；租金；出租的", options: ["登记；注册", "能力；才能", "租赁；租金；出租的", "重复；循环"], correct: 2, sentence: "The rental includes insurance.", translation: "租金包含保险。" },
];
const seconds = (name: keyof typeof motionTokens.duration) => motionTokens.duration[name] / 1000;
const sceneMotion = { hidden: { opacity: 0, y: 6 }, shown: { opacity: 1, y: 0 }, exit: { opacity: 0 } };

function NeutralSlider({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return <WakeSlider value={value} onChange={onChange} bars={48} height={52} restHeight={10} gap={3}
    fillColor="#202020" trackColor="#d5d5d5" crestColor="#777777" ariaLabel={label} />;
}

function HomeScene({ go, modal, setModal }: { go: (scene: Scene) => void; modal: boolean; setModal: (open: boolean) => void }) {
  const [tension, setTension] = useState(32);
  const [focusedWord, setFocusedWord] = useState<typeof questions[number] | undefined>();
  const closeModal = useRef(() => setModal(false)).current;
  return <LayoutGroup id="ed-home"><main className="ed-home" inert={modal}>
    <section className="ed-hero">
      <div className="ed-hero-copy"><p className="ed-eyebrow">ENGLISH, INTO MEMORY. <span>VOL. 01</span></p>
        <h1>Make it<br /><em>yours.</em></h1>
        <p className="ed-hero-chinese">今天，把英语<br />变成自己的。</p>
        <button className="ed-text-link" onClick={() => go("practice")}>开始今天的练习 <ArrowRight size={22} /></button>
      </div>
      <div className="ed-hero-study"><LetterAssembly tension={tension} />
        <div className="ed-tension"><div><span>字形张力</span><output>{tension}%</output></div><NeutralSlider value={tension} onChange={setTension} label="字形张力" /></div>
      </div>
      <div className="ed-hero-foot"><span>词语，经过练习，成为记忆。</span><span>向下查看今日安排 <ArrowDown size={14} /></span></div>
    </section>
    <section className="ed-today"><div className="ed-section-label"><span>01 / YOUR DAILY SESSION</span><span>示例安排</span></div>
      <div className="ed-today-grid"><div><h2>今天的每一步。</h2><p>新学与复习，接着上一次继续。</p></div>
        <div className="ed-today-count"><strong>36<small> / 50</small></strong><span>本轮已完成</span></div>
        <button className="ed-button ed-button--ink" onClick={() => go("practice")}>继续练习 <ArrowRight size={20} /></button>
      </div>
      <FoldProgress value={36} max={50} label="首页本轮完成度示例" />
    </section>
    <section className="ed-word-index"><div className="ed-section-label"><span>02 / WORDS IN CONTEXT</span><span>即将遇见</span></div>
      {questions.slice(0, 3).map((q, i) => <motion.button key={q.word} layoutId={`word-card-${q.word}`} className="ed-index-row" aria-label={`查看 ${q.word} 单词卡`} style={{ visibility: modal && focusedWord?.word === q.word ? "hidden" : "visible" }} onClick={() => { setFocusedWord(q); setModal(true); }}><span className="ed-index-number">0{i + 1}</span><motion.strong layoutId={`word-title-${q.word}`}>{q.word}</motion.strong><span>{q.meaning}</span><ArrowRight size={20} /></motion.button>)}
    </section>
  </main><AnimatePresence>{modal && focusedWord && <WordDialog question={focusedWord} score={60} onClose={closeModal} />}</AnimatePresence></LayoutGroup>;
}

function WordDialog({ question, score, onClose }: { question: typeof questions[number]; score: number; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const reduce = useMotionPreference();
  const [audioState, setAudioState] = useState("");
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key !== "Tab") return;
      const controls = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button, a[href], input, [tabindex='0']") ?? [])];
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => { document.removeEventListener("keydown", keyboard); document.body.style.overflow = previousOverflow; window.speechSynthesis?.cancel(); previous?.focus({ preventScroll: true }); };
  }, [onClose]);
  const speak = () => {
    if (!("speechSynthesis" in window)) { setAudioState("此浏览器不支持朗读"); return; }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(question.word);
    utterance.lang = "en-US";
    utterance.onstart = () => setAudioState("正在朗读");
    utterance.onend = () => setAudioState("朗读结束");
    utterance.onerror = () => setAudioState("朗读不可用，可再次尝试");
    setAudioState("准备朗读"); window.speechSynthesis.speak(utterance);
  };
  return <motion.div className="ed-dialog-backdrop" initial={{ backgroundColor: "rgba(0,0,0,0)" }} animate={{ backgroundColor: "rgba(0,0,0,.26)" }} exit={{ backgroundColor: "rgba(0,0,0,0)" }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <motion.div ref={dialogRef} layoutId={`word-card-${question.word}`} className="ed-word-dialog" role="dialog" aria-modal="true" aria-labelledby="ed-dialog-title"
      transition={{ duration: reduce ? 0 : seconds("slow"), ease: motionTokens.easing.out }}>
      <header><div><span className="ed-eyebrow">WORD IN FOCUS</span><motion.h2 layoutId={`word-title-${question.word}`} id="ed-dialog-title">{question.word}</motion.h2></div><button ref={closeRef} className="ed-icon-button" aria-label="关闭单词卡" onClick={onClose}><X /></button></header>
      <div className="ed-dialog-body"><div className="ed-pronunciation"><span>{question.phonetic}</span><button className="ed-text-link" onClick={speak}><Volume2 size={17} />朗读</button></div><span className="ed-audio-status" role="status">{audioState}</span>
        <section className="ed-definition"><span className="ed-eyebrow">01 / 释义</span><p>{question.meaning}</p></section>
        <section className="ed-example"><span className="ed-eyebrow">02 / 例句</span><p>{question.sentence}</p><span>{question.translation}</span></section>
        <ScoreRuler value={score} />
        <details className="ed-details"><summary>更多 <span>＋</span></summary><p>练习形式：阅读识别</p><p>来源：示例词表</p><p>这里展示能力分数，和本轮完成度分别计算。</p></details>
      </div>
      <footer><button className="ed-button ed-button--ink" onClick={onClose}>回到练习 <ArrowRight size={20} /></button></footer>
    </motion.div>
  </motion.div>;
}

function PracticeScene({ modal, setModal }: { modal: boolean; setModal: (open: boolean) => void }) {
  const [index, setIndex] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [scores, setScores] = useState([60, 36, 72, 12, 48]);
  const [result, setResult] = useState<Result>("idle");
  const [selected, setSelected] = useState(-1);
  const [failNext, setFailNext] = useState(false);
  const busy = useRef(false);
  const deducted = useRef(new Set<number>());
  const timer = useRef<number | undefined>(undefined);
  const reduce = useMotionPreference();
  const done = completed === questions.length;
  const question = questions[index];
  useEffect(() => () => { window.clearTimeout(timer.current); }, []);
  const closeModal = useRef(() => setModal(false)).current;
  const answer = (choice: number) => {
    if (busy.current || result === "correct" || result === "wrong" || done || modal) return;
    busy.current = true; setSelected(choice); setResult("pending");
    const fail = failNext; setFailNext(false);
    timer.current = window.setTimeout(() => {
      busy.current = false;
      if (fail) { setResult("failed"); return; }
      const correct = choice === question.correct;
      setResult(correct ? "correct" : "wrong");
      if (correct) { setCompleted(n => n + 1); setScores(values => values.map((s, i) => i === index ? Math.min(100, s + 12) : s)); }
      else if (!deducted.current.has(index)) {
        deducted.current.add(index);
        setScores(values => values.map((s, i) => i === index ? Math.max(0, s - 12) : s));
      }
    }, motionTokens.duration.semantic);
  };
  const next = () => {
    if (busy.current || result !== "correct") return;
    setIndex(n => Math.min(questions.length - 1, n + 1)); setResult("idle"); setSelected(-1);
  };
  const retry = () => { setResult("idle"); setSelected(-1); };
  const reset = () => { window.clearTimeout(timer.current); busy.current = false; deducted.current.clear(); setIndex(0); setCompleted(0); setResult("idle"); setSelected(-1); setScores([60, 36, 72, 12, 48]); setFailNext(false); };
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (modal || done || /INPUT|TEXTAREA|BUTTON|SUMMARY/.test((event.target as HTMLElement).tagName)) return;
      const n = Number(event.key);
      if (n >= 1 && n <= 4) { event.preventDefault(); answer(n - 1); }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  });
  return <LayoutGroup id="ed-practice"><main className="ed-practice" inert={modal}>
    <div className="ed-page-intro"><span className="ed-eyebrow">02 / PRACTICE</span><button className="ed-text-link" onClick={reset}><RotateCcw size={16} />重新开始</button></div>
    <div className="ed-practice-heading"><h1>让词义，<br /><em>留下来。</em></h1><div className="ed-round-count"><strong><AnimatedNumber value={completed} /><small> / {questions.length}</small></strong><span>阅读识别 · 本轮完成</span></div></div>
    <FoldProgress value={completed} max={questions.length} label="练习本轮完成度" />
    {done ? <section className="ed-completion"><p className="ed-eyebrow">SESSION COMPLETE</p><div className="ed-completion-word" aria-label="完成">{"YOURS.".split("").map((letter, i) => <motion.span key={i} initial={reduce ? false : { y: i % 2 ? 100 : -100, rotate: i % 2 ? 18 : -18, opacity: 0 }} animate={{ y: 0, rotate: 0, opacity: 1 }} transition={{ duration: reduce ? 0 : motionSeconds(motionPresets.completion.duration), delay: reduce ? 0 : motionSeconds(i * motionPresets.completion.stagger), ease: motionPresets.completion.ease }}>{letter}</motion.span>)}</div><h2>这轮的每一步，都完成了。</h2><p>5 项练习目标已答对。能力分数仍独立记录。</p><button className="ed-button ed-button--ink" onClick={reset}>再体验一轮 <ArrowRight size={20} /></button></section> : <div className="ed-practice-grid">
      <section className="ed-question"><div className="ed-question-label"><span>选择正确释义</span><span>0{index + 1}</span></div>
        <AnimatePresence mode="wait"><motion.div key={question.word} initial={reduce ? false : { y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -8, opacity: 0 }} transition={{ duration: reduce ? 0 : seconds("content") }}><h2>{question.word}</h2><span className="ed-phonetic">{question.phonetic}</span></motion.div></AnimatePresence>
        <div className="ed-options">{question.options.map((option, i) => <button key={i} className="ed-option" data-state={selected === i ? result : "idle"} disabled={result === "pending" || result === "correct" || result === "wrong"} onClick={() => answer(i)}><span className="ed-option-key">{i + 1}</span><span>{option}</span><span className="ed-option-mark">{selected === i && result === "correct" ? <Check size={20} /> : selected === i && result === "wrong" ? <X size={20} /> : <ArrowRight size={18} />}</span></button>)}</div>
        <button className="ed-unknown ed-text-link" disabled={result === "pending" || result === "correct" || result === "wrong"} onClick={() => answer(-1)}>还不知道 <ArrowRight size={16} /></button>
        <div className="ed-answer-status" role="status" aria-live="polite"><AnimatePresence mode="wait"><motion.div key={result} initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: reduce ? 0 : seconds("fast") }}>
          {result === "idle" && <span>点击释义，或按数字 1–4。</span>}
          {result === "pending" && <span>正在确认答案…</span>}
          {result === "correct" && <><strong>答对了。<span>本轮进度已更新。</span></strong><button className="ed-button ed-button--ink" onClick={next}>下一项 <ArrowRight size={18} /></button></>}
          {result === "wrong" && <><strong>再认识一次。<span>正确释义：{question.meaning}</span></strong><button className="ed-text-link" onClick={retry}>再试一次 <RotateCcw size={16} /></button></>}
          {result === "failed" && <><strong>这次提交失败。<span>进度没有变化，你的选择还在。</span></strong><button className="ed-button ed-button--ink" onClick={() => answer(selected)}>重试提交 <ArrowRight size={18} /></button></>}
        </motion.div></AnimatePresence></div>
      </section>
      <aside className="ed-practice-aside"><p className="ed-eyebrow">KEEP THE CONTEXT.</p>
        <motion.button layoutId={`word-card-${question.word}`} className="ed-source-card" onClick={() => setModal(true)} style={{ visibility: modal ? "hidden" : "visible" }} aria-label={`打开 ${question.word} 单词卡`}>
          <span className="ed-card-top">词语档案 <span>↗</span></span><motion.h3 layoutId={`word-title-${question.word}`}>{question.word}</motion.h3><span className="ed-card-definition">发音、释义与例句</span><span className="ed-card-foot">示例词表 <ArrowRight size={18} /></span>
        </motion.button>
        <ScoreRuler value={scores[index]} />
        <div className="ed-demo-tools"><span>演示控制</span><button aria-pressed={failNext} disabled={result === "pending"} onClick={() => setFailNext(v => !v)}>{failNext ? "下一次会模拟失败 ✓" : "模拟下一次提交失败"}</button></div>
      </aside>
    </div>}
  </main><AnimatePresence>{modal && <WordDialog question={question} score={scores[index]} onClose={closeModal} />}</AnimatePresence></LayoutGroup>;
}

function AssetsScene() {
  const [value, setValue] = useState(36);
  const [special, setSpecial] = useState<"normal" | "empty" | "waiting">("normal");
  const change = (next: number) => { setSpecial("normal"); setValue(next); };
  return <main className="ed-assets"><div className="ed-page-intro"><span className="ed-eyebrow">03 / MOTION ASSETS</span><span>真实数值，不同表达。</span></div>
    <div className="ed-assets-heading"><h1>Progress,<br /><em>in motion.</em></h1><p>展开、推进、抵达。<br />每次变化，都有来由。</p></div>
    <section className="ed-assets-control"><div className="ed-control-heading"><span>拖动，观察变化</span><strong><AnimatedNumber value={value} suffix="%" /></strong></div><NeutralSlider value={value} onChange={change} label="资产演示进度" />
      <div className="ed-presets">{[0, 12, 36, 79, 80, 100].map(n => <button key={n} aria-pressed={value === n && special === "normal"} onClick={() => change(n)}>{n}%</button>)}<button aria-pressed={special === "empty"} onClick={() => setSpecial("empty")}>无目标</button><button aria-pressed={special === "waiting"} onClick={() => setSpecial("waiting")}>准备中</button></div>
    </section>
    <section className="ed-asset-row ed-asset-row--fold"><div className="ed-asset-description"><span className="ed-eyebrow">01 / UNFOLD</span><h2>每一步，展开。</h2><p>本轮完成度 · 今日条目</p></div><div className="ed-asset-demo"><div className="ed-asset-value"><strong>{special === "waiting" ? "…" : special === "empty" ? "—" : <AnimatedNumber value={value} suffix="%" />}</strong><span>{special === "waiting" ? "正在准备" : special === "empty" ? "尚无目标" : "完成度"}</span></div><FoldProgress value={value} max={special === "empty" ? 0 : 100} indeterminate={special === "waiting"} label="条带完成度演示" /><p className="ed-asset-note">折痕保留节奏，前缘随数据推进。回退也清晰可见。</p></div></section>
    <section className="ed-asset-row"><div className="ed-asset-description"><span className="ed-eyebrow">02 / A MEASURE OF MASTERY</span><h2>一步步，靠近。</h2><p>能力分数 · 80 分门槛</p></div><div className="ed-asset-demo"><ScoreRuler value={value} /><p className="ed-asset-note">游标推动刻度。试试从 79 到 80，或从 80 回退。</p></div></section>
    <section className="ed-asset-row"><div className="ed-asset-description"><span className="ed-eyebrow">03 / TWO READINGS</span><h2>学习，与掌握。</h2><p>同一词表的两项数据</p></div><div className="ed-asset-demo"><TwinProgress included={value} mastered={Math.floor(value * .4)} total={special === "empty" ? 0 : 100} /></div></section>
    <section className="ed-asset-colophon"><span>动效是数值变化的反馈。</span><p>0 保持空轨道。没有目标就显示“尚无目标”。<br />系统开启减少动态效果时，保留图形、状态和准确数值。</p></section>
  </main>;
}

function EditorialPrototype() {
  const initial = new URLSearchParams(window.location.search).get("scene");
  const [scene, setScene] = useState<Scene>(initial === "practice" || initial === "assets" ? initial : "home");
  const [modal, setModal] = useState(false);
  const reduce = useMotionPreference();
  const go = (next: Scene) => {
    if (modal) return;
    const url = new URL(window.location.href); url.searchParams.set("scene", next); window.history.pushState({}, "", url);
    setScene(next); window.scrollTo({ top: 0, behavior: "instant" });
  };
  useEffect(() => {
    const pop = () => { const next = new URLSearchParams(window.location.search).get("scene"); setScene(next === "practice" || next === "assets" ? next : "home"); setModal(false); };
    window.addEventListener("popstate", pop); return () => window.removeEventListener("popstate", pop);
  }, []);
  return <MotionConfig reducedMotion={reduce ? "always" : "never"}><div className="ed-root" style={motionCssVariables as CSSProperties}>
    <header className="ed-header" inert={modal}><button className="ed-brand" onClick={() => go("home")} aria-label="Lexicon 样例首页"><span>l.</span><strong>lexicon</strong></button><nav aria-label="样例导航">{scenes.map(item => <button key={item.key} aria-current={scene === item.key ? "page" : undefined} onClick={() => go(item.key)}><small>{item.number}</small>{item.label}<span className="ed-nav-rule" /></button>)}</nav><a className="ed-app-link" href="/">回到应用 <ArrowRight size={15} /></a></header>
    <div className="ed-preview-label" inert={modal}><span>设计样例 / 示例数据</span><span>所有练习操作仅用于本页演示</span></div>
    <AnimatePresence mode="wait"><motion.div key={scene} variants={sceneMotion} initial={reduce ? false : "hidden"} animate="shown" exit="exit" transition={{ duration: reduce ? 0 : seconds("content"), ease: motionTokens.easing.out }}>
      {scene === "home" ? <HomeScene go={go} modal={modal} setModal={setModal} /> : scene === "practice" ? <PracticeScene modal={modal} setModal={setModal} /> : <AssetsScene />}
    </motion.div></AnimatePresence>
    <footer className="ed-footer" inert={modal}><span>LEXICON / 字母与学习</span><span>一套排版，同一种运动节奏。</span></footer>
    {import.meta.env.DEV && <aside className="ed-prototype-dock" inert={modal} aria-label="设计样例切换"><button aria-label="上一个样例" onClick={() => go(scenes[(scenes.findIndex(s => s.key === scene) + 2) % 3].key)}><ArrowLeft size={15} /></button><span>{scenes.find(s => s.key === scene)?.number} / {scenes.find(s => s.key === scene)?.label}</span><button aria-label="下一个样例" onClick={() => go(scenes[(scenes.findIndex(s => s.key === scene) + 1) % 3].key)}><ArrowRight size={15} /></button></aside>}
  </div></MotionConfig>;
}

const root = document.getElementById("editorial-prototype");
if (root) createRoot(root).render(<EditorialPrototype />);
