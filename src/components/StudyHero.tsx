import { Component, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { motion } from "framer-motion";
import { motionTokens } from "../motion/tokens";
import { useMotionPreference } from "../motion/useMotionPreference";
import WakeSlider from "./reactbits/WakeSlider";
import { LetterAssembly } from "./editorial/LetterAssembly";

export class VisualEffectBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback ?? null : this.props.children; }
}

export function StudyHero({ onPlan }: { onPlan: () => void }) {
  const [tension, setTension] = useState(32);
  const reduce = useMotionPreference();
  return <section className="studio-editorial-hero" aria-labelledby="studio-editorial-title">
    <div className="studio-editorial-copy">
      <p className="studio-editorial-overline">ENGLISH INTO MEMORY <span>VOL. 01</span></p>
      <h1 id="studio-editorial-title"><motion.span initial={reduce ? false : { opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduce ? 0 : motionTokens.duration.headline / 1000, ease: motionTokens.easing.out }}>Learn it.</motion.span><br />
        <motion.em initial={reduce ? false : { opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduce ? 0 : motionTokens.duration.headline / 1000, delay: reduce ? 0 : motionTokens.stagger.content / 1000, ease: motionTokens.easing.out }}>Keep it.</motion.em></h1>
      <p className="studio-editorial-tagline">今天，把英语<br />变成自己的。</p>
      <button type="button" className="studio-editorial-plan" onClick={onPlan}>查看学习计划 <ArrowUpRight size={18} /></button>
    </div>
    <div className="studio-editorial-art">
      <div className="learning-letter-stage">
        <span className="learning-art-caption">READ. RECALL. RETAIN.</span>
        <motion.span className="learning-letter-paper learning-letter-paper--r" aria-hidden="true" animate={{ rotate: reduce ? 0 : -4 - tension / 25, y: reduce ? 0 : tension / 10 }} transition={{ type: "spring", ...motionTokens.spring.surface }}>r<small>01</small></motion.span>
        <motion.span className="learning-letter-paper learning-letter-paper--e" aria-hidden="true" animate={{ rotate: reduce ? 0 : tension / 32 }} transition={{ type: "spring", ...motionTokens.spring.surface }}>e<small>02</small></motion.span>
        <LetterAssembly tension={tension} playOnce />
      </div>
      <div className="studio-editorial-tension"><div><label id="letter-tension-label">字形张力</label><output>{tension}%</output></div>
        <WakeSlider value={tension} onChange={setTension} bars={38} height={36} restHeight={6} gap={3}
          fillColor="var(--ed-ink, #202020)" crestColor="var(--ed-muted, #5c5c5c)" trackColor="var(--ed-rule, #d8d8d4)" ariaLabel="字形张力" />
      </div>
    </div>
    <div className="studio-editorial-divider" aria-hidden="true" />
  </section>;
}
