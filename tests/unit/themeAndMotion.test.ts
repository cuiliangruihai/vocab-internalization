import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyInterfaceTheme, getInterfaceTheme, saveInterfaceTheme } from "../../src/lib/interfaceTheme";
import { getMotionScrollBehavior } from "../../src/motion/preferences";
import { motionCssEasing, motionPresets, motionSeconds } from "../../src/motion/presets";
import { motionCssVariables, motionTokens } from "../../src/motion/tokens";

describe("interfaceTheme", () => {
  let themeMeta: HTMLMetaElement;

  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.head.innerHTML = "";
    themeMeta = document.createElement("meta");
    themeMeta.name = "theme-color";
    themeMeta.content = "#000000";
    document.head.appendChild(themeMeta);
  });

  afterEach(() => {
    delete document.documentElement.dataset.theme;
    document.head.innerHTML = "";
  });

  it("defaults to 'classic' for empty or unknown storage values and recognizes 'neumorphic'", () => {
    expect(getInterfaceTheme()).toBe("classic");
    window.localStorage.setItem("learning-studio-theme-v1", "dark-mode");
    expect(getInterfaceTheme()).toBe("classic");
    window.localStorage.setItem("learning-studio-theme-v1", "neumorphic");
    expect(getInterfaceTheme()).toBe("neumorphic");
  });

  it("falls back to 'classic' when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    expect(getInterfaceTheme()).toBe("classic");
  });

  it("applies and clears data-theme and updates the theme-color meta tag", () => {
    applyInterfaceTheme("neumorphic");
    expect(document.documentElement.dataset.theme).toBe("neumorphic");
    expect(themeMeta.getAttribute("content")).toBe("#eee7db");

    applyInterfaceTheme("classic");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeMeta.getAttribute("content")).toBe("#ffffff");
  });

  it("persists theme selection and still applies to DOM when localStorage.setItem throws", () => {
    saveInterfaceTheme("neumorphic");
    expect(window.localStorage.getItem("learning-studio-theme-v1")).toBe("neumorphic");
    expect(document.documentElement.dataset.theme).toBe("neumorphic");

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("QuotaExceededError");
    });
    saveInterfaceTheme("classic");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(themeMeta.getAttribute("content")).toBe("#ffffff");
  });
});

describe("motion preferences, presets, and tokens", () => {
  it("returns 'auto' when prefers-reduced-motion matches and 'smooth' otherwise", () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true });
    vi.stubGlobal("matchMedia", matchMedia);
    expect(getMotionScrollBehavior()).toBe("auto");
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");

    matchMedia.mockReturnValue({ matches: false });
    expect(getMotionScrollBehavior()).toBe("smooth");
  });

  it("converts millisecond durations to seconds and formats cubic-bezier easing strings", () => {
    expect(motionSeconds(210)).toBeCloseTo(0.21);
    expect(motionSeconds(0)).toBe(0);
    expect(motionCssEasing([0.16, 1, 0.3, 1])).toBe("cubic-bezier(0.16,1,0.3,1)");
  });

  it("keeps practiceWordCard faster than lookup wordCard while sharing easing and follow tokens", () => {
    expect(motionPresets.practiceWordCard.openDuration).toBeLessThan(motionPresets.wordCard.openDuration);
    expect(motionPresets.practiceWordCard.closeDuration).toBeLessThan(motionPresets.wordCard.closeDuration);
    expect(motionPresets.practiceWordCard.contentDelay).toBe(0);
    expect(motionPresets.practiceWordCard.handoff).toBe(motionTokens.duration.control / 2);
    expect(motionPresets.practiceWordCard.ease).toBe(motionPresets.wordCard.ease);
    expect(motionPresets.practiceWordCard.follow).toBe(motionPresets.wordCard.follow);

    expect(motionPresets.navigation).toEqual({
      enterDuration: motionTokens.duration.routeEnter,
      exitDuration: motionTokens.duration.routeExit,
      ease: motionTokens.easing.out,
    });
    expect(motionPresets.score.duration).toBe(motionTokens.duration.score);
    expect(motionPresets.completion.stagger).toBe(motionTokens.stagger.content);
  });

  it("derives CSS custom properties consistently from motionTokens", () => {
    const vars = motionCssVariables as Record<string, string>;
    expect(vars["--studio-motion-standard"]).toBe(`${motionTokens.duration.standard}ms`);
    expect(vars["--studio-motion-stagger-3"]).toBe(`${motionTokens.stagger.content * 3}ms`);
    expect(vars["--studio-motion-video-stagger-2"]).toBe(`${motionTokens.stagger.video * 2}ms`);
    expect(vars["--studio-motion-hover-lift"]).toBe(`${motionTokens.distance.hoverLift}px`);
    expect(vars["--studio-ease-out"]).toBe("cubic-bezier(0.16, 1, 0.3, 1)");
    expect(vars["--studio-ease-linear"]).toBe("linear");
  });
});
