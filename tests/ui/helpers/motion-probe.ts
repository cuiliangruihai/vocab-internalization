import type { Locator, Page } from "@playwright/test";

export type AnswerMotionSample = {
  inputAt: number;
  firstFeedbackAt?: number;
  firstFeedbackKind?: string;
  readableAt?: number;
};
type CloseMotionSample = { inputAt: number; operableAt?: number };

declare global {
  interface Window {
    wordCardMotionProbe: {
      answer?: AnswerMotionSample;
      close?: CloseMotionSample;
      readable: (dialog: Element) => boolean;
      armAnswer: (button: Element, word: string) => void;
      armClose: (button: Element, nextWord: string) => void;
    };
  }
}

// Sampling runs in the browser clock. Playwright's scrolling and actionability
// waits happen before the captured input event, so they are excluded from latency.
export async function installWordCardMotionProbe(page: Page) {
  await page.addInitScript(() => {
    function visible(element: Element | null, minimumOpacity = .01): boolean {
      if (!(element instanceof HTMLElement) || !element.getClientRects().length) return false;
      let opacity = 1;
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility !== "visible") return false;
        opacity *= Number(style.opacity);
      }
      return opacity >= minimumOpacity;
    }
    function readable(dialog: Element): boolean {
      const phase = dialog.getAttribute("data-motion-phase");
      if (phase !== "readable" && phase !== "open") return false;
      const sections = ["header", "body", "footer"].map(section => dialog.querySelector(`.word-card-modal-${section}`));
      if (!sections.every(section => visible(section, .99))) return false;
      const meanings = [...dialog.querySelectorAll("[data-word-card-meaning]")];
      const title = dialog.querySelector("h2 .pronunciation-word > span");
      if (!meanings.length || !title) return false;
      const ghosts = [...dialog.querySelectorAll(".word-card-origin-word, .word-card-origin-meaning")];
      // Origin text may still travel after the body fade finishes. It must have
      // a visible, matching ghost rather than silently disappearing from view.
      const textVisible = (text: Element) => visible(text, .99) || ghosts.some(ghost =>
        ghost.textContent === text.textContent && ghost.getAttribute("aria-hidden") === "true" && visible(ghost, .99));
      const footerButton = dialog.querySelector<HTMLButtonElement>(".word-card-modal-footer button");
      return [title, ...meanings].every(textVisible)
        && Boolean(footerButton && !footerButton.disabled && visible(footerButton, .99));
    }
    const probe: Window["wordCardMotionProbe"] = {
      readable,
      armAnswer(button, word) {
        button.addEventListener("click", () => {
          const sample: AnswerMotionSample = { inputAt: performance.now() };
          probe.answer = sample;
          let readableFrames = 0;
          function sampleFrame() {
            const dialog = [...document.querySelectorAll('[role="dialog"]')]
              .find(element => element.getAttribute("aria-label") === `${word}单词卡`);
            if (sample.firstFeedbackAt === undefined) {
              const feedback = [
                ["submitting_status", document.querySelector(".practice-submit-status")],
                ["answer_confirmation", document.querySelector(".practice-answer-option.is-correct, .practice-answer-option.is-incorrect")],
                ["word_card_content", dialog?.querySelector(".word-card-modal-header") ?? null],
              ] as const;
              const first = feedback.find(([, element]) => visible(element));
              if (first) { sample.firstFeedbackAt = performance.now(); sample.firstFeedbackKind = first[0]; }
            }
            readableFrames = dialog && readable(dialog) ? readableFrames + 1 : 0;
            if (readableFrames >= 2) { sample.readableAt = performance.now(); return; }
            if (performance.now() - sample.inputAt < 10000) requestAnimationFrame(sampleFrame);
          }
          requestAnimationFrame(sampleFrame);
        }, { capture: true, once: true });
      },
      armClose(button, nextWord) {
        button.addEventListener("click", () => {
          const sample: CloseMotionSample = { inputAt: performance.now() };
          probe.close = sample;
          function sampleFrame() {
            const prompt = document.querySelector(".practice-prompt .pronunciation-word");
            const answer = document.querySelector<HTMLButtonElement>(".practice-answer-option:not(:disabled)");
            const root = document.getElementById("root");
            if (!document.querySelector('[role="dialog"]') && !root?.inert
              && prompt?.textContent?.trim() === nextWord && answer && visible(answer, .99)
              && getComputedStyle(answer).pointerEvents !== "none"
              && document.querySelector(".practice-panel")?.getAttribute("aria-busy") === "false") {
              sample.operableAt = performance.now();
              return;
            }
            if (performance.now() - sample.inputAt < 10000) requestAnimationFrame(sampleFrame);
          }
          requestAnimationFrame(sampleFrame);
        }, { capture: true, once: true });
      },
    };
    window.wordCardMotionProbe = probe;
  });
}

export async function measureWordCardAnswer(page: Page, answer: Locator, word: string): Promise<AnswerMotionSample> {
  await answer.evaluate((element, word) => window.wordCardMotionProbe.armAnswer(element, word), word);
  await answer.click();
  await page.waitForFunction(() => window.wordCardMotionProbe.answer?.readableAt !== undefined, undefined, { timeout: 10000 });
  return page.evaluate(() => window.wordCardMotionProbe.answer!);
}

export async function measureWordCardClose(page: Page, button: Locator, nextWord: string): Promise<CloseMotionSample> {
  await button.evaluate((element, word) => window.wordCardMotionProbe.armClose(element, word), nextWord);
  await button.click();
  await page.waitForFunction(() => window.wordCardMotionProbe.close?.operableAt !== undefined, undefined, { timeout: 10000 });
  return page.evaluate(() => window.wordCardMotionProbe.close!);
}

export async function waitForWordCardReadable(page: Page) {
  await page.waitForFunction(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return dialog && window.wordCardMotionProbe.readable(dialog);
  });
}

export function latencySummary(samples: number[]) {
  const ordered = [...samples].sort((left, right) => left - right);
  const round = (value: number) => Math.round(value * 100) / 100;
  return { samples: samples.length, p50_ms: round(ordered[Math.floor(ordered.length / 2)]),
    p95_ms: round(ordered[Math.ceil(ordered.length * .95) - 1]), max_ms: round(ordered[ordered.length - 1]) };
}
