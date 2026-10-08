import { useEffect, useRef, useState } from "react";
import { animate, motion } from "framer-motion";
import { AnimatedNumber } from "../../motion/AnimatedNumber";
import { useMotionPreference } from "../../motion/useMotionPreference";
import { motionTokens } from "../../motion/tokens";

import "./editorial-assets.css";

type ProgressProps = { value: number; max?: number; label: string; compact?: boolean; indeterminate?: boolean; valueText?: string; scaleSegments?: number[] };
export type ScoreChange = { id: string; from: number; to: number };
const clamp = (value: number) => Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));

export function FoldProgress({ value, max = 100, label, compact = false, indeterminate = false, valueText, scaleSegments }: ProgressProps) {
  const reduce = useMotionPreference();
  const hasTarget = Number.isFinite(max) && max > 0;
  const percent = hasTarget ? clamp(value / max * 100) : 0;
  const previousPercent = useRef(percent);
  const foldDirection = percent > previousPercent.current ? -1 : 1;
  const changed = percent !== previousPercent.current;
  const travelTiming = { duration: reduce ? 0 : motionTokens.duration.number / 1000,
    ease: motionTokens.easing.out };
  const axisLabel = indeterminate ? "准备中" : !hasTarget ? "尚无目标" : percent === 100 ? "完成 ✓" : "";
  const segments = scaleSegments?.map((segment) => Number.isFinite(segment) ? Math.max(0, segment) : 0);
  const segmentTotal = segments?.reduce((total, segment) => total + segment, 0) ?? 0;
  const scaleMarks: Array<{ position: number; major: boolean }> = [];
  if (segments) {
    scaleMarks.push({ position: 0, major: true });
    if (segmentTotal > 0) {
      let elapsed = 0;
      for (const segment of segments) {
        if (segment / segmentTotal >= .04) {
          for (let step = 1; step < 4; step += 1) {
            scaleMarks.push({ position: (elapsed + segment * step / 4) / segmentTotal * 100, major: false });
          }
        }
        elapsed += segment;
        scaleMarks.push({ position: elapsed / segmentTotal * 100, major: true });
      }
    } else {
      scaleMarks.push({ position: 100, major: true });
    }
  }
  useEffect(() => { previousPercent.current = percent; }, [percent]);
  return <div className={`ed-fold ${compact ? "ed-fold--compact" : ""}${scaleSegments ? " ed-fold--weighted" : ""}`} data-empty={percent === 0}
    role="progressbar" aria-label={label} aria-valuemin={indeterminate || !hasTarget ? undefined : 0}
    aria-valuemax={indeterminate || !hasTarget ? undefined : max} aria-valuenow={indeterminate || !hasTarget ? undefined : percent * max / 100}
    aria-valuetext={indeterminate ? "正在准备，进度未知" : !hasTarget ? "尚无目标" : valueText ?? `${Math.round(percent)}%`}>
    <div className="ed-fold-rule" aria-hidden="true">{segments
      ? scaleMarks.map((mark, index) => <i key={index} data-major={mark.major} style={{ left: `${mark.position}%` }} />)
      : Array.from({ length: 21 }, (_, i) => <i key={i} data-major={i % 5 === 0} />)}</div>
    <div className="ed-fold-bed" aria-hidden="true">
      {indeterminate ? <span className="ed-fold-wait" /> : <motion.div className="ed-fold-ink" initial={false}
        animate={{ scaleX: percent / 100 }} transition={travelTiming}>
        <span className="ed-fold-seams" />
      </motion.div>}
      {!indeterminate && percent > 0 && <motion.span className="ed-fold-edge" style={{ width: `min(14px, ${percent}%)` }} initial={false} animate={{ left: `${percent}%` }}
        transition={{ duration: reduce ? 0 : motionTokens.duration.number / 1000, ease: motionTokens.easing.out }}>
        <motion.i key={percent} initial={reduce || !changed ? false : { rotateY: foldDirection * 65 }} animate={{ rotateY: 0 }}
          transition={{ duration: reduce ? 0 : motionTokens.duration.number / 1000, ease: motionTokens.easing.out }} />
      </motion.span>}
    </div>
    {!compact && <div className="ed-axis"><span>0</span>{axisLabel && <span>{axisLabel}</span>}<span>{hasTarget ? max : "—"}</span></div>}
  </div>;
}

