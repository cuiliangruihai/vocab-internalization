#!/usr/bin/env python3
"""Convert text PDFs and scanned PDFs into readable Markdown.

The converter intentionally keeps the source wording and page order.  For
scanned pages it uses Poppler for rendering and Tesseract for OCR, then applies
small, conservative cleanup rules for common exam-PDF artifacts.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path


def native_document(mode: str, *arguments: str | Path) -> str | None:
    tool = os.environ.get("VOCAB_DOCUMENT_TOOL")
    if not tool:
        return None
    return subprocess.run([tool, mode, *(str(value) for value in arguments)], check=True,
                          capture_output=True, text=True, timeout=600).stdout


WATERMARK_RE = re.compile(r"(?:淘宝店铺|shop\d+\.taobao\.com|JE[-\s]?E?H?E?HE|Mbdscth|EHH|english-exam\.lazynote\.cn)", re.I)

OCR_REPAIRS = [
    (re.compile(r"Section\s+IT\b", re.I), "Section II"),
    (re.compile(r"Section\s+IIT\b", re.I), "Section III"),
    (re.compile(r"^Section\s+II\s+Writing$", re.I), "Section III Writing"),
    (re.compile(r"\bfist\b", re.I), "list"),
    (re.compile(r"\beve contact\b", re.I), "eye contact"),
    (re.compile(r"\beve-tracking\b", re.I), "eye-tracking"),
    (re.compile(r"\beve fixations\b", re.I), "Eye fixations"),
    (re.compile(r"\beve fixactions\b", re.I), "Eye fixations"),
    (re.compile(r"\beves\b", re.I), "eyes"),
    (re.compile(r"\bdecetving\b", re.I), "deceiving"),
    (re.compile(r"\beye-cotching\b", re.I), "eye-catching"),
    (re.compile(r"\bstmilar\b", re.I), "similar"),
    (re.compile(r"\bZhe New Republic\b", re.I), "The New Republic"),
    (re.compile(r"\bUnite Sates\b", re.I), "United States"),
    (re.compile(r"\bclear warming\b", re.I), "clear warning"),
    (re.compile(r"\bto in involve\b", re.I), "to involve"),
    (re.compile(r"\bpublic worming\b", re.I), "public warning"),
    (re.compile(r"__?I1\b", re.I), "__11"),
    (re.compile(r"\bcoming a cross\b", re.I), "coming across"),
    (re.compile(r"\b1n policymaking\b", re.I), "in policymaking"),
    (re.compile(r"\[Clif\b", re.I), "[C] If"),
    (re.compile(r"\[BJ(?=external)", re.I), "[B] "),
    (re.compile(r"\[B(?=its\b)", re.I), "[B] "),
    (re.compile(r"\[A\]eve\b", re.I), "[A] Eye"),
    (re.compile(r"\[Al\]", re.I), "[A]"),
    (re.compile(r"\[Al(?=\s)", re.I), "[A]"),
    (re.compile(r"\bhigh-functioning men with some autistic spectrum symptoms\b", re.I), "high-functioning men with some autistic-spectrum symptoms"),
    (re.compile(r"\b(14|17)\s+centur(?:y|ies)\b", re.I), lambda match: f"{match.group(1)}th century"),
]


def natural_key(path: Path) -> tuple[int, str]:
    match = re.search(r"(\d+)", path.stem)
    return (int(match.group(1)) if match else 0, path.name)


def run_checked(command: list[str]) -> str:
    result = subprocess.run(command, check=True, capture_output=True, text=True)
    return result.stdout


def extract_text_layer(pdf_path: Path) -> list[str]:
    native = native_document("text", pdf_path)
    if native is not None:
        pages = json.loads(native)
        return pages if sum(len(re.sub(r"\s+", "", page)) for page in pages) >= 300 else []
    try:
        import pdfplumber
    except ImportError:
        return []

    pages: list[str] = []
    with pdfplumber.open(pdf_path) as pdf:
        for page in pdf.pages:
            pages.append(page.extract_text(x_tolerance=2, y_tolerance=3) or "")
    meaningful = sum(len(re.sub(r"\s+", "", page)) for page in pages)
    return pages if meaningful >= 300 else []


def ocr_pages(pdf_path: Path, dpi: int, psm: int) -> list[str]:
    native = native_document("ocr", pdf_path)
    if native is not None:
        return json.loads(native)
    if not shutil.which("pdftoppm"):
        raise RuntimeError("找不到 pdftoppm，请安装 Poppler")
    if not shutil.which("tesseract"):
        raise RuntimeError("找不到 tesseract，请安装 Tesseract OCR")

    with tempfile.TemporaryDirectory(prefix="pdf-to-md-") as temp_name:
        prefix = Path(temp_name) / "page"
        subprocess.run(
            ["pdftoppm", "-png", "-r", str(dpi), str(pdf_path), str(prefix)],
            check=True,
            capture_output=True,
        )
        images = sorted(Path(temp_name).glob("page-*.png"), key=natural_key)
        pages = []
        for image in images:
            text = run_checked(["tesseract", str(image), "stdout", "-l", "eng", "--psm", str(psm)])
            pages.append(text)
        return pages


def find_mineru() -> str | None:
    candidates = [shutil.which("mineru"), str(Path(__file__).resolve().parents[1] / ".venv/bin/mineru")]
    for candidate in candidates:
        if candidate and Path(candidate).is_file() and Path(candidate).stat().st_mode & 0o111:
            return candidate
    return None


def mineru_markdown(pdf_path: Path, mineru_bin: str) -> str:
    with tempfile.TemporaryDirectory(prefix="pdf-to-md-mineru-") as temp_name:
        output_dir = Path(temp_name) / "output"
        subprocess.run(
            [mineru_bin, "-p", str(pdf_path), "-o", str(output_dir), "-b", "pipeline", "-m", "ocr"],
            check=True,
        )
        candidates = list(output_dir.rglob("*.md"))
        if not candidates:
            raise RuntimeError("MinerU 未生成 Markdown 文件")
        return max(candidates, key=lambda path: path.stat().st_size).read_text(encoding="utf-8")


def mineru_export(pdf_path: Path, mineru_bin: str, output_dir: Path) -> Path:
    """Run MinerU into a durable directory and return its Markdown path.

    The reading importer only needs the text, while online exam mode also
    needs page metadata and extracted images. Keeping the MinerU bundle lets
    both consumers use the same local conversion pass.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [mineru_bin, "-p", str(pdf_path), "-o", str(output_dir), "-b", "pipeline", "-m", "ocr"],
        check=True,
    )
    candidates = list(output_dir.rglob("*.md"))
    if not candidates:
        raise RuntimeError("MinerU 未生成 Markdown 文件")
    return max(candidates, key=lambda path: path.stat().st_size)


