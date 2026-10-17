type MetricName = "TTFB" | "FCP" | "LCP" | "CLS" | "INP";

export type WebVitalMetric = {
  name: MetricName;
  value: number;
  id?: string;
};

type Reporter = (metric: WebVitalMetric) => void;

function defaultReporter(metric: WebVitalMetric) {
  console.info("[web-vitals]", metric.name, Math.round(metric.value * 100) / 100, metric.id ?? "");
}

function observe(type: string, callback: (entries: PerformanceEntry[]) => void) {
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return null;
  try {
    const observer = new PerformanceObserver((list) => callback(list.getEntries()));
    observer.observe({ type, buffered: true });
    return observer;
  } catch {
    return null;
  }
}

export function startWebVitals(report: Reporter = defaultReporter): () => void {
  const env = (import.meta as ImportMeta & {
    env?: { DEV?: boolean; VITE_ENABLE_WEB_VITALS?: string };
  }).env;
  const enabled = Boolean(env?.DEV || env?.VITE_ENABLE_WEB_VITALS === "true");
  if (!enabled || typeof window === "undefined" || typeof PerformanceObserver === "undefined") return () => {};

  const observers: PerformanceObserver[] = [];
  const emit = (name: MetricName, value: number, id?: string) => {
    if (Number.isFinite(value) && value >= 0) report({ name, value, id });
  };

  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (navigation && navigation.responseStart > 0) emit("TTFB", navigation.responseStart, navigation.name);

  const fcpObserver = observe("paint", (entries) => {
    const fcp = entries.find((entry) => entry.name === "first-contentful-paint");
    if (fcp) {
      emit("FCP", fcp.startTime);
      fcpObserver?.disconnect();
    }
  });
  if (fcpObserver) observers.push(fcpObserver);

  let largestContentfulPaint: PerformanceEntry | null = null;
  const lcpObserver = observe("largest-contentful-paint", (entries) => {
    largestContentfulPaint = entries[entries.length - 1] ?? largestContentfulPaint;
  });
  if (lcpObserver) observers.push(lcpObserver);

  let clsValue = 0;
  let clsSessionValue = 0;
  let clsSessionStart = 0;
  let clsLastTime = 0;
  let hasLayoutShift = false;
  const clsObserver = observe("layout-shift", (entries) => {
    for (const entry of entries) {
      const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
      if (shift.hadRecentInput || typeof shift.value !== "number") continue;
      hasLayoutShift = true;
      if (!clsSessionStart || entry.startTime - clsLastTime > 1000 || entry.startTime - clsSessionStart > 5000) {
        clsSessionStart = entry.startTime;
        clsSessionValue = shift.value;
      } else {
        clsSessionValue += shift.value;
      }
      clsLastTime = entry.startTime;
      clsValue = Math.max(clsValue, clsSessionValue);
    }
  });
  if (clsObserver) observers.push(clsObserver);

  const interactionDurations = new Map<number, number>();
  const eventObserver = observe("event", (entries) => {
    for (const entry of entries) {
      const event = entry as PerformanceEntry & { duration?: number; interactionId?: number };
      if (event.interactionId && typeof event.duration === "number") {
        interactionDurations.set(event.interactionId, Math.max(event.duration, interactionDurations.get(event.interactionId) ?? 0));
      }
    }
  });
  if (eventObserver) observers.push(eventObserver);

  let flushed = false;
  const flush = () => {
    if (flushed) return;
    flushed = true;
    if (largestContentfulPaint) emit("LCP", largestContentfulPaint.startTime);
    if (hasLayoutShift) emit("CLS", clsValue);
    if (interactionDurations.size) {
      const sorted = [...interactionDurations.values()].sort((a, b) => a - b);
      const p98Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98));
      emit("INP", sorted[p98Index]);
    }
    for (const observer of observers) observer.disconnect();
  };

  const onVisibilityChange = () => { if (document.visibilityState === "hidden") flush(); };
  window.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", flush, { once: true });

  return () => {
    window.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", flush);
    flush();
  };
}