export function ScoreRuler({ value, label = "阅读识别", threshold = 80, compact = false, change, changeDelay = 0 }: {
  value: number; label?: string; threshold?: number; compact?: boolean; change?: ScoreChange; changeDelay?: number;
}) {
  const reduce = useMotionPreference();
  const score = clamp(value);
  const thresholdValue = clamp(threshold);
  const from = clamp(change?.from ?? score);
  const delta = change ? score - from : null;
  const deltaText = delta === null ? "" : delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : "±0";
  const [visualScore, setVisualScore] = useState(from);
  const [moving, setMoving] = useState(Boolean(change && from !== score && !reduce));
  const previous = useRef(from);
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    if (!change || reduce || from === score) {
      setVisualScore(score);
      setMoving(false);
      return;
    }
    setVisualScore(from);
    setMoving(true);
    const animation = animate(from, score, {
      duration: motionTokens.duration.number / 1000, delay: changeDelay / 1000, ease: motionTokens.easing.out,
      onUpdate: setVisualScore, onComplete: () => setMoving(false),
    });
    return () => animation.stop();
  }, [change?.id, from, score, reduce, changeDelay]);
  const shownScore = change && !reduce ? visualScore : score;
  useEffect(() => {
    if (previous.current < thresholdValue && shownScore >= thresholdValue) setStamp(n => n + 1);
    previous.current = shownScore;
  }, [shownScore, thresholdValue]);
  return <div className={`ed-ruler${compact ? " ed-ruler--compact" : ""}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}
    data-score-motion={moving ? "running" : "finished"}
    data-visual-score={Math.round(shownScore)}
    aria-valuetext={`${score} 分，${thresholdValue} 分为掌握门槛${change ? `，本次${delta === 0 ? "未变化" : delta! > 0 ? `增加 ${delta} 分` : `减少 ${Math.abs(delta!)} 分`}` : ""}`}>
    <div className="ed-ruler-caption"><span>{label}</span><div className="ed-ruler-value">
      {change && <motion.span key={change.id} className="ed-ruler-delta" data-direction={delta! > 0 ? "up" : delta! < 0 ? "down" : "same"}
        role="status" aria-label={`${label}本次${delta === 0 ? "未变化" : delta! > 0 ? `增加 ${delta} 分` : `减少 ${Math.abs(delta!)} 分`}`}
        initial={reduce ? false : { opacity: 0, y: motionTokens.distance.content }} animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduce ? 0 : motionTokens.duration.slow / 1000, delay: reduce ? 0 : changeDelay / 1000, ease: motionTokens.easing.out }}>
        本次 {deltaText}
      </motion.span>}
      <strong>{change ? <><span className="sr-only">{score}</span><span aria-hidden="true">{Math.round(shownScore)}</span></> : <AnimatedNumber value={score} />}<small> / 100</small></strong>
    </div></div>
    <div className="ed-ruler-scale" aria-hidden="true">
      {change && delta !== 0 && <span className="ed-ruler-change-range" data-direction={delta! > 0 ? "up" : "down"}
        style={{ left: `${Math.min(from, shownScore)}%`, width: `${Math.abs(shownScore - from)}%` }} />}
      {Array.from({ length: 51 }, (_, i) => <i key={i} data-major={i % 5 === 0} data-filled={i * 2 <= shownScore && shownScore > 0} />)}
      <motion.span className="ed-ruler-cursor" initial={false} animate={{ left: `${shownScore}%` }} transition={{ duration: reduce || change ? 0 : motionTokens.duration.slow / 1000, ease: motionTokens.easing.out }}><span>▼</span></motion.span>
      <span className="ed-ruler-threshold" data-threshold={thresholdValue} style={{ left: `${thresholdValue}%` }} />
    </div>
    <div className="ed-axis"><span>0</span><span>{thresholdValue} 分 · 掌握门槛</span><span>100</span></div>
    <div className="ed-mastery-slot" aria-live="polite">
      {shownScore >= thresholdValue && <motion.span key={stamp} className="ed-stamp" initial={reduce || stamp === 0 ? false : { scale: 1.7, rotate: -18, opacity: 0 }} animate={{ scale: 1, rotate: -7, opacity: 1 }} transition={{ duration: reduce ? 0 : motionTokens.duration.slow / 1000 }}>{label === "阅读识别" ? "阅读掌握" : "达到门槛"} ✓</motion.span>}
    </div>
  </div>;
}

export function TwinProgress({ included, mastered, total }: { included: number; mastered: number; total: number }) {
  const cleanIncluded = Math.min(Math.max(0, Number.isFinite(included) ? included : 0), Math.max(0, Number.isFinite(total) ? total : 0));
  const cleanMastered = Math.min(Math.max(0, Number.isFinite(mastered) ? mastered : 0), cleanIncluded);
  return <div className="ed-twin">
    <div className="ed-twin-row"><div><span>已纳入学习</span><strong>{cleanIncluded}<small> / {Math.max(0, Number.isFinite(total) ? total : 0)}</small></strong></div><FoldProgress label="纳入比例" value={cleanIncluded} max={total} compact /></div>
    <div className="ed-twin-row ed-twin-row--mastered"><div><span>阅读掌握</span><strong>{cleanMastered}<small> / {Math.max(0, Number.isFinite(total) ? total : 0)}</small></strong></div><FoldProgress label="阅读掌握比例" value={cleanMastered} max={total} compact /></div>
    <p>同一词表，同一分母。掌握条目包含在已纳入条目中。</p>
  </div>;
}