def prepare_mineru_text(text: str) -> str:
    table_match = re.search(r"<table>.*?</table>", text, flags=re.I | re.S)
    if table_match:
        rows: list[str] = []
        for row in re.findall(r"<tr>(.*?)</tr>", table_match.group(0), flags=re.I | re.S):
            cells = [re.sub(r"<[^>]+>", "", cell).strip() for cell in re.findall(r"<td>(.*?)</td>", row, flags=re.I | re.S)]
            if not cells:
                continue
            first = re.match(r"^(\d+)\.\s*(.*)$", cells[0])
            if first:
                rows.append(f"{first.group(1)}. " + " ".join([first.group(2), *cells[1:]]))
        text = text[: table_match.start()] + "\n".join(rows) + text[table_match.end() :]

    prepared: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("![]("):
            prepared.append("")
            continue
        if line.startswith("# 2020"):
            continue
        line = re.sub(r"^#{1,6}\s*", "", line)
        prepared.append(line)
    return "\n".join(prepared)


def clean_page(text: str) -> str:
    cleaned_lines: list[str] = []
    for raw_line in text.splitlines():
        line = re.sub(r"\s+", " ", raw_line).strip()
        if not line or WATERMARK_RE.search(line):
            continue
        if line in {"_b BF »", "2020 FSH MLHALASA—FicRid (—) AM"}:
            continue
        for pattern, replacement in OCR_REPAIRS:
            line = pattern.sub(replacement, line)
        line = re.sub(r"(\[[A-G]\])(?=\S)", r"\1 ", line, flags=re.I)
        if re.fullmatch(r"4\]\.?", line):
            line = "41."
        cleaned_lines.append(line)
    return "\n".join(cleaned_lines)


def split_options(line: str) -> tuple[str, list[str]] | None:
    markers = list(re.finditer(r"\[\s*([A-G])\s*\]\s*", line, re.I))
    if len(markers) < 2:
        return None
    prefix = line[: markers[0].start()].strip()
    options: list[str] = []
    for index, marker in enumerate(markers):
        end = markers[index + 1].start() if index + 1 < len(markers) else len(line)
        value = line[marker.end() : end].strip(" .")
        options.append(f"[{marker.group(1).upper()}] {value}")
    return prefix, options


