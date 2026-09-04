#!/usr/bin/env python3
"""Backfill writing and translation sections into existing CET papers.

The CET parser used to keep only questions 1-55.  This migration preserves
those rows and any existing attempts, adding only the missing subjective
sections, blocks, and questions.
"""

from __future__ import annotations

import sys
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import deps
from api.services import exams as exam_service
from api.services.cet import parse_cet_document
from tools.pdf_to_markdown import extract_text_layer


SUBJECTIVE_SECTIONS = ("Part I 写作", "Part IV 翻译")


def _insert_section_content(conn, paper_id: str, parsed: dict, section_title: str, section_position: int, block_position: int, question_position: int) -> bool:
    source_section = next((section for section in parsed["sections"] if section["title"] == section_title), None)
    if not source_section:
        return False
    source_questions = [question for question in parsed["questions"] if question.get("section_id") == source_section["id"]]
    if not source_questions:
        return False

    section_id = str(uuid4())
    conn.execute(
        "INSERT INTO exam_sections (id,paper_id,title,instructions,position,source_page) VALUES (?,?,?,?,?,?)",
        (section_id, paper_id, section_title, source_section.get("instructions"), section_position, source_section.get("source_page")),
    )
    block_map: dict[str, str] = {}
    for source_block in parsed["blocks"]:
        if source_block.get("section_id") != source_section["id"]:
            continue
        block_id = str(uuid4())
        block_map[source_block["id"]] = block_id
        conn.execute(
            "INSERT INTO exam_content_blocks (id,paper_id,section_id,block_type,title,content,image_path,source_page,source_bbox,position) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                block_id,
                paper_id,
                section_id,
                source_block["block_type"],
                source_block.get("title"),
                source_block.get("content", ""),
                source_block.get("image_path"),
                source_block.get("source_page"),
                exam_service._dump(source_block.get("source_bbox")) if source_block.get("source_bbox") else None,
                block_position,
            ),
        )

    for offset, source_question in enumerate(source_questions):
        if conn.execute("SELECT 1 FROM exam_questions WHERE paper_id=? AND number=?", (paper_id, source_question["number"])).fetchone():
            continue
        conn.execute(
            "INSERT INTO exam_questions (id,paper_id,section_id,content_block_id,option_group_id,number,question_type,prompt,options_json,correct_answer,answer_source,reference_answer,points,source_page,source_bbox,confidence,issue_codes,position) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                str(uuid4()),
                paper_id,
                section_id,
                block_map.get(source_question.get("content_block_id")),
                None,
                source_question["number"],
                source_question["question_type"],
                source_question.get("prompt", ""),
                exam_service._dump(source_question.get("options", [])),
                source_question.get("correct_answer"),
                source_question.get("answer_source", "none"),
                source_question.get("reference_answer"),
                source_question.get("points"),
                source_question.get("source_page"),
                exam_service._dump(source_question.get("source_bbox")) if source_question.get("source_bbox") else None,
                source_question.get("confidence", 1),
                exam_service._dump(source_question.get("issue_codes", [])),
                question_position + offset,
            ),
        )
    return True


def migrate() -> int:
    with deps.connect() as conn:
        papers = conn.execute(
            "SELECT id,title,original_path FROM exam_papers WHERE exam_category IN ('cet4','cet6') ORDER BY title"
        ).fetchall()

    updated = 0
    for paper in papers:
        source = Path(paper["original_path"]) if paper["original_path"] else None
        if not source or not source.exists():
            print(f"跳过 {paper['title']}：找不到原始 PDF")
            continue
        parsed = parse_cet_document(extract_text_layer(source), source.name)
        with deps.connect() as conn:
            existing_titles = {row["title"] for row in conn.execute("SELECT title FROM exam_sections WHERE paper_id=?", (paper["id"],))}
            missing = [title for title in SUBJECTIVE_SECTIONS if title not in existing_titles]
            if not missing:
                continue

            if "Part I 写作" in missing:
                conn.execute("UPDATE exam_sections SET position=position+1 WHERE paper_id=?", (paper["id"],))
                conn.execute("UPDATE exam_content_blocks SET position=position+1 WHERE paper_id=?", (paper["id"],))
                conn.execute("UPDATE exam_questions SET position=position+1 WHERE paper_id=?", (paper["id"],))
                _insert_section_content(conn, paper["id"], parsed, "Part I 写作", 0, 0, 0)

            if "Part IV 翻译" in missing:
                section_position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM exam_sections WHERE paper_id=?", (paper["id"],)).fetchone()[0]
                block_position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM exam_content_blocks WHERE paper_id=?", (paper["id"],)).fetchone()[0]
                question_position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM exam_questions WHERE paper_id=?", (paper["id"],)).fetchone()[0]
                _insert_section_content(conn, paper["id"], parsed, "Part IV 翻译", section_position, block_position, question_position)

            total_questions = conn.execute("SELECT COUNT(*) FROM exam_questions WHERE paper_id=?", (paper["id"],)).fetchone()[0]
            conn.execute("UPDATE exam_papers SET total_questions=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (total_questions, paper["id"]))
            updated += 1
            print(f"已补全 {paper['title']}：{', '.join(missing)}")
    return updated


if __name__ == "__main__":
    print(f"完成 {migrate()} 份 CET 试卷的主观题补全")
