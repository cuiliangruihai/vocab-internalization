import { useLayoutEffect, useRef } from "react";
import { useMotionValue } from "framer-motion";

// Measure layout width on resize, without React renders or per-frame layout reads.
export function useElementWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const width = useMotionValue(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    width.set(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      width.set(entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  return { ref, width };
}
