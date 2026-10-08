from __future__ import annotations

import json
from pathlib import Path

import re
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from api import deps
from api.routers import auth
from api.schemas import ItemCreate, ItemUpdate, LookupRequest, Skill
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import learning_progress as learning_progress_service
from api.services import learning_sets as learning_sets_service
from api.services.learning_item_intake import intake_learning_item
from api.services import pronunciation as pronunciation_service
from api.services import wordbook as wordbook_service
from api.services.progression import is_skill_unlocked
from api.services.study_calendar import study_day
from api.utils import normalize_term, row_to_dict, parse_item_phonetic_parts

router = APIRouter()


@router.get("/api/pronunciation")
def lookup_pronunciation(text: str) -> dict[str, Any]:
    with deps.connect() as conn:
        return pronunciation_service.ensure_pronunciation(
            conn,
            text,
            deps.PRONUNCIATION_AUDIO_DIR,
            legacy_audio_dir=deps.AUDIO_DIR,
            legacy_state_path=deps.KAIKKI_AUDIO_STATE_PATH,
        )


@router.get("/api/pronunciation/saved")
def saved_pronunciation(text: str) -> dict[str, Any]:
    with deps.connect() as conn:
        return pronunciation_service.saved_pronunciations(
            conn,
            text,
            deps.PRONUNCIATION_AUDIO_DIR,
            legacy_audio_dir=deps.AUDIO_DIR,
            legacy_state_path=deps.KAIKKI_AUDIO_STATE_PATH,
        )


@router.post("/api/pronunciation/cache")
def cache_browser_pronunciation(
    text: str = Form(...),
    provider: str = Form(...),
    source_url: str = Form(""),
    accent: str = Form("真人录音"),
    speaker: str = Form(""),
    phonetic: str = Form(""),
    license_name: str = Form(""),
    license_url: str = Form(""),
    audio: UploadFile = File(...),
) -> dict[str, Any]:
    """Cache audio that the browser fetched from the human-pronunciation source."""
    file_name = Path(audio.filename or "recording").name
    audio_bytes = audio.file.read(pronunciation_service.MAX_UPLOADED_PRONUNCIATION_BYTES + 1)
    with deps.connect() as conn:
        return pronunciation_service.save_uploaded_pronunciation(
            conn,
            text=text,
            provider=provider,
            audio_bytes=audio_bytes,
            file_name=file_name,
            content_type=audio.content_type,
            accent=accent,
            speaker=speaker or None,
            phonetic=phonetic or None,
            license_name=license_name or None,
            license_url=license_url or None,
            source_url=source_url or None,
            audio_dir=deps.PRONUNCIATION_AUDIO_DIR,
        )


