import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { evidence, navigate } from "../../../tests/ui/fixtures";

test("mobile imports a local text PDF, views original pages, saves an answer and reopens it offline", async ({ page, context }, info) => {
  const outbound: string[] = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") { outbound.push(url.hostname); await route.abort(); }
    else if (url.pathname.startsWith("/api/")) throw new Error(`Local API escaped the worker: ${url.pathname}`);
    else await route.continue();
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { get: () => false });
    // iOS WebView can expose ReadableStream without an async iterator.
    Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, { value: undefined, configurable: true });
    const qa = window as typeof window & { qaPdfWorkers: number };
    qa.qaPdfWorkers = 0;
    window.Worker = class extends Worker {
      constructor(script: string | URL, options?: WorkerOptions) {
        super(script, options);
        if (String(script).includes("pdf.worker")) qa.qaPdfWorkers++;
      }
    };
  });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "试卷");
  await page.locator('input[type="file"]').first().setInputFiles(fileURLToPath(new URL("../fixtures/exam-mobile.pdf", import.meta.url)));
  await expect(page.getByRole("heading", { name: "exam-mobile", exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("exam-mobile.pdf · 2 页 · 2 题", { exact: true })).toBeVisible();
  const paper = await page.evaluate(async () => {
    const data = await (await fetch("/api/exams?include_vocab_progress=false")).json();
    return data.papers[0];
  });
  const original = await page.evaluate(async id => [...new Uint8Array(await (await fetch(`/api/exams/${id}/source`)).arrayBuffer())], paper.id);
  expect(Buffer.from(original)).toEqual(readFileSync(fileURLToPath(new URL("../fixtures/exam-mobile.pdf", import.meta.url))));
  await page.getByRole("button", { name: "查看原始 PDF", exact: true }).click();
  const pdf = page.getByRole("dialog", { name: "exam-mobile PDF" });
  await expect(pdf).toBeVisible();
  await expect(pdf.getByRole("button", { name: "关闭 PDF" })).toBeFocused();
  await expect(page.locator(".studio-root")).toHaveAttribute("inert", "");
  await expect(pdf.getByRole("button", { name: "关闭 PDF" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => Boolean(document.elementFromPoint(40, window.innerHeight - 25)?.closest('[role="dialog"]')))).toBe(true);
  const canvas = pdf.getByRole("img", { name: "原始试卷第 1 页" });
  await expect(pdf.getByText("第 1 / 2 页")).toBeVisible();
  await expect(pdf.getByText("正在打开原页…")).toBeHidden({ timeout: 20_000 });
  const pixels = async () => canvas.evaluate(node => {
    const image = node as HTMLCanvasElement;
    const data = image.getContext("2d")!.getImageData(0, 0, image.width, image.height).data;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 200 && data[i + 1] < 200 && data[i + 2] < 200 && data[i + 3]) dark++;
    return { dark, image: image.toDataURL() };
  });
  const firstPage = await pixels();
  expect(firstPage.dark).toBeGreaterThan(20);
  await evidence(page, info, "mobile-exam-original-page-1");
  const fittedWidth = (await canvas.boundingBox())!.width;
  await pdf.getByRole("button", { name: "放大原页" }).click();
  await expect(pdf.getByText("150%", { exact: true })).toBeVisible();
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(fittedWidth * 1.4);
  await pdf.getByRole("button", { name: "缩小原页" }).click();
  await pdf.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(pdf.getByText("第 2 / 2 页")).toBeVisible();
  await expect(pdf.getByText("正在打开原页…")).toBeHidden({ timeout: 20_000 });
  const secondPage = pdf.getByRole("img", { name: "原始试卷第 2 页" });
  await expect.poll(() => secondPage.evaluate(node => {
    const image = node as HTMLCanvasElement;
    return image.width > 300 && image.height > 300;
  })).toBe(true);
  expect(await secondPage.evaluate(node => (node as HTMLCanvasElement).toDataURL())).not.toBe(firstPage.image);
  await evidence(page, info, "mobile-exam-original-page-2");
  await pdf.getByRole("button", { name: "关闭 PDF" }).click();
  await expect(page.locator(".studio-root")).not.toHaveAttribute("inert", "");
  const beforeAnswerImport = await page.evaluate(() => (window as typeof window & { qaPdfWorkers: number }).qaPdfWorkers);
  await page.locator("label").filter({ hasText: "上传答案 PDF / 图片 / 文本" }).locator('input[type="file"]').setInputFiles(fileURLToPath(new URL("../fixtures/answer-key.pdf", import.meta.url)));
  await page.getByRole("button", { name: "提交答案", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(async id => (await fetch(`/api/exams/${id}`)).json(), paper.id)).answer_key_status).toBe("ready");
  expect(await page.evaluate(() => (window as typeof window & { qaPdfWorkers: number }).qaPdfWorkers) - beforeAnswerImport).toBe(1);
  const importedAnswers = await page.evaluate(async id => (await fetch(`/api/exams/${id}`)).json(), paper.id);
  expect(importedAnswers.questions.map((question: { correct_answer: string }) => question.correct_answer)).toEqual(["A", "B"]);
  await page.getByPlaceholder("或粘贴：1.C 2.A 3.B ...").fill("1.A 2.B");
  await page.getByRole("button", { name: "提交答案", exact: true }).click();
  await expect.poll(async () => (await page.evaluate(async id => (await fetch(`/api/exams/${id}`)).json(), paper.id)).answer_key_status).toBe("ready");
  await page.getByRole("button", { name: "开始练习", exact: true }).click();
  await page.setViewportSize({ width: 320, height: 844 });
  for (const name of ["学习模式", "提交本节", "交卷"]) {
    const button = page.getByRole("button", { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 0.98 });
    expect(await button.evaluate(node => {
      const text = [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
      if (!text) return 0;
      const range = document.createRange();
      range.selectNodeContents(text);
      return range.getClientRects().length;
    })).toBe(1);
  }
  await expect(page.getByText("在下方选择或填写答案")).toBeVisible();
  const answer = page.getByRole("radio", { name: /^A\s+apple$/i });
  await answer.check();
  await expect(answer).toBeChecked();
  await expect.poll(async () => {
    const detail = await (await page.evaluate(async id => (await fetch(`/api/exams/${id}`)).json(), paper.id));
    const attempt = await page.evaluate(async id => (await fetch(`/api/exam-attempts/${id}`)).json(), detail.latest_attempt.id);
    return attempt.answers.find((item: { question_id: string }) => item.question_id === detail.questions[0].id)?.answer;
  }, { timeout: 20_000 }).toBe("A");
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  await navigate(page, "试卷");
  await page.getByRole("button").filter({ has: page.getByRole("heading", { name: "exam-mobile", exact: true }) }).click();
  await page.getByRole("button", { name: "继续上次答卷", exact: true }).click();
  await expect(page.getByRole("radio", { name: /^A\s+apple$/i })).toBeChecked();
  expect(outbound).toEqual([]);
});

test("mobile scan review saves corrected options and advances to the next issue", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const bytes = readFileSync(fileURLToPath(new URL("../fixtures/exam-mobile.pdf", import.meta.url))).toString("base64");
  const paperId = await page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const form = new FormData();
    form.set("file", new File([bytes], "review-fixture.pdf", { type: "application/pdf" }));
    form.set("mobile_ocr", "1");
    const response = await fetch("/api/exams/import", { method: "POST", body: form });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).id as string;
  }, bytes);
  await navigate(page, "试卷");
  await page.getByRole("button").filter({ has: page.getByRole("heading", { name: "review-fixture", exact: true }) }).click();
  await page.getByRole("button", { name: "开始校对" }).click();
  await page.getByLabel("选项 A", { exact: true }).fill("corrected apple");
  await page.getByRole("button", { name: "删除选项 D" }).click();
  await page.getByRole("button", { name: "添加选项" }).click();
  await page.getByLabel("选项 D", { exact: true }).fill("corrected plum");
  await page.getByRole("button", { name: "保存并清除问题" }).click();
  await expect(page.getByText("Which animal can fly?", { exact: true })).toBeVisible();
  const saved = await page.evaluate(async id => (await fetch(`/api/exams/${id}`)).json(), paperId);
  expect(saved.questions[0].options.map((option: { text: string }) => option.text)).toEqual(["corrected apple", "banana", "lemon", "corrected plum"]);
  expect(saved.questions[0].issue_codes).toEqual([]);
  expect(saved.questions[1].issue_codes).toContain("scan_review");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(page.getByText("有 1 题需要校对", { exact: true })).toBeVisible();
});

test("a long mobile review list leaves the first question editor reachable", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const bytes = readFileSync(fileURLToPath(new URL("../fixtures/exam-many.pdf", import.meta.url))).toString("base64");
  const count = await page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const form = new FormData();
    form.set("file", new File([bytes], "many-questions.pdf", { type: "application/pdf" }));
    form.set("mobile_ocr", "1");
    const response = await fetch("/api/exams/import", { method: "POST", body: form });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).total_questions as number;
  }, bytes);
  expect(count).toBe(52);
  await navigate(page, "试卷");
  await page.getByRole("button").filter({ has: page.getByRole("heading", { name: "many-questions", exact: true }) }).click();
  await page.getByRole("button", { name: "开始校对" }).click();
  await expect(page.getByRole("button", { name: "查看原页" })).toBeInViewport();
});
