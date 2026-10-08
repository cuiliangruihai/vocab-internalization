import { Children, isValidElement, useRef, useState, type ReactNode } from "react";
import { FileText, FileUp, LoaderCircle } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { UiButton, UiCard, UiLabel } from "../components/primitives";
import { MermaidDiagram } from "../components/MermaidDiagram";
import "./notes.css";

type PreviewNote = { fileName: string; content: string };
type MarkdownNode = {
  type: string;
  value?: string;
  data?: Record<string, unknown>;
  children?: unknown[];
};

function isMarkdownNode(value: unknown): value is MarkdownNode {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

function highlightTextNodes(value: string): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let cursor = 0;

  while (cursor < value.length) {
    const start = value.indexOf("==", cursor);
    if (start < 0) break;
    if (value[start - 1] === "\\") {
      cursor = start + 2;
      continue;
    }

    let end = value.indexOf("==", start + 2);
    while (end >= 0 && value[end - 1] === "\\") end = value.indexOf("==", end + 2);
    if (end < 0 || end === start + 2 || /[\r\n]/.test(value.slice(start + 2, end))) {
      cursor = start + 2;
      continue;
    }

    if (start > cursor) nodes.push({ type: "text", value: value.slice(cursor, start) });
    nodes.push({
      type: "highlight",
      data: { hName: "mark" },
      children: [{ type: "text", value: value.slice(start + 2, end) }],
    });
    cursor = end + 2;
  }

  if (nodes.length === 0) return [{ type: "text", value }];
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes;
}

function applyObsidianHighlights(node: MarkdownNode) {
  if (!node.children) return;
  const children: unknown[] = [];

  for (const child of node.children) {
    if (isMarkdownNode(child) && child.type === "text" && typeof child.value === "string") {
      children.push(...highlightTextNodes(child.value));
    } else {
      if (isMarkdownNode(child)) applyObsidianHighlights(child);
      children.push(child);
    }
  }

  node.children = children;
}

function remarkObsidianHighlights() {
  return (tree: unknown) => {
    if (isMarkdownNode(tree)) applyObsidianHighlights(tree);
  };
}

function renderMarkdownCodeBlock({ children }: { children?: ReactNode }) {
  const child = Children.toArray(children).find(isValidElement);
  if (child?.type === "code") {
    const props = child.props as { className?: string; children?: ReactNode };
    if (props.className?.split(/\s+/).includes("language-mermaid")) {
      return <MermaidDiagram source={String(props.children ?? "").replace(/\n$/, "")} />;
    }
  }
  return <pre>{children}</pre>;
}

export function NotesPage() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeReadRef = useRef(0);
  const [note, setNote] = useState<PreviewNote | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function readMarkdown(file?: File) {
    if (!file) return;
    const readId = activeReadRef.current + 1;
    activeReadRef.current = readId;
    if (!file.name.toLowerCase().endsWith(".md")) {
      setLoading(false);
      setError("请选择 Markdown（.md）文件。");
      return;
    }

    setLoading(true);
    setError("");
    setNote(null);

    try {
      const content = await file.text();
      if (activeReadRef.current === readId) setNote({ fileName: file.name, content });
    } catch {
      if (activeReadRef.current === readId) setError("文件读取失败，请重新选择文件。");
    } finally {
      if (activeReadRef.current === readId) setLoading(false);
    }
  }

  function openFilePicker() {
    fileInputRef.current?.click();
  }

  return (
    <section className="markdown-notes-page">
      <header className="markdown-notes-heading">
        <div>
          <p className="markdown-notes-kicker">学习资料</p>
          <h1>Markdown 笔记</h1>
          <p>上传一份 Markdown 文件，在这里安静地阅读。</p>
        </div>
        <UiButton type="button" onClick={openFilePicker} disabled={loading}>
          {loading ? <LoaderCircle size={18} aria-hidden="true" /> : <FileUp size={18} aria-hidden="true" />}
          {note ? "更换文件" : "上传 .md 文件"}
        </UiButton>
        <input
          ref={fileInputRef}
          className="markdown-notes-file-input"
          type="file"
          accept=".md,text/markdown"
          aria-label="选择 Markdown 文件"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            void readMarkdown(file);
          }}
        />
      </header>

      <p className="markdown-notes-retention">只在当前页面预览，不会保存。离开页面后需要重新上传。</p>

      {error && <p className="markdown-notes-error" role="alert">{error}</p>}

      {note ? (
        <UiCard className="markdown-notes-document" hover={false}>
          <div className="markdown-notes-document-heading">
            <div className="markdown-notes-document-title">
              <FileText size={18} aria-hidden="true" />
              <h2>{note.fileName}</h2>
            </div>
            <span>只读预览</span>
          </div>
          <div className="markdown-notes-content">
            {note.content.trim() ? (
              <Markdown remarkPlugins={[remarkGfm, remarkObsidianHighlights]} components={{
                img: ({ alt }) => <span className="markdown-notes-image-placeholder">图片未导入{alt ? `：${alt}` : ""}</span>,
                pre: renderMarkdownCodeBlock,
              }}>
                {note.content}
              </Markdown>
            ) : <p className="markdown-notes-empty-file">这个文件没有正文内容。</p>}
          </div>
        </UiCard>
      ) : (
        <UiCard className="markdown-notes-empty" hover={false}>
          <div className="markdown-notes-empty-icon"><FileText size={25} aria-hidden="true" /></div>
          <UiLabel className="markdown-notes-empty-label">本地预览</UiLabel>
          <h2>{loading ? "正在读取文件…" : "还没有打开笔记"}</h2>
          <p>选择一个 .md 文件，标题、列表、表格和代码等常见 Markdown 内容会以阅读页面呈现。</p>
          <UiButton type="button" variant="outline" onClick={openFilePicker} disabled={loading}>
            {loading ? <LoaderCircle size={18} aria-hidden="true" /> : <FileUp size={18} aria-hidden="true" />}
            选择 Markdown 文件
          </UiButton>
        </UiCard>
      )}
    </section>
  );
}
