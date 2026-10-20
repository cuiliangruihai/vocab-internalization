from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from api import config
from api import deps
from api.routers import auth
from api.schemas import ItemCreate, WordBookBoost, WordBookEnrichRequest, WordBookQuickReviewRestore, WordBookRandomAdd, WordBookRecognize, WordBookSettings
from api.services import items as items_service
from api.services import learning_progress as learning_progress_service
from api.services.learning_item_intake import SQLiteIntakePersistence, intake_learning_item
from api.services import pronunciation as pronunciation_service
from api.services import wordbook as wordbook_service
from api.services import wordbook_workflow as wordbook_workflow_service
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
        result = wordbook_service.add_random_words(conn, payload.count, deps.load_env_file, user_id, selected_book_id)
        _save_progress(conn, user_id, payload.count, True, selected_book_id)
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
def list_word_book_entries(
    book_id: str | None = None,
    search: str | None = None,
    page: int = 1,
    limit: int = 50,
    queue: str = "todo",
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    page = max(1, page)
    limit = max(1, min(limit, 100))
    try:
        wordbook_workflow_service.validate_word_book_queue(queue)
    except wordbook_workflow_service.InvalidWordBookQueue:
        raise HTTPException(status_code=400, detail="无效的词书处理队列")

    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, book_id)
        return wordbook_workflow_service.list_word_book_entries(
            conn,
            selected_book_id,
            search=search,
            page=page,
            limit=limit,
            queue=queue,
            user_id=user_id,
        )


@router.get("/api/wordbook/audio")
def get_prepared_word_book_audio(text: str) -> dict[str, Any]:
    normalized_text = normalize_term(text)
    if not normalized_text:
        raise HTTPException(status_code=422, detail="缺少单词")
    tts_provider = deps.setting_value("TTS_PROVIDER", "gemini").lower()
    tts_generator = None
    provider_name = "gemini_tts"
    if tts_provider == "elevenlabs":
        if (
            deps.setting_value("ELEVENLABS_TTS_ENABLED", "true").lower() == "true"
            and deps.key_status("ELEVENLABS_API_KEY").get("configured", False)
        ):
            tts_generator = deps.generate_elevenlabs_tts
            provider_name = "elevenlabs_tts"
    elif tts_provider == "gemini":
        if (
            deps.setting_value("GEMINI_TTS_ENABLED", "true").lower() == "true"
            and deps.key_status("GEMINI_API_KEY").get("configured", False)
        ):
            tts_generator = deps.generate_gemini_tts
            provider_name = "gemini_tts"

    with deps.connect() as conn:
        return pronunciation_service.ensure_pronunciation(
            conn,
            normalized_text,
            deps.PRONUNCIATION_AUDIO_DIR,
            legacy_audio_dir=deps.AUDIO_DIR,
            legacy_state_path=deps.KAIKKI_AUDIO_STATE_PATH,
            tts_generator=tts_generator,
            provider_name=provider_name,
        )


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
    entry_texts = list(dict.fromkeys(normalize_term(text) for text in payload.entry_texts if normalize_term(text)))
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
            "SELECT * FROM learning_items WHERE user_id IS ?",
            (user_id,),
        ).fetchall()
        existing_by_text = {normalize_term(row["text"]): dict(row) for row in existing_rows}
        book = conn.execute("SELECT name FROM word_books WHERE id = ?", (selected_book_id,)).fetchone()
        persistence = SQLiteIntakePersistence(deps.DB_PATH)
        skipped_texts: list[str] = []
        for text in entry_texts:
            existing = existing_by_text.get(text)
            intake_result = intake_learning_item(
                ItemCreate(
                    text=existing["text"] if existing else text,
                    item_type=existing["item_type"] if existing else ("phrase" if " " in text else "word"),
                    meaning_zh=existing["meaning_zh"] if existing else "待补充释义",
                    phonetic=existing["phonetic"] if existing else None,
                    phonetic_parts=parse_phonetic_parts(existing["phonetic_parts"]) if existing else None,
                    example_sentence=existing["example_sentence"] if existing else None,
                    example_translation=existing["example_translation"] if existing else None,
                    priority="core",
                    note=existing["note"] if existing else f"由 {book['name'] if book else '词书'} 批量纳入学习",
                ),
                user_id=user_id,
                source_type="wordbook",
                persistence=persistence,
                load_env=deps.load_env_file,
                explicit_priority=False,
                explicit_import=False,
                allow_new_sense=False,
            )
            if intake_result["outcome"] in {"skipped", "pending"}:
                skipped_texts.append(text)
                continue
            item = intake_result["item"]
            existing_by_text[text] = item
            valid_ids.append(item["id"])

        valid_ids = list(dict.fromkeys(valid_ids))
        operation_time = learning_progress_service.current_time()
        if valid_ids:
            for item_id in valid_ids:
                item = conn.execute(
                    "SELECT priority FROM learning_items WHERE id = ? AND user_id IS ?",
                    (item_id, user_id),
                ).fetchone()
                if not item or item["priority"] == "skip":
                    continue
                for skill in skills:
                    if not items_service.ensure_practice_skill(conn, item_id, skill, user_id):
                        continue
                    learning_progress_service.record_self_report(
                        conn, item_id, skill, user_id, operation_time
                    )
        return {
            "updated_items": len(valid_ids),
            "enrolled_items": len([item_id for item_id in valid_ids if item_id not in item_ids]),
            "skipped_texts": skipped_texts,
            "skills": skills,
            "items": valid_ids,
        }


@router.post("/api/wordbook/recognize")
def recognize_word_book_items(payload: WordBookRecognize, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    """Bulk-mark words the learner already knows while completing missing meanings.

    The submitted terms must come from the selected word book.  New learning
    items reuse enriched word-book data where available, use the shared intake
    lookup when needed, get the lighter ``recognize`` priority, and have their
    reading recognition score is raised to at least the mastery threshold.
    Existing higher reading scores and other skill scores are preserved.
    """
    try:
        entry_texts, not_known_texts = wordbook_workflow_service.normalize_recognition_texts(
            payload.entry_texts,
            payload.not_known_texts,
        )
    except wordbook_workflow_service.EmptyWordBookRecognition:
        raise HTTPException(status_code=400, detail="请先选择或输入要处理的词")

    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id)
        return wordbook_workflow_service.recognize_word_book_entries(
            conn,
            selected_book_id,
            entry_texts,
            not_known_texts=not_known_texts,
            user_id=user_id,
        )


@router.post("/api/wordbook/quick-review/restore")
def restore_word_book_quick_review(
    payload: WordBookQuickReviewRestore,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    with deps.connect() as conn:
        selected_book_id = _resolve_book_id(conn, payload.book_id)
        return wordbook_workflow_service.restore_word_book_quick_review(
            conn,
            selected_book_id,
            payload.entry_texts,
            user_id,
        )