def format_markdown(pages: list[str], source_name: str, image_link: str = "") -> str:
    lines: list[str] = [f"# {source_name}", "", "> 本文由扫描 PDF 经高清 OCR 转换；题目顺序按原 PDF 保留。", ""]
    raw = "\n".join(clean_page(page) for page in pages)
    raw = re.sub(r"\n{3,}", "\n\n", raw)

    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped:
            if lines and lines[-1] != "":
                lines.append("")
            continue

        if re.match(r"^2020\s+.*Section I\b", stripped, re.I):
            lines.extend(["## Section I - Use of English", ""])
            continue
        if re.match(r"^Section I\s+Use of English", stripped, re.I):
            lines.extend(["## Section I - Use of English", ""])
            continue
        if re.match(r"^Section II\s+Reading Comprehension", stripped, re.I):
            lines.extend(["## Section II - Reading Comprehension", ""])
            continue
        if re.match(r"^Section III\s+Writing", stripped, re.I):
            lines.extend(["## Section III - Writing", ""])
            continue
        if re.fullmatch(r"Part\s+[A-C]", stripped, re.I):
            lines.extend([f"### {stripped}", ""])
            continue
        if re.fullmatch(r"Text\s+[1-4]", stripped, re.I):
            lines.extend([f"### {stripped}", ""])
            continue

        # Some clean, text-layer PDFs put the first option on the same line as
        # the question number, but leave the remaining options on later lines:
        # ``1. [ A ] first option``. Preserve that first option instead of
        # treating it as part of the prompt.
        inline_question = re.match(r"^(\d{1,2})\.?\s*(.*)$", stripped)
        if inline_question:
            first_option = re.match(r"^\[\s*([A-G])\s*\]\s*(.*)$", inline_question.group(2), re.I)
            if first_option:
                lines.extend([f"#### {inline_question.group(1)}.", f"- [{first_option.group(1).upper()}] {first_option.group(2).strip()}", ""])
                continue

        options = split_options(stripped)
        if options:
            prefix, values = options
            if prefix:
                question_match = re.match(r"^(\d{1,2})\.?\s*(.*)$", prefix)
                if question_match:
                    question_text = question_match.group(2).strip()
                    heading = f"#### {question_match.group(1)}."
                    if question_text:
                        heading += f" {question_text}"
                    lines.extend([heading, ""])
                else:
                    lines.append(prefix)
            lines.extend([f"- {value}" for value in values])
            lines.append("")
            continue

        option_match = re.match(r"^\[\s*([A-G])\s*\]\s*(.*)$", stripped, re.I)
        if option_match:
            lines.extend([f"- [{option_match.group(1).upper()}] {option_match.group(2).strip()}", ""])
            continue

        # Require an explicit question separator. Without it, wrapped passage
        # lines such as ``2 our experiences...`` are mistaken for question 2.
        question_match = re.match(r"^(\d{1,2})\s*[.)．、:：]\s*(.+)$", stripped)
        if question_match:
            question_text = question_match.group(2).strip(" .")
            heading = f"#### {question_match.group(1)}."
            if question_text:
                heading += f" {question_text}"
            lines.extend([heading, ""])
            continue

        lines.append(stripped)

    result = "\n".join(lines)
    result = re.sub(r"\n{3,}", "\n\n", result).strip() + "\n"
    if image_link:
        result = result.rstrip() + f"\n\n{image_link.strip()}\n"
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert a PDF into readable Markdown")
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--engine", choices=["auto", "mineru", "ocr"], default="auto")
    parser.add_argument("--dpi", type=int, default=300)
    parser.add_argument("--psm", type=int, default=6, help="Tesseract page segmentation mode")
    parser.add_argument("--image-link", default="", help="Optional Markdown image link appended to the output")
    args = parser.parse_args()

    pages: list[str] = []
    mode = ""
    mineru_bin = find_mineru()
    if args.engine in {"auto", "mineru"} and mineru_bin:
        try:
            pages = [prepare_mineru_text(mineru_markdown(args.input, mineru_bin))]
            mode = "MinerU pipeline OCR"
        except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
            if args.engine == "mineru":
                raise SystemExit(f"MinerU 转换失败: {exc}") from exc
            print(f"MinerU 不可用，回退到本地 OCR: {exc}")
    elif args.engine == "mineru":
        raise SystemExit("找不到 MinerU，请先安装 mineru；或使用 --engine ocr")

    if not pages:
        pages = extract_text_layer(args.input)
        mode = "text-layer"
        if not pages:
            pages = ocr_pages(args.input, args.dpi, args.psm)
            mode = f"OCR {args.dpi}dpi psm{args.psm}"

    source_name = args.input.stem
    markdown = format_markdown(pages, source_name, args.image_link)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(markdown, encoding="utf-8")
    print(f"converted {args.input} -> {args.output} ({mode}, {len(pages)} pages)")


if __name__ == "__main__":
    main()
