from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from api import deps
from api.routers import auth
from api.schemas import DeckCreate, DeckPathRequest, DeckStudyRequest, DeckTreeEnrichRequest, DeckTreeRandomAddRequest, DeckTreeRecognizeRequest, DeckTreeRequest, DeckTreeReviewRequest, DeckTreeReviewUndoRequest
from api.services import decks as decks_service
from api.services import learning_sets as learning_sets_service
from api.services import practice as practice_service
from api.services import wordbook as wordbook_service

router = APIRouter()


def _configure_tenant(conn, user_id: str | None) -> None:
    conn.create_function("current_user_id", 0, lambda: user_id)


def _assert_decks(conn, deck_ids: list[str], user_id: str | None) -> None:
    if not deck_ids:
        return
    placeholders = ",".join("?" for _ in deck_ids)
    rows = conn.execute(
        f"SELECT id FROM decks WHERE id IN ({placeholders}) AND (is_system = 1 OR user_id IS ?)",
        [*deck_ids, user_id],
    ).fetchall()
    if len(rows) != len(set(deck_ids)):
        raise HTTPException(status_code=404, detail="所选卡组不存在")


def _tree_ids(node) -> list[str]:
    if node.kind == "deck":
        return [node.deck_id]
    return [deck_id for child in node.children for deck_id in _tree_ids(child)]


@router.get("/api/decks")
def list_decks(book_id: str | None = None, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        if book_id and not conn.execute("SELECT 1 FROM word_books WHERE id = ?", (book_id,)).fetchone():
            raise HTTPException(status_code=404, detail="词书不存在")
        return {"decks": decks_service.deck_overview(conn, user_id, book_id)}


@router.post("/api/decks", status_code=201)
def create_deck(payload: DeckCreate, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        deck = decks_service.create_deck(conn, payload, user_id)
        learning_sets_service.sync_legacy_learning_sets(conn)
        return {"deck": deck}


@router.delete("/api/decks/{deck_id}", status_code=204)
def delete_deck(deck_id: str, user_id: str | None = Depends(auth.optional_user)) -> Response:
    with deps.connect() as conn:
        deck = conn.execute(
            "SELECT id, is_system FROM decks WHERE id = ? AND (is_system = 1 OR user_id IS ?)",
            (deck_id, user_id),
        ).fetchone()
        if not deck:
            raise HTTPException(status_code=404, detail="卡组不存在")
        if deck["is_system"]:
            raise HTTPException(status_code=403, detail="系统卡组不能删除")
        conn.execute("DELETE FROM decks WHERE id = ? AND user_id IS ?", (deck_id, user_id))
        learning_sets_service.sync_legacy_learning_sets(conn)
    return Response(status_code=204)


@router.post("/api/decks/preview")
def preview_decks(payload: DeckStudyRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, payload.deck_ids, user_id)
        return decks_service.composition_preview(conn, payload.deck_ids, payload.mode)


@router.post("/api/decks/study")
def study_decks(payload: DeckStudyRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, payload.deck_ids, user_id)
        tasks = decks_service.study_tasks(
            conn,
            payload.deck_ids,
            payload.mode,
            deps.mixed_practice_skills(),
            deps.progressive_practice_settings(),
            lambda db, item, skill: practice_service.create_task(db, item, skill, wordbook_service.word_book_match),
        )
        return {"tasks": tasks}


@router.post("/api/decks/path/preview")
def preview_deck_path(payload: DeckPathRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, payload.deck_ids, user_id)
        return decks_service.path_preview(conn, payload.deck_ids, payload.operators)


@router.post("/api/decks/path/study")
def study_deck_path(payload: DeckPathRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, payload.deck_ids, user_id)
        tasks = decks_service.study_path_tasks(
            conn, payload.deck_ids, payload.operators, deps.mixed_practice_skills(),
            deps.progressive_practice_settings(),
            lambda db, item, skill: practice_service.create_task(db, item, skill, wordbook_service.word_book_match),
        )
        return {"tasks": tasks}


@router.post("/api/decks/tree/preview")
def preview_deck_tree(payload: DeckTreeRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.tree_preview(conn, payload.tree.model_dump())
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/add-random")
def add_random_tree_words(payload: DeckTreeRandomAddRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.add_random_tree_words(
                conn,
                payload.tree.model_dump(),
                payload.count,
                deps.load_env_file,
                user_id,
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/recognize")
def recognize_tree_words(payload: DeckTreeRecognizeRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.recognize_tree_words(
                conn,
                payload.tree.model_dump(),
                payload.entry_texts,
                user_id,
                payload.target_score,
                deps.load_env_file,
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/review")
def review_tree_words(payload: DeckTreeReviewRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.review_tree_words(
                conn,
                payload.tree.model_dump(),
                user_id,
                payload.limit,
                payload.exclude_texts,
                payload.target_score,
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/review/undo")
def undo_tree_word_review(payload: DeckTreeReviewUndoRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.undo_tree_word_recognition(
                conn,
                payload.tree.model_dump(),
                payload.action.model_dump(),
                user_id,
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/enrich")
def enrich_tree_words(payload: DeckTreeEnrichRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        if decks_service.tree_enrichment_is_active(payload.tree.model_dump()):
            raise HTTPException(status_code=409, detail="整本资料采集正在后台运行，请等待完成后再更新单批资料")
        try:
            return decks_service.enrich_tree_words(
                conn,
                payload.tree.model_dump(),
                payload.batch_size,
                deps.load_env_file,
                user_id,
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/enrich-all")
def start_tree_enrichment(payload: DeckTreeEnrichRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.start_tree_enrichment(
                conn,
                payload.tree.model_dump(),
                payload.batch_size,
                deps.load_env_file,
                user_id,
            )
        except RuntimeError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/enrich-all/status")
def get_tree_enrichment_status(payload: DeckTreeRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.tree_enrichment_status(conn, payload.tree.model_dump())
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/enrich-all/pause")
def pause_tree_enrichment(payload: DeckTreeRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            return decks_service.pause_tree_enrichment(conn, payload.tree.model_dump())
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/api/decks/tree/study")
def study_deck_tree(payload: DeckTreeRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _configure_tenant(conn, user_id)
        _assert_decks(conn, _tree_ids(payload.tree), user_id)
        try:
            tasks = decks_service.study_tree_tasks(
                conn, payload.tree.model_dump(), deps.mixed_practice_skills(),
                deps.progressive_practice_settings(),
                lambda db, item, skill: practice_service.create_task(db, item, skill, wordbook_service.word_book_match),
            )
            return {"tasks": tasks}
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
