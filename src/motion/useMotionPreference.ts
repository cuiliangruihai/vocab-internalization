import { useSyncExternalStore } from "react";

let media: MediaQueryList | undefined;
function preference() {
  return media ??= window.matchMedia("(prefers-reduced-motion: reduce)");
}
function subscribe(listener: () => void) {
  const query = preference();
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

// Respond to an OS preference change while the page remains open.
export function useMotionPreference() {
  return useSyncExternalStore(subscribe, () => preference().matches, () => true);
}
