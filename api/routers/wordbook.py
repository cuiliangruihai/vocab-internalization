from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from api import config
from api import deps
from api.routers import auth
from api.schemas import ItemCreate, WordBookBoost, WordBookEnrichRequest, WordBookRandomAdd, WordBookRecognize, WordBookSettings
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import tts as tts_service
from api.services import wordbook as wordbook_service
from api.utils import normalize_term, parse_phonetic_parts

router = APIRouter()

CET_WORD_BOOK_ID = config.CET_WORD_BOOK_ID


def _resolve_book_id(conn, requested_book_id: str | None) -> str:
    book_id = requested_book_id or CET_WORD_BOOK_ID
    exists = conn.execute("SELECT 1 FROM word_books WHERE id = ?", (book_id,)).fetchone()
    if not exists:
        raise HTTPException(status_code=404, detail="词书不存在")
    return book_id


def _save_progress(
    conn,
    user_id: str | None,
    daily_new_goal: int,
    activate: bool | None = None,
    book_id: str = CET_WORD_BOOK_ID,
) -> None:
    if user_id is None:
        conn.execute(
            """INSERT INTO word_book_progress (book_id,is_active,daily_new_goal,started_at,updated_at)
               VALUES (?, ?, ?, CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END, CURRENT_TIMESTAMP)
               ON CONFLICT(book_id) DO UPDATE SET is_active=CASE WHEN ? IS NULL THEN is_active ELSE ? END,
               daily_new_goal=excluded.daily_new_goal, started_at=CASE WHEN ? THEN COALESCE(started_at,CURRENT_TIMESTAMP) ELSE started_at END,
               updated_at=CURRENT_TIMESTAMP""",
            (book_id, int(activate or False), daily_new_goal, activate, activate, int(activate or False), activate),
        )
        return
    conn.execute(
        """INSERT INTO user_word_book_progress (user_id,book_id,is_active,daily_new_goal,started_at,updated_at)
           VALUES (?, ?, ?, ?, CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END, CURRENT_TIMESTAMP)
           ON CONFLICT(user_id,book_id) DO UPDATE SET is_active=CASE WHEN ? IS NULL THEN is_active ELSE ? END,
           daily_new_goal=excluded.daily_new_goal, started_at=CASE WHEN ? THEN COALESCE(started_at,CURRENT_TIMESTAMP) ELSE started_at END,
           updated_at=CURRENT_TIMESTAMP""",
        (user_id, book_id, int(activate or False), daily_new_goal, activate, activate, int(activate or False), activate),
    )


@router.get("/api/wordbook")
def get_word_book(book_id: str | None = None, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, book_id)
        return {
            "word_book": wordbook_service.word_book_overview(conn, user_id, selected_book_id),
            "word_books": wordbook_service.list_word_books(conn, user_id),
        }


