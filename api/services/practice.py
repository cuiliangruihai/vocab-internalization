from __future__ import annotations

import json
import random
import sqlite3
from typing import Any, Callable
from uuid import uuid4

from api.schemas import Skill
from api.services.memory import task_type_for_skill
from api.utils import normalize_term, row_to_dict


FALLBACK_DISTRACTORS = [
    "拒绝", "保持", "影响", "明显的优势", "建立", "维持", "方法", "接近",
    "动力", "放弃", "发展", "提供", "发现", "表达", "处理", "减少",
    "环境", "结果", "资源", "改善", "保护", "创造", "分析", "解决",
]

PLACEHOLDER_MEANINGS = {"待补充释义", "正在补全释义…", "释义暂时不可用"}


def has_practice_meaning(item: dict[str, Any] | None) -> bool:
    if not item:
        return False
    meaning = (item.get("meaning_zh") or "").strip()
    return bool(meaning) and meaning not in PLACEHOLDER_MEANINGS


def meaning_options(conn: sqlite3.Connection, item: dict[str, Any]) -> list[str]:
    same_type = [
        row["meaning_zh"]
        for row in conn.execute(
            """
            SELECT meaning_zh FROM learning_items
            WHERE id != ? AND item_type = ? AND user_id IS ? AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
            ORDER BY RANDOM()
            LIMIT 3
            """,
            (item["id"], item.get("item_type", "word"), item.get("user_id")),
        )
    ]
    other_type = []
    if len(same_type) < 3:
        other_type = [
            row["meaning_zh"]
            for row in conn.execute(
                """
                SELECT meaning_zh FROM learning_items
                WHERE id != ? AND item_type != ? AND user_id IS ? AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
                ORDER BY RANDOM()
                LIMIT ?
                """,
                (item["id"], item.get("item_type", "word"), item.get("user_id"), 3 - len(same_type)),
            )
        ]
    distractors = same_type + other_type
    pool = list(dict.fromkeys(d for d in distractors if d and d != item.get("meaning_zh")))
    if len(pool) < 3:
        fallback = random.sample(FALLBACK_DISTRACTORS, min(len(FALLBACK_DISTRACTORS), 6))
        for fb in fallback:
            if fb not in pool and fb != item.get("meaning_zh"):
                pool.append(fb)
    options = [item["meaning_zh"], *pool[:3]]
    deduped = list(dict.fromkeys(o for o in options if o))[:4]
    random.shuffle(deduped)
    return deduped


def meaning_option_candidates(conn: sqlite3.Connection, user_id: str | None) -> list[tuple[str, str | None, str | None]]:
    """Load the distractor pool once for a request-level practice batch."""
    return [
        (row["id"], row["item_type"], row["meaning_zh"])
        for row in conn.execute(
            """
            SELECT id, item_type, meaning_zh
            FROM learning_items
            WHERE user_id IS ? AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
            """,
            (user_id,),
        )
    ]


def meaning_options_from_candidates(
    item: dict[str, Any], candidates: list[tuple[str, str | None, str | None]]
) -> list[str]:
    """Build one choice set from a request-level distractor pool."""
    same_type = [
        meaning
        for candidate_id, item_type, meaning in candidates
        if candidate_id != item["id"] and item_type == item.get("item_type", "word")
    ]
    random.shuffle(same_type)
    same_type = same_type[:3]
    other_type: list[str | None] = []
    if len(same_type) < 3:
        other_type = [
            meaning
            for candidate_id, item_type, meaning in candidates
            if candidate_id != item["id"] and item_type != item.get("item_type", "word")
        ]
        random.shuffle(other_type)
        other_type = other_type[: 3 - len(same_type)]
    distractors = same_type + other_type
    pool = list(dict.fromkeys(d for d in distractors if d and d != item.get("meaning_zh")))
    if len(pool) < 3:
        fallback = random.sample(FALLBACK_DISTRACTORS, min(len(FALLBACK_DISTRACTORS), 6))
        for fb in fallback:
            if fb not in pool and fb != item.get("meaning_zh"):
                pool.append(fb)
    options = [item["meaning_zh"], *pool[:3]]
    deduped = list(dict.fromkeys(o for o in options if o))[:4]
    random.shuffle(deduped)
    return deduped


def pending_tasks_by_key(conn: sqlite3.Connection, item_ids: list[str]) -> dict[tuple[str, str], dict[str, Any]]:
    """Fetch the newest pending task for every item/skill pair in batches."""
    pending: dict[tuple[str, str], dict[str, Any]] = {}
    for start in range(0, len(item_ids), 500):
        batch_ids = item_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch_ids)
        rows = conn.execute(
            f"""
            SELECT * FROM practice_tasks
            WHERE status = 'pending' AND item_id IN ({placeholders})
            ORDER BY created_at DESC
            """,
            batch_ids,
        ).fetchall()
        for row in rows:
            key = (row["item_id"], row["skill"])
            pending.setdefault(key, row_to_dict(row) or {})
    return pending


