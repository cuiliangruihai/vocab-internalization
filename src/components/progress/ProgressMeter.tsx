import { FoldProgress } from "../editorial/EditorialProgress";
import { lazy, Suspense } from "react";
const LazyPracticeProgressFrame = lazy(() => import("./PracticeProgressFrame").then(({ PracticeProgressFrame }) => ({ default: PracticeProgressFrame })));
import "./progress.css";

export type ProgressMeterProps = {
  label: string;
  value: number;
  max?: number;
  variant?: "rail" | "segmented" | "layered";
  /** A subset of value, measured against the same maximum. */
  secondaryValue?: number;
  secondaryLabel?: string;
  valueText?: string;
  threshold?: number;
  compact?: boolean;
  indeterminate?: boolean;
  /** Compatibility entry point for the three-dimensional practice frame. */
  rolling?: boolean;
  /** Keep the cube in place while a word card covers practice. */
  rollingPaused?: boolean;
  /** Relative sizes of the categories shown under this meter. */
  scaleSegments?: number[];
  className?: string;
};
const clean = (n: number) => Number.isFinite(n) ? Math.max(0, n) : 0;

/** Completion and subset assets share a denominator; ability scores use ScoreRuler. */
export function ProgressMeter({ label, value, max = 100, variant = "rail", secondaryValue = 0, secondaryLabel = "阅读掌握",
  valueText, compact = false, indeterminate = false, rolling = false, rollingPaused = false, scaleSegments, className = "" }: ProgressMeterProps) {
  const ceiling = clean(max);
  const current = Math.min(ceiling, clean(value));
  const subset = Math.min(current, clean(secondaryValue));
  const text = valueText ?? `${current} / ${ceiling}${ceiling > 0 && current === ceiling ? "，已完成" : ""}`;
  if (rolling) return <Suspense fallback={<FoldProgress label={label} value={current} max={ceiling} compact={compact} />}><LazyPracticeProgressFrame value={current} max={ceiling} paused={rollingPaused} label={label} className={className} /></Suspense>;
  return <div className={`progress-meter progress-meter--${variant} ${className}`.trim()}>
    {variant === "layered" && <div className="progress-meter__row-label"><span>已纳入学习</span><span>{current} / {ceiling}</span></div>}
    <FoldProgress label={label} value={current} max={ceiling} valueText={text} compact={compact} indeterminate={indeterminate} scaleSegments={scaleSegments} />
    {variant === "layered" && <div className="progress-meter__mastered">
      <div className="progress-meter__row-label"><span>{secondaryLabel}</span><span>{subset} / {ceiling}</span></div>
      <FoldProgress label={`${label} · ${secondaryLabel}`} value={subset} max={ceiling} compact={compact} indeterminate={indeterminate} />
    </div>}
  </div>;
}
