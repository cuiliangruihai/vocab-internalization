import { motionTokens } from "./tokens";

// Durations stay in milliseconds across CSS, native animations and Motion presets.
export const motionSeconds = (duration: number) => duration / 1000;
export const motionCssEasing = (easing: readonly number[]) => `cubic-bezier(${easing.join(",")})`;

export const motionPresets = {
  navigation: {
    enterDuration: motionTokens.duration.routeEnter,
    exitDuration: motionTokens.duration.routeExit,
    ease: motionTokens.easing.out,
  },
  wordCard: {
    openDuration: motionTokens.duration.wordCardOpen,
    closeDuration: motionTokens.duration.wordCardClose,
    fallbackDuration: motionTokens.duration.modal,
    contentDelay: motionTokens.duration.wordCardContentDelay,
    contentDuration: motionTokens.duration.wordCardContent,
    handoff: motionTokens.duration.wordCardHandoff,
    follow: motionTokens.duration.wordCardFollow,
    ease: motionTokens.easing.wordCard,
    contentEase: motionTokens.easing.standard,
  },
  score: {
    duration: motionTokens.duration.score,
    ease: motionTokens.easing.out,
  },
  completion: {
    duration: motionTokens.duration.headline,
    stagger: motionTokens.stagger.content,
    ease: motionTokens.easing.out,
  },
} as const;

export type WordCardMotionPhase = "opening" | "readable" | "open" | "closing" | "returning";
