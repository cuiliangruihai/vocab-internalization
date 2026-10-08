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
        transition={{ duration: reduce ? 0 : motionTokens.duration.headline / 1000, ease: motionTokens.easing.out }}>Make it</motion.span><br />
        <motion.em initial={reduce ? false : { opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduce ? 0 : motionTokens.duration.headline / 1000, delay: reduce ? 0 : motionTokens.stagger.content / 1000, ease: motionTokens.easing.out }}>yours.</motion.em></h1>
      <p className="studio-editorial-tagline">今天，把英语<br />变成自己的。</p>
      <button type="button" className="studio-editorial-plan" onClick={onPlan}>查看学习计划 <ArrowUpRight size={18} /></button>
    </div>
    <div className="studio-editorial-art">
      <LetterAssembly tension={tension} />
      <div className="studio-editorial-tension"><div><label id="letter-tension-label">字形张力</label><output>{tension}%</output></div>
        <WakeSlider value={tension} onChange={setTension} bars={38} height={42} restHeight={7} gap={3}
          fillColor="#202020" crestColor="#777777" trackColor="#d2d2d2" ariaLabel="字形张力" />
      </div>
    </div>
    <div className="studio-editorial-divider" aria-hidden="true" />
  </section>;
}