@router.post("/api/items", status_code=201)
def create_item(payload: ItemCreate, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    item = intake_learning_item(
        payload,
        user_id=user_id,
        source_type="manual",
        explicit_priority="priority" in payload.model_fields_set,
        explicit_import=True,
        allow_new_sense=not items_service.meaning_is_missing(payload.meaning_zh),
    )["item"]
    with deps.connect() as conn:
        set_id = learning_sets_service.ensure_personal_set(conn, user_id)
        learning_sets_service.add_item_to_set(conn, set_id=set_id, user_id=user_id, item=item)
    return item


@router.post("/api/lookup")
def lookup_word(payload: LookupRequest, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    term = normalize_term(payload.text)
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", term):
        raise HTTPException(status_code=400, detail="请输入英文单词或短语")
    existing = None
    with deps.connect() as conn:
        existing = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE lower(text) = lower(?) AND user_id IS ? LIMIT 1", (term, user_id)).fetchone())
        if existing:
            parse_item_phonetic_parts(existing)
        if existing and not payload.force_ai:
            items_service.decorate_skill_progress(conn, existing)
            learning_sets_service.decorate_item_video_contexts(conn, existing, user_id)
            existing["word_book"] = wordbook_service.word_book_match(conn, existing["text"])
            existing["examples"] = [
                dict(row)
                for row in conn.execute(
                    """SELECT id, item_id, sentence, translation, source_type, source_id,
                              source_article_id, source_url, created_at
                       FROM item_examples WHERE item_id = ? ORDER BY created_at, id""",
                    (existing["id"],),
                )
            ]
            return {
                "source": "local",
                "exists": True,
                "item": existing,
                "lookup": agent_service.normalize_lookup_result(existing["text"], existing),
            }

        # The built-in word books already carry complete local materials
        # (meaning, IPA, example, translation). Prefer them over a live AI call
        # so clicking any word instantly shows its word-book card.
        book_row = row_to_dict(
            conn.execute(
                """
                SELECT text, meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation
                FROM word_book_entries
                WHERE text = ?
                  AND enrichment_status = 'completed'
                  AND trim(COALESCE(meaning_zh, '')) != ''
                  AND meaning_zh != '待补充释义'
                  AND trim(COALESCE(phonetic, '')) != ''
                  AND trim(COALESCE(example_sentence, '')) != ''
                  AND trim(COALESCE(example_translation, '')) != ''
                LIMIT 1
                """,
                (term,),
            ).fetchone()
        )
        if book_row:
            book_row = dict(book_row)
            raw_parts = book_row.get("phonetic_parts")
            if raw_parts:
                try:
                    book_row["phonetic_parts"] = json.loads(raw_parts)
                except (TypeError, json.JSONDecodeError):
                    book_row["phonetic_parts"] = None
            else:
                book_row["phonetic_parts"] = None
            return {
                "source": "wordbook",
                "exists": bool(existing),
                "item": existing,
                "lookup": agent_service.normalize_lookup_result(term, book_row),
            }

    result, provider = agent_service.sensenova_lookup(term, deps.load_env_file)
    if not result:
        result = agent_service.normalize_lookup_result(
            term,
            {
                "text": term,
                "item_type": agent_service.infer_item_type(term),
                "meaning_zh": agent_service.infer_meaning(term),
            },
        )
        provider = "local_fallback" if provider in {"error", "invalid_json", "not_configured", "disabled"} else "local"
    return {
        "source": provider,
        "exists": bool(existing),
        "item": existing,
        "lookup": result,
    }


@router.get("/api/items")
def list_items(
    status: str | None = None,
    priority: str | None = None,
    item_type: str | None = None,
    filter: str | None = None,
    sort: str = "recent",
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    where = ["learning_items.user_id IS ?"]
    params: list[Any] = [user_id]
    for key, value in (("status", status), ("priority", priority), ("item_type", item_type)):
        if value:
            where.append(f"{key} = ?")
            params.append(value)
    if filter == "mistakes":
        where.append("(SELECT COUNT(*) FROM mistakes WHERE item_id = learning_items.id) > 0")
    order_by = {
        "next_review": "(SELECT MIN(next_review_at) FROM item_skill_states WHERE item_id = learning_items.id AND (review_count > 0 OR linked_review_count > 0) AND skill IN (SELECT value FROM json_each(learning_items.practice_skills))) ASC",
        "lowest_score": "(SELECT score FROM item_skill_states WHERE item_id = learning_items.id AND skill = 'reading') ASC",
        "mistakes": "(SELECT COUNT(*) FROM mistakes WHERE item_id = learning_items.id) DESC",
        "recent": "created_at DESC",
    }.get(sort, "created_at DESC")
    sql = f"SELECT * FROM learning_items {'WHERE ' + ' AND '.join(where) if where else ''} ORDER BY {order_by}"
    with deps.connect() as conn:
        items = [dict(row) for row in conn.execute(sql, params).fetchall()]
        for item in items:
            items_service.decorate_skill_progress(conn, item)
            learning_sets_service.decorate_item_video_contexts(conn, item, user_id)
            item["word_book"] = wordbook_service.word_book_match(conn, item["text"])
            item["mistake_count"] = conn.execute("SELECT COUNT(*) AS count FROM mistakes WHERE item_id = ?", (item["id"],)).fetchone()["count"]
            parse_item_phonetic_parts(item)
        return {"items": items}


@router.get("/api/items/{item_id}")
def get_item(item_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone())
        if not item:
            raise HTTPException(status_code=404, detail="学习项不存在")
        items_service.decorate_skill_progress(conn, item)
        learning_sets_service.decorate_item_video_contexts(conn, item, user_id)
        scores = items_service.get_skill_scores(conn, item_id)
        enabled_skills = set(deps.mixed_practice_skills())
        progressive_settings = deps.progressive_practice_settings()
        item["unlocked_practice_skills"] = [
            skill for skill in item["practice_skills"]
            if skill in enabled_skills and is_skill_unlocked(skill, scores, progressive_settings)
        ]
        item["practiced_today"] = bool(conn.execute(
            """SELECT 1 FROM practice_results
               WHERE item_id = ? AND date(created_at, '+4 hours') = ? LIMIT 1""",
            (item_id, study_day().isoformat()),
        ).fetchone())
        item["word_book"] = wordbook_service.word_book_match(conn, item["text"])
        item["mistakes"] = [
            dict(row) for row in conn.execute("SELECT * FROM mistakes WHERE item_id = ? ORDER BY created_at DESC LIMIT 20", (item_id,))
        ]
        item["senses"] = [
            dict(row)
            for row in conn.execute(
                "SELECT id, item_id, meaning_zh, part_of_speech, source_article_id, source_sentence, is_primary, created_at FROM item_senses WHERE item_id = ? ORDER BY is_primary DESC, created_at ASC, id ASC",
                (item_id,),
            )
        ]
        item["examples"] = [
            dict(row)
            for row in conn.execute(
                """SELECT id, item_id, sentence, translation, source_type, source_id,
                          source_article_id, source_url, created_at
                   FROM item_examples
                   WHERE item_id = ?
                   ORDER BY created_at ASC, id ASC""",
                (item_id,),
            )
        ]
        parse_item_phonetic_parts(item)
        return item


@router.post("/api/items/{item_id}/skills/{skill}/boost")
def record_skill_self_report(item_id: str, skill: Skill, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    """Record one successful self-report for a practice form."""
    with deps.connect() as conn:
        if skill == "reading":
            items_service.ensure_practice_skill(conn, item_id, skill, user_id)
        result = learning_progress_service.record_self_report(conn, item_id, skill, user_id)
        if result is None:
            raise HTTPException(status_code=404, detail="能力维度不存在")

    return get_item(item_id, user_id)


@router.put("/api/items/{item_id}")
def update_item(item_id: str, payload: ItemUpdate, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    data = payload.model_dump(exclude_unset=True)
    if not data:
        raise HTTPException(status_code=400, detail="没有可更新字段")
    with deps.connect() as conn:
        if not items_service.update_learning_item_fields(conn, item_id, data, user_id):
            raise HTTPException(status_code=404, detail="学习项不存在")
    return get_item(item_id, user_id)


@router.delete("/api/items/{item_id}", status_code=204)
def delete_item(item_id: str, user_id: str | None = Depends(auth.optional_user)) -> Response:
    with deps.connect() as conn:
        conn.execute("DELETE FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id))
    return Response(status_code=204)


@router.post("/api/items/{item_id}/audio/listening")
def get_or_create_listening_audio(item_id: str) -> dict[str, Any]:
    del item_id
    raise HTTPException(status_code=410, detail="练习音频已切换为真人发音，MiMo TTS 已暂停")