@router.get("/api/wordbook/books")
def list_word_books(user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return {"word_books": wordbook_service.list_word_books(conn, user_id)}


@router.get("/api/wordbook/catalog")
def word_book_catalog() -> dict[str, Any]:
    """Return only book options for lightweight selectors."""
    with deps.connect() as conn:
        rows = conn.execute(
            """
            SELECT id, name
            FROM word_books
            ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, name
            """,
            (CET_WORD_BOOK_ID,),
        ).fetchall()
    return {"word_books": [dict(row) for row in rows]}


@router.post("/api/wordbook/start")
def start_word_book(payload: WordBookSettings | None = None, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    daily_new_goal = payload.daily_new_goal if payload else 10
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id if payload else None)
        _save_progress(conn, user_id, daily_new_goal, True, selected_book_id)
        return {"word_book": wordbook_service.word_book_overview(conn, user_id, selected_book_id)}


@router.post("/api/wordbook/add-random")
def add_random_word_book_items(payload: WordBookRandomAdd, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id)
        _save_progress(conn, user_id, payload.count, True, selected_book_id)
        result = wordbook_service.add_random_words(conn, payload.count, deps.load_env_file, user_id, selected_book_id)
        return {
            **result,
            "word_book": wordbook_service.word_book_overview(conn, user_id, selected_book_id),
        }


@router.put("/api/wordbook/settings")
def update_word_book_settings(payload: WordBookSettings, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id)
        _save_progress(conn, user_id, payload.daily_new_goal, book_id=selected_book_id)
        return {"word_book": wordbook_service.word_book_overview(conn, user_id, selected_book_id)}


@router.get("/api/wordbook/entries")
def list_word_book_entries(book_id: str | None = None, search: str | None = None, page: int = 1, limit: int = 50, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    page = max(1, page)
    limit = max(1, min(limit, 100))
    term = (search or "").strip().lower()
    where = "WHERE word_book_entries.book_id = ?"

    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, book_id)
        params: list[Any] = [selected_book_id]
        if term:
            where += " AND word_book_entries.text LIKE ?"
            params.append(f"%{term}%")
        total = conn.execute(f"SELECT COUNT(*) AS count FROM word_book_entries {where}", params).fetchone()["count"]
        rows = conn.execute(
            f"""
            SELECT word_book_entries.text, word_book_entries.position,
                   learning_items.id AS item_id,
                   COALESCE(NULLIF(learning_items.meaning_zh, '待补充释义'), word_book_entries.meaning_zh) AS meaning_zh,
                   word_book_entries.phonetic, word_book_entries.phonetic_parts,
                   word_book_entries.example_sentence, word_book_entries.example_translation,
                   COALESCE(word_book_entries.enrichment_status, 'pending') AS enrichment_status
            FROM word_book_entries
            LEFT JOIN learning_items ON lower(trim(learning_items.text)) = word_book_entries.text AND learning_items.user_id IS ?
            {where}
            ORDER BY word_book_entries.position ASC
            LIMIT ? OFFSET ?
            """,
            [user_id, *params, limit, (page - 1) * limit],
        ).fetchall()
        entries = []
        for row in rows:
            item_id = row["item_id"]
            entries.append({
                "text": row["text"],
                "position": row["position"],
                "item_id": item_id,
                "meaning_zh": row["meaning_zh"],
                "phonetic": row["phonetic"],
                "phonetic_parts": row["phonetic_parts"],
                "example_sentence": row["example_sentence"],
                "example_translation": row["example_translation"],
                "enrichment_status": row["enrichment_status"],
                "skills": items_service.get_skill_scores(conn, item_id) if item_id else {},
            })
        return {"entries": entries, "total": total, "page": page, "limit": limit, "pages": (total + limit - 1) // limit}


@router.get("/api/wordbook/audio")
def get_prepared_word_book_audio(text: str) -> dict[str, Any]:
    normalized_text = normalize_term(text)
    if not normalized_text:
        raise HTTPException(status_code=422, detail="缺少单词")
    model = deps.setting_value("MIMO_TTS_MODEL") or config.MIMO_TTS_MODEL
    voice = deps.setting_value("MIMO_TTS_VOICE") or config.MIMO_TTS_VOICE
    with deps.connect() as conn:
        asset = tts_service.get_word_book_audio_asset(conn, normalized_text, model, voice, deps.AUDIO_DIR)
        if not asset:
            raise HTTPException(status_code=404, detail="词书录音尚未准备")
        return asset


@router.get("/api/wordbook/enrich/status")
def get_word_book_enrichment_status(book_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, book_id)
    return wordbook_service.enrichment_status(selected_book_id)


@router.post("/api/wordbook/enrich")
def enrich_word_book(payload: WordBookEnrichRequest | None = None) -> dict[str, Any]:
    batch_size = payload.batch_size if payload else 20
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id if payload else None)
    return wordbook_service.start_enrichment(batch_size, deps.load_env_file, selected_book_id)


@router.post("/api/wordbook/enrich/pause")
def pause_word_book_enrichment(book_id: str | None = None) -> dict[str, Any]:
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, book_id)
    return wordbook_service.pause_enrichment(selected_book_id)


@router.post("/api/wordbook/boost")
def boost_word_book_items(payload: WordBookBoost, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    item_ids = list(dict.fromkeys(payload.item_ids))
    entry_texts = list(dict.fromkeys(text.strip().lower() for text in payload.entry_texts if text.strip()))
    skills = list(dict.fromkeys(payload.skills))
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id)
        valid_ids: list[str] = []
        if item_ids:
            placeholders = ", ".join("?" for _ in item_ids)
            rows = conn.execute(
                f"""
                SELECT DISTINCT learning_items.id
                FROM learning_items
                JOIN word_book_entries ON lower(trim(learning_items.text)) = word_book_entries.text
                WHERE word_book_entries.book_id = ? AND learning_items.user_id IS ? AND learning_items.id IN ({placeholders})
                """,
                [selected_book_id, user_id, *item_ids],
            ).fetchall()
            valid_ids.extend(row["id"] for row in rows)

        existing_rows = conn.execute(
            "SELECT id, lower(trim(text)) AS normalized_text FROM learning_items WHERE user_id IS ?",
            (user_id,),
        ).fetchall()
        existing_by_text = {row["normalized_text"]: row["id"] for row in existing_rows}
        skipped_texts: list[str] = []
        for text in entry_texts:
            if text in existing_by_text:
                valid_ids.append(existing_by_text[text])
                continue
            lookup = None
            if deps.load_env_file:
                lookup, _provider = agent_service.sensenova_lookup(text, deps.load_env_file)
            if not lookup:
                lookup = agent_service.normalize_lookup_result(text, {"text": text})
            if lookup["meaning_zh"] == "待补充释义":
                skipped_texts.append(text)
                continue
            item = items_service.create_learning_item(
                conn,
                ItemCreate(
                    text=lookup["text"],
                    item_type=lookup["item_type"],
                    meaning_zh=lookup["meaning_zh"],
                    phonetic=lookup.get("phonetic"),
                    phonetic_parts=lookup.get("phonetic_parts"),
                    example_sentence=lookup.get("example_sentence"),
                    example_translation=lookup.get("example_translation"),
                    priority="core",
                    note=f"由 {conn.execute('SELECT name FROM word_books WHERE id = ?', (selected_book_id,)).fetchone()['name']} 批量纳入学习",
                ),
                user_id,
                source_type="wordbook",
            )
            existing_by_text[text] = item["id"]
            valid_ids.append(item["id"])

        valid_ids = list(dict.fromkeys(valid_ids))
        skill_placeholders = ", ".join("?" for _ in skills)
        if valid_ids:
            valid_placeholders = ", ".join("?" for _ in valid_ids)
            conn.execute(
                f"""
                UPDATE item_skill_states
                SET score = CASE WHEN score < 60 THEN 60 ELSE score END,
                    updated_at = CURRENT_TIMESTAMP
                WHERE item_id IN ({valid_placeholders}) AND skill IN ({skill_placeholders})
                """,
                [*valid_ids, *skills],
            )
            for item_id in valid_ids:
                items_service.refresh_item_status(conn, item_id)
        return {
            "updated_items": len(valid_ids),
            "enrolled_items": len([item_id for item_id in valid_ids if item_id not in item_ids]),
            "skipped_texts": skipped_texts,
            "skills": skills,
            "items": valid_ids,
        }


