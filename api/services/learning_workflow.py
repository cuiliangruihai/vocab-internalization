from __future__ import annotations

import json
import sqlite3
from typing import Any

from api import deps
from api.schemas import ItemCreate, LearningBatchInput, LearningSettingsUpdate
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import wordbook as wordbook_service
from api.services.progression import is_skill_unlocked, progressive_clause
from api.utils import normalize_term, now_iso, parse_item_phonetic_parts, row_to_dict

MEANING_PLACEHOLDERS = {"", "待补充释义", "正在补全释义…", "释义暂时不可用"}


def meaning_is_missing(meaning: str | None) -> bool:
    return (meaning or "").strip() in MEANING_PLACEHOLDERS


def practice_ready(item: dict[str, Any]) -> bool:
    return not meaning_is_missing(item.get("meaning_zh"))


def _lookup_wordbook_meaning(conn: sqlite3.Connection, text: str, item_type: str) -> dict[str, Any] | None:
    book_row = conn.execute(
        """SELECT meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation
           FROM word_book_entries
           WHERE lower(trim(text)) = ? AND trim(COALESCE(meaning_zh, '')) != ''
           ORDER BY position ASC LIMIT 1""",
        (normalize_term(text),),
    ).fetchone()
    if book_row and not meaning_is_missing(book_row["meaning_zh"]):
        data = dict(book_row)
        return agent_service.normalize_lookup_result(text, {"text": text, "item_type": item_type, **data})
    return None


def _lookup_missing_meaning(conn: sqlite3.Connection, text: str, item_type: str) -> dict[str, Any]:
    book_result = _lookup_wordbook_meaning(conn, text, item_type)
    if book_result:
        return book_result

    result, _provider = agent_service.sensenova_lookup(text, deps.load_env_file)
    if result:
        return {**result, "item_type": item_type}

    inferred = agent_service.normalize_lookup_result(
        text,
        {"text": text, "item_type": item_type, "meaning_zh": agent_service.infer_meaning(text)},
    )
    return inferred


def _batch_lookup_missing_meanings(
    conn: sqlite3.Connection,
    terms: list[tuple[str, str]],
) -> dict[str, dict[str, Any]]:
    lookups: dict[str, dict[str, Any]] = {}
    unresolved: dict[str, str] = {}
    for raw_text, item_type in terms:
        text = normalize_term(raw_text)
        if text in lookups or text in unresolved:
            continue
        local_result = _lookup_wordbook_meaning(conn, text, item_type)
        if local_result:
            lookups[text] = local_result
        else:
            unresolved[text] = item_type

    unresolved_terms = list(unresolved)
    for offset in range(0, len(unresolved_terms), 40):
        batch_terms = unresolved_terms[offset:offset + 40]
        batch_results, _provider = agent_service.sensenova_lookup_batch(batch_terms, deps.load_env_file)
        for raw_text, result in batch_results.items():
            text = normalize_term(raw_text)
            item_type = unresolved.get(text)
            if item_type:
                lookups[text] = {**result, "item_type": item_type}

    for text, item_type in unresolved.items():
        if text not in lookups:
            lookups[text] = agent_service.normalize_lookup_result(
                text,
                {"text": text, "item_type": item_type, "meaning_zh": agent_service.infer_meaning(text)},
            )
    return lookups


def _existing_item(conn: sqlite3.Connection, text: str, user_id: str | None) -> dict[str, Any] | None:
    candidates = [
        dict(row)
        for row in conn.execute("SELECT * FROM learning_items WHERE user_id IS ?", (user_id,)).fetchall()
        if normalize_term(row["text"]) == normalize_term(text)
    ]
    row = min(candidates, key=lambda item: (item.get("created_at") or "", item["id"])) if candidates else None
    if not row:
        return None
    row["skills"] = items_service.get_skill_scores(conn, row["id"])
    row["word_book"] = wordbook_service.word_book_match(conn, row["text"])
    row["next_review_at"] = conn.execute(
        "SELECT MIN(next_review_at) AS next_review_at FROM item_skill_states WHERE item_id = ?",
        (row["id"],),
    ).fetchone()["next_review_at"]
    row["needs_definition"] = meaning_is_missing(row.get("meaning_zh"))
    return row


