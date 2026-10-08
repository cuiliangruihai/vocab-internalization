import type { ReactNode } from "react";
import { AnimatePresence, motion, type Variants } from "framer-motion";
import { motionTokens } from "./tokens";
import { useMotionPreference } from "./useMotionPreference";

export type MotionPagePreset = "route" | "focused" | "sequence";

const routeVariants: Variants = {
  initial: { opacity: 0, y: motionTokens.distance.route },
  enter: {
    opacity: 1,
    y: 0,
    transition: {
      duration: motionTokens.duration.routeEnter / 1000,
      ease: [...motionTokens.easing.out],
    },
  },
  exit: {
    opacity: 0,
    y: -motionTokens.distance.routeExit,
    transition: {
      duration: motionTokens.duration.routeExit / 1000,
      ease: [...motionTokens.easing.standard],
    },
  },
};

const focusedVariants: Variants = {
  ...routeVariants,
  initial: { opacity: 0.55, y: motionTokens.distance.focus },
  enter: {
    opacity: 1,
    y: 0,
    transition: {
      duration: motionTokens.duration.focus / 1000,
      ease: [...motionTokens.easing.out],
    },
  },
};

const sequenceVariants: Variants = {
  ...routeVariants,
  initial: { opacity: 1, y: 0 },
  enter: { opacity: 1, y: 0 },
};

const variantsByPreset: Record<MotionPagePreset, Variants> = {
  route: routeVariants,
  focused: focusedVariants,
  sequence: sequenceVariants,
};

export function MotionPage({
  pageKey,
  preset = "route",
  className = "",
  dataView,
  children,
}: {
  pageKey: string;
  preset?: MotionPagePreset;
  className?: string;
  dataView?: string;
  children: ReactNode;
}) {
  const reduce = useMotionPreference();
  const staticState = { opacity: 1, y: 0, transition: { duration: reduce ? 0 : motionTokens.duration.focus / 1000 } };
  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={pageKey}
        className={className}
        data-view={dataView}
        variants={variantsByPreset[preset]}
        initial={reduce || preset === "sequence" ? false : "initial"}
        animate={reduce ? staticState : "enter"}
        exit={reduce ? staticState : "exit"}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
