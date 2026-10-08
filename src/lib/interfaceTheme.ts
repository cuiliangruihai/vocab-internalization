export type InterfaceTheme = "classic" | "neumorphic";

const THEME_STORAGE_KEY = "learning-studio-theme-v1";
const CLASSIC_BROWSER_THEME_COLOR = "#ffffff";
const NEUMORPHIC_BROWSER_THEME_COLOR = "#eee7db";

export function getInterfaceTheme(): InterfaceTheme {
  if (typeof window === "undefined") return "classic";

  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "neumorphic" ? "neumorphic" : "classic";
  } catch {
    return "classic";
  }
}

export function applyInterfaceTheme(theme: InterfaceTheme) {
  if (typeof document === "undefined") return;

  if (theme === "neumorphic") {
    document.documentElement.dataset.theme = theme;
  } else {
    delete document.documentElement.dataset.theme;
  }

  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute(
    "content",
    theme === "neumorphic" ? NEUMORPHIC_BROWSER_THEME_COLOR : CLASSIC_BROWSER_THEME_COLOR,
  );
}

export function saveInterfaceTheme(theme: InterfaceTheme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The selected theme still applies for this session when storage is unavailable.
  }
  applyInterfaceTheme(theme);
}
