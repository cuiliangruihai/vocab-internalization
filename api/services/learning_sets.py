from __future__ import annotations

import hashlib
import json
import sqlite3
from typing import Any
from uuid import uuid4

from api.schemas import ItemCreate, SKILLS
from api.services import items as items_service
from api.services import inflections
from api.services.learning_item_intake import (
    LearningSetTarget,
    SQLiteIntakePersistence,
    VideoIntakeContext,
    intake_learning_item,
    lookup_missing_meanings,
)
from api.utils import normalize_term, parse_item_phonetic_parts, row_to_dict

def user_scope(user_id: str | None) -> str:
    return f"user:{user_id}" if user_id else "anonymous"


def personal_set_id(user_id: str | None) -> str:
    return f"personal:{user_scope(user_id)}"


def video_set_id(video_id: str, user_id: str | None) -> str:
    identity = f"{user_scope(user_id)}\0{video_id}".encode("utf-8")
    return f"video:{hashlib.sha256(identity).hexdigest()}"


def _create_or_update_set(
    conn: sqlite3.Connection,
    *,
    set_id: str,
    owner_scope: str,
    name: str,
    source_kind: str,
    source_id: str,
    description: str | None = None,
    replay_available: bool = True,
) -> None:
    conn.execute(
        """INSERT INTO learning_sets
             (id, owner_scope, name, description, source_kind, source_id, replay_available)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = COALESCE(excluded.description, learning_sets.description),
             updated_at = CURRENT_TIMESTAMP
           WHERE learning_sets.owner_scope = excluded.owner_scope
             AND (
               learning_sets.name IS NOT excluded.name
               OR (
                 excluded.description IS NOT NULL
                 AND learning_sets.description IS NOT excluded.description
               )
             )""",
        (set_id, owner_scope, name.strip(), description, source_kind, source_id, int(replay_available)),
    )


def ensure_personal_set(conn: sqlite3.Connection, user_id: str | None) -> str:
    scope = user_scope(user_id)
    set_id = personal_set_id(user_id)
    _create_or_update_set(
        conn,
        set_id=set_id,
        owner_scope=scope,
        name="我的词汇",
        source_kind="personal",
        source_id="my-words",
        description="手动添加和从其他来源纳入的学习项",
    )
    return set_id


