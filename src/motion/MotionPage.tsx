import { forwardRef, useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, type Variants } from "framer-motion";
import { motionTokens } from "./tokens";
import { motionPresets, motionSeconds } from "./presets";
import { useMotionPreference } from "./useMotionPreference";
import "./motion-page.css";

export type MotionPagePreset = "route" | "focused" | "sequence";

const routeVariants: Variants = {
  initial: { opacity: 0, y: motionTokens.distance.route },
  enter: {
    opacity: 1,
    y: 0,
    transition: {
      duration: motionSeconds(motionPresets.navigation.enterDuration),
      ease: [...motionPresets.navigation.ease],
    },
  },
  exit: {
    opacity: 0,
    y: -motionTokens.distance.routeExit,
    transition: {
      duration: motionSeconds(motionPresets.navigation.exitDuration),
      ease: [...motionTokens.easing.standard],
    },
  },
};

const focusedVariants: Variants = {
  ...routeVariants,
  initial: { opacity: 1, y: 0 },
  enter: {
    opacity: 1,
    y: 0,
    transition: {
      duration: motionSeconds(motionTokens.duration.focus),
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

type PageFrameProps = {
  preset?: MotionPagePreset;
  className?: string;
  dataView?: string;
  children: ReactNode;
};

const PageFrame = forwardRef<HTMLDivElement, PageFrameProps>(function PageFrame({
  preset = "route", className = "", dataView, children,
}, forwardedRef) {
  const reduce = useMotionPreference();
  const present = useIsPresent();
  const elementRef = useRef<HTMLDivElement | null>(null);
  const retainExitContent = useRef<boolean | undefined>(undefined);
  const attachRef = useCallback((element: HTMLDivElement | null) => {
    elementRef.current = element;
    if (typeof forwardedRef === "function") forwardedRef(element);
    else if (forwardedRef) forwardedRef.current = element;
  }, [forwardedRef]);

  // Practice owns global input listeners; dialogs may own portals and a root lock.
  // Release these descendants in the same navigation commit as the incoming page.
  if (present) retainExitContent.current = undefined;
  else retainExitContent.current ??= preset !== "focused"
    && !elementRef.current?.querySelector('[role="dialog"]')
    && !elementRef.current?.closest<HTMLElement>("#root")?.inert;

  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    if (!present) {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && element.contains(focused)) focused.blur();
      element.setAttribute("aria-hidden", "true");
    } else element.removeAttribute("aria-hidden");
  }, [present]);

  const staticState = { opacity: 1, y: 0, transition: { duration: reduce ? 0 : motionSeconds(motionTokens.duration.focus) } };
  return (
    <motion.div
      ref={attachRef}
      className={`motion-page-frame ${className}`.trim()}
      data-view={dataView}
      data-page-presence={present ? "present" : "exiting"}
      inert={!present}
      variants={variantsByPreset[preset]}
      initial={reduce || preset === "sequence" ? false : "initial"}
      animate={reduce ? staticState : "enter"}
      exit={reduce ? staticState : "exit"}
    >
      {present || retainExitContent.current ? children : null}
    </motion.div>
  );
});

export function MotionPage({ pageKey, ...props }: PageFrameProps & { pageKey: string }) {
  return <div className="motion-page-stage">
    <AnimatePresence mode="popLayout">
      <PageFrame key={pageKey} {...props} />
    </AnimatePresence>
  </div>;
}
