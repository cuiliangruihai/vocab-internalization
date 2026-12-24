import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";

const config: CapacitorConfig = {
  appId: "io.github.cuiliangruihai.learnenglish",
  appName: "词汇内化",
  webDir: "work/mobile/web",
  backgroundColor: "#fffdf8",
  android: { path: "mobile/android" },
  // CSS owns the safe areas. Automatic native insets add them again on keyboard focus.
  ios: { path: "mobile/ios", contentInset: "never" },
  plugins: { Keyboard: { resize: KeyboardResize.Native } },
};

export default config;