@router.post("/api/wordbook/recognize")
def recognize_word_book_items(payload: WordBookRecognize, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    """Bulk-mark words the learner already knows without making model calls.

    The submitted terms must come from the selected word book.  New learning
    items are built from the word book's local enrichment data and get the
    lighter ``recognize`` priority, then their reading score is raised to at
    least 60.  Existing items keep their current priority and higher scores.
    """
    entry_texts = list(dict.fromkeys(normalize_term(text) for text in payload.entry_texts if normalize_term(text)))
    if not entry_texts:
        raise HTTPException(status_code=400, detail="请先输入要标记的词")

    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id)
        book = conn.execute("SELECT name FROM word_books WHERE id = ?", (selected_book_id,)).fetchone()
        book_name = book["name"] if book else "词书"
        entry_rows = conn.execute(
            """
            SELECT text, meaning_zh, phonetic, phonetic_parts,
                   example_sentence, example_translation,
                   COALESCE(enrichment_status, 'pending') AS enrichment_status
            FROM word_book_entries
            WHERE book_id = ?
            """,
            (selected_book_id,),
        ).fetchall()
        entries_by_text = {normalize_term(row["text"]): row for row in entry_rows}
        existing_rows = conn.execute(
            "SELECT id, text, priority FROM learning_items WHERE user_id IS ?",
            (user_id,),
        ).fetchall()
        existing_by_text = {normalize_term(row["text"]): row for row in existing_rows}

        valid_ids: list[str] = []
        created_count = 0
        already_enrolled_count = 0
        not_found_texts: list[str] = []
        incomplete_texts: list[str] = []
        skipped_texts: list[str] = []

        for text in entry_texts:
            existing = existing_by_text.get(text)
            if existing:
                if existing["priority"] == "skip":
                    skipped_texts.append(text)
                    continue
                items_service.create_skill_states(conn, existing["id"], existing["priority"], user_id)
                valid_ids.append(existing["id"])
                already_enrolled_count += 1
                continue

            entry = entries_by_text.get(text)
            if not entry:
                not_found_texts.append(text)
                continue
            meaning = (entry["meaning_zh"] or "").strip()
            if not meaning or meaning in {"待补充释义", "正在补全释义…", "释义暂时不可用"}:
                incomplete_texts.append(text)
                continue

            item = items_service.create_learning_item(
                conn,
                ItemCreate(
                    text=entry["text"],
                    item_type="phrase" if " " in entry["text"] else "word",
                    meaning_zh=meaning,
                    phonetic=entry["phonetic"],
                    phonetic_parts=parse_phonetic_parts(entry["phonetic_parts"]),
                    example_sentence=entry["example_sentence"],
                    example_translation=entry["example_translation"],
                    priority="recognize",
                    note=f"由 {book_name} 快速标记为认识",
                ),
                user_id,
            )
            existing_by_text[text] = {"id": item["id"], "text": item["text"], "priority": "recognize"}
            valid_ids.append(item["id"])
            created_count += 1

        if valid_ids:
            placeholders = ", ".join("?" for _ in valid_ids)
            conn.execute(
                f"""
                UPDATE item_skill_states
                SET score = CASE WHEN score < 60 THEN 60 ELSE score END,
                    updated_at = CURRENT_TIMESTAMP
                WHERE item_id IN ({placeholders})
                  AND user_id IS ?
                  AND skill = 'reading'
                """,
                [*valid_ids, user_id],
            )
            for item_id in valid_ids:
                items_service.refresh_item_status(conn, item_id)

        return {
            "recognized_count": len(valid_ids),
            "created_count": created_count,
            "already_enrolled_count": already_enrolled_count,
            "not_found_texts": not_found_texts,
            "incomplete_texts": incomplete_texts,
            "skipped_texts": skipped_texts,
            "reading_score": 60,
            "items": valid_ids,
        }
