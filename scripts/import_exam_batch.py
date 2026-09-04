#!/usr/bin/env python3
"""Import the downloaded CET and postgraduate English exam PDFs.

The source directory contains both complete papers and companion PDFs that
only contain a shared listening/reading section.  The default import policy is
deliberately conservative: only a complete, structurally validated paper is
put into the online exam library.  ``--dry-run`` reports the same decisions
without changing the database.
"""

from __future__ import annotations

import argparse
import contextlib
from html.parser import HTMLParser
import io
import re
import sys
from pathlib import Path
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.init_db import init_db
from api.services import exams as exam_service
from api.services.cet import parse_cet_answer_key, parse_cet_document
from api.services.kaoyan import parse_kaoyan_analysis_answers, parse_kaoyan_document
from tools.pdf_to_markdown import extract_text_layer


CET_FILENAME_RE = re.compile(r"^(cet[46])_(20\d{2})_(\d{2})_(\d+(?:-\d+)?)\.pdf$", re.I)
KAOYAN_FILENAME_RE = re.compile(r"^kaoyan_english_(one|two)_(20\d{2})\.pdf$", re.I)


class _AnswerRowParser(HTMLParser):
    """Collect the answer-summary rows from a Lazynote paper page."""

    def __init__(self) -> None:
        super().__init__()
        self.active = False
        self.current = ""
        self.rows: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "tr":
            return
        attributes = dict(attrs)
        if (attributes.get("id") or "").startswith("ans-"):
            self.active = True
            self.current = ""

    def handle_endtag(self, tag: str) -> None:
        if tag == "tr" and self.active:
            self.rows.append(self.current)
            self.active = False

    def handle_data(self, data: str) -> None:
        if self.active:
            self.current += f" {data}"


def fetch_cet_web_answers(category: str, year: str, month: str, set_number: str) -> dict[int, str]:
    """Read the answer-summary table when the paper PDF has no answer key."""

    slug = f"{year}-{month}-{set_number}"
    url = f"https://english-exam.lazynote.cn/{category}/paper/{slug}/"
    try:
        request = Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urlopen(request, timeout=20) as response:
            html = response.read().decode("utf-8", "ignore")
    except Exception:
        return {}
    parser = _AnswerRowParser()
    parser.feed(html)
    answers: dict[int, str] = {}
    for row in parser.rows:
        # CET-6 Part III Section B can use a pool through Q; the other
        # objective sections use A-D and the word bank uses A-O.
        for match in re.finditer(r"(?<!\d)(\d{1,2})\s+([A-Q])(?=\s|·|$)", row, re.I):
            number = int(match.group(1))
            if 1 <= number <= 55:
                answers[number] = match.group(2).upper()
    return answers


def read_pdf_pages(path: Path) -> list[str]:
    # pdfplumber can emit warnings for a few legacy PDFs.  They do not affect
    # the text extraction, so keep the batch report focused on import results.
    with contextlib.redirect_stderr(io.StringIO()):
        return extract_text_layer(path)


