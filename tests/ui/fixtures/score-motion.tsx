import { Profiler, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ScoreRuler, type ScoreChange } from "../../../src/components/editorial/EditorialProgress";

function ScoreMotionFixture() {
  const [scenario, setScenario] = useState<{ value: number; change?: ScoreChange; ready: boolean }>({ value: 84, ready: true });
  const [mounted, setMounted] = useState(true);
  const sequence = useRef(0);
  const commits = useRef(0);
  const showChange = (from: number, to: number, ready = true) => {
    sequence.current += 1;
    setScenario({ value: to, change: { id: String(sequence.current), from, to }, ready });
    setMounted(true);
  };
  return <>
    <div>
      <button onClick={() => showChange(0, 72, false)}>准备 0 到 72</button>
      <button onClick={() => showChange(72, 84, false)}>准备 72 到 84</button>
      <button onClick={() => showChange(84, 72)}>回退到 72</button>
      <button onClick={() => setScenario(current => ({ ...current, ready: true }))}>开始计分</button>
      <button onClick={() => setScenario(current => ({ ...current, ready: false }))}>暂停计分</button>
      <button onClick={() => { commits.current = 0; document.querySelector("output")!.textContent = "0"; }}>清空提交记录</button>
      <button onClick={() => setMounted(false)}>移除刻度</button>
    </div>
    <output aria-label="React 提交次数">0</output>
    {mounted && <Profiler id="score-ruler" onRender={() => {
      commits.current += 1;
      document.querySelector("output")!.textContent = String(commits.current);
    }}>
      <ScoreRuler value={scenario.value} change={scenario.change} changeReady={scenario.ready} />
    </Profiler>}
  </>;
}

createRoot(document.getElementById("score-motion-fixture")!).render(<ScoreMotionFixture />);
