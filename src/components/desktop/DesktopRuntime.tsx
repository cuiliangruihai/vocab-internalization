import { lazy, Suspense, type ReactNode } from "react";
import { DesktopProvider } from "./DesktopContext";

const loadDesktopImpl = () => import("./DesktopRuntimeImpl");
const LazyDesktopDialogsImpl = lazy(() => loadDesktopImpl().then((m) => ({ default: m.DesktopDialogsImpl })));
const LazyDesktopNetworkStatusImpl = lazy(() => loadDesktopImpl().then((m) => ({ default: m.DesktopNetworkStatusImpl })));

export function DesktopRuntime({ children }: { children: ReactNode }) {
  if (!window.vocabDesktop) return <>{children}</>;
  return (
    <DesktopProvider>
      {children}
      <Suspense fallback={null}><LazyDesktopDialogsImpl /></Suspense>
    </DesktopProvider>
  );
}

export function DesktopNetworkStatus() {
  if (!window.vocabDesktop) return null;
  return <Suspense fallback={null}><LazyDesktopNetworkStatusImpl /></Suspense>;
}