def import_cet(root: Path, dry_run: bool) -> tuple[list[str], list[str]]:
    imported: list[str] = []
    skipped: list[str] = []
    for source in sorted(root.glob("cet[46]_*.pdf")):
        match = CET_FILENAME_RE.match(source.name)
        if not match:
            skipped.append(f"{source.name}: 文件名无法识别")
            continue
        exam_code, year_text, month_text, set_text = match.groups()
        pages = read_pdf_pages(source)
        if not pages:
            skipped.append(f"{source.name}: 没有可用文本层")
            continue
        parsed = parse_cet_document(pages, source.name)
        objective_count = sum(question["question_type"] in {"single_choice", "shared_choice"} for question in parsed["questions"])
        subjective_types = {question["question_type"] for question in parsed["questions"] if question["question_type"] in {"short_text", "long_text"}}
        if objective_count != 55 or not {"short_text", "long_text"}.issubset(subjective_types) or parsed["issues"]:
            skipped.append(
                f"{source.name}: 非完整整卷（客观题 {objective_count}/55，主观题 {len(subjective_types)}/2，{len(parsed['issues'])} 个结构问题）"
            )
            continue
        answers = fetch_cet_web_answers(exam_code.lower(), year_text, month_text, set_text)
        if not answers:
            answers = parse_cet_answer_key("\n".join(pages))
        parsed = parse_cet_document(pages, source.name, answers=answers)
        title = f"{exam_code.upper()} {year_text}年{month_text}月第{set_text}套"
        if not dry_run:
            exam_service.import_local_parsed_paper(
                source=source,
                title=title,
                category=exam_code.lower(),
                year=int(year_text),
                variant=f"第{set_text}套",
                pages=pages,
                parsed=parsed,
                answers=answers,
            )
        imported.append(f"{title}（答案 {len(answers)} 题）")
    return imported, skipped


def import_kaoyan(root: Path, dry_run: bool) -> tuple[list[str], list[str]]:
    imported: list[str] = []
    skipped: list[str] = []
    for source in sorted(root.glob("kaoyan_english_*.pdf")):
        match = KAOYAN_FILENAME_RE.match(source.name)
        if not match:
            continue
        variant_code, year_text = match.groups()
        analysis = source.with_name(f"{source.stem}_analysis.pdf")
        pages = read_pdf_pages(source)
        if not pages:
            skipped.append(f"{source.name}: 没有可用文本层")
            continue
        answer_text = ""
        if analysis.exists():
            answer_pages = read_pdf_pages(analysis)
            answer_text = "\n".join(answer_pages)
        answers = parse_kaoyan_analysis_answers(answer_text)
        variant = "英语一" if variant_code.lower() == "one" else "英语二"
        parsed = parse_kaoyan_document(
            pages,
            source_name=source.name,
            answers=answers,
        )
        expected = 52 if variant_code.lower() == "one" else 48
        if len(parsed["questions"]) != expected or parsed["issues"]:
            skipped.append(
                f"{source.name}: 结构校验失败（{len(parsed['questions'])}/{expected} 题，{len(parsed['issues'])} 个问题）"
            )
            continue
        title = f"考研{variant} {year_text}年真题"
        if not dry_run:
            exam_service.import_local_parsed_paper(
                source=source,
                title=title,
                category="kaoyan",
                year=int(year_text),
                variant=variant,
                pages=pages,
                parsed=parsed,
                answers=answers,
            )
        imported.append(f"{title}（答案 {len(answers)} 题）")
    return imported, skipped


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="只解析并报告，不写入数据库")
    args = parser.parse_args()

    batch_root = ROOT / "data" / "exams" / "batch"
    cet_root = batch_root / "lazynote"
    kaoyan_root = batch_root / "kaoyan"
    if not cet_root.exists() or not kaoyan_root.exists():
        parser.error("找不到已下载的 data/exams/batch 目录")

    if not args.dry_run:
        init_db()
    cet4_imported, cet4_skipped = import_cet(cet_root / "cet4", args.dry_run)
    cet6_imported, cet6_skipped = import_cet(cet_root / "cet6", args.dry_run)
    one_imported, one_skipped = import_kaoyan(kaoyan_root, args.dry_run)

    imported = cet4_imported + cet6_imported + one_imported
    skipped = cet4_skipped + cet6_skipped + one_skipped
    mode = "预览" if args.dry_run else "已导入"
    print(f"{mode} {len(imported)} 张完整试卷")
    print(f"CET4: {len(cet4_imported)}，CET6: {len(cet6_imported)}，考研: {len(one_imported)}")
    for item in imported:
        print(f"  OK {item}")
    print(f"跳过 {len(skipped)} 个非整卷或无法解析的文件")
    for item in skipped:
        print(f"  SKIP {item}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
