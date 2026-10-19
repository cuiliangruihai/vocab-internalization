import { useLayoutEffect, useRef } from "react";
import { motionTokens } from "./tokens";

export function AnimatedNumber({ value, suffix = "" }: { value: number; suffix?: string }) {
  const displayRef = useRef<HTMLSpanElement>(null);
  // A mounted number already represents confirmed data. Only later changes count.
  const previousValue = useRef(value);

  useLayoutEffect(() => {
    const element = displayRef.current;
    if (!element) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const from = previousValue.current;
    const started = performance.now();
    const finish = () => {
      cancelAnimationFrame(frame);
      element.textContent = `${value}${suffix}`;
      previousValue.current = value;
    };
    function render(time: number) {
      const progress = Math.min(1, (time - started) / motionTokens.duration.number);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = Math.round(from + (value - from) * eased);
      element!.textContent = `${next}${suffix}`;
      previousValue.current = next;
      if (progress < 1) frame = requestAnimationFrame(render);
    }
    if (media.matches || from === value) finish();
    else {
      element.textContent = `${from}${suffix}`;
      frame = requestAnimationFrame(render);
    }
    media.addEventListener("change", finish);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("change", finish);
    };
  }, [value, suffix]);

  return <><span className="sr-only">{value}{suffix}</span><span ref={displayRef} aria-hidden="true">{value}{suffix}</span></>;
}
