from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from api import config, deps
from api.db import connect
from api.schemas import ItemCreate
from api.services import agent as agent_service
from api.services import items as items_service
from api.utils import normalize_term, parse_item_phonetic_parts, parse_phonetic_parts, row_to_dict

LookupAdapter = Callable[[str, str], dict[str, Any] | None]


@dataclass(frozen=True)
class VideoIntakeContext:
    video_id: str
    sentence: str
    start_seconds: float


@dataclass(frozen=True)
class LearningSetTarget:
    """A destination for one intake; an omitted ID means the personal set."""

    set_id: str | None = None
    position: int | None = None
    video_context: VideoIntakeContext | None = None
    include_skipped: bool = False


def _oldest(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    return min(rows, key=lambda row: (row.get("created_at") or "", row["id"])) if rows else None


def _lookup_wordbook_meaning(conn: sqlite3.Connection, text: str, item_type: str) -> dict[str, Any] | None:
    normalized_text = normalize_term(text)
    conn.create_function("normalize_term", 1, normalize_term, deterministic=True)
    rows = conn.execute(
        """SELECT meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation
           FROM word_book_entries
           WHERE normalize_term(text) = ?
           ORDER BY position ASC""",
        (normalized_text,),
    ).fetchall()
    book_row = next((row for row in rows if not items_service.meaning_is_missing(row["meaning_zh"])), None)
    if not book_row:
        return None
    data = dict(book_row)
    data["phonetic_parts"] = parse_phonetic_parts(data.get("phonetic_parts"))
    return agent_service.normalize_lookup_result(
        normalized_text,
        {"text": normalized_text, "item_type": item_type, **data},
    )


def lookup_missing_meanings(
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
        try:
            batch_results, _provider = agent_service.sensenova_lookup_batch(batch_terms, deps.load_env_file)
        except Exception:
            # A failed provider batch must not discard local definitions or
            # prevent later batches from resolving. Unresolved terms receive
            # the same local fallback below as an incomplete provider result.
            continue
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


def prepare_intake_lookups(
    conn: sqlite3.Connection,
    terms: list[tuple[str, str]],
    user_id: str | None,
) -> dict[str, dict[str, Any]]:
    """Resolve a batch's missing definitions before any item writes begin."""
    persistence = SQLiteIntakePersistence(connection=conn)
    unresolved = []
    for text, item_type in terms:
        existing = persistence.find(text, user_id)
        if existing is None or (
            existing.get("priority") != "skip"
            and items_service.meaning_is_missing(existing.get("meaning_zh"))
        ):
            unresolved.append((text, item_type))
    conn.commit()
    try:
        return lookup_missing_meanings(conn, unresolved) if unresolved else {}
    except Exception:
        # Definition lookup is best effort; keep the items available for later
        # definition editing even when the batch provider is unavailable.
        return {}


class SQLiteIntakePersistence:
    """SQLite adapter for the single-item intake seam.

    Production callers use a database path so every item gets its own
    transaction. A connection-backed adapter is also available to compose the
    same operation into a caller-owned transaction; its savepoint includes the
    item, its destination membership, and any video-specific learning state.
    """

    def __init__(
        self,
        db_path: Path | str | None = None,
        *,
        connection: sqlite3.Connection | None = None,
    ):
        self.db_path = Path(db_path) if db_path is not None else deps.DB_PATH
        self._connection = connection

    def find(self, text: str, user_id: str | None) -> dict[str, Any] | None:
        if self._connection is not None:
            return self._find(self._connection, text, user_id)
        with connect(self.db_path) as conn:
            return self._find(conn, text, user_id)

    def persist(
        self,
        payload: ItemCreate,
        *,
        user_id: str | None,
        source_type: str,
        explicit_priority: bool,
        explicit_import: bool,
        allow_new_sense: bool,
        resolved_meaning: str,
        resolved_phonetic: str | None,
        resolved_phonetic_parts: list[dict[str, str]] | None,
        resolved_example_sentence: str | None,
        resolved_example_translation: str | None,
        append_distinct_example: bool,
        learning_set: LearningSetTarget | None = None,
    ) -> dict[str, Any]:
        args = {
            "payload": payload,
            "user_id": user_id,
            "source_type": source_type,
            "explicit_priority": explicit_priority,
            "explicit_import": explicit_import,
            "allow_new_sense": allow_new_sense,
            "resolved_meaning": resolved_meaning,
            "resolved_phonetic": resolved_phonetic,
            "resolved_phonetic_parts": resolved_phonetic_parts,
            "resolved_example_sentence": resolved_example_sentence,
            "resolved_example_translation": resolved_example_translation,
            "append_distinct_example": append_distinct_example,
            "learning_set": learning_set,
        }
        if self._connection is not None:
            savepoint = f"learning_intake_{uuid4().hex}"
            self._connection.execute(f"SAVEPOINT {savepoint}")
            try:
                result = self._persist(self._connection, **args)
                self._connection.execute(f"RELEASE SAVEPOINT {savepoint}")
                return result
            except Exception:
                self._connection.execute(f"ROLLBACK TO SAVEPOINT {savepoint}")
                self._connection.execute(f"RELEASE SAVEPOINT {savepoint}")
                raise
        with connect(self.db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            return self._persist(conn, **args)

    def _persist(
        self,
        conn: sqlite3.Connection,
        *,
        learning_set: LearningSetTarget | None,
        **args: Any,
    ) -> dict[str, Any]:
        payload = args["payload"]
        user_id = args["user_id"]
        video = learning_set.video_context if learning_set else None
        if video:
            existing = self._find(conn, payload.text, user_id)
            if existing is None:
                args["payload"] = payload.model_copy(update={
                    "primary_skill": "listening", "practice_skills": config.SKILLS,
                })
            elif existing.get("priority") == "skip":
                # Explicit video selection opts this item back into study. This
                # belongs to the same item transaction as its set membership.
                conn.execute("UPDATE learning_items SET priority = 'core' WHERE id = ?", (existing["id"],))
        result = self._persist_item(conn, **args)
        if learning_set is None or (result["outcome"] == "skipped" and not learning_set.include_skipped):
            return result

        from api.services import learning_sets

        item = result["item"]
        set_id = learning_set.set_id or learning_sets.ensure_personal_set(conn, user_id)
        set_item = item
        if video:
            # Video sets retain the imported entry description; reusing an item
            # must not replace its first source or its primary example.
            set_item = {
                **item,
                **payload.model_dump(),
                "id": item["id"],
                "meaning_zh": args["resolved_meaning"],
                "phonetic": payload.phonetic or args["resolved_phonetic"],
                "phonetic_parts": payload.phonetic_parts or args["resolved_phonetic_parts"],
            }
            for skill in config.VIDEO_INITIAL_SKILLS:
                items_service.ensure_practice_skill(conn, item["id"], skill, user_id)
        learning_sets.add_item_to_set(
            conn,
            set_id=set_id,
            user_id=user_id,
            item=set_item,
            position=learning_set.position,
        )
        if video:
            conn.execute(
                """INSERT INTO video_contexts
                     (id, owner_scope, video_id, learning_set_id, item_id, sentence, start_seconds)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(owner_scope, video_id, item_id) DO UPDATE SET
                     sentence = CASE WHEN excluded.start_seconds < video_contexts.start_seconds
                                     THEN excluded.sentence ELSE video_contexts.sentence END,
                     start_seconds = MIN(video_contexts.start_seconds, excluded.start_seconds)""",
                (str(uuid4()), learning_sets.user_scope(user_id), video.video_id, set_id,
                 item["id"], video.sentence, video.start_seconds),
            )
            result["item"] = self._decorate(conn, self._load_by_id(conn, item["id"]))
        return result

    def _persist_item(
        self,
        conn: sqlite3.Connection,
        *,
        payload: ItemCreate,
        user_id: str | None,
        source_type: str,
        explicit_priority: bool,
        explicit_import: bool,
        allow_new_sense: bool,
        resolved_meaning: str,
        resolved_phonetic: str | None,
        resolved_phonetic_parts: list[dict[str, str]] | None,
        resolved_example_sentence: str | None,
        resolved_example_translation: str | None,
        append_distinct_example: bool,
    ) -> dict[str, Any]:
        existing = self._find(conn, payload.text, user_id)
        if existing is None:
            created_payload = payload.model_copy(
                update={
                    "text": normalize_term(payload.text),
                    "meaning_zh": resolved_meaning,
                    "phonetic": payload.phonetic or resolved_phonetic,
                    "phonetic_parts": payload.phonetic_parts or resolved_phonetic_parts,
                    "example_sentence": payload.example_sentence or resolved_example_sentence,
                    "example_translation": payload.example_translation or resolved_example_translation,
                }
            )
            item = items_service.create_learning_item(conn, created_payload, user_id, source_type)
            if explicit_import:
                conn.execute("UPDATE learning_items SET queue_priority = 1 WHERE id = ?", (item["id"],))
            item = self._decorate(conn, self._load_by_id(conn, item["id"]))
            return {"outcome": "created", "item": item, "needs_definition": item["needs_definition"]}

        if existing.get("priority") == "skip":
            item = self._decorate(conn, existing)
            return {"outcome": "skipped", "item": item, "needs_definition": item["needs_definition"]}

        item_id = existing["id"]
        updates: dict[str, Any] = {}
        if items_service.meaning_is_missing(existing.get("meaning_zh")) and not items_service.meaning_is_missing(resolved_meaning):
            updates["meaning_zh"] = resolved_meaning
        for column, candidate in (
            ("phonetic", payload.phonetic or resolved_phonetic),
            ("example_sentence", payload.example_sentence or resolved_example_sentence),
            ("example_translation", payload.example_translation or resolved_example_translation),
        ):
            if not (existing.get(column) or "").strip() and (candidate or "").strip():
                updates[column] = candidate
        candidate_parts = payload.phonetic_parts or resolved_phonetic_parts
        if not existing.get("phonetic_parts") and candidate_parts:
            updates["phonetic_parts"] = json.dumps(candidate_parts, ensure_ascii=False)

        if explicit_priority and existing.get("priority") == "recognize" and payload.priority == "core":
            updates["priority"] = "core"
            items_service.create_skill_states(conn, item_id, user_id)
        if explicit_import:
            updates["queue_priority"] = 1
        if updates:
            assignments = ", ".join(f"{column} = ?" for column in updates)
            conn.execute(
                f"UPDATE learning_items SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                [*updates.values(), item_id],
            )

        incoming_meaning = (payload.meaning_zh or "").strip()
        primary_meaning = updates.get("meaning_zh", existing.get("meaning_zh") or "")
        if allow_new_sense and not items_service.meaning_is_missing(incoming_meaning) and incoming_meaning != primary_meaning:
            conn.execute(
                "INSERT OR IGNORE INTO item_senses (id, item_id, meaning_zh, is_primary) VALUES (?, ?, ?, 0)",
                (str(uuid4()), item_id, incoming_meaning),
            )
        if append_distinct_example:
            self._append_example(conn, item_id, payload, resolved_example_sentence, resolved_example_translation)
        items_service.refresh_item_status(conn, item_id)
        item = self._decorate(conn, self._load_by_id(conn, item_id))
        return {"outcome": "reused", "item": item, "needs_definition": item["needs_definition"]}

    @staticmethod
    def _find(conn: sqlite3.Connection, text: str, user_id: str | None) -> dict[str, Any] | None:
        normalized = normalize_term(text)
        rows = [
            dict(row)
            for row in conn.execute(
                "SELECT * FROM learning_items WHERE user_id IS ? AND (normalized_text = ? OR normalized_text = '')",
                (user_id, normalized),
            ).fetchall()
            if normalize_term(row["text"]) == normalized
        ]
        return _oldest(rows)

    @staticmethod
    def _load_by_id(conn: sqlite3.Connection, item_id: str) -> dict[str, Any]:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone())
        assert item is not None
        return item

    @staticmethod
    def _decorate(conn: sqlite3.Connection, raw_item: dict[str, Any]) -> dict[str, Any]:
        item = dict(raw_item)
        items_service.decorate_skill_progress(conn, item)
        item["senses"] = [
            dict(row)
            for row in conn.execute(
                "SELECT meaning_zh, part_of_speech, is_primary FROM item_senses WHERE item_id = ? ORDER BY created_at, id",
                (item["id"],),
            ).fetchall()
        ]
        item["examples"] = [
            dict(row)
            for row in conn.execute(
                """SELECT id, item_id, sentence, translation, source_type, source_id,
                          source_article_id, source_url, created_at
                   FROM item_examples WHERE item_id = ? ORDER BY created_at, id""",
                (item["id"],),
            ).fetchall()
        ]
        item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
        parse_item_phonetic_parts(item)
        return item

    @staticmethod
    def _append_example(
        conn: sqlite3.Connection,
        item_id: str,
        payload: ItemCreate,
        resolved_sentence: str | None,
        resolved_translation: str | None,
    ) -> None:
        sentence = (payload.example_sentence or resolved_sentence or "").strip()
        primary = conn.execute("SELECT example_sentence FROM learning_items WHERE id = ?", (item_id,)).fetchone()
        if not sentence or sentence == (primary["example_sentence"] or "").strip():
            return
        conn.execute(
            """INSERT OR IGNORE INTO item_examples
               (id, item_id, sentence, translation, source_type, source_id, source_article_id)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                str(uuid4()),
                item_id,
                sentence,
                payload.example_translation or resolved_translation,
                getattr(payload, "example_source_type", "ai"),
                getattr(payload, "example_source_id", None),
                getattr(payload, "example_source_id", None)
                if getattr(payload, "example_source_type", "ai") == "article"
                else None,
            ),
        )


def _default_lookup(text: str, item_type: str, load_env: Callable[[], None] | None = None) -> dict[str, Any] | None:
    with deps.connect() as conn:
        local_result = _lookup_wordbook_meaning(conn, text, item_type)
    if local_result:
        return local_result
    try:
        result, _provider = agent_service.sensenova_lookup(text, load_env or deps.load_env_file)
    except Exception:
        return None
    if result:
        return {**result, "item_type": item_type}
    return None


def intake_learning_item(
    payload: ItemCreate,
    *,
    user_id: str | None = None,
    source_type: str = "manual",
    persistence: SQLiteIntakePersistence | None = None,
    lookup_adapter: LookupAdapter | None = None,
    load_env: Callable[[], None] | None = None,
    explicit_priority: bool = True,
    explicit_import: bool = False,
    allow_new_sense: bool = False,
    append_distinct_example: bool = True,
    learning_set: LearningSetTarget | None = None,
) -> dict[str, Any]:
    """Atomically create/reuse one item and, when supplied, join its learning set."""
    text = normalize_term(payload.text)
    if not text:
        raise ValueError("学习条目不能为空")
    normalized_payload = payload.model_copy(update={"text": text})
    adapter = persistence or SQLiteIntakePersistence()
    existing = adapter.find(text, user_id)
    lookup: dict[str, Any] | None = None
    needs_lookup = items_service.meaning_is_missing(normalized_payload.meaning_zh) and (
        existing is None
        or (existing.get("priority") != "skip" and items_service.meaning_is_missing(existing.get("meaning_zh")))
    )
    if needs_lookup:
        try:
            lookup = (
                lookup_adapter(text, normalized_payload.item_type)
                if lookup_adapter
                else _default_lookup(text, normalized_payload.item_type, load_env)
            )
        except Exception:
            lookup = None
    lookup = lookup or {}
    meaning = normalized_payload.meaning_zh
    if items_service.meaning_is_missing(meaning):
        meaning = str(lookup.get("meaning_zh") or "待补充释义").strip()
    return adapter.persist(
        normalized_payload,
        user_id=user_id,
        source_type=source_type,
        explicit_priority=explicit_priority,
        explicit_import=explicit_import,
        allow_new_sense=allow_new_sense,
        resolved_meaning=meaning,
        resolved_phonetic=lookup.get("phonetic"),
        resolved_phonetic_parts=lookup.get("phonetic_parts"),
        resolved_example_sentence=lookup.get("example_sentence"),
        resolved_example_translation=lookup.get("example_translation"),
        append_distinct_example=append_distinct_example,
        learning_set=learning_set,
    )
