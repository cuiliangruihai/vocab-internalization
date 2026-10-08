import type { ReactNode } from "react";
import { MotionConfig } from "framer-motion";
import { motionCssVariables } from "./tokens";
import { useMotionPreference } from "./useMotionPreference";

export function MotionSystemProvider({ children }: { children: ReactNode }) {
  const reduce = useMotionPreference();
  return <MotionConfig reducedMotion={reduce ? "always" : "never"}>
    <div className="motion-system" style={motionCssVariables}>{children}</div>
  </MotionConfig>;
}
