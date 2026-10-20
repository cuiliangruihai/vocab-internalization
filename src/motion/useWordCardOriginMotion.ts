import { useLayoutEffect, useRef, type RefObject } from "react";
import { animate as animateValue, motionValue, type AnimationPlaybackControls } from "framer-motion";
import { motionTokens } from "./tokens";
import { motionCssEasing, motionPresets, type WordCardMotionPhase } from "./presets";
import "./word-card-origin.css";

type TextTrack = {
  source: HTMLElement; destination: HTMLElement; ghost: HTMLElement;
  origin: DOMRect; readSource: () => DOMRect; previousOpacity: string;
};

type WordCardMotionOptions = {
  dialogRef: RefObject<HTMLDivElement | null>;
  source?: HTMLElement | null;
  meaningSource?: HTMLElement | null;
  closing: boolean;
  reduce: boolean;
  onClosed: () => void;
  onPhaseChange: (phase: WordCardMotionPhase) => void;
};

// Text follows its own geometry, so the expanding surface never stretches the sentence around it.
// This hook owns the dialog animation, including cards without a measurable text origin.
export function useWordCardOriginMotion({ dialogRef, source, closing, reduce, onClosed, meaningSource,
  onPhaseChange }: WordCardMotionOptions) {
  const playClose = useRef<(() => void) | null>(null);
  const callbacks = useRef({ onClosed, onPhaseChange });
  const closingRef = useRef(closing);
  callbacks.current = { onClosed, onPhaseChange };
  closingRef.current = closing;
  const closeNotified = useRef(false);
  const previousReduce = useRef(reduce);
  const finishClose = () => {
    if (closeNotified.current) return;
    closeNotified.current = true;
    callbacks.current.onClosed();
  };

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const resumeWithoutEntrance = previousReduce.current && !reduce;
    previousReduce.current = reduce;
    if (reduce) {
      if (closingRef.current) finishClose();
      else callbacks.current.onPhaseChange("open");
      playClose.current = finishClose;
      return () => { playClose.current = null; };
    }
    if (!resumeWithoutEntrance) callbacks.current.onPhaseChange("opening");
    const tracks: TextTrack[] = [];
    function addTrack(source: HTMLElement, destination: HTMLElement, readSource: () => DOMRect, className: string) {
      const origin = readSource(), target = destination.getBoundingClientRect();
      if (!source.isConnected || !origin.width || !origin.height || !target.width || destination.getClientRects().length > 1) return;
      const ghost = document.createElement("span");
      ghost.className = className;
      ghost.setAttribute("aria-hidden", "true");
      ghost.textContent = destination.textContent;
      const style = getComputedStyle(destination);
      Object.assign(ghost.style, { font: style.font, color: style.color,
        letterSpacing: style.letterSpacing, lineHeight: `${target.height}px` });
      tracks.push({ source, destination, ghost, origin, readSource, previousOpacity: destination.style.opacity });
    }
    const heading = dialog.querySelector<HTMLElement>("h2 .pronunciation-word > span");
    if (source && heading) addTrack(source, heading, () => source.getBoundingClientRect(), "word-card-origin-word");
    // Marked fragments allow the word inside a Chinese sentence to move while the rest stays put.
    const fragments = Array.from(meaningSource?.querySelectorAll<HTMLElement>("[data-origin-meaning]") ?? []);
    const meaningSources = fragments.length ? fragments : meaningSource ? [meaningSource] : [];
    for (const destination of dialog.querySelectorAll<HTMLElement>("[data-word-card-meaning]")) {
      const text = destination.textContent?.trim();
      if (!text) continue;
      for (const candidate of meaningSources) {
        const node = candidate.firstChild, label = node?.textContent ?? "", offset = label.indexOf(text);
        if (!node || node.nodeType !== Node.TEXT_NODE || offset < 0
          || !/(^|[；;,，、/|])\s*$/.test(label.slice(0, offset))
          || !/^\s*([；;,，、/|]|$)/.test(label.slice(offset + text.length))) continue;
        const range = document.createRange();
        range.setStart(node, offset); range.setEnd(node, offset + text.length);
        if (range.getClientRects().length !== 1) continue;
        addTrack(candidate, destination, () => range.getBoundingClientRect(), "word-card-origin-meaning");
        break;
      }
    }
    const anchor = tracks.find(track => track.source === source) ?? tracks[0];
    if (!anchor) {
      let animation: Animation | undefined, disposed = false, returningTimer: ReturnType<typeof setTimeout> | undefined;
      function playFallback(exiting: boolean) {
        const opacity = getComputedStyle(dialog!).opacity;
        const transform = getComputedStyle(dialog!).transform;
        animation?.cancel();
        clearTimeout(returningTimer);
        callbacks.current.onPhaseChange(exiting ? "closing" : "opening");
        if (exiting) returningTimer = setTimeout(() => {
          if (!disposed) callbacks.current.onPhaseChange("returning");
        }, motionPresets.wordCard.handoff);
        animation = dialog!.animate([
          { opacity: exiting ? opacity : 0, transform: exiting ? transform : `translateY(${motionTokens.distance.panel}px) scale(.985)` },
          { opacity: exiting ? 0 : 1, transform: exiting ? `translateY(${motionTokens.distance.panel}px) scale(.985)` : "none" },
        ], { duration: exiting ? motionPresets.wordCard.closeDuration : motionPresets.wordCard.fallbackDuration,
          easing: motionCssEasing(motionTokens.easing.out), fill: "both" });
        void animation.finished.then(() => {
          if (disposed) return;
          if (exiting) finishClose();
          else callbacks.current.onPhaseChange("open");
        }).catch(() => {});
      }
      playClose.current = () => playFallback(true);
      if (resumeWithoutEntrance) callbacks.current.onPhaseChange("open");
      else playFallback(false);
      return () => { disposed = true; clearTimeout(returningTimer); animation?.cancel(); playClose.current = null; };
    }
    const sourceOpacity = new Map(tracks.map(track => [track.source, track.source.style.opacity]));
    sourceOpacity.forEach((_, element) => { element.style.opacity = "0"; });
    tracks.forEach(track => { track.destination.style.opacity = "0"; });
    const surface = document.createElement("div");
    surface.className = "word-card-origin-surface";
    surface.setAttribute("aria-hidden", "true");
    const style = getComputedStyle(dialog);
    Object.assign(surface.style, { background: style.backgroundColor, border: style.border,
      borderRadius: style.borderRadius, boxShadow: style.boxShadow });
    dialog.classList.add("word-card-modal--from-word");
    dialog.dataset.originMotion = "true";
    const content = Array.from(dialog.children) as HTMLElement[];
    dialog.prepend(surface);
    tracks.forEach(track => dialog.append(track.ghost));
    let animations: Animation[] = [], controls: AnimationPlaybackControls[] = [];
    let disposed = false, layoutFrame = 0, returningTimer: ReturnType<typeof setTimeout> | undefined;
    let exiting = false, revision = 0, opened = resumeWithoutEntrance;
    const surfaceProgress = motionValue(resumeWithoutEntrance ? 1 : 0);
    const textProgress = tracks.map(() => motionValue(resumeWithoutEntrance ? 1 : 0));
    let card = dialog.getBoundingClientRect();
    let destinations = tracks.map(track => track.destination.getBoundingClientRect());
    let origins = tracks.map(track => track.origin);
    const sourceSurface = meaningSource?.closest<HTMLElement>(".practice-answer-option")
      ?? source?.closest<HTMLElement>(".studio-mode-card, .studio-today-panel, .ui-card");
    let surfaceOrigin = sourceSurface?.getBoundingClientRect() ?? anchor.origin;
    function draw() {
      layoutFrame = 0;
      if (disposed || !card.width || !card.height) return;
      const transform = (origin: DOMRect, end: DOMRect, progress: number) => {
        const remaining = 1 - progress;
        return `translate(${(origin.left - end.left) * remaining}px, ${(origin.top - end.top) * remaining}px) scale(${1 + (origin.width / end.width - 1) * remaining}, ${1 + (origin.height / end.height - 1) * remaining})`;
      };
      const p = surfaceProgress.get();
      surface.style.transform = transform(surfaceOrigin, card, p);
      surface.style.opacity = String(Math.max(0, Math.min(1, p * 3)));
      tracks.forEach((track, index) => {
        const end = destinations[index];
        if (!end.width || !end.height) return;
        track.ghost.style.transform = transform(origins[index], end, textProgress[index].get());
      });
    }
    function queueDraw() {
      if (!layoutFrame && !disposed) layoutFrame = requestAnimationFrame(draw);
    }
    function measure() {
      if (disposed) return;
      card = dialog!.getBoundingClientRect();
      destinations = tracks.map(track => track.destination.getBoundingClientRect());
      const borderLeft = dialog!.clientLeft, borderTop = dialog!.clientTop;
      if (exiting) {
        origins = tracks.map(track => track.source.isConnected ? track.readSource() : track.origin);
        surfaceOrigin = sourceSurface?.isConnected ? sourceSurface.getBoundingClientRect() : anchor!.origin;
      }
      // Read geometry together before writing styles. Reading clientLeft/Top
      // after each moving transform forces synchronous style work every frame.
      tracks.forEach((track, index) => {
        const end = destinations[index];
        Object.assign(track.ghost.style, {
          left: `${end.left - card.left - borderLeft}px`,
          top: `${end.top - card.top - borderTop}px`,
        });
      });
      draw();
    }
    const unsubscribe = [surfaceProgress, ...textProgress].map(progress => progress.on("change", queueDraw));
    if (import.meta.env.DEV) Object.defineProperty(dialog, "wordCardOriginMotion", { configurable: true, value: {
      seek: (progress: number) => {
        revision++;
        controls.forEach(control => control.stop());
        measure();
        [surfaceProgress, ...textProgress].forEach(value => value.jump(Math.max(0, Math.min(1, progress))));
        tracks.forEach(track => { track.destination.style.opacity = "0"; track.ghost.style.visibility = "visible"; });
        draw();
      },
      resume: () => play(false),
    } });
    const observer = new ResizeObserver(measure);
    observer.observe(dialog);
    content.forEach(element => observer.observe(element));
    tracks.forEach(track => observer.observe(track.destination));
    window.addEventListener("resize", measure);
    dialog.addEventListener("scroll", measure, true);
    function play(close: boolean) {
      const operation = ++revision;
      exiting = close;
      clearTimeout(returningTimer);
      // MotionValues retain their current velocity when their target reverses.
      const velocities = [surfaceProgress, ...textProgress].map(progress => progress.getVelocity());
      controls.forEach(control => control.stop());
      const contentOpacity = content.map(element => getComputedStyle(element).opacity);
      animations.forEach(animation => animation.cancel());
      tracks.forEach(track => { track.ghost.style.visibility = "visible"; track.destination.style.opacity = "0"; });
      measure();
      callbacks.current.onPhaseChange(close ? "closing" : "opening");
      if (close) returningTimer = setTimeout(() => {
        if (!disposed && operation === revision) callbacks.current.onPhaseChange("returning");
      }, motionPresets.wordCard.handoff);
      const duration = close ? motionPresets.wordCard.closeDuration : motionPresets.wordCard.openDuration;
      controls = [surfaceProgress, ...textProgress].map((progress, index) => animateValue(progress, close ? 0 : 1, {
        type: "spring", duration: duration / 1000, bounce: 0, velocity: velocities[index],
        delay: close ? 0 : (index === 1 ? 0 : motionPresets.wordCard.follow) / 1000,
      }));
      animations = content.map((element, index) => element.animate([
        { opacity: close ? contentOpacity[index] : 0 }, { opacity: close ? 0 : 1 },
      ], { duration: motionPresets.wordCard.contentDuration, delay: close ? 0 : motionPresets.wordCard.contentDelay,
        easing: motionCssEasing(motionPresets.wordCard.contentEase), fill: "both" }));
      if (!close) void Promise.all(animations.map(animation => animation.finished)).then(() => {
        if (!disposed && operation === revision && !opened) callbacks.current.onPhaseChange("readable");
      }).catch(() => {});
      void Promise.all([
        ...controls.map(control => control.finished),
        ...animations.map(animation => animation.finished),
      ]).then(() => {
        if (disposed || operation !== revision) return;
        measure();
        if (close) finishClose();
        else {
          opened = true;
          tracks.forEach(track => { track.destination.style.opacity = track.previousOpacity; track.ghost.style.visibility = "hidden"; });
          callbacks.current.onPhaseChange("open");
        }
      }).catch(() => {});
    }
    playClose.current = () => play(true);
    if (resumeWithoutEntrance) {
      draw();
      tracks.forEach(track => { track.destination.style.opacity = track.previousOpacity; track.ghost.style.visibility = "hidden"; });
      callbacks.current.onPhaseChange("open");
    } else play(false);
    return () => {
      disposed = true; revision++;
      clearTimeout(returningTimer);
      cancelAnimationFrame(layoutFrame);
      controls.forEach(control => control.stop());
      animations.forEach(animation => animation.cancel());
      unsubscribe.forEach(stop => stop());
      observer.disconnect();
      window.removeEventListener("resize", measure);
      dialog.removeEventListener("scroll", measure, true);
      surface.remove();
      tracks.forEach(track => { track.ghost.remove(); track.destination.style.opacity = track.previousOpacity; });
      sourceOpacity.forEach((opacity, element) => { element.style.opacity = opacity; });
      dialog.classList.remove("word-card-modal--from-word");
      delete (dialog as HTMLDivElement & { wordCardOriginMotion?: unknown }).wordCardOriginMotion;
      delete dialog.dataset.originMotion;
      playClose.current = null;
    };
  }, [dialogRef, source, meaningSource, reduce]);

  useLayoutEffect(() => {
    if (!closing) return;
    if (playClose.current) playClose.current();
    else finishClose();
  }, [closing, source, meaningSource, reduce]);
}