def add_batch(conn: sqlite3.Connection, payload: LearningBatchInput, user_id: str | None) -> dict[str, Any]:
    terms_to_lookup: list[tuple[str, str]] = []
    for entry in payload.items:
        text = normalize_term(entry.text)
        if not meaning_is_missing(entry.meaning_zh):
            continue
        if _existing_item(conn, text, user_id):
            continue
        terms_to_lookup.append((text, entry.item_type))
    lookups = _batch_lookup_missing_meanings(conn, terms_to_lookup)

    results: list[dict[str, Any]] = []
    created_count = 0
    reused_count = 0
    skipped_count = 0
    explicit_batch_goal = "goal" in payload.model_fields_set

    for entry in payload.items:
        text = normalize_term(entry.text)
        priority = entry.goal or payload.goal
        lookup = lookups.get(text, {})
        meaning = (entry.meaning_zh or "").strip()
        if meaning_is_missing(meaning):
            if not lookup:
                lookup = agent_service.normalize_lookup_result(text, {"text": text, "item_type": entry.item_type})
            meaning = lookup.get("meaning_zh") or "待补充释义"

        existing = _existing_item(conn, text, user_id)
        if existing and existing.get("priority") == "skip":
            existing["result"] = "skipped"
            existing["needs_definition"] = meaning_is_missing(existing.get("meaning_zh"))
            results.append(existing)
            skipped_count += 1
            continue

        if existing:
            updates: dict[str, Any] = {}
            if meaning_is_missing(existing.get("meaning_zh")) and not meaning_is_missing(meaning):
                updates["meaning_zh"] = meaning
            for column, candidate in (
                ("phonetic", entry.phonetic or lookup.get("phonetic")),
                ("example_sentence", entry.example_sentence or lookup.get("example_sentence")),
                ("example_translation", entry.example_translation or lookup.get("example_translation")),
            ):
                if not (existing.get(column) or "").strip() and (candidate or "").strip():
                    updates[column] = candidate
            phonetic_parts = entry.phonetic_parts or lookup.get("phonetic_parts")
            if not existing.get("phonetic_parts") and phonetic_parts:
                updates["phonetic_parts"] = json.dumps(phonetic_parts, ensure_ascii=False)
            explicit_priority = entry.goal is not None or explicit_batch_goal
            promote_to_core = explicit_priority and existing.get("priority") == "recognize" and priority == "core"
            if promote_to_core:
                updates["priority"] = "core"
            if updates:
                assignments = ", ".join(f"{column} = ?" for column in updates)
                conn.execute(
                    f"UPDATE learning_items SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [*updates.values(), existing["id"]],
                )
            if promote_to_core:
                items_service.create_skill_states(conn, existing["id"], "core", user_id)
            if updates:
                items_service.refresh_item_status(conn, existing["id"])
            item = _existing_item(conn, text, user_id) or existing
            item["result"] = "reused"
            item["needs_definition"] = meaning_is_missing(item.get("meaning_zh"))
            results.append(item)
            reused_count += 1
            continue

        item = items_service.create_learning_item(
            conn,
            ItemCreate(
                text=text,
                item_type=entry.item_type,
                meaning_zh=meaning,
                phonetic=entry.phonetic or lookup.get("phonetic"),
                phonetic_parts=entry.phonetic_parts or lookup.get("phonetic_parts"),
                example_sentence=entry.example_sentence or lookup.get("example_sentence"),
                example_translation=entry.example_translation or lookup.get("example_translation"),
                priority=priority,
                note=entry.note,
            ),
            user_id,
            source_type=payload.source,
        )
        item["word_book"] = wordbook_service.word_book_match(conn, item["text"])
        item["needs_definition"] = meaning_is_missing(item.get("meaning_zh"))
        item["result"] = "created"
        results.append(item)
        created_count += 1

    return {
        "created_count": created_count,
        "reused_count": reused_count,
        "skipped_count": skipped_count,
        "needs_definition_count": sum(1 for item in results if item["needs_definition"]),
        "items": results,
    }

