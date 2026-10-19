import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useMotionPreference } from "../../motion/useMotionPreference";
import { createProgressScene, type ProgressScene } from "./cube/scene";
import "./practice-progress-frame.css";

export function PracticeProgressFrame({ value, max, paused = false, label = "本轮练习完成度", children, className = "", onSettled }: {
  value: number; max: number; paused?: boolean; label?: string; children?: ReactNode; className?: string; onSettled?: (value: number) => void;
}) {
  const reduce = useMotionPreference();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ProgressScene | null>(null);
  const resume = useRef<{ value: number; max: number; reduce: boolean } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [visualValue, setVisualValue] = useState(value);
  const previousMax = useRef(max);
  const settledCallback = useRef(onSettled);
  settledCallback.current = onSettled;
  const current = Math.min(Math.max(0, Number.isFinite(value) ? value : 0), Math.max(0, max));
  useLayoutEffect(() => {
    if (!paused || reduce || max !== previousMax.current) setVisualValue(current);
    previousMax.current = max;
  }, [current, max, paused, reduce]);
  const latest = useRef(visualValue);
  latest.current = visualValue;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(() => {
      const width = Math.round(root.clientWidth), height = Math.round(root.clientHeight);
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.width || !size.height || max <= 0) return;
    const contextLost = (event: Event) => { event.preventDefault(); setFailed(true); };
    canvas.addEventListener("webglcontextlost", contextLost);
    try {
      const previous = resume.current;
      // Question reflow can rebuild the track while the cube is still rolling.
      const resumeValue = previous?.max === max && previous.reduce === reduce ? previous.value : undefined;
      engine.current = createProgressScene(canvas, size.width, size.height, max, latest.current, reduce, resumeValue,
        (settled) => settledCallback.current?.(settled));
      setFailed(false);
    } catch (error) {
      console.error("Practice progress scene failed", error);
      setFailed(true);
    }
    return () => {
      canvas.removeEventListener("webglcontextlost", contextLost);
      if (engine.current) resume.current = { value: engine.current.getValue(), max, reduce };
      engine.current?.destroy(); engine.current = null;
    };
  }, [size.width, size.height, max, reduce]);
  useEffect(() => { engine.current?.setValue(visualValue); }, [visualValue]);
  useEffect(() => {
    if (!paused && (failed || max <= 0)) settledCallback.current?.(current);
  }, [current, failed, max, paused]);
  return <div ref={rootRef} className={`practice-progress-frame ${className}`} style={{ "--practice-frame-stable-height": `${size.height}px` } as CSSProperties} data-fallback={failed || max <= 0}>
    <div className="practice-progress-frame-status" role="progressbar" aria-label={label}
      aria-valuemin={max > 0 ? 0 : undefined} aria-valuemax={max > 0 ? max : undefined}
      aria-valuenow={max > 0 ? current : undefined} aria-valuetext={max > 0 ? `${current} / ${max} 项已完成` : "尚无目标"}>
      <span>本轮完成</span><span>{current} / {Math.max(0, max)}</span>
    </div>
    <canvas ref={canvasRef} className="practice-progress-frame-canvas" aria-hidden="true" />
    <div className="practice-progress-frame-content">{children}</div>
    {failed && <span className="practice-progress-frame-fallback">三维场景暂不可用</span>}
  </div>;
}
