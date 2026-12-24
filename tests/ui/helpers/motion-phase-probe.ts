import type { Page } from "@playwright/test";

type MotionPhaseEvent = { card: number; label: string; phase: string; at: number; reducedMotion: boolean };

declare global {
  interface Window { __wordCardPhaseEvents: MotionPhaseEvent[] }
}

export async function installPhaseProbe(page: Page) {
  await page.addInitScript(() => {
    const events: MotionPhaseEvent[] = [];
    const cardIds = new WeakMap<Element, number>();
    const lastPhases = new WeakMap<Element, string>();
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let nextCard = 0;
    function record(element: Element, phase: string | null) {
      if (!element.matches(".word-card-modal") || !phase || lastPhases.get(element) === phase) return;
      let card = cardIds.get(element);
      if (!card) { card = ++nextCard; cardIds.set(element, card); }
      lastPhases.set(element, phase);
      events.push({ card, label: element.getAttribute("aria-label") ?? "", phase,
        at: performance.now(), reducedMotion: preference.matches });
    }
    const observer = new MutationObserver((records) => {
      // DOM reads expose the final value for a whole batch. Walk backwards
      // through oldValue to recover each mutation and the insertion value.
      const phases = new Map<Element, string | null>();
      const pending: Array<{ element: Element; phase: string | null }> = [];
      const currentPhase = (element: Element) => phases.has(element)
        ? phases.get(element)! : element.getAttribute("data-motion-phase");
      for (const mutation of [...records].reverse()) {
        if (mutation.type === "attributes") {
          const element = mutation.target as Element;
          pending.push({ element, phase: currentPhase(element) });
          phases.set(element, mutation.oldValue);
        } else {
          for (const node of [...mutation.addedNodes].reverse()) {
            if (!(node instanceof Element)) continue;
            const cards = [
              ...(node.matches(".word-card-modal") ? [node] : []),
              ...node.querySelectorAll(".word-card-modal"),
            ];
            for (const element of cards.reverse()) pending.push({ element, phase: currentPhase(element) });
          }
        }
      }
      pending.reverse().forEach(({ element, phase }) => record(element, phase));
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-motion-phase"],
      attributeOldValue: true,
    });
    Object.defineProperty(window, "__wordCardPhaseEvents", { configurable: true, value: events });
  });
}

export async function phaseTraces(page: Page, label: string) {
  const events = await page.evaluate(() => window.__wordCardPhaseEvents);
  const traces = new Map<number, string[]>();
  for (const event of events) {
    if (event.label !== label) continue;
    const phases = traces.get(event.card) ?? [];
    phases.push(event.phase);
    traces.set(event.card, phases);
  }
  return [...traces.values()];
}