def _build_task(
    item: dict[str, Any],
    skill: Skill,
    options: list[str] | None,
    word_book: dict[str, Any] | None,
    task_id: str,
    source_context: dict[str, Any] | None = None,
    listening_audio: dict[str, Any] | None = None,
) -> dict[str, Any]:
    task_type = task_type_for_skill(skill)
    task = {
        "id": task_id,
        "item_id": item["id"],
        "item_text": item["text"],
        "skill": skill,
        "task_type": task_type,
        "prompt": f"请用 {item['text']} 写一个句子。" if skill == "usage" else item["text"] if skill in ("reading", "listening") else item["meaning_zh"],
        "correct_answer": item["meaning_zh"] if skill in ("reading", "listening") else item["text"],
        "example_sentence": item.get("example_sentence"),
        "example_translation": item.get("example_translation"),
        "options": options,
        "word_book": word_book,
    }
    if source_context:
        task.update(source_context)
    if listening_audio and skill in ("reading", "listening"):
        task["listening_audio"] = listening_audio
    return task


def _bulk_update_tasks(conn: sqlite3.Connection, updates: list[tuple[str, str, str, str, str | None]]) -> None:
    if not updates:
        return
    fields = ("task_type", "prompt", "correct_answer", "options")
    for start in range(0, len(updates), 100):
        batch = updates[start:start + 100]
        set_clauses = []
        params: list[Any] = []
        for field_index, field in enumerate(fields, 1):
            set_clauses.append(
                f"{field} = CASE id "
                + " ".join("WHEN ? THEN ?" for _ in batch)
                + f" ELSE {field} END"
            )
            params.extend(value for update in batch for value in (update[0], update[field_index]))
        ids = [update[0] for update in batch]
        placeholders = ",".join("?" for _ in ids)
        conn.execute(
            f"UPDATE practice_tasks SET {', '.join(set_clauses)} WHERE id IN ({placeholders})",
            [*params, *ids],
        )


def _bulk_insert_tasks(conn: sqlite3.Connection, inserts: list[tuple[Any, ...]]) -> None:
    if not inserts:
        return
    for start in range(0, len(inserts), 100):
        batch = inserts[start:start + 100]
        values = ",".join("(?,?,?,?,?,?,?,?)" for _ in batch)
        params = [value for row in batch for value in row]
        conn.execute(
            f"""
            INSERT INTO practice_tasks
              (id, user_id, item_id, skill, task_type, prompt, correct_answer, options)
            VALUES {values}
            """,
            params,
        )


def create_tasks_batch(
    conn: sqlite3.Connection,
    specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]],
    word_book_matches: dict[str, dict[str, Any]] | None = None,
    listening_audio_by_item: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Create or refresh a practice batch without per-task database lookups."""
    if not specs:
        return []
    item_ids = list(dict.fromkeys(item["id"] for item, _skill, _context in specs))
    has_choice_tasks = any(skill in ("reading", "listening") for _item, skill, _context in specs)
    candidates = meaning_option_candidates(conn, specs[0][0].get("user_id")) if has_choice_tasks else []
    pending = pending_tasks_by_key(conn, item_ids)
    matches = word_book_matches or {}
    listening_audio = listening_audio_by_item or {}
    tasks: list[dict[str, Any]] = []
    updates: list[tuple[str, str, str, str, str | None]] = []
    inserts: list[tuple[Any, ...]] = []

    for item, skill, source_context in specs:
        existing = pending.get((item["id"], skill))
        options = meaning_options_from_candidates(item, candidates) if has_choice_tasks and skill in ("reading", "listening") else None
        task = _build_task(
            item,
            skill,
            options,
            matches.get(normalize_term(item["text"])),
            existing["id"] if existing else str(uuid4()),
            source_context,
            listening_audio.get(item["id"]),
        )
        tasks.append(task)
        option_json = json.dumps(options, ensure_ascii=False) if options else None
        if existing:
            updates.append((task["id"], task["task_type"], task["prompt"], task["correct_answer"], option_json))
        else:
            inserts.append(
                (
                    task["id"],
                    item.get("user_id"),
                    task["item_id"],
                    task["skill"],
                    task["task_type"],
                    task["prompt"],
                    task["correct_answer"],
                    option_json,
                )
            )

    _bulk_update_tasks(conn, updates)
    _bulk_insert_tasks(conn, inserts)
    return tasks


def create_task(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    skill: Skill,
    word_book_matcher: Callable[[sqlite3.Connection, str | None], dict[str, Any] | None],
    source_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    options = meaning_options(conn, item) if skill in ("reading", "listening") else None
    existing = row_to_dict(
        conn.execute(
            """
            SELECT * FROM practice_tasks
            WHERE item_id = ? AND skill = ? AND status = 'pending'
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (item["id"], skill),
        ).fetchone()
    )
    task = _build_task(
        item,
        skill,
        options,
        word_book_matcher(conn, item["text"]),
        existing["id"] if existing else str(uuid4()),
        source_context,
    )
    option_json = json.dumps(options, ensure_ascii=False) if options else None
    if existing:
        conn.execute(
            """
            UPDATE practice_tasks
            SET task_type = ?, prompt = ?, correct_answer = ?, options = ?
            WHERE id = ?
            """,
            (task["task_type"], task["prompt"], task["correct_answer"], option_json, task["id"]),
        )
        return task

    conn.execute(
        """
        INSERT INTO practice_tasks
          (id, user_id, item_id, skill, task_type, prompt, correct_answer, options)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            task["id"],
            item.get("user_id"),
            task["item_id"],
            task["skill"],
            task["task_type"],
            task["prompt"],
            task["correct_answer"],
            option_json,
        ),
    )
    return task