def _insert_entry(
    conn: sqlite3.Connection,
    set_id: str,
    *,
    text: str,
    position: int,
    item_type: str = "word",
    meaning_zh: str | None = None,
    phonetic: str | None = None,
    phonetic_parts: Any = None,
    example_sentence: str | None = None,
    example_translation: str | None = None,
) -> None:
    term = normalize_term(text)
    if not term:
        return
    if isinstance(phonetic_parts, (list, dict)):
        phonetic_parts = json.dumps(phonetic_parts, ensure_ascii=False)
    conn.execute(
        """INSERT OR IGNORE INTO learning_set_entries
             (id, learning_set_id, text, normalized_text, item_type, meaning_zh, phonetic,
              phonetic_parts, example_sentence, example_translation, position)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            str(uuid4()),
            set_id,
            term,
            term,
            item_type if item_type in {"word", "phrase", "collocation", "sentence_pattern"} else "word",
            meaning_zh,
            phonetic,
            phonetic_parts,
            example_sentence,
            example_translation,
            position,
        ),
    )


def add_item_to_set(
    conn: sqlite3.Connection,
    *,
    set_id: str,
    user_id: str | None,
    item: dict[str, Any],
    position: int | None = None,
    entry_text: str | None = None,
) -> None:
    set_row = conn.execute(
        "SELECT owner_scope FROM learning_sets WHERE id = ?",
        (set_id,),
    ).fetchone()
    if not set_row or set_row["owner_scope"] not in {"global", user_scope(user_id)}:
        raise ValueError("learning set not found")
    if position is None:
        position = int(
            conn.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM learning_set_entries WHERE learning_set_id = ?",
                (set_id,),
            ).fetchone()[0]
        )
    term = item["text"]
    if entry_text and set_row["owner_scope"] == "global" and conn.execute(
        "SELECT 1 FROM learning_set_entries WHERE learning_set_id = ? AND normalized_text = ?",
        (set_id, normalize_term(entry_text)),
    ).fetchone():
        term = entry_text
    _insert_entry(
        conn,
        set_id,
        text=term,
        position=position,
        item_type=item.get("item_type") or "word",
        meaning_zh=item.get("meaning_zh"),
        phonetic=item.get("phonetic"),
        phonetic_parts=item.get("phonetic_parts"),
        example_sentence=item.get("example_sentence"),
        example_translation=item.get("example_translation"),
    )
    entry = conn.execute(
        "SELECT id, position FROM learning_set_entries WHERE learning_set_id = ? AND normalized_text = ?",
        (set_id, normalize_term(term)),
    ).fetchone()
    if entry:
        conn.execute(
            """INSERT OR IGNORE INTO learning_set_memberships
                 (user_scope, learning_set_id, item_id, normalized_text, position)
               VALUES (?, ?, ?, ?, ?)""",
            (user_scope(user_id), set_id, item["id"], normalize_term(term), entry["position"]),
        )


def remove_personal_entries_for_item(conn: sqlite3.Connection, item_id: str, user_id: str | None) -> None:
    conn.execute(
        """DELETE FROM learning_set_entries WHERE id IN (
             SELECT entries.id FROM learning_set_entries AS entries
             JOIN learning_sets AS sets ON sets.id=entries.learning_set_id
             JOIN learning_items AS items ON items.id=? AND items.user_id IS ?
             LEFT JOIN learning_set_memberships AS memberships
               ON memberships.learning_set_id=sets.id AND memberships.item_id=items.id
                  AND memberships.user_scope=sets.owner_scope
             LEFT JOIN learning_item_terms AS terms
               ON terms.item_id=items.id AND terms.user_id IS items.user_id
                  AND terms.normalized_text=entries.normalized_text
             WHERE sets.owner_scope=? AND sets.source_kind='personal'
               AND (terms.item_id IS NOT NULL
                    OR entries.normalized_text=memberships.normalized_text)
           )""",
        (item_id, user_id, user_scope(user_id)),
    )


def _sync_legacy_set_entries(
    conn: sqlite3.Connection,
    set_id: str,
    rows: list[sqlite3.Row],
    *,
    owner_scope: str,
    item_type_default: str = "word",
) -> None:
    existing_rows = conn.execute(
        "SELECT * FROM learning_set_entries WHERE learning_set_id = ?",
        (set_id,),
    ).fetchall()
    existing = {row["normalized_text"]: dict(row) for row in existing_rows}
    desired: dict[str, dict[str, Any]] = {}
    for row in rows:
        entry = dict(row)
        normalized = normalize_term(entry["text"])
        if normalized:
            desired.setdefault(normalized, entry)

    stale_terms = set(existing) - set(desired)
    if stale_terms:
        placeholders = ",".join("?" for _ in stale_terms)
        params = [set_id, *stale_terms]
        conn.execute(
            f"DELETE FROM learning_set_memberships WHERE learning_set_id = ? AND normalized_text IN ({placeholders})",
            params,
        )
        conn.execute(
            f"DELETE FROM learning_set_entries WHERE learning_set_id = ? AND normalized_text IN ({placeholders})",
            params,
        )

    next_position = max((entry["position"] for entry in existing.values()), default=-1) + 1
    for normalized, entry in desired.items():
        item_type = entry.get("item_type") or item_type_default
        item_type = item_type if item_type in {"word", "phrase", "collocation", "sentence_pattern"} else "word"
        metadata = {
            "item_type": item_type,
            "meaning_zh": entry.get("meaning_zh"),
            "phonetic": entry.get("phonetic"),
            "phonetic_parts": entry.get("phonetic_parts"),
            "example_sentence": entry.get("example_sentence"),
            "example_translation": entry.get("example_translation"),
        }
        old = existing.get(normalized)
        if old is None:
            source_position = entry.get("position")
            position = source_position if not existing else next_position
            if existing:
                next_position += 1
            _insert_entry(
                conn,
                set_id,
                text=entry["text"],
                position=position,
                item_type=item_type,
                meaning_zh=metadata["meaning_zh"],
                phonetic=metadata["phonetic"],
                phonetic_parts=metadata["phonetic_parts"],
                example_sentence=metadata["example_sentence"],
                example_translation=metadata["example_translation"],
            )
            continue

        if any(old.get(key) != value for key, value in metadata.items()):
            conn.execute(
                """UPDATE learning_set_entries
                   SET item_type = ?, meaning_zh = ?, phonetic = ?, phonetic_parts = ?,
                       example_sentence = ?, example_translation = ?
                   WHERE id = ?""",
                (
                    metadata["item_type"],
                    metadata["meaning_zh"],
                    metadata["phonetic"],
                    metadata["phonetic_parts"],
                    metadata["example_sentence"],
                    metadata["example_translation"],
                    old["id"],
                ),
            )

    conn.execute(
        """INSERT OR IGNORE INTO learning_set_memberships
             (user_scope, learning_set_id, item_id, normalized_text, position)
           SELECT CASE WHEN learning_items.user_id IS NULL THEN 'anonymous'
                       ELSE 'user:' || learning_items.user_id END,
                  learning_set_entries.learning_set_id, learning_items.id,
                  learning_set_entries.normalized_text, learning_set_entries.position
           FROM learning_set_entries
           JOIN learning_items
             ON learning_items.normalized_text = learning_set_entries.normalized_text
           WHERE learning_set_entries.learning_set_id = ?
             AND (? = 'global' OR
                  (CASE WHEN learning_items.user_id IS NULL THEN 'anonymous'
                        ELSE 'user:' || learning_items.user_id END) = ?)""",
        (set_id, owner_scope, owner_scope),
    )


def sync_legacy_learning_sets(conn: sqlite3.Connection) -> None:
    """Reconcile legacy source collections without overwriting learning-set order."""
    legacy_set_ids: set[str] = set()
    books = conn.execute("SELECT id, name FROM word_books ORDER BY rowid").fetchall()
    for book in books:
        set_id = f"wordbook:{book['id']}"
        legacy_set_ids.add(set_id)
        _create_or_update_set(
            conn,
            set_id=set_id,
            owner_scope="global",
            name=book["name"],
            source_kind="wordbook",
            source_id=book["id"],
        )
        rows = conn.execute(
            """SELECT text, meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation, position
               FROM word_book_entries WHERE book_id = ? ORDER BY position, rowid""",
            (book["id"],),
        ).fetchall()
        _sync_legacy_set_entries(conn, set_id, rows, owner_scope="global")

    decks = conn.execute(
        "SELECT id, user_id, name, description, is_system FROM decks ORDER BY is_system DESC, created_at, rowid"
    ).fetchall()
    for deck in decks:
        owner_scope = "global" if deck["is_system"] else user_scope(deck["user_id"])
        set_id = f"deck:{deck['id']}"
        legacy_set_ids.add(set_id)
        _create_or_update_set(
            conn,
            set_id=set_id,
            owner_scope=owner_scope,
            name=deck["name"],
            description=deck["description"],
            source_kind="deck",
            source_id=deck["id"],
        )
        rows = conn.execute(
            """SELECT text, meaning_zh, item_type, position
               FROM deck_entries WHERE deck_id = ? ORDER BY position, rowid""",
            (deck["id"],),
        ).fetchall()
        _sync_legacy_set_entries(conn, set_id, rows, owner_scope=owner_scope)

    stale_set_ids = [
        row["id"]
        for row in conn.execute("SELECT id FROM learning_sets WHERE source_kind IN ('wordbook', 'deck')").fetchall()
        if row["id"] not in legacy_set_ids
    ]
    if stale_set_ids:
        stale_ids = set(stale_set_ids)
        for row in conn.execute("SELECT user_scope, selected_learning_set_ids FROM user_learning_settings").fetchall():
            try:
                selected = json.loads(row["selected_learning_set_ids"] or "[]")
            except json.JSONDecodeError:
                selected = []
            retained = [set_id for set_id in selected if set_id not in stale_ids]
            if retained != selected:
                conn.execute(
                    "UPDATE user_learning_settings SET selected_learning_set_ids = ? WHERE user_scope = ?",
                    (json.dumps(retained), row["user_scope"]),
                )
        placeholders = ",".join("?" for _ in stale_set_ids)
        conn.execute(f"DELETE FROM learning_sets WHERE id IN ({placeholders})", stale_set_ids)


def ensure_legacy_learning_sets(conn: sqlite3.Connection) -> None:
    """Expose existing word books and decks through the unified set model."""
    sync_legacy_learning_sets(conn)

    scopes = {user_scope(row["user_id"]) for row in conn.execute("SELECT DISTINCT user_id FROM learning_items")}
    scopes.add("anonymous")
    for scope in scopes:
        _create_or_update_set(
            conn,
            set_id=f"personal:{scope}",
            owner_scope=scope,
            name="我的词汇",
            source_kind="personal",
            source_id="my-words",
            description="手动添加和从其他来源纳入的学习项",
        )

    # Existing learner items acquire memberships without copying progress.
    items = conn.execute("SELECT rowid AS legacy_rowid, * FROM learning_items ORDER BY created_at, rowid").fetchall()
    for row in items:
        scope = user_scope(row["user_id"])
        matches = conn.execute(
            """SELECT learning_sets.id, learning_set_entries.position
               FROM learning_set_entries
               JOIN learning_sets ON learning_sets.id = learning_set_entries.learning_set_id
               WHERE learning_set_entries.normalized_text = ?
                 AND learning_sets.source_kind IN ('wordbook', 'deck')
                 AND learning_sets.owner_scope IN ('global', ?)""",
            (normalize_term(row["text"]), scope),
        ).fetchall()
        if matches:
            for match in matches:
                conn.execute(
                    """INSERT OR IGNORE INTO learning_set_memberships
                         (user_scope, learning_set_id, item_id, normalized_text, position)
                       VALUES (?, ?, ?, ?, ?)""",
                    (scope, match["id"], row["id"], normalize_term(row["text"]), match["position"]),
                )
        else:
            set_id = f"personal:{scope}"
            _insert_entry(
                conn,
                set_id,
                text=row["text"],
                position=row["legacy_rowid"],
                item_type=row["item_type"],
                meaning_zh=row["meaning_zh"],
                phonetic=row["phonetic"],
                phonetic_parts=row["phonetic_parts"],
                example_sentence=row["example_sentence"],
                example_translation=row["example_translation"],
            )
            entry = conn.execute(
                "SELECT position FROM learning_set_entries WHERE learning_set_id = ? AND normalized_text = ?",
                (set_id, normalize_term(row["text"])),
            ).fetchone()
            conn.execute(
                """INSERT OR IGNORE INTO learning_set_memberships
                     (user_scope, learning_set_id, item_id, normalized_text, position)
                   VALUES (?, ?, ?, ?, ?)""",
                (scope, set_id, row["id"], normalize_term(row["text"]), entry["position"] if entry else row["legacy_rowid"]),
            )

    # Carry the old single-book choice forward once. Existing progress and plan
    # rows are deliberately untouched.
    migration = "unified_learning_set_selection_v1"
    if not conn.execute("SELECT 1 FROM app_migrations WHERE name = ?", (migration,)).fetchone():
        settings_rows = conn.execute(
            "SELECT user_scope, selected_book_id FROM user_learning_settings"
        ).fetchall()
        for row in settings_rows:
            selected = [f"wordbook:{row['selected_book_id']}"] if row["selected_book_id"] else [f"personal:{row['user_scope']}"]
            conn.execute(
                "UPDATE user_learning_settings SET selected_learning_set_ids = ? WHERE user_scope = ?",
                (json.dumps(selected), row["user_scope"]),
            )
        conn.execute("INSERT INTO app_migrations (name) VALUES (?)", (migration,))


def _accessible_set(conn: sqlite3.Connection, set_id: str, user_id: str | None) -> dict[str, Any] | None:
    return row_to_dict(
        conn.execute(
            """SELECT * FROM learning_sets
               WHERE id = ? AND owner_scope IN ('global', ?)""",
            (set_id, user_scope(user_id)),
        ).fetchone()
    )


def learning_set_progress(
    conn: sqlite3.Connection, set_id: str, user_id: str | None
) -> dict[str, Any] | None:
    learning_set = _accessible_set(conn, set_id, user_id)
    if not learning_set:
        return None
    mastery_columns = ",\n                  ".join(
        f"""COUNT(DISTINCT CASE
                      WHEN items.status != 'archived' AND items.priority != 'skip'
                       AND states.skill = '{skill}' AND states.score >= 80
                      THEN entries.normalized_text END) AS {skill}_count"""
        for skill in SKILLS
    )
    progress = conn.execute(
        f"""SELECT COUNT(DISTINCT entries.normalized_text) AS total_entries,
                  COUNT(DISTINCT CASE WHEN items.id IS NOT NULL
                                      THEN entries.normalized_text END) AS matched_items,
                  {mastery_columns}
           FROM learning_set_entries AS entries
           LEFT JOIN learning_set_memberships AS memberships
             ON memberships.learning_set_id = entries.learning_set_id
            AND memberships.normalized_text = entries.normalized_text
            AND memberships.user_scope = ?
           LEFT JOIN learning_item_terms AS identities
             ON identities.normalized_text = entries.normalized_text AND identities.user_id IS ?
           LEFT JOIN learning_items AS items
             ON items.id = COALESCE(memberships.item_id, identities.item_id)
           LEFT JOIN item_skill_states AS states ON states.item_id = items.id
           WHERE entries.learning_set_id = ?""",
        (user_scope(user_id), user_id, set_id),
    ).fetchone()
    total_entries = int(progress["total_entries"] or 0)
    matched_items = int(progress["matched_items"] or 0)
    skill_counts = {skill: int(progress[f"{skill}_count"] or 0) for skill in SKILLS}
    mastered_items = skill_counts["reading"]
    return {
        "id": learning_set["id"],
        "name": learning_set["name"],
        "total_entries": total_entries,
        "matched_items": matched_items,
        "mastered_items": mastered_items,
        "skill_mastery": {"counts": skill_counts, "threshold": 80},
        "coverage_percent": round(matched_items * 100 / total_entries, 1) if total_entries else 0,
        "mastery_percent": round(mastered_items * 100 / total_entries, 1) if total_entries else 0,
    }


def list_learning_sets(conn: sqlite3.Connection, user_id: str | None) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT learning_sets.*,
                  (SELECT COUNT(*)
                   FROM learning_set_entries
                   WHERE learning_set_entries.learning_set_id = learning_sets.id) AS item_count,
                  (SELECT COUNT(*)
                   FROM learning_set_memberships
                   WHERE learning_set_memberships.learning_set_id = learning_sets.id
                     AND learning_set_memberships.user_scope = ?) AS learned_item_count
           FROM learning_sets
           WHERE learning_sets.owner_scope IN ('global', ?)
           ORDER BY CASE learning_sets.source_kind
                      WHEN 'wordbook' THEN 0 WHEN 'deck' THEN 1 WHEN 'video' THEN 2
                      WHEN 'personal' THEN 3 ELSE 4 END,
                    learning_sets.position, learning_sets.name COLLATE NOCASE""",
        (user_scope(user_id), user_scope(user_id)),
    ).fetchall()
    result = []
    for row in rows:
        set_data = dict(row)
        set_data["replay_available"] = bool(set_data["replay_available"])
        result.append(set_data)
    return result


