import { motionTokens } from "./tokens";

// Durations stay in milliseconds across CSS, native animations and Motion presets.
export const motionSeconds = (duration: number) => duration / 1000;
export const motionCssEasing = (easing: readonly number[]) => `cubic-bezier(${easing.join(",")})`;

const wordCard = {
  openDuration: motionTokens.duration.wordCardOpen,
  closeDuration: motionTokens.duration.wordCardClose,
  fallbackDuration: motionTokens.duration.modal,
  contentDelay: motionTokens.duration.wordCardContentDelay,
  contentDuration: motionTokens.duration.wordCardContent,
  handoff: motionTokens.duration.wordCardHandoff,
  follow: motionTokens.duration.wordCardFollow,
  ease: motionTokens.easing.wordCard,
  contentEase: motionTokens.easing.standard,
} as const;

export const motionPresets = {
  navigation: {
    enterDuration: motionTokens.duration.routeEnter,
    exitDuration: motionTokens.duration.routeExit,
    ease: motionTokens.easing.out,
  },
  wordCard,
  // A result card is on every question's critical path; lookup cards keep their longer choreography.
  practiceWordCard: {
    ...wordCard,
    openDuration: motionTokens.duration.card,
    closeDuration: motionTokens.duration.control,
    fallbackDuration: motionTokens.duration.control,
    contentDelay: 0,
    contentDuration: motionTokens.duration.micro,
    handoff: motionTokens.duration.control / 2,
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

export type WordCardMotionPreset = typeof motionPresets.wordCard | typeof motionPresets.practiceWordCard;
export type WordCardMotionPhase = "opening" | "readable" | "open" | "closing" | "returning";
