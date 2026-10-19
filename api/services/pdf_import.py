from __future__ import annotations

import re
import subprocess
import sys
import tempfile
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
CONVERTER = PROJECT_ROOT / "tools" / "pdf_to_markdown.py"


def markdown_to_article_text(markdown: str) -> str:
    """Keep the converted reading content while hiding Markdown-only syntax."""
    lines: list[str] = []
    for raw_line in markdown.splitlines():
        line = raw_line.strip()
        if not line or line.startswith(">") or line.startswith("!["):
            if lines and lines[-1] != "":
                lines.append("")
            continue
        line = re.sub(r"^#{1,6}\s*", "", line)
        line = re.sub(r"^-\s+", "", line)
        lines.append(line)
    content = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    if len(content) < 20:
        raise ValueError("没有从 PDF 中提取到可阅读正文")
    return content


def convert_pdf(pdf_path: Path) -> tuple[str, str]:
    """Return (Markdown, readable article text) for a local PDF."""
    if getattr(sys, "frozen", False):
        from tools.pdf_to_markdown import extract_text_layer, ocr_pages, format_markdown

        pages = extract_text_layer(pdf_path) or ocr_pages(pdf_path, 300, 6)
        markdown = format_markdown(pages, pdf_path.stem)
        return markdown, markdown_to_article_text(markdown)
    if not CONVERTER.exists():
        raise RuntimeError("PDF 转换器不存在")
    with tempfile.TemporaryDirectory(prefix="reading-pdf-") as temp_name:
        output_path = Path(temp_name) / "converted.md"
        subprocess.run(
            [sys.executable, str(CONVERTER), "--engine", "auto", str(pdf_path), str(output_path)],
            cwd=PROJECT_ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        markdown = output_path.read_text(encoding="utf-8")
    return markdown, markdown_to_article_text(markdown)
