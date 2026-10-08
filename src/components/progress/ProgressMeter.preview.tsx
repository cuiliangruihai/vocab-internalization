import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ScoreRuler } from "../editorial/EditorialProgress";
import { ProgressMeter } from "./ProgressMeter";
import { MotionSystemProvider } from "../../motion/MotionSystemProvider";
import { AnimatedNumber } from "../../motion/AnimatedNumber";
import { PracticeProgressFrame } from "./PracticeProgressFrame";
import WakeSlider from "../reactbits/WakeSlider";
import "../../styles.css";
import "./progress-preview.css";
import "../../editorial-studio.css";
import "../../motion/motion.css";

function CubeStudy() {
  const [steps, setSteps] = useState(0);
  return <article className="progress-cube-study" id="cube-frame">
    <div><span>05 / 3D PRACTICE TRACK</span><strong>{steps} / 50</strong></div>
    <h2>沿界面四周翻滚一圈</h2>
    <p>同一个三维场景中的地面、立方体与接触阴影。</p>
    <PracticeProgressFrame value={steps} max={50} label="滚动完成度演示">
      <div className="progress-cube-demo-question"><h3>riotous</h3><p>暴乱的；喧闹的</p>
        <span>题目和选项保持固定，立方体沿外框前进。</span></div>
    </PracticeProgressFrame>
    <div className="progress-preview-controls">
      <button type="button" onClick={() => setSteps(n => Math.min(50, n + 1))} disabled={steps === 50}>完成一词</button>
      <button type="button" onClick={() => setSteps(50)}>完成本轮</button>
      <button type="button" onClick={() => setSteps(0)}>回到起点</button>
    </div>
  </article>;
}

function ProgressAssetPreview() {
  const [value, setValue] = useState(36);
  return <MotionSystemProvider><main className="progress-preview studio-root">
    <header><p>LEXICON / MOTION ASSETS 01</p><h1>每一步，都看得见。</h1><span>拖动刻度，或切换状态。这里使用与项目页面相同的组件。</span></header>
    <div className="progress-preview-controls">
      <WakeSlider value={value} onChange={setValue} bars={44} height={42} restHeight={7} fillColor="#202020" trackColor="#d2d2d2" crestColor="#777777" ariaLabel="演示进度" />
      <div>{[0, 12, 36, 80, 100].map(step => <button key={step} type="button" aria-pressed={value === step} onClick={() => setValue(step)}>{step === 100 ? "完成" : `${step}%`}</button>)}</div>
    </div>
    <section className="progress-preview-grid">
      <article><div><span>01 / FOLD</span><strong><AnimatedNumber value={value} suffix="%" /></strong></div><h2>条带展开</h2><p>练习完成度 · 今日条目</p><ProgressMeter label="条带展开演示" value={value} /><small>条带前缘随数值展开与收回。</small></article>
      <article><div><span>02 / CALIBRATED</span><strong><AnimatedNumber value={value} /></strong></div><h2>掌握刻度</h2><p>单词能力</p><ScoreRuler label="阅读识别" value={value} /><small>游标随分数移动，跨过 80 分时出现掌握印章。</small></article>
      <article><div><span>03 / TWO DEPTHS</span><strong><AnimatedNumber value={value} suffix="%" /></strong></div><h2>学习与掌握</h2><p>词表进度 · 试卷词汇</p><ProgressMeter label="多层进度演示" value={value} secondaryValue={value * .3} variant="layered" valueText={`已纳入 ${value}%，阅读掌握 ${(value * .3).toFixed(1)}%`} /><small><i className="progress-swatch progress-swatch--included" /> 已纳入 <i className="progress-swatch progress-swatch--mastered" /> 已掌握</small></article>
      <article><div><span>04 / WAITING</span><strong>…</strong></div><h2>正在准备</h2><p>后台解析 · 暂无百分比</p><ProgressMeter label="后台处理中" value={0} indeterminate /><small>独立的不确定进度，保持诚实的状态表达。</small></article>
      <CubeStudy />
    </section>
    <footer><ProgressMeter label="暂无目标演示" value={0} max={0} compact /><span>暂无目标与零进度使用空轨道，系统减少动效时即时更新。</span></footer>
  </main></MotionSystemProvider>;
}

const previewRoot = document.getElementById("progress-assets");
if (previewRoot) createRoot(previewRoot).render(<ProgressAssetPreview />);