def _unstarted_items(conn: sqlite3.Connection, user_id: str | None, book_id: str | None) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT learning_items.*,
                  MIN(CASE WHEN word_book_entries.book_id = ? THEN word_book_entries.position END) AS selected_book_position
           FROM learning_items
           LEFT JOIN word_book_entries
             ON word_book_entries.text = lower(trim(learning_items.text))
           WHERE learning_items.user_id IS ?
             AND learning_items.started_at IS NULL
             AND learning_items.status != 'archived'
             AND learning_items.priority != 'skip'
           GROUP BY learning_items.id
           ORDER BY CASE
                      WHEN learning_items.source_type != 'wordbook' THEN 0
                      WHEN selected_book_position IS NOT NULL THEN 1
                      ELSE 2
                    END,
                    CASE WHEN selected_book_position IS NOT NULL THEN selected_book_position END,
                    learning_items.created_at ASC,
                    learning_items.rowid ASC""",
        (book_id, user_id),
    ).fetchall()
    items = [dict(row) for row in rows]
    for item in items:
        item["skills"] = items_service.get_skill_scores(conn, item["id"])
        item["next_review_at"] = conn.execute(
            "SELECT MIN(next_review_at) AS next_review_at FROM item_skill_states WHERE item_id = ?",
            (item["id"],),
        ).fetchone()["next_review_at"]
        item["needs_definition"] = meaning_is_missing(item.get("meaning_zh"))
        item.pop("selected_book_position", None)
        parse_item_phonetic_parts(item)
    return items


def _new_item_candidates(
    conn: sqlite3.Connection,
    user_id: str | None,
    book_id: str | None,
) -> list[dict[str, Any]]:
    items = _unstarted_items(conn, user_id, book_id)
    selected_book_terms: set[str] | None = None
    if book_id:
        selected_book_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = ?", (book_id,))
        }
    items = [
        item for item in items
        if item.get("source_type") != "wordbook"
        or (selected_book_terms is not None and normalize_term(item["text"]) in selected_book_terms)
    ]

    if deps.practice_item_scope() == "cet4_6_only":
        cet_terms = {
            normalize_term(row["text"])
            for row in conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4-6'")
        }
        items = [item for item in items if normalize_term(item["text"]) in cet_terms]
    progressive = deps.progressive_practice_settings()
    enabled_skills = deps.mixed_practice_skills()
    return [
        item for item in items
        if any(is_skill_unlocked(skill, item.get("skills", {}), progressive) for skill in enabled_skills)
    ]


def _user_scope(user_id: str | None) -> str:
    return f"user:{user_id}" if user_id else "anonymous"


def _in_practice_scope(conn: sqlite3.Connection, text: str) -> bool:
    if deps.practice_item_scope() != "cet4_6_only":
        return True
    return bool(
        conn.execute(
            "SELECT 1 FROM word_book_entries WHERE book_id = 'cet4-6' AND text = ? LIMIT 1",
            (normalize_term(text),),
        ).fetchone()
    )


def get_settings(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    scope = _user_scope(user_id)
    conn.execute(
        "INSERT OR IGNORE INTO user_learning_settings (user_scope, selected_book_id) VALUES (?, NULL)",
        (scope,),
    )
    row = conn.execute(
        "SELECT daily_new_limit, daily_review_limit, selected_book_id FROM user_learning_settings WHERE user_scope = ?",
        (scope,),
    ).fetchone()
    return dict(row)


def update_settings(
    conn: sqlite3.Connection,
    payload: LearningSettingsUpdate,
    user_id: str | None,
) -> dict[str, Any]:
    current = get_settings(conn, user_id)
    previous_book_id = current["selected_book_id"]
    updates = payload.model_dump(exclude_unset=True)
    for field, value in updates.items():
        if value is not None or field == "selected_book_id":
            current[field] = value
    if "selected_book_id" in updates:
        selected_book_id = current["selected_book_id"]
        exists = selected_book_id is None or conn.execute(
            "SELECT 1 FROM word_books WHERE id = ?", (selected_book_id,)
        ).fetchone()
        if not exists:
            raise ValueError("word book not found")

    scope = _user_scope(user_id)
    conn.execute(
        """UPDATE user_learning_settings
           SET daily_new_limit = ?, daily_review_limit = ?, selected_book_id = ?, updated_at = CURRENT_TIMESTAMP
           WHERE user_scope = ?""",
        (current["daily_new_limit"], current["daily_review_limit"], current["selected_book_id"], scope),
    )
    if "selected_book_id" in updates and current["selected_book_id"] != previous_book_id:
        state = conn.execute(
            "SELECT new_is_customized FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = date('now')",
            (scope,),
        ).fetchone()
        if not state or not state["new_is_customized"]:
            selected_terms = {
                normalize_term(row["text"])
                for row in conn.execute(
                    "SELECT text FROM word_book_entries WHERE book_id = ?",
                    (current["selected_book_id"],),
                )
            } if current["selected_book_id"] else set()
            for item in _plan_rows(conn, user_id, "new"):
                if (
                    item.get("source_type") == "wordbook"
                    and item.get("started_at") is None
                    and normalize_term(item["text"]) not in selected_terms
                ):
                    conn.execute(
                        """UPDATE learning_daily_plan_items SET is_active = 0
                           WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'new'""",
                        (scope, item["id"]),
                    )
    if "daily_new_limit" in updates or "daily_review_limit" in updates:
        ensure_daily_plan(conn, user_id)
    return get_settings(conn, user_id)


def _decorate_item(conn: sqlite3.Connection, row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    item["skills"] = items_service.get_skill_scores(conn, item["id"])
    item["next_review_at"] = conn.execute(
        "SELECT MIN(next_review_at) AS next_review_at FROM item_skill_states WHERE item_id = ?",
        (item["id"],),
    ).fetchone()["next_review_at"]
    item["needs_definition"] = meaning_is_missing(item.get("meaning_zh"))
    parse_item_phonetic_parts(item)
    return item


def waiting_items(conn: sqlite3.Connection, user_id: str | None) -> list[dict[str, Any]]:
    settings = get_settings(conn, user_id)
    items = _unstarted_items(conn, user_id, settings["selected_book_id"])
    plan_rows = conn.execute(
        """SELECT item_id FROM learning_daily_plan_items
           WHERE user_scope = ? AND plan_date = date('now') AND plan_kind = 'new' AND is_active = 1""",
        (_user_scope(user_id),),
    ).fetchall()
    scheduled = {row["item_id"] for row in plan_rows}
    return [item for item in items if item["id"] not in scheduled]


def _plan_rows(
    conn: sqlite3.Connection,
    user_id: str | None,
    kind: str,
    *,
    include_inactive: bool = False,
) -> list[dict[str, Any]]:
    active_filter = "" if include_inactive else "AND learning_daily_plan_items.is_active = 1"
    rows = conn.execute(
        f"""SELECT learning_daily_plan_items.item_id, learning_daily_plan_items.position,
                  learning_daily_plan_items.prompt_count,
                  learning_daily_plan_items.is_active,
                  learning_items.*
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = date('now')
             AND learning_daily_plan_items.plan_kind = ?
             AND learning_items.user_id IS ?
             {active_filter}
           ORDER BY learning_daily_plan_items.position ASC, learning_items.created_at ASC""",
        (_user_scope(user_id), kind, user_id),
    ).fetchall()
    return [_decorate_item(conn, row) for row in rows]


def _insert_plan_item(
    conn: sqlite3.Connection,
    user_id: str | None,
    item_id: str,
    kind: str,
    position: int,
) -> None:
    skills = deps.mixed_practice_skills()
    if not skills:
        prompt_count = 0
    else:
        skill_placeholders = ",".join("?" for _ in skills)
        due_clause = "AND item_skill_states.next_review_at <= ?" if kind == "review" else ""
        progressive_filter = progressive_clause(deps.progressive_practice_settings())
        query_params: list[Any] = [item_id, *skills]
        if kind == "review":
            query_params.append(now_iso())
        prompt_count = conn.execute(
            f"""SELECT COUNT(*) AS count
                FROM item_skill_states
                JOIN learning_items ON learning_items.id = item_skill_states.item_id
                WHERE item_skill_states.item_id = ?
                  AND item_skill_states.skill IN ({skill_placeholders})
                  {due_clause}
                  {progressive_filter}""",
            query_params,
        ).fetchone()["count"]
    conn.execute(
        """INSERT INTO learning_daily_plan_items
           (user_scope, plan_date, item_id, plan_kind, position, prompt_count, is_active)
           VALUES (?, date('now'), ?, ?, ?, ?, 1)
           ON CONFLICT(user_scope, plan_date, item_id, plan_kind)
           DO UPDATE SET position = excluded.position, is_active = 1""",
        (_user_scope(user_id), item_id, kind, position, prompt_count),
    )


def _save_new_plan_selection(
    conn: sqlite3.Connection,
    user_id: str | None,
    item_ids: list[str],
) -> None:
    conn.execute(
        """INSERT INTO learning_daily_plan_state
             (user_scope, plan_date, new_is_customized, new_selection_json)
           VALUES (?, date('now'), 1, ?)
           ON CONFLICT(user_scope, plan_date) DO UPDATE SET
             new_is_customized = 1, new_selection_json = excluded.new_selection_json""",
        (_user_scope(user_id), json.dumps(item_ids)),
    )


def _started_new_items_today(conn: sqlite3.Connection, user_id: str | None) -> set[str]:
    rows = conn.execute(
        """SELECT DISTINCT learning_items.id
           FROM learning_daily_plan_items
           JOIN learning_items ON learning_items.id = learning_daily_plan_items.item_id
           WHERE learning_daily_plan_items.user_scope = ?
             AND learning_daily_plan_items.plan_date = date('now')
             AND learning_daily_plan_items.plan_kind = 'new'
             AND learning_items.user_id IS ?
             AND learning_items.started_at IS NOT NULL
             AND date(learning_items.started_at) = date('now')""",
        (_user_scope(user_id), user_id),
    ).fetchall()
    return {row["id"] for row in rows}


def _create_wordbook_item(
    conn: sqlite3.Connection,
    user_id: str | None,
    book_id: str,
    row: sqlite3.Row,
    lookup_result: dict[str, Any] | None = None,
) -> dict[str, Any]:
    text = normalize_term(row["text"])
    item_type = agent_service.infer_item_type(text)
    lookup: dict[str, Any] = {}
    meaning = (row["meaning_zh"] or "").strip()
    if meaning_is_missing(meaning):
        lookup = lookup_result or _lookup_missing_meaning(conn, text, item_type)
        meaning = lookup.get("meaning_zh") or "待补充释义"
    phonetic_parts = row["phonetic_parts"]
    if isinstance(phonetic_parts, str):
        try:
            phonetic_parts = json.loads(phonetic_parts)
        except json.JSONDecodeError:
            phonetic_parts = None
    book_name = conn.execute("SELECT name FROM word_books WHERE id = ?", (book_id,)).fetchone()
    return items_service.create_learning_item(
        conn,
        ItemCreate(
            text=text,
            item_type=item_type,
            meaning_zh=meaning,
            phonetic=row["phonetic"] or lookup.get("phonetic"),
            phonetic_parts=phonetic_parts or lookup.get("phonetic_parts"),
            example_sentence=row["example_sentence"] or lookup.get("example_sentence"),
            example_translation=row["example_translation"] or lookup.get("example_translation"),
            priority="core",
            note=f"来自 {book_name['name'] if book_name else '词书'}",
        ),
        user_id,
        source_type="wordbook",
    )


def _fill_new_plan(conn: sqlite3.Connection, user_id: str | None, book_id: str, limit: int) -> None:
    scope = _user_scope(user_id)
    started_today_ids = _started_new_items_today(conn, user_id)
    existing = _plan_rows(conn, user_id, "new")
    retained: list[dict[str, Any]] = []
    scheduled_unstarted_ids: set[str] = set()
    for item in existing:
        over_start_limit = (
            item.get("started_at") is None
            and len(started_today_ids | scheduled_unstarted_ids) >= limit
        )
        if over_start_limit:
            conn.execute(
                "UPDATE learning_daily_plan_items SET is_active = 0 WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'new'",
                (scope, item["id"]),
            )
            continue
        retained.append(item)
        if item.get("started_at") is None:
            scheduled_unstarted_ids.add(item["id"])

    existing = retained
    position = len(existing)
    selected_ids = {item["id"] for item in existing}
    start_slots = max(0, limit - len(started_today_ids | scheduled_unstarted_ids))
    candidates = [
        item for item in _new_item_candidates(conn, user_id, book_id)
        if item["id"] not in selected_ids and practice_ready(item)
    ]
    for item in candidates[:start_slots]:
        _insert_plan_item(conn, user_id, item["id"], "new", position)
        selected_ids.add(item["id"])
        scheduled_unstarted_ids.add(item["id"])
        position += 1

    remaining = max(0, limit - len(started_today_ids | scheduled_unstarted_ids))
    if remaining <= 0 or not book_id:
        return
    book_rows = conn.execute(
        """SELECT word_book_entries.* FROM word_book_entries
           WHERE word_book_entries.book_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM learning_items
               WHERE learning_items.user_id IS ?
                 AND lower(trim(learning_items.text)) = word_book_entries.text
             )
             AND (? != 'cet4_6_only' OR EXISTS (
               SELECT 1 FROM word_book_entries cet_entry
               WHERE cet_entry.book_id = 'cet4-6' AND cet_entry.text = word_book_entries.text
             ))
           ORDER BY word_book_entries.position ASC
           LIMIT ?""",
        (book_id, user_id, deps.practice_item_scope(), max(remaining * 4, remaining)),
    ).fetchall()
    wordbook_lookups = _batch_lookup_missing_meanings(
        conn,
        [
            (row["text"], agent_service.infer_item_type(normalize_term(row["text"])))
            for row in book_rows
            if meaning_is_missing(row["meaning_zh"])
        ],
    )
    for row in book_rows:
        if len(started_today_ids | scheduled_unstarted_ids) >= limit:
            break
        item = _create_wordbook_item(
            conn,
            user_id,
            book_id,
            row,
            wordbook_lookups.get(normalize_term(row["text"])),
        )
        if not practice_ready(item):
            continue
        _insert_plan_item(conn, user_id, item["id"], "new", position)
        scheduled_unstarted_ids.add(item["id"])
        position += 1

def _review_candidates(
    conn: sqlite3.Connection,
    user_id: str | None,
    excluded_ids: set[str],
    now: str,
) -> list[dict[str, Any]]:
    excluded_clause = ""
    enabled_skills = deps.mixed_practice_skills()
    if not enabled_skills:
        return []
    skill_clause = f"AND item_skill_states.skill IN ({','.join('?' for _ in enabled_skills)})"
    progressive_filter = progressive_clause(deps.progressive_practice_settings())
    practice_scope_filter = "" if deps.practice_item_scope() != "cet4_6_only" else """
              AND EXISTS (
                SELECT 1 FROM word_book_entries cet_entry
                WHERE cet_entry.book_id = 'cet4-6'
                  AND cet_entry.text = lower(trim(learning_items.text))
              )"""
    if excluded_ids:
        placeholders = ",".join("?" for _ in excluded_ids)
        excluded_clause = f"AND learning_items.id NOT IN ({placeholders})"
    rows = conn.execute(
        f"""SELECT learning_items.id, MIN(item_skill_states.next_review_at) AS due_at
            FROM learning_items
            JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
            WHERE learning_items.user_id IS ?
              AND learning_items.started_at IS NOT NULL
              AND learning_items.status NOT IN ('archived', 'internalized', 'mastered')
              AND learning_items.priority != 'skip'
              AND trim(COALESCE(learning_items.meaning_zh, '')) != ''
              AND learning_items.meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
              {skill_clause}
              AND item_skill_states.next_review_at <= ?
              {practice_scope_filter}
              {progressive_filter}
              {excluded_clause}
            GROUP BY learning_items.id
            ORDER BY due_at ASC, CASE learning_items.priority WHEN 'core' THEN 0 ELSE 1 END ASC,
                     learning_items.created_at ASC, learning_items.rowid ASC""",
        [user_id, *enabled_skills, now, *sorted(excluded_ids)],
    ).fetchall()
    return [dict(row) for row in rows]


def _fill_review_plan(conn: sqlite3.Connection, user_id: str | None, limit: int) -> None:
    scope = _user_scope(user_id)
    new_ids = {item["id"] for item in _plan_rows(conn, user_id, "new")}
    existing = _plan_rows(conn, user_id, "review")
    if len(existing) > limit:
        for item in existing[limit:]:
            conn.execute(
                "UPDATE learning_daily_plan_items SET is_active = 0 WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'review'",
                (scope, item["id"]),
            )
        existing = existing[:limit]
    selected_ids = {item["id"] for item in existing}
    excluded = new_ids | selected_ids
    now = now_iso()
    for candidate in _review_candidates(conn, user_id, excluded, now):
        if len(existing) >= limit:
            break
        _insert_plan_item(conn, user_id, candidate["id"], "review", len(existing))
        existing.append({"id": candidate["id"]})


def ensure_daily_plan(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    settings = get_settings(conn, user_id)
    scope = _user_scope(user_id)
    conn.execute(
        "INSERT OR IGNORE INTO learning_daily_plan_state (user_scope, plan_date, new_is_customized) VALUES (?, date('now'), 0)",
        (scope,),
    )
    state = conn.execute(
        "SELECT new_is_customized, new_selection_json FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = date('now')",
        (scope,),
    ).fetchone()
    new_items = _plan_rows(conn, user_id, "new")
    if not state["new_is_customized"]:
        _fill_new_plan(conn, user_id, settings["selected_book_id"], settings["daily_new_limit"])
    else:
        selected_json = state["new_selection_json"]
        historical_items = _plan_rows(conn, user_id, "new", include_inactive=True)
        legacy_selection = [item["id"] for item in historical_items if item.get("is_active")]
        try:
            selected_ids = json.loads(selected_json) if selected_json is not None else legacy_selection
            if not isinstance(selected_ids, list):
                selected_ids = legacy_selection
            selected_ids = list(dict.fromkeys(item_id for item_id in selected_ids if isinstance(item_id, str)))
        except json.JSONDecodeError:
            selected_ids = legacy_selection
        if selected_json is None:
            conn.execute(
                "UPDATE learning_daily_plan_state SET new_selection_json = ? WHERE user_scope = ? AND plan_date = date('now')",
                (json.dumps(selected_ids), scope),
            )
        historical_by_id = {item["id"]: item for item in historical_items}
        conn.execute(
            "UPDATE learning_daily_plan_items SET is_active = 0 WHERE user_scope = ? AND plan_date = date('now') AND plan_kind = 'new'",
            (scope,),
        )
        enabled_skills = deps.mixed_practice_skills()
        progressive = deps.progressive_practice_settings()
        position = 0
        started_today_ids = _started_new_items_today(conn, user_id)
        scheduled_unstarted_ids: set[str] = set()
        for item_id in selected_ids:
            item = historical_by_id.get(item_id)
            if (
                not item
                or item.get("status") in {"archived", "internalized", "mastered"}
                or item.get("priority") == "skip"
                or not practice_ready(item)
                or not _in_practice_scope(conn, item["text"])
                or not any(is_skill_unlocked(skill, item.get("skills", {}), progressive) for skill in enabled_skills)
            ):
                continue
            if (
                item.get("started_at") is None
                and len(started_today_ids | scheduled_unstarted_ids) >= settings["daily_new_limit"]
            ):
                continue
            conn.execute(
                """UPDATE learning_daily_plan_items SET position = ?, is_active = 1
                   WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'new'""",
                (position, scope, item_id),
            )
            position += 1
            if item.get("started_at") is None:
                scheduled_unstarted_ids.add(item_id)
    _fill_review_plan(conn, user_id, settings["daily_review_limit"])
    return settings


def update_plan(
    conn: sqlite3.Connection,
    payload: LearningPlanSelection,
    user_id: str | None,
) -> dict[str, Any]:
    settings = get_settings(conn, user_id)
    item_ids = list(dict.fromkeys(payload.new_item_ids))
    if payload.book_id and payload.book_id != settings["selected_book_id"]:
        settings = update_settings(conn, LearningSettingsUpdate(selected_book_id=payload.book_id), user_id)
    eligible_items = {
        item["id"]: item
        for item in _new_item_candidates(conn, user_id, settings["selected_book_id"])
        if practice_ready(item)
    }
    existing_rows = _plan_rows(conn, user_id, "new", include_inactive=True)
    existing_by_id = {item["id"]: item for item in existing_rows}
    enabled_skills = deps.mixed_practice_skills()
    progressive = deps.progressive_practice_settings()
    for item in existing_rows:
        if (
            (item.get("started_at") or item.get("is_active"))
            and item.get("status") not in {"archived", "internalized", "mastered"}
            and item.get("priority") != "skip"
            and practice_ready(item)
            and _in_practice_scope(conn, item["text"])
            and any(is_skill_unlocked(skill, item.get("skills", {}), progressive) for skill in enabled_skills)
        ):
            eligible_items[item["id"]] = item
    if any(item_id not in eligible_items for item_id in item_ids):
        raise ValueError("learning item is not waiting")
    started_today_ids = _started_new_items_today(conn, user_id)
    newly_selected_ids = {
        item_id for item_id in item_ids
        if eligible_items[item_id].get("started_at") is None
    }
    effective_start_limit = max(settings["daily_new_limit"], len(started_today_ids))
    if len(started_today_ids | newly_selected_ids) > effective_start_limit:
        raise ValueError("daily new-item limit exceeded")
    scope = _user_scope(user_id)
    conn.execute(
        f"""UPDATE learning_daily_plan_items SET is_active = 0
            WHERE user_scope = ? AND plan_date = date('now') AND plan_kind = 'new'
              AND item_id NOT IN ({','.join('?' for _ in item_ids) if item_ids else "'__none__'"})""",
        [scope, *item_ids],
    )
    for position, item_id in enumerate(item_ids):
        if item_id in existing_by_id:
            conn.execute(
                """UPDATE learning_daily_plan_items SET position = ?, is_active = 1
                   WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'new'""",
                (position, scope, item_id),
            )
        else:
            _insert_plan_item(conn, user_id, item_id, "new", position)
    _save_new_plan_selection(conn, user_id, item_ids)
    return get_plan(conn, user_id)


def _progress_summary(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    active_new_rows = _plan_rows(conn, user_id, "new")
    active_review_rows = _plan_rows(conn, user_id, "review")
    new_rows = _plan_rows(conn, user_id, "new", include_inactive=True)
    review_rows = _plan_rows(conn, user_id, "review", include_inactive=True)
    planned_ids = list(dict.fromkeys(item["id"] for item in [*new_rows, *review_rows]))
    waiting_count = len(waiting_items(conn, user_id))
    status_counts = conn.execute(
        """SELECT
             SUM(CASE WHEN started_at IS NOT NULL AND status NOT IN ('internalized', 'mastered', 'archived') AND priority != 'skip' THEN 1 ELSE 0 END) AS started_count,
             SUM(CASE WHEN status IN ('internalized', 'mastered') THEN 1 ELSE 0 END) AS mastered_count
           FROM learning_items WHERE user_id IS ?""",
        (user_id,),
    ).fetchone()
    total_prompts = sum(int(item.get("prompt_count") or 0) for item in [*new_rows, *review_rows])
    completed_item_ids: set[str] = set()
    completed_prompts = 0
    if planned_ids:
        placeholders = ",".join("?" for _ in planned_ids)
        today_results = conn.execute(
            f"""SELECT item_id, COUNT(*) AS count FROM practice_results
                WHERE date(created_at) = date('now') AND item_id IN ({placeholders})
                GROUP BY item_id""",
            planned_ids,
        ).fetchall()
        completed_item_ids = {row["item_id"] for row in today_results if row["count"]}
        completed_prompts = sum(int(row["count"] or 0) for row in today_results)
    completed_prompts = min(completed_prompts, total_prompts)
    now = now_iso()
    due_items = _review_candidates(conn, user_id, set(item["id"] for item in active_new_rows), now)
    scheduled_review_ids = {item["id"] for item in active_review_rows}
    overdue_count = sum(1 for item in due_items if item["id"] not in scheduled_review_ids)
    return {
        "queued_items": waiting_count,
        "started_items": int(status_counts["started_count"] or 0),
        "mastered_items": int(status_counts["mastered_count"] or 0),
        "overdue_review_count": overdue_count,
        "today_items": {"completed": len(completed_item_ids), "total": len(planned_ids)},
        "today_prompts": {"completed": completed_prompts, "total": total_prompts},
    }


def get_plan(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    settings = ensure_daily_plan(conn, user_id)
    new_items = _plan_rows(conn, user_id, "new")
    historical_new_items = _plan_rows(conn, user_id, "new", include_inactive=True)
    review_items = _plan_rows(conn, user_id, "review")
    candidates = _new_item_candidates(conn, user_id, settings["selected_book_id"])
    candidates_by_id = {
        item["id"]: item for item in historical_new_items if item.get("started_at")
    }
    candidates_by_id.update({item["id"]: item for item in new_items})
    candidates_by_id.update({item["id"]: item for item in candidates})
    progress = _progress_summary(conn, user_id)
    return {
        "settings": settings,
        "new_items": new_items,
        "review_items": review_items,
        "new_candidates": list(candidates_by_id.values()),
        "overdue_review_count": progress["overdue_review_count"],
        "progress": progress,
    }


def ensure_item_scheduled(conn: sqlite3.Connection, item_id: str, user_id: str | None) -> bool:
    row = row_to_dict(
        conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone()
    )
    if (
        not row
        or not practice_ready(row)
        or row["status"] in {"archived", "internalized", "mastered"}
        or row["priority"] == "skip"
        or not _in_practice_scope(conn, row["text"])
    ):
        return False
    settings = ensure_daily_plan(conn, user_id)
    scope = _user_scope(user_id)
    plan_row = conn.execute(
        """SELECT plan_kind FROM learning_daily_plan_items
           WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND is_active = 1""",
        (scope, item_id),
    ).fetchone()
    if plan_row:
        return True
    if row["started_at"] is None:
        selected = _plan_rows(conn, user_id, "new")
        if settings["daily_new_limit"] == 0:
            return False
        if len(_started_new_items_today(conn, user_id)) >= settings["daily_new_limit"]:
            return False
        state = conn.execute(
            "SELECT new_is_customized, new_selection_json FROM learning_daily_plan_state WHERE user_scope = ? AND plan_date = date('now')",
            (scope,),
        ).fetchone()
        if state and state["new_is_customized"] and state["new_selection_json"] is not None:
            try:
                previous_selection = json.loads(state["new_selection_json"])
                if not isinstance(previous_selection, list):
                    previous_selection = [item["id"] for item in selected]
            except json.JSONDecodeError:
                previous_selection = [item["id"] for item in selected]
            previous_selection = list(dict.fromkeys(
                value for value in previous_selection if isinstance(value, str)
            ))
        else:
            previous_selection = [item["id"] for item in selected]
        previously_active_ids = {item["id"] for item in selected}
        replaced_item_id = None
        if len(selected) >= settings["daily_new_limit"]:
            replace = next((item for item in reversed(selected) if item.get("started_at") is None), None)
            if not replace:
                return False
            replaced_item_id = replace["id"]
            conn.execute(
                "UPDATE learning_daily_plan_items SET is_active = 0 WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'new'",
                (scope, replace["id"]),
            )
        _insert_plan_item(conn, user_id, item_id, "new", len(_plan_rows(conn, user_id, "new")))
        active_item_ids = [item["id"] for item in _plan_rows(conn, user_id, "new")]
        overflow_item_ids = [
            previous_id for previous_id in previous_selection
            if previous_id not in previously_active_ids
            and previous_id != replaced_item_id
            and previous_id not in active_item_ids
        ]
        _save_new_plan_selection(conn, user_id, [*active_item_ids, *overflow_item_ids])
        return True
    now = now_iso()
    enabled_skills = deps.mixed_practice_skills()
    if not enabled_skills:
        return False
    skill_placeholders = ",".join("?" for _ in enabled_skills)
    progressive_filter = progressive_clause(deps.progressive_practice_settings())
    due = conn.execute(
        f"""SELECT COUNT(*) AS count
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE item_skill_states.item_id = ?
              AND item_skill_states.skill IN ({skill_placeholders})
              AND item_skill_states.next_review_at <= ?
              {progressive_filter}""",
        [item_id, *enabled_skills, now],
    ).fetchone()["count"]
    if not due:
        return False
    selected = _plan_rows(conn, user_id, "review")
    if settings["daily_review_limit"] == 0:
        return False
    if len(selected) >= settings["daily_review_limit"]:
        replace = next(
            (
                item for item in reversed(selected)
                if not conn.execute(
                    "SELECT 1 FROM practice_results WHERE item_id = ? AND date(created_at) = date('now') LIMIT 1",
                    (item["id"],),
                ).fetchone()
            ),
            None,
        )
        if not replace:
            return False
        conn.execute(
            "UPDATE learning_daily_plan_items SET is_active = 0 WHERE user_scope = ? AND plan_date = date('now') AND item_id = ? AND plan_kind = 'review'",
            (scope, replace["id"]),
        )
    _insert_plan_item(conn, user_id, item_id, "review", len(_plan_rows(conn, user_id, "review")))
    return True


def bind_tasks_to_current_plan(
    conn: sqlite3.Connection,
    tasks: list[dict[str, Any]],
    user_id: str | None,
) -> None:
    task_ids = list(dict.fromkeys(task["id"] for task in tasks if task.get("id")))
    if not task_ids:
        return
    conn.executemany(
        """INSERT INTO learning_daily_plan_tasks (task_id, user_scope, plan_date)
           VALUES (?, ?, date('now'))
           ON CONFLICT(task_id) DO UPDATE SET
             user_scope = excluded.user_scope,
             plan_date = excluded.plan_date""",
        [(task_id, _user_scope(user_id)) for task_id in task_ids],
    )


def task_is_currently_scheduled(
    conn: sqlite3.Connection,
    task_id: str,
    user_id: str | None,
) -> bool:
    owned_task = conn.execute(
        "SELECT 1 FROM practice_tasks WHERE id = ? AND user_id IS ?",
        (task_id, user_id),
    ).fetchone()
    if not owned_task:
        return True
    binding = conn.execute(
        "SELECT user_scope, plan_date FROM learning_daily_plan_tasks WHERE task_id = ?",
        (task_id,),
    ).fetchone()
    if not binding:
        return True
    scope = _user_scope(user_id)
    if binding["user_scope"] != scope or binding["plan_date"] != conn.execute("SELECT date('now')").fetchone()[0]:
        return False
    return bool(conn.execute(
        """SELECT 1
           FROM learning_daily_plan_tasks
           JOIN practice_tasks ON practice_tasks.id = learning_daily_plan_tasks.task_id
           JOIN learning_daily_plan_items
             ON learning_daily_plan_items.user_scope = learning_daily_plan_tasks.user_scope
            AND learning_daily_plan_items.plan_date = learning_daily_plan_tasks.plan_date
            AND learning_daily_plan_items.item_id = practice_tasks.item_id
           WHERE learning_daily_plan_tasks.task_id = ?
             AND learning_daily_plan_items.is_active = 1""",
        (task_id,),
    ).fetchone())
