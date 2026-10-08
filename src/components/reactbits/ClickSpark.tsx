// Adapted from React Bits, Copyright (c) 2026 David Haz. See LICENSE.md.
// A viewport overlay also receives clicks from portals; it sleeps between bursts.
import { useEffect, useRef } from "react";
import { useMotionPreference } from "../../motion/useMotionPreference";
import { motionTokens } from "../../motion/tokens";
import "./ClickSpark.css";

type Spark = { x: number; y: number; angle: number; startTime: number };

export default function ClickSpark() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduce = useMotionPreference();

  useEffect(() => {
    if (reduce) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let frame = 0;
    let sparks: Spark[] = [];
    let width = 0;
    let height = 0;
    let ratio = 1;
    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      ratio = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(2_000_000 / (width * height)));
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const clear = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      sparks = [];
      ctx.clearRect(0, 0, width, height);
      canvas.dataset.active = "false";
    };
    const draw = (now: number) => {
      ctx.clearRect(0, 0, width, height);
      sparks = sparks.filter((spark) => now - spark.startTime < motionTokens.duration.spark);
      ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--studio-green").trim();
      ctx.lineWidth = 1.5;
      for (const spark of sparks) {
        const t = (now - spark.startTime) / motionTokens.duration.spark;
        const eased = t * (2 - t);
        const distance = eased * 18;
        const length = 8 * (1 - eased);
        ctx.globalAlpha = 1 - t;
        ctx.beginPath();
        ctx.moveTo(spark.x + distance * Math.cos(spark.angle), spark.y + distance * Math.sin(spark.angle));
        ctx.lineTo(spark.x + (distance + length) * Math.cos(spark.angle), spark.y + (distance + length) * Math.sin(spark.angle));
        ctx.stroke();
      }
      if (sparks.length) frame = requestAnimationFrame(draw);
      else clear();
    };
    const click = (event: MouseEvent) => {
      const control = event.target instanceof Element
        ? event.target.closest<HTMLElement>("button, a, summary, [role='button'], .heatmap-cell, .daily-chart-hit-target, .studio-items-row")
        : null;
      if (!control || control.matches(":disabled, [aria-disabled='true']") || document.hidden) return;
      const rect = control.getBoundingClientRect();
      const x = event.detail ? event.clientX : rect.left + rect.width / 2;
      const y = event.detail ? event.clientY : rect.top + rect.height / 2;
      const now = performance.now();
      sparks.push(...Array.from({ length: 8 }, (_, i) => ({ x, y, angle: 2 * Math.PI * i / 8, startTime: now })));
      sparks = sparks.slice(-128);
      canvas.dataset.active = "true";
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const visibility = () => { if (document.hidden) clear(); };
    resize();
    document.addEventListener("click", click, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("resize", resize);
    return () => {
      clear();
      document.removeEventListener("click", click, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("resize", resize);
    };
  }, [reduce]);

  return reduce ? null : <canvas ref={canvasRef} className="studio-click-sparks" aria-hidden="true" />;
}
