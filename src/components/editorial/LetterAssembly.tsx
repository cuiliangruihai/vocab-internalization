import { useEffect, useId, useState } from "react";
import { motion, useMotionValue, useSpring } from "framer-motion";
import { motionTokens } from "../../motion/tokens";
import { useMotionPreference } from "../../motion/useMotionPreference";

import "./editorial-assets.css";

// Original vector typography asset. Strips assemble into a letter and open under input.
let homepageAssemblyPlayed = false;

export function LetterAssembly({ tension = 32, playOnce = false }: { tension?: number; playOnce?: boolean }) {
  const id = useId().replace(/:/g, "");
  const reduce = useMotionPreference();
  const [assembly, setAssembly] = useState(0);
  const [playOnMount] = useState(() => !playOnce || !homepageAssemblyPlayed);
  useEffect(() => {
    if (playOnce) homepageAssemblyPlayed = true;
  }, [playOnce]);
  const x = useMotionValue(0);
  const rotation = useSpring(x, motionTokens.spring.navigation);
  const strips = Array.from({ length: 11 }, (_, i) => i);
  const motionTiming = { duration: reduce ? 0 : motionTokens.duration.headline / 1000, ease: motionTokens.easing.out };
  return <button type="button" className="ed-letter" aria-label="重新组装字母 a"
    onClick={() => setAssembly(n => n + 1)}
    onPointerMove={event => {
      if (reduce || event.pointerType === "touch") return;
      const box = event.currentTarget.getBoundingClientRect();
      x.set(((event.clientX - box.left) / box.width - .5) * 9);
    }} onPointerLeave={() => x.set(0)}>
    <motion.svg viewBox="0 0 600 600" aria-hidden="true" style={{ rotate: reduce ? 0 : rotation }}>
      <defs>{strips.map(i => <clipPath key={i} id={`${id}-${i}`}><rect x="0" y={72 + i * 42} width="600" height="40" /></clipPath>)}</defs>
      <g className="ed-letter-guides"><path d="M60 72H540M60 534H540M90 50V550M510 50V550" /><circle cx="90" cy="72" r="4" /><circle cx="510" cy="534" r="4" /></g>
      {strips.map(i => <motion.g key={`${assembly}-${i}`} clipPath={`url(#${id}-${i})`}
        initial={reduce || (!playOnMount && assembly === 0) ? false : { x: (i % 2 ? 1 : -1) * (95 + i * 8), opacity: 0 }}
        animate={{ x: reduce ? 0 : Math.sin(i * .85) * tension * .55, y: reduce ? 0 : (i - 5) * tension * .055, opacity: 1 }}
        transition={{ ...motionTiming, delay: reduce ? 0 : i * motionTokens.stagger.content / 1000 }}>
        <text x="105" y="510" fontFamily="Georgia, 'Times New Roman', serif" fontStyle="italic" fontSize="580" letterSpacing="-40" fill="currentColor">a</text>
      </motion.g>)}
      <text x="63" y="579" className="ed-vector-label">a / ASSEMBLY NO. 01</text><text x="496" y="579" className="ed-vector-label">↗</text>
    </motion.svg>
  </button>;
}
