import { useEffect, useState } from "react";

type MermaidResult = { svg: string; error: string };

let nextDiagramId = 0;
let mermaidModule: Promise<typeof import("mermaid").default> | undefined;

function loadMermaid() {
  mermaidModule ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "neutral",
    });
    return mermaid;
  });
  return mermaidModule;
}

export function MermaidDiagram({ source }: { source: string }) {
  const [result, setResult] = useState<MermaidResult>({ svg: "", error: "" });

  useEffect(() => {
    let active = true;
    const id = `markdown-note-mermaid-${++nextDiagramId}`;
    setResult({ svg: "", error: "" });

    void loadMermaid()
      .then((mermaid) => mermaid.render(id, source))
      .then(({ svg }) => {
        if (active) setResult({ svg, error: "" });
      })
      .catch(() => {
        if (active) setResult({ svg: "", error: "图表语法无法解析，已保留原始代码。" });
      });

    return () => {
      active = false;
    };
  }, [source]);

  return (
    <div className="markdown-notes-mermaid" aria-label="Mermaid 图表">
      {result.svg ? (
        <div className="markdown-notes-mermaid-svg" role="img" dangerouslySetInnerHTML={{ __html: result.svg }} />
      ) : result.error ? (
        <div className="markdown-notes-mermaid-error" role="status">
          <p>{result.error}</p>
          <pre><code>{source}</code></pre>
        </div>
      ) : (
        <p className="markdown-notes-mermaid-loading" role="status">正在绘制图表…</p>
      )}
    </div>
  );
}
