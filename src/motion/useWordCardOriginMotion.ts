import { useLayoutEffect, useRef, type RefObject } from "react";
import { motionTokens } from "./tokens";
import "./word-card-origin.css";

type TextTrack = {
  source: HTMLElement; destination: HTMLElement; ghost: HTMLElement;
  origin: DOMRect; readSource: () => DOMRect; previousOpacity: string;
};

// Text follows its own geometry, so the expanding surface never stretches the sentence around it.
export function useWordCardOriginMotion(dialogRef: RefObject<HTMLDivElement | null>, source: HTMLElement | null | undefined,
  closing: boolean, reduce: boolean, onClosed: () => void, meaningSource?: HTMLElement | null) {
  const playClose = useRef<(() => void) | null>(null);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || reduce) return;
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
    if (!anchor) return;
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
    let animations: Animation[] = [], disposed = false, layoutFrame = 0;
    function animate(element: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      const animation = element.animate(frames, { ...timing, fill: "both" });
      animations.push(animation);
      return animation;
    }
    function play(exiting: boolean) {
      const surfaceStart = exiting ? surface.getBoundingClientRect() : anchor!.origin;
      const textStarts = tracks.map(track => exiting ? track.ghost.getBoundingClientRect() : track.origin);
      const surfaceOpacity = getComputedStyle(surface).opacity;
      const contentOpacity = content.map(element => getComputedStyle(element).opacity);
      animations.forEach(animation => animation.cancel());
      cancelAnimationFrame(layoutFrame);
      animations = [];
      const duration = exiting ? motionTokens.duration.wordCardClose : motionTokens.duration.wordCardOpen;
      const easing = `cubic-bezier(${motionTokens.easing.wordCard.join(",")})`;
      const surfaceAnimation = animate(surface, [], { duration, easing });
      const textAnimations = tracks.map(track => {
        track.ghost.style.visibility = "visible";
        track.destination.style.opacity = "0";
        return animate(track.ghost, [], { duration, easing });
      });
      let lastLayout = "";
      function syncLayout() {
        const card = dialog!.getBoundingClientRect();
        const destinations = tracks.map(track => track.destination.getBoundingClientRect());
        const ends = tracks.map(track => track.source.isConnected ? track.readSource() : track.origin);
        const bounds = [card, ...destinations, ...(exiting ? ends : [])];
        const layout = bounds.map(box => `${box.x},${box.y},${box.width},${box.height}`).join("|");
        // Replacing identical keyframes every frame interferes with native finish notifications.
        if (layout === lastLayout) return;
        lastLayout = layout;
        const transform = (box: DOMRect, end: DOMRect) => `translate(${box.left - end.left}px, ${box.top - end.top}px) scale(${box.width / end.width}, ${box.height / end.height})`;
        const finish = anchor!.source.isConnected ? anchor!.readSource() : anchor!.origin;
        (surfaceAnimation.effect as KeyframeEffect).setKeyframes([
          { transform: transform(surfaceStart, card), opacity: exiting ? surfaceOpacity : 0 },
          { transform: exiting ? transform(finish, card) : "none", opacity: exiting ? 0 : 1 },
        ]);
        tracks.forEach((track, index) => {
          const end = destinations[index];
          if (!end.width || !end.height) return;
          Object.assign(track.ghost.style, { left: `${end.left - card.left - dialog!.clientLeft}px`,
            top: `${end.top - card.top - dialog!.clientTop}px` });
          (textAnimations[index].effect as KeyframeEffect).setKeyframes([
            { transform: transform(textStarts[index], end) },
            { transform: exiting ? transform(ends[index], end) : "none" },
          ]);
        });
      }
      function followLayout() {
        if (disposed) return;
        syncLayout();
        layoutFrame = requestAnimationFrame(followLayout);
      }
      followLayout();
      content.forEach((element, index) => animate(element, [
        { opacity: exiting ? contentOpacity[index] : 0 }, { opacity: exiting ? 0 : 1 },
      ], { duration: motionTokens.duration.content, delay: exiting ? 0 : motionTokens.duration.panel,
        easing: `cubic-bezier(${motionTokens.easing.standard.join(",")})` }));
      void surfaceAnimation.finished.then(() => {
        if (disposed) return;
        cancelAnimationFrame(layoutFrame);
        syncLayout();
        if (exiting) onClosedRef.current();
        else tracks.forEach(track => {
          track.destination.style.opacity = track.previousOpacity;
          track.ghost.style.visibility = "hidden";
        });
      }).catch(() => {}); // Closing early or unmounting cancels the current movement.
    }
    playClose.current = () => play(true);
    play(false);
    return () => {
      disposed = true;
      cancelAnimationFrame(layoutFrame);
      animations.forEach(animation => animation.cancel());
      surface.remove();
      tracks.forEach(track => { track.ghost.remove(); track.destination.style.opacity = track.previousOpacity; });
      sourceOpacity.forEach((opacity, element) => { element.style.opacity = opacity; });
      dialog.classList.remove("word-card-modal--from-word");
      delete dialog.dataset.originMotion;
      playClose.current = null;
    };
  }, [dialogRef, source, meaningSource, reduce]);

  useLayoutEffect(() => {
    if (!closing || !(source || meaningSource)) return;
    if (playClose.current && !reduce) playClose.current();
    else onClosedRef.current();
  }, [closing, source, meaningSource, reduce]);
}
