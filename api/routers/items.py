from __future__ import annotations

import json

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from api import deps
from api.routers import auth
from api.schemas import ItemCreate, ItemUpdate, LookupRequest, Skill
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import pronunciation as pronunciation_service
from api.services import tts as tts_service
from api.services import wordbook as wordbook_service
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


@router.post("/api/items", status_code=201)
def create_item(payload: ItemCreate, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        return items_service.create_learning_item(conn, payload, user_id)


@router.post("/api/lookup")
def lookup_word(payload: LookupRequest, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    term = normalize_term(payload.text)
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", term):
        raise HTTPException(status_code=400, detail="请输入英文单词或短语")
    existing = None
    with deps.connect() as conn:
        existing = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE lower(text) = lower(?) AND user_id IS ? LIMIT 1", (term, user_id)).fetchone())
        if existing and not payload.force_ai:
            existing["skills"] = items_service.get_skill_scores(conn, existing["id"])
            existing["word_book"] = wordbook_service.word_book_match(conn, existing["text"])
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
        "next_review": "(SELECT MIN(next_review_at) FROM item_skill_states WHERE item_id = learning_items.id) ASC",
        "lowest_score": "(SELECT AVG(score) FROM item_skill_states WHERE item_id = learning_items.id) ASC",
        "mistakes": "(SELECT COUNT(*) FROM mistakes WHERE item_id = learning_items.id) DESC",
        "recent": "created_at DESC",
    }.get(sort, "created_at DESC")
    sql = f"SELECT * FROM learning_items {'WHERE ' + ' AND '.join(where) if where else ''} ORDER BY {order_by}"
    with deps.connect() as conn:
        items = [dict(row) for row in conn.execute(sql, params).fetchall()]
        for item in items:
            item["skills"] = items_service.get_skill_scores(conn, item["id"])
            item["word_book"] = wordbook_service.word_book_match(conn, item["text"])
            item["next_review_at"] = conn.execute(
                "SELECT MIN(next_review_at) AS next_review_at FROM item_skill_states WHERE item_id = ?", (item["id"],)
            ).fetchone()["next_review_at"]
            item["mistake_count"] = conn.execute("SELECT COUNT(*) AS count FROM mistakes WHERE item_id = ?", (item["id"],)).fetchone()["count"]
            parse_item_phonetic_parts(item)
        return {"items": items}


@router.get("/api/items/{item_id}")
def get_item(item_id: str, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone())
        if not item:
            raise HTTPException(status_code=404, detail="学习项不存在")
        states = [dict(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? ORDER BY skill", (item_id,))]
        item["skills"] = {state["skill"]: state["score"] for state in states}
        item["skill_states"] = states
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
                """SELECT id, item_id, sentence, translation, source_article_id, source_url, created_at
                   FROM item_examples
                   WHERE item_id = ?
                   ORDER BY created_at ASC, id ASC""",
                (item_id,),
            )
        ]
        parse_item_phonetic_parts(item)
        return item


@router.post("/api/items/{item_id}/skills/{skill}/boost")
def boost_skill_to_60(item_id: str, skill: Skill, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    """Manually bring one ability dimension up to the progressive-unlock threshold."""
    with deps.connect() as conn:
        state = conn.execute(
            "SELECT id, score FROM item_skill_states WHERE item_id = ? AND skill = ? AND user_id IS ?",
            (item_id, skill, user_id),
        ).fetchone()
        if not state:
            raise HTTPException(status_code=404, detail="能力维度不存在")

        current_score = int(state["score"] or 0)
        next_score = max(current_score, 60)
        if next_score != current_score:
            conn.execute(
                """
                UPDATE item_skill_states
                SET score = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (next_score, state["id"]),
            )
            items_service.refresh_item_status(conn, item_id)

    return get_item(item_id, user_id)


@router.put("/api/items/{item_id}")
def update_item(item_id: str, payload: ItemUpdate, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    data = payload.model_dump(exclude_unset=True)
    if not data:
        raise HTTPException(status_code=400, detail="没有可更新字段")
    if "phonetic_parts" in data and data["phonetic_parts"] is not None:
        data["phonetic_parts"] = json.dumps(data["phonetic_parts"])
    assignments = ", ".join([f"{key} = ?" for key in data])
    with deps.connect() as conn:
        conn.execute(f"UPDATE learning_items SET {assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id IS ?", [*data.values(), item_id, user_id])
        if conn.total_changes == 0:
            raise HTTPException(status_code=404, detail="学习项不存在")
        if "priority" in data:
            items_service.create_skill_states(conn, item_id, data["priority"], user_id)
        items_service.refresh_item_status(conn, item_id)
    return get_item(item_id, user_id)


@router.delete("/api/items/{item_id}", status_code=204)
def delete_item(item_id: str, user_id: str | None = Depends(auth.optional_user)) -> Response:
    with deps.connect() as conn:
        conn.execute("DELETE FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id))
    return Response(status_code=204)


@router.post("/api/items/{item_id}/audio/listening")
def get_or_create_listening_audio(item_id: str, force: bool = False, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    with deps.connect() as conn:
        item = row_to_dict(conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone())
        if not item:
            raise HTTPException(status_code=404, detail="学习项不存在")
        asset = tts_service.ensure_listening_audio(conn, item, deps.AUDIO_DIR, deps.generate_mimo_tts, force=force)
        return {
            "id": asset["id"],
            "audio_url": asset["audio_url"],
            "cached": asset["cached"],
            "provider": asset["provider"],
            "model": asset["model"],
            "voice": asset["voice"],
            "format": asset["format"],
        }
