from __future__ import annotations

import sqlite3
from typing import Any

from api.schemas import ItemCreate, LearningBatchInput
from api.services import items as items_service
from api.services import learning_sets as learning_sets_service
from api.services import wordbook as wordbook_service
from api.services.learning_item_intake import (
    SQLiteIntakePersistence,
    intake_learning_item,
    lookup_missing_meanings,
)
from api.utils import normalize_term


def add_batch(conn: sqlite3.Connection, payload: LearningBatchInput, user_id: str | None) -> dict[str, Any]:
    lookup_terms = [
        (normalize_term(entry.text), entry.item_type)
        for entry in payload.items
        if items_service.meaning_is_missing(entry.meaning_zh)
    ]
    lookup_cache: dict[str, dict[str, Any]] | None = None

    def lookup_adapter(text: str, item_type: str) -> dict[str, Any] | None:
        nonlocal lookup_cache
        if lookup_cache is None:
            # The batch adapter may use a batched provider call, but it is
            # reached only when the intake module determines lookup is needed.
            lookup_cache = lookup_missing_meanings(conn, lookup_terms)
        return lookup_cache.get(normalize_term(text))

    # Resolve lookups before writing. Intake uses savepoints on the request
    # connection so adding each result to the personal set cannot hold a writer
    # lock while the next item opens its own database transaction.
    conn.commit()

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
        if result["outcome"] != "skipped":
            personal_set_id = learning_sets_service.ensure_personal_set(conn, user_id)
            learning_sets_service.add_item_to_set(
                conn,
                set_id=personal_set_id,
                user_id=user_id,
                item=item,
            )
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
        "needs_definition_count": sum(1 for item in results if item["needs_definition"]),
        "items": results,
    }
