import { startLocalApi } from "./runtime/client";
import { Capacitor } from "@capacitor/core";
import { App as NativeApp } from "@capacitor/app";
import { Keyboard } from "@capacitor/keyboard";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { registerDeviceSpeech } from "../src/lib/audio";
import { createDeviceSpeech } from "./runtime/deviceSpeech";
import "./startup.css";

async function main() {
  window.vocabMobile = true;
  const speech = createDeviceSpeech(TextToSpeech);
  registerDeviceSpeech(speech);
  window.addEventListener("pagehide", () => { void speech.stop().catch(() => {}); });
  try {
    if (Capacitor.getPlatform() === "ios") await Keyboard.setAccessoryBarVisible({ isVisible: true });
    if (Capacitor.isNativePlatform()) {
      await Keyboard.addListener("keyboardWillShow", () => {
        document.documentElement.dataset.nativeKeyboard = "open";
      });
      await Keyboard.addListener("keyboardDidShow", () => {
        document.documentElement.dataset.nativeKeyboard = "open";
      });
      await Keyboard.addListener("keyboardDidHide", () => {
        delete document.documentElement.dataset.nativeKeyboard;
      });
    }
    await startLocalApi();
    await import("../src/main");
    if (Capacitor.isNativePlatform()) {
      await NativeApp.addListener("appStateChange", ({ isActive }) => {
        if (isActive) window.dispatchEvent(new Event(navigator.onLine ? "online" : "offline"));
        else void speech.stop().catch(() => {});
      });
      if (Capacitor.getPlatform() === "android") {
        await NativeApp.addListener("backButton", () => {
          const back = new Event("vocab-mobile-back", { bubbles: true, cancelable: true });
          if (document.dispatchEvent(back)) void NativeApp.minimizeApp();
        });
      }
    }
  } catch (error) {
    const root = document.getElementById("root")!;
    root.replaceChildren();
    const title = document.createElement("h1");
    title.textContent = "学习资料暂时无法打开";
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = error instanceof Error ? error.message : "请重试";
    const retry = document.createElement("button");
    retry.textContent = "重新打开";
    retry.onclick = () => window.location.reload();
    root.append(title, message, retry);
  }
}

void main();