def create_learning_set(conn: sqlite3.Connection, name: str, entries: list[Any], user_id: str | None) -> dict[str, Any]:
    set_id = f"custom:{uuid4()}"
    _create_or_update_set(
        conn,
        set_id=set_id,
        owner_scope=user_scope(user_id),
        name=name,
        source_kind="custom",
        source_id=set_id,
    )
    seen: set[str] = set()
    for position, entry in enumerate(entries):
        normalized = normalize_term(entry.text)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        _insert_entry(
            conn,
            set_id,
            text=entry.text,
            position=position,
            item_type=entry.item_type,
            meaning_zh=entry.meaning_zh,
            example_sentence=entry.example_sentence,
            example_translation=entry.example_translation,
        )
    return next(set_row for set_row in list_learning_sets(conn, user_id) if set_row["id"] == set_id)


def learning_set_entries(
    conn: sqlite3.Connection, set_id: str, user_id: str | None,
    *, limit: int | None = None, offset: int = 0,
) -> list[dict[str, Any]] | None:
    if not _accessible_set(conn, set_id, user_id):
        return None
    pagination = " LIMIT ? OFFSET ?" if limit is not None else ""
    params = [set_id, limit, offset] if limit is not None else [set_id]
    return [dict(row) for row in conn.execute(
        "SELECT text, item_type, position FROM learning_set_entries WHERE learning_set_id = ? ORDER BY position, rowid" + pagination,
        params,
    )]


