import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimatedNumber } from "../../src/motion/AnimatedNumber";
import { useMotionPreference } from "../../src/motion/useMotionPreference";

const hostedMocks = vi.hoisted(() => ({
  detachHostedServiceWorker: vi.fn<() => Promise<boolean>>(),
  verifyHostedIdentity: vi.fn<(signal: AbortSignal) => Promise<boolean>>(),
  invalidateHostedPage: vi.fn(),
  hostedSessionCheckEvent: "vocab-hosted-session-check",
}));

const audioMocks = vi.hoisted(() => ({
  pauseAudioPlayback: vi.fn(),
}));

vi.mock("../../src/lib/hostedMode", () => hostedMocks);
vi.mock("../../src/lib/audio", () => audioMocks);

import { HostedBoundary } from "../../src/components/HostedBoundary";

function MotionPrefProbe() {
  const reduced = useMotionPreference();
  return <div data-testid="motion-pref">{reduced ? "reduced" : "full"}</div>;
}

describe("HostedBoundary component", () => {
  beforeEach(() => {
    hostedMocks.detachHostedServiceWorker.mockReset();
    hostedMocks.verifyHostedIdentity.mockReset();
    hostedMocks.invalidateHostedPage.mockReset();
    audioMocks.pauseAudioPlayback.mockReset();
    document.documentElement.removeAttribute("data-hosted-suspended");
    document.body.inert = false;
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-hosted-suspended");
    document.body.inert = false;
  });

  it("renders children after service worker detach and identity verification succeed", async () => {
    hostedMocks.detachHostedServiceWorker.mockResolvedValue(true);
    hostedMocks.verifyHostedIdentity.mockResolvedValue(true);

    render(
      <HostedBoundary>
        <div>workspace-ready</div>
      </HostedBoundary>,
    );

    await waitFor(() => {
      expect(screen.getByText("workspace-ready")).toBeInTheDocument();
    });
    expect(hostedMocks.invalidateHostedPage).not.toHaveBeenCalled();
  });

  it("blocks and invalidates the page when hosted identity expires or an old worker still controls the tab", async () => {
    hostedMocks.detachHostedServiceWorker.mockResolvedValue(true);
    hostedMocks.verifyHostedIdentity.mockResolvedValue(false);

    const { unmount } = render(
      <HostedBoundary>
        <div>secret-data</div>
      </HostedBoundary>,
    );

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("此标签页的登录已失效或账号已切换。");
    });
    expect(screen.queryByText("secret-data")).not.toBeInTheDocument();
    expect(hostedMocks.invalidateHostedPage).toHaveBeenCalledTimes(1);
    unmount();

    hostedMocks.invalidateHostedPage.mockReset();
    hostedMocks.detachHostedServiceWorker.mockResolvedValue(false);
    render(
      <HostedBoundary>
        <div>secret-data</div>
      </HostedBoundary>,
    );
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("此标签页仍在使用旧的离线版本。请重新载入。");
    });
    expect(hostedMocks.invalidateHostedPage).toHaveBeenCalledTimes(1);
  });

  it("shows unavailable state when verification throws and re-verifies on session check events", async () => {
    hostedMocks.detachHostedServiceWorker.mockResolvedValue(true);
    hostedMocks.verifyHostedIdentity
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(true);

    render(
      <HostedBoundary>
        <div>recovered-workspace</div>
      </HostedBoundary>,
    );

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("暂时无法核实当前账号。");
    });

    window.dispatchEvent(new Event(hostedMocks.hostedSessionCheckEvent));
    await waitFor(() => {
      expect(screen.getByText("recovered-workspace")).toBeInTheDocument();
    });
  });
});

describe("AnimatedNumber & useMotionPreference", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("updates immediately when prefers-reduced-motion is enabled and animates via rAF otherwise", () => {
    let matches = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        get matches() {
          return matches;
        },
        addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
        removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
      })),
    );

    const { rerender, container } = render(<AnimatedNumber value={10} suffix="%" />);
    expect(container.querySelector(".sr-only")).toHaveTextContent("10%");
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent("10%");

    // Reduced motion jumps straight to target
    rerender(<AnimatedNumber value={80} suffix="%" />);
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent("80%");

    // Full motion interpolates with requestAnimationFrame
    matches = false;
    let rafCallback: FrameRequestCallback | null = null;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb: FrameRequestCallback) => {
        rafCallback = cb;
        return 1;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(performance, "now").mockReturnValue(1000);

    rerender(<AnimatedNumber value={100} suffix="%" />);
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent("80%");
    expect(rafCallback).not.toBeNull();
    rafCallback!(1300);
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent("100%");
  });

  it("useMotionPreference subscribes to MediaQueryList change events", () => {
    let matches = false;
    const changeListeners = new Set<() => void>();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        get matches() {
          return matches;
        },
        addEventListener: (_type: string, cb: () => void) => changeListeners.add(cb),
        removeEventListener: (_type: string, cb: () => void) => changeListeners.delete(cb),
      })),
    );

    render(<MotionPrefProbe />);
    expect(screen.getByTestId("motion-pref")).toHaveTextContent("full");
    expect(changeListeners.size).toBeGreaterThan(0);
  });
});
