// Disposable, single-direction motion prototype. Fictional practice data; no API or persistence.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, Check, CircleAlert, RotateCcw, X } from "lucide-react";
import { PronunciationWord } from "../components/PronunciationWord";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { MotionSystemProvider } from "../motion/MotionSystemProvider";
import "../styles.css";
import "../motion/motion.css";
import "../studio.css";
import "../studio-controls.css";
import "../editorial-studio.css";
import "./practice-word-card-origin.prototype.css";

const word = "riotous";
const options = ["对不起；抱歉", "暴乱的；喧闹的", "有毒的", "无法测量的；无限的"];
const previewItem = { ...createWordCardPreview({ text: word, meaning_zh: options[1], phonetic: "/ˈraɪətəs/",
  example_sentence: "The room was filled with riotous laughter.", example_translation: "房间里充满了喧闹的笑声。" }), skills: { reading: 36 } };

function OriginCard({ source, onClose }: { source: HTMLElement; onClose: () => void }) {
  return <WordCardModal item={previewItem} originElement={source} onClose={onClose} closeLabel="收回单词卡"
    scoreChanges={[{ id: "origin-preview", skill: "reading", from: 24, to: 36 }]} />;
}

function Prototype() {
  const source = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  function answer(index: number) { setSelected(index); setOpen(true); }
  useEffect(() => {
    if (open) return;
    function keyboard(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      if ((event.key === "Enter" || event.key === " ") && document.activeElement === document.body) { event.preventDefault(); answer(-1); }
      if (["1", "2", "3", "4"].includes(event.key)) { event.preventDefault(); answer(Number(event.key) - 1); }
    }
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [open]);
  return <MotionSystemProvider><main className="studio-root origin-prototype-root">
    <aside className="origin-prototype-note"><span>动效原型 · 示例题目</span><span>选择一个答案，看卡片从单词展开</span></aside>
    <section className="practice-page origin-prototype-page">
      <a className="origin-prototype-back" href="/"><ArrowLeft size={18} />返回</a>
      <ProgressMeter rolling rollingPaused={open} label="本轮练习完成度" value={selected === 1 ? 1 : 0} max={50} />
      <div className="origin-prototype-actions"><button type="button" disabled>← 上一题</button><button type="button" onClick={() => setSelected(null)}><RotateCcw size={16} />重新试</button></div>
      <div ref={source} className="origin-prototype-prompt" >
        <PronunciationWord word={word} playing={false} loading={false} disabled={false} onPlay={() => setOpen(true)} />
      </div>
      <div className="origin-prototype-options">{options.map((option, index) => <button key={option} type="button"
        className={`practice-answer-option ${selected === null ? "" : index === 1 ? "is-correct" : index === selected ? "is-incorrect" : "is-muted"}`}
        onClick={() => answer(index)}><kbd>{index + 1}</kbd><span>{option}</span>{selected !== null && index === 1 && <Check size={18} />}{selected === index && index !== 1 && <X size={18} />}</button>)}
        <button type="button" className="practice-answer-option" onClick={() => answer(-1)}><kbd>Enter / Space</kbd><CircleAlert size={18} /><span>不知道</span></button>
      </div>
      <p className="origin-prototype-result" role="status">{selected === null ? "" : selected === 1 ? "答对了。点击任意选项可再次播放展开。" : "正确释义是「暴乱的；喧闹的」。可以再次选择，重看动效。"}</p>
    </section>
    {open && source.current && <OriginCard source={source.current.querySelector<HTMLElement>(".pronunciation-word > span")!} onClose={() => setOpen(false)} />}
  </main></MotionSystemProvider>;
}

createRoot(document.getElementById("root")!).render(<Prototype />);