def move_learning_set_entry(
    conn: sqlite3.Connection, set_id: str, user_id: str | None,
    text: str, direction: int, expected_position: int | None,
) -> None:
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    if not _accessible_set(conn, set_id, user_id):
        raise LookupError("learning set not found")
    current = conn.execute(
        "SELECT rowid, normalized_text, position FROM learning_set_entries WHERE learning_set_id = ? AND normalized_text = ?",
        (set_id, normalize_term(text)),
    ).fetchone()
    if not current:
        raise LookupError("entry not found")
    if expected_position is not None and current["position"] != expected_position:
        raise ValueError("entry order changed")
    comparison, ordering = ("<", "DESC") if direction == -1 else (">", "ASC")
    neighbor = conn.execute(
        f"""SELECT normalized_text, position FROM learning_set_entries
            WHERE learning_set_id = ? AND (position, rowid) {comparison} (?, ?)
            ORDER BY position {ordering}, rowid {ordering} LIMIT 1""",
        (set_id, current["position"], current["rowid"]),
    ).fetchone()
    if not neighbor:
        return
    if current["position"] == neighbor["position"]:
        # Older video imports start each batch at zero. Normalize ties in their
        # visible order before swapping, without rewriting every row in Python.
        conn.execute(
            """WITH ranked AS (
                 SELECT rowid AS entry_rowid, ROW_NUMBER() OVER (ORDER BY position, rowid) - 1 AS ordinal
                 FROM learning_set_entries WHERE learning_set_id = ?
               )
               UPDATE learning_set_entries
               SET position = (SELECT ordinal FROM ranked WHERE entry_rowid = learning_set_entries.rowid)
               WHERE learning_set_id = ?
                 AND position IS NOT (SELECT ordinal FROM ranked WHERE entry_rowid = learning_set_entries.rowid)""",
            (set_id, set_id),
        )
        conn.execute(
            """UPDATE learning_set_memberships SET position = (
                 SELECT position FROM learning_set_entries WHERE learning_set_id = ?
                   AND normalized_text = learning_set_memberships.normalized_text
               ) WHERE learning_set_id = ? AND EXISTS (
                 SELECT 1 FROM learning_set_entries WHERE learning_set_id = ?
                   AND normalized_text = learning_set_memberships.normalized_text
               )""", (set_id, set_id, set_id),
        )
        current = conn.execute(
            "SELECT normalized_text, position FROM learning_set_entries WHERE learning_set_id=? AND normalized_text=?",
            (set_id, current["normalized_text"]),
        ).fetchone()
        neighbor = conn.execute(
            "SELECT normalized_text, position FROM learning_set_entries WHERE learning_set_id=? AND normalized_text=?",
            (set_id, neighbor["normalized_text"]),
        ).fetchone()
    for term, position in ((current["normalized_text"], neighbor["position"]),
                           (neighbor["normalized_text"], current["position"])):
        conn.execute("UPDATE learning_set_entries SET position = ? WHERE learning_set_id = ? AND normalized_text = ?",
                     (position, set_id, term))
        conn.execute("UPDATE learning_set_memberships SET position = ? WHERE learning_set_id = ? AND normalized_text = ?",
                     (position, set_id, term))


