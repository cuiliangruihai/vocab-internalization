import { useEffect, useRef } from "react";
import { motionTokens } from "./tokens";

// Only run while the pointer moves or the surface returns to rest.
export function usePointerSurface<T extends HTMLElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const media = window.matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
    let frame = 0;
    let previousTime = 0;
    let rect: DOMRect | null = null;
    let x = 0;
    let y = 0;
    let targetX = 0;
    let targetY = 0;

    function render(time: number) {
      const dt = Math.min((time - previousTime) / 1000 || 1 / 60, 1 / 30);
      previousTime = time;
      const blend = 1 - Math.exp(-motionTokens.follow.surface * dt);
      x += (targetX - x) * blend;
      y += (targetY - y) * blend;
      element!.style.setProperty("--surface-rotate-x", `${-y * motionTokens.distance.surfaceTilt}deg`);
      element!.style.setProperty("--surface-rotate-y", `${x * motionTokens.distance.surfaceTilt}deg`);
      element!.style.setProperty("--surface-shift-x", `${x * motionTokens.distance.surfaceShift}px`);
      element!.style.setProperty("--surface-shift-y", `${y * motionTokens.distance.surfaceShift}px`);
      element!.style.setProperty("--surface-orbit-angle", `${(x - y) * motionTokens.distance.orbitSweep}deg`);
      if (Math.abs(x - targetX) + Math.abs(y - targetY) > 0.001) {
        frame = requestAnimationFrame(render);
      } else {
        frame = 0;
      }
    }

    function start() {
      if (!frame) {
        previousTime = performance.now();
        frame = requestAnimationFrame(render);
      }
    }

    function enter() {
      rect = element!.getBoundingClientRect();
    }

    function move(event: PointerEvent) {
      if (!media.matches || event.pointerType !== "mouse") return;
      rect ??= element!.getBoundingClientRect();
      targetX = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width - 0.5) * 2));
      targetY = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height - 0.5) * 2));
      element!.style.setProperty("--surface-light-x", `${(targetX + 1) * 50}%`);
      element!.style.setProperty("--surface-light-y", `${(targetY + 1) * 50}%`);
      element!.dataset.pointerActive = "true";
      start();
    }

    function leave() {
      if (!media.matches) return;
      targetX = targetY = 0;
      delete element!.dataset.pointerActive;
      rect = null;
      start();
    }

    function reset() {
      cancelAnimationFrame(frame);
      frame = 0;
      x = y = targetX = targetY = 0;
      delete element!.dataset.pointerActive;
      for (const property of ["rotate-x", "rotate-y", "shift-x", "shift-y", "light-x", "light-y", "orbit-angle"]) {
        element!.style.removeProperty(`--surface-${property}`);
      }
    }

    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    media.addEventListener("change", reset);
    return () => {
      reset();
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
      media.removeEventListener("change", reset);
    };
  }, []);

  return ref;
}
