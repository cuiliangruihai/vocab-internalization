import { Capacitor, registerPlugin } from "@capacitor/core";
import { encodeBytes } from "../../mobile/runtime/encoding";

interface LocalPdfOcrPlugin {
  recognize(options: { pdf: string; pages: number[] }): Promise<{ pages: string[] }>;
  addListener(event: "progress", callback: (progress: { completed: number; total: number }) => void): Promise<{ remove(): Promise<void> }>;
}

const ocr = registerPlugin<LocalPdfOcrPlugin>("LocalPdfOcr");

export async function recognizeScannedPages(file: File, pages: number[]): Promise<string[]> {
  if (Capacitor.getPlatform() !== "ios" || !Capacitor.isPluginAvailable("LocalPdfOcr")) {
    throw new Error("这份 PDF 含扫描页，当前设备暂不支持识别扫描文字");
  }
  const listener = await ocr.addListener("progress", progress => {
    window.dispatchEvent(new CustomEvent("vocab-pdf-ocr-progress", { detail: progress }));
  });
  try {
    window.dispatchEvent(new CustomEvent("vocab-pdf-ocr-progress", { detail: { completed: 0, total: pages.length } }));
    const result = await ocr.recognize({ pdf: encodeBytes(new Uint8Array(await file.arrayBuffer())), pages });
    if (result.pages.length !== pages.length || result.pages.some(text => !text.trim())) {
      throw new Error("扫描页未识别出文字，请检查原件清晰度");
    }
    return result.pages;
  } finally {
    await listener.remove();
  }
}