def reorder_learning_set_entries(conn: sqlite3.Connection, set_id: str, terms: list[str], user_id: str | None) -> None:
    set_row = _accessible_set(conn, set_id, user_id)
    if not set_row:
        raise ValueError("learning set not found")
    rows = conn.execute(
        "SELECT normalized_text FROM learning_set_entries WHERE learning_set_id = ? ORDER BY position, rowid",
        (set_id,),
    ).fetchall()
    current = [row["normalized_text"] for row in rows]
    requested = list(dict.fromkeys(normalize_term(term) for term in terms))
    if any(term not in current for term in requested):
        raise ValueError("learning set entry not found")
    ordered = requested + [term for term in current if term not in requested]
    for position, term in enumerate(ordered):
        conn.execute(
            "UPDATE learning_set_entries SET position = ? WHERE learning_set_id = ? AND normalized_text = ?",
            (position, set_id, term),
        )
        conn.execute(
            "UPDATE learning_set_memberships SET position = ? WHERE learning_set_id = ? AND normalized_text = ?",
            (position, set_id, term),
        )


def decorate_items_video_contexts(
    conn: sqlite3.Connection,
    items: list[dict[str, Any]],
    user_id: str | None,
) -> None:
    contexts: dict[str, list[dict[str, Any]]] = {}
    ids = list(dict.fromkeys(item["id"] for item in items))
    for start in range(0, len(ids), 500):
        batch = ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        rows = conn.execute(
            f"""SELECT video_contexts.item_id, video_contexts.video_id, learning_sets.name AS video_title,
                       video_contexts.sentence, video_contexts.start_seconds, learning_sets.replay_available
                FROM video_contexts JOIN learning_sets ON learning_sets.id = video_contexts.learning_set_id
                WHERE video_contexts.item_id IN ({placeholders}) AND video_contexts.owner_scope = ?
                ORDER BY video_contexts.start_seconds, video_contexts.created_at""",
            [*batch, user_scope(user_id)],
        )
        for row in rows:
            context = dict(row)
            item_id = context.pop("item_id")
            context["replay_available"] = bool(context["replay_available"])
            contexts.setdefault(item_id, []).append(context)
    for item in items:
        item["video_contexts"] = contexts.get(item["id"], [])


