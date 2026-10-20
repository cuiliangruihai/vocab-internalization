from __future__ import annotations

import sqlite3
from typing import Any

from api.schemas import ItemCreate, LearningBatchInput
from api.services import items as items_service
from api.services import wordbook as wordbook_service
from api.services.learning_item_intake import (
    LearningSetTarget,
    SQLiteIntakePersistence,
    intake_learning_item,
    prepare_intake_lookups,
)
from api.utils import normalize_term


def add_batch(conn: sqlite3.Connection, payload: LearningBatchInput, user_id: str | None) -> dict[str, Any]:
    lookup_terms = [
        (normalize_term(entry.text), entry.item_type)
        for entry in payload.items
        if items_service.meaning_is_missing(entry.meaning_zh)
    ]
    lookup_cache = prepare_intake_lookups(conn, lookup_terms, user_id)

    def lookup_adapter(text: str, item_type: str) -> dict[str, Any] | None:
        return lookup_cache.get(normalize_term(text))

    results: list[dict[str, Any]] = []
    created_count = 0
    reused_count = 0
    skipped_count = 0
    failed_count = 0
    persistence = SQLiteIntakePersistence(connection=conn)

    for entry in payload.items:
        text = normalize_term(entry.text)
        priority = entry.goal or payload.goal

        try:
            result = intake_learning_item(
                ItemCreate(
                    text=text,
                    item_type=entry.item_type,
                    meaning_zh=(entry.meaning_zh or "待补充释义").strip(),
                    phonetic=entry.phonetic,
                    phonetic_parts=entry.phonetic_parts,
                    example_sentence=entry.example_sentence,
                    example_translation=entry.example_translation,
                    priority=priority,
                    note=entry.note,
                ),
                user_id=user_id,
                source_type=payload.source,
                persistence=persistence,
                learning_set=LearningSetTarget(),
                lookup_adapter=lookup_adapter,
                explicit_priority=(entry.goal == "core") or (payload.goal == "core" and "goal" in payload.model_fields_set),
                explicit_import=True,
                allow_new_sense=not items_service.meaning_is_missing(entry.meaning_zh),
            )
        except Exception:
            results.append({
                "text": text,
                "result": "failed",
                "needs_definition": False,
                "error": "本条纳入失败",
            })
            failed_count += 1
            continue
        item = result["item"]
        item["word_book"] = wordbook_service.word_book_match(conn, item["text"])
        item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
        item["result"] = result["outcome"]
        results.append(item)
        created_count += result["outcome"] == "created"
        reused_count += result["outcome"] == "reused"
        skipped_count += result["outcome"] == "skipped"

    return {
        "created_count": created_count,
        "reused_count": reused_count,
        "skipped_count": skipped_count,
        "failed_count": failed_count,
        "pending_count": sum(item.get("result") == "pending" for item in results),
        "needs_definition_count": sum(1 for item in results if item["needs_definition"]),
        "items": results,
    }
