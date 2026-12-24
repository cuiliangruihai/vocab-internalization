import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

export async function openLocalPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const resources = new URL("/runtime/pdfjs/", window.location.href).href;
  const task = getDocument({
    data: bytes,
    cMapUrl: `${resources}cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${resources}standard_fonts/`, wasmUrl: `${resources}wasm/`,
    iccUrl: `${resources}iccs/`,
  });
  try { return await task.promise; }
  catch (error) { await task.destroy(); throw error; }
}

export async function extractLocalPdfPages(file: File): Promise<{ pages: string[]; scanned: boolean }> {
  let document: PDFDocumentProxy;
  const pages: string[] = [];
  const scannedPages: number[] = [];
  try {
    document = await openLocalPdf(new Uint8Array(await file.arrayBuffer()));
  } catch {
    throw new Error("无法读取 PDF，请检查文件是否损坏或受密码保护");
  }
  try {
    if (document.numPages > 1000) throw new Error("PDF 页数过多，请拆分后导入");
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      let text = "";
      let lastY: number | undefined;
      const reader = page.streamTextContent().getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (!("str" in item)) continue;
            const y = item.transform[5];
            if (lastY !== undefined && Math.abs(lastY - y) > 2 && text && !text.endsWith("\n")) text += "\n";
            text += item.str;
            if (item.hasEOL && !text.endsWith("\n")) text += "\n";
            lastY = y;
          }
        }
      } finally {
        reader.releaseLock();
      }
      page.cleanup();
      pages.push(text);
      if (!text.trim()) scannedPages.push(number);
    }
  } finally {
    await document.loadingTask.destroy();
  }
  if (scannedPages.length) {
    const { recognizeScannedPages } = await import("./localPdfOcr");
    const recognized = await recognizeScannedPages(file, scannedPages);
    scannedPages.forEach((number, index) => { pages[number - 1] = recognized[index]; });
  }
  return { pages, scanned: scannedPages.length > 0 };
}