def decorate_item_video_contexts(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    user_id: str | None,
) -> dict[str, Any]:
    decorate_items_video_contexts(conn, [item], user_id)
    return item


def import_video_batch(conn: sqlite3.Connection, payload: Any, user_id: str | None) -> dict[str, Any]:
    owner = user_scope(user_id)
    set_id = video_set_id(payload.video_id, user_id)
    existing_set = _accessible_set(conn, set_id, user_id)
    if not existing_set:
        # Keep using an older unscoped ID for its original owner, but never let
        # another account's historical video ID block or mutate this import.
        legacy_id = f"video:{payload.video_id}"
        legacy_row = row_to_dict(
            conn.execute("SELECT * FROM learning_sets WHERE id = ?", (legacy_id,)).fetchone()
        )
        if legacy_row and legacy_row["owner_scope"] == owner and legacy_row["source_kind"] == "video":
            set_id = legacy_id
            existing_set = legacy_row
    conflicting_set = row_to_dict(
        conn.execute("SELECT owner_scope FROM learning_sets WHERE id = ?", (set_id,)).fetchone()
    )
    if conflicting_set and conflicting_set["owner_scope"] != owner:
        raise ValueError("video learning set not found")
    if existing_set and existing_set["source_kind"] != "video":
        raise ValueError("video learning set not found")
    _create_or_update_set(
        conn,
        set_id=set_id,
        owner_scope=owner,
        name=payload.title,
        source_kind="video",
        source_id=payload.video_id,
        description="本地视频字幕导入的学习项",
        replay_available=True,
    )

    entries: list[Any] = []
    seen: set[str] = set()
    for entry in payload.items:
        normalized = normalize_term(entry.text)
        if normalized and normalized not in seen:
            seen.add(normalized)
            entries.append(entry)

    lookup_terms = [
        (normalize_term(entry.text), entry.item_type)
        for entry in entries
        if items_service.meaning_is_missing(entry.meaning_zh)
    ]
    conn.commit()
    lookups = lookup_missing_meanings(conn, lookup_terms) if lookup_terms else {}

    results: list[dict[str, Any]] = []
    created_count = 0
    reused_count = 0
    skipped_count = 0
    failed_count = 0
    persistence = SQLiteIntakePersistence(connection=conn)
    for position, entry in enumerate(entries):
        text = normalize_term(entry.text)
        lookup = lookups.get(text) or {}
        meaning = entry.meaning_zh or lookup.get("meaning_zh") or "待补充释义"
        try:
            result = intake_learning_item(
                ItemCreate(
                    text=text,
                    item_type=entry.item_type,
                    meaning_zh=meaning,
                    phonetic=entry.phonetic or lookup.get("phonetic"),
                    phonetic_parts=entry.phonetic_parts or lookup.get("phonetic_parts"),
                    example_sentence=None,
                    example_translation=None,
                    priority="core",
                ),
                user_id=user_id,
                source_type="video",
                persistence=persistence,
                learning_set=LearningSetTarget(
                    set_id=set_id,
                    position=position,
                    video_context=VideoIntakeContext(payload.video_id, entry.sentence, entry.start_seconds),
                ),
                explicit_priority=True,
                explicit_import=False,
                allow_new_sense=not items_service.meaning_is_missing(entry.meaning_zh),
                append_distinct_example=False,
            )
        except Exception:
            results.append({
                "text": text,
                "import_result": "failed",
                "needs_definition": False,
                "error": "本条纳入失败",
            })
            failed_count += 1
            continue
        item = result["item"]
        if result["outcome"] in {"created", "reused"}:
            item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item["id"],)).fetchone()) or item
            items_service.decorate_skill_progress(conn, item)
            item = decorate_item_video_contexts(conn, item, user_id)
            item["examples"] = [
                dict(row)
                for row in conn.execute(
                    """SELECT sentence, translation, source_type, source_id,
                              source_article_id, source_url
                       FROM item_examples WHERE item_id = ? ORDER BY created_at, id""",
                    (item["id"],),
                )
            ]
        inflections.decorate_item(conn, item)
        item["input_text"] = text
        item["needs_definition"] = result["needs_definition"]
        item["import_result"] = result["outcome"]
        results.append(item)
        created_count += result["outcome"] == "created"
        reused_count += result["outcome"] == "reused"
        skipped_count += result["outcome"] == "skipped"

    learning_set = next(set_row for set_row in list_learning_sets(conn, user_id) if set_row["id"] == set_id)
    return {
        "learning_set": learning_set,
        "created_count": created_count,
        "reused_count": reused_count,
        "skipped_count": skipped_count,
        "failed_count": failed_count,
        "pending_count": sum(item.get("import_result") == "pending" for item in results),
        "items": results,
    }


def mark_local_copy_deleted(conn: sqlite3.Connection, video_id: str, user_id: str | None) -> bool:
    set_id = video_set_id(video_id, user_id)
    set_row = _accessible_set(conn, set_id, user_id)
    if not set_row:
        set_row = row_to_dict(
            conn.execute(
                """SELECT * FROM learning_sets
                   WHERE source_kind = 'video' AND source_id = ? AND owner_scope = ?
                   ORDER BY created_at DESC, rowid DESC LIMIT 1""",
                (video_id, user_scope(user_id)),
            ).fetchone()
        )
        if set_row:
            set_id = set_row["id"]
    if not set_row or set_row["source_kind"] != "video":
        return False
    conn.execute(
        """UPDATE learning_sets SET replay_available = 0, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND owner_scope = ?""",
        (set_id, user_scope(user_id)),
    )
    return True


def _has_resolved_form_decisions(conn: sqlite3.Connection, user_id: str | None) -> bool:
    return bool(
        conn.execute(
            """SELECT 1 FROM item_form_decisions
               WHERE user_scope = ?
                 AND status IN ('reviewed', 'model', 'confirmed')
                 AND (status = 'reviewed' OR sentence = '')
               LIMIT 1""",
            (user_scope(user_id),),
        ).fetchone()
    )


def terms_in_sets(
    conn: sqlite3.Connection,
    set_ids: list[str],
    user_id: str | None,
    terms: list[str],
) -> set[str]:
    accessible_ids = [set_id for set_id in dict.fromkeys(set_ids) if _accessible_set(conn, set_id, user_id)]
    unique_terms = list(dict.fromkeys(normalize_term(term) for term in terms if normalize_term(term)))
    if not accessible_ids or not unique_terms:
        return set()
    matched: set[str] = set()
    set_placeholders = ",".join("?" for _ in accessible_ids)
    for start in range(0, len(unique_terms), 400):
        batch = unique_terms[start:start + 400]
        term_placeholders = ",".join("?" for _ in batch)
        for row in conn.execute(
            f"""SELECT DISTINCT normalized_text FROM learning_set_entries
                WHERE learning_set_id IN ({set_placeholders})
                  AND normalized_text IN ({term_placeholders})""",
            [*accessible_ids, *batch],
        ):
            matched.add(row["normalized_text"])
    return matched


def iter_unmaterialized_plan_entries(
    conn: sqlite3.Connection,
    set_ids: list[str],
    user_id: str | None,
    *,
    page_size: int = 120,
):
    scope = user_scope(user_id)
    for set_id in set_ids:
        set_row = _accessible_set(conn, set_id, user_id)
        if not set_row:
            continue
        source_kind = set_row["source_kind"]
        offset = 0
        while True:
            rows = conn.execute(
                """SELECT entries.* FROM learning_set_entries AS entries
                   WHERE entries.learning_set_id = ?
                     AND NOT EXISTS (
                       SELECT 1 FROM learning_items AS items
                       WHERE items.user_id IS ?
                         AND items.normalized_text = entries.normalized_text
                         AND (items.started_at IS NOT NULL
                              OR items.status = 'archived'
                              OR items.priority = 'skip')
                     )
                   ORDER BY entries.position, entries.rowid
                   LIMIT ? OFFSET ?""",
                (set_id, user_id, page_size, offset),
            ).fetchall()
            if not rows:
                break
            yield [
                {**dict(row), "source_kind": source_kind, "learning_set_id": set_id, "user_scope": scope}
                for row in rows
            ]
            if len(rows) < page_size:
                break
            offset += page_size


def plan_entries(conn: sqlite3.Connection, set_ids: list[str], user_id: str | None) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    scope = user_scope(user_id)
    for set_id in set_ids:
        set_row = _accessible_set(conn, set_id, user_id)
        if not set_row:
            continue
        rows = conn.execute(
            "SELECT * FROM learning_set_entries WHERE learning_set_id = ? ORDER BY position, rowid",
            (set_id,),
        ).fetchall()
        for row in rows:
            entries.append({**dict(row), "source_kind": set_row["source_kind"], "learning_set_id": set_id, "user_scope": scope})
    return entries


def find_user_item(conn: sqlite3.Connection, user_id: str | None, normalized_text: str) -> dict[str, Any] | None:
    row = conn.execute(
        """SELECT items.* FROM learning_items AS items
           JOIN learning_item_terms AS terms ON terms.item_id = items.id
           WHERE terms.user_id IS ? AND terms.normalized_text = ?
           ORDER BY items.created_at, items.rowid LIMIT 1""",
        (user_id, normalized_text),
    ).fetchone()
    return row_to_dict(row)


def find_user_items_by_terms(
    conn: sqlite3.Connection,
    user_id: str | None,
    normalized_terms: list[str],
) -> dict[str, dict[str, Any]]:
    items_by_term: dict[str, dict[str, Any]] = {}
    terms = list(dict.fromkeys(normalized_terms))
    if not terms:
        return items_by_term
    use_view = _has_resolved_form_decisions(conn, user_id)
    for start in range(0, len(terms), 500):
        batch = terms[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        if use_view:
            rows = conn.execute(
                f"""SELECT items.*, terms.normalized_text AS matched_term FROM learning_items AS items
                    JOIN learning_item_terms AS terms ON terms.item_id = items.id
                    WHERE terms.user_id IS ? AND terms.normalized_text IN ({placeholders})
                    ORDER BY items.created_at, items.rowid""",
                [user_id, *batch],
            ).fetchall()
        else:
            rows = conn.execute(
                f"""SELECT items.*, items.normalized_text AS matched_term FROM learning_items AS items
                    WHERE items.user_id IS ? AND items.normalized_text IN ({placeholders})
                    ORDER BY items.created_at, items.rowid""",
                [user_id, *batch],
            ).fetchall()
        for row in rows:
            items_by_term.setdefault(row["matched_term"], row_to_dict(row) or {})
    return items_by_term


def materialize_entry(
    conn: sqlite3.Connection,
    entry: dict[str, Any],
    user_id: str | None,
    *,
    lookup_adapter=None,
) -> dict[str, Any]:
    raw_parts = entry.get("phonetic_parts")
    if isinstance(raw_parts, str):
        try:
            raw_parts = json.loads(raw_parts)
        except json.JSONDecodeError:
            raw_parts = None
    meaning = entry.get("meaning_zh") or "待补充释义"
    intake = intake_learning_item(
        ItemCreate(
            text=entry["text"],
            item_type=entry.get("item_type") or "word",
            meaning_zh=meaning,
            phonetic=entry.get("phonetic"),
            phonetic_parts=raw_parts,
            example_sentence=entry.get("example_sentence"),
            example_translation=entry.get("example_translation"),
            priority="core",
        ),
        user_id=user_id,
        source_type=entry.get("source_kind") or "manual",
        persistence=SQLiteIntakePersistence(connection=conn),
        learning_set=LearningSetTarget(set_id=entry["learning_set_id"], position=entry["position"]),
        lookup_adapter=lookup_adapter,
        explicit_priority=False,
        explicit_import=False,
        allow_new_sense=False,
    )
    if intake["outcome"] == "pending":
        raise ValueError("请先确认词形")
    item = intake["item"]
    items_service.decorate_skill_progress(conn, item)
    item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
    parse_item_phonetic_parts(item)
    return item


def item_entries_for_selected_sets(
    conn: sqlite3.Connection,
    user_id: str | None,
    set_ids: list[str],
) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    seen_terms: set[str] = set()
    seen_items: set[str] = set()
    use_view = _has_resolved_form_decisions(conn, user_id)
    for set_id in set_ids:
        if not _accessible_set(conn, set_id, user_id):
            continue
        if use_view:
            rows = conn.execute(
                """SELECT learning_items.* FROM learning_set_entries
                   JOIN learning_item_terms AS terms ON terms.normalized_text = learning_set_entries.normalized_text
                   JOIN learning_items ON learning_items.id = terms.item_id
                   WHERE learning_set_entries.learning_set_id = ? AND terms.user_id IS ?
                   ORDER BY learning_set_entries.position, learning_set_entries.rowid,
                            learning_items.created_at, learning_items.rowid""", (set_id, user_id),
            )
        else:
            rows = conn.execute(
                """SELECT learning_items.* FROM learning_set_entries
                   JOIN learning_items ON learning_items.normalized_text = learning_set_entries.normalized_text
                   WHERE learning_set_entries.learning_set_id = ?
                     AND learning_items.user_id IS ?
                     AND learning_items.started_at IS NULL
                     AND (learning_items.status IS NULL OR learning_items.status != 'archived')
                     AND (learning_items.priority IS NULL OR learning_items.priority != 'skip')
                     AND NOT EXISTS (
                       SELECT 1 FROM learning_items AS earlier
                       WHERE earlier.user_id IS learning_items.user_id
                         AND earlier.normalized_text = learning_items.normalized_text
                         AND (
                           (earlier.created_at IS NULL AND learning_items.created_at IS NOT NULL)
                           OR earlier.created_at < learning_items.created_at
                           OR (earlier.created_at IS learning_items.created_at AND earlier.rowid < learning_items.rowid)
                         )
                     )
                   ORDER BY learning_set_entries.position, learning_set_entries.rowid,
                            learning_items.created_at, learning_items.rowid""", (set_id, user_id),
            )
        for row in rows:
            item = dict(row)
            term = item["normalized_text"]
            if term in seen_terms:
                continue
            seen_terms.add(term)
            if item["id"] in seen_items or item.get("started_at") is not None or item.get("status") == "archived" or item.get("priority") == "skip":
                continue
            item["needs_definition"] = items_service.meaning_is_missing(item.get("meaning_zh"))
            parse_item_phonetic_parts(item)
            result.append(item)
            seen_items.add(item["id"])
    items_service.decorate_skill_progress_batch(conn, result)
    return result


def validate_set_ids(conn: sqlite3.Connection, set_ids: list[str], user_id: str | None) -> list[str]:
    valid = []
    for set_id in dict.fromkeys(set_ids):
        if not _accessible_set(conn, set_id, user_id):
            raise ValueError("learning set not found")
        valid.append(set_id)
    return valid
