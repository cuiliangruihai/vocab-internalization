from __future__ import annotations

from typing import Any
from api import config, deps
from api.services.reading import STOPWORDS, lemma_candidates
from api.utils import normalize_term

from .common import _ENGLISH_WORD_PATTERN, _EXAM_VOCAB_TARGETS, _json

def _vocab_progress_context(conn, user_id: str | None = None) -> tuple[dict[str, set[tuple[str, str, int, int]]], dict[str, set[str]]]:
    """Load the user/book lookup tables once for a group of papers."""
    cur = conn.cursor()
    cur.row_factory = None
    item_statuses: dict[str, set[tuple[str, str, int, int]]] = {}
    for text, status, priority, reading_score, reading_stability in cur.execute(
        """
        SELECT learning_items.text, learning_items.status, learning_items.priority,
               COALESCE(MAX(CASE WHEN item_skill_states.skill = 'reading' THEN item_skill_states.score ELSE 0 END), 0) AS reading_score,
               COALESCE(MAX(CASE WHEN item_skill_states.skill = 'reading' THEN item_skill_states.stability_level ELSE 0 END), 0) AS reading_stability
        FROM learning_items
        LEFT JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
        WHERE learning_items.user_id IS ? AND learning_items.item_type = 'word'
        GROUP BY learning_items.id
        """,
        (user_id,),
    ):
        term = normalize_term(text)
        if term:
            item_statuses.setdefault(term, set()).add(
                (
                    status or "learning",
                    priority or "core",
                    int(reading_score or 0),
                    int(reading_stability or 0),
                )
            )

    book_terms: dict[str, set[str]] = {}
    for book_id, text in cur.execute("SELECT book_id,text FROM word_book_entries"):
        term = normalize_term(text)
        if term:
            book_terms.setdefault(book_id, set()).add(term)
    cur.close()
    return item_statuses, book_terms


def _vocab_progress_for_texts(
    texts: list[str],
    item_statuses: dict[str, set[tuple[str, str, int, int]]],
    book_terms: dict[str, set[str]],
    exam_category: str | None = None,
) -> dict[str, Any]:
    """Calculate how much of one paper's unique vocabulary is in study."""

    vocabulary: dict[str, set[tuple[str, str, int, int]] | None] = {}
    lemma_cache: dict[str, list[str]] = {}

    def _lemmas(word: str) -> list[str]:
        cached = lemma_cache.get(word)
        if cached is None:
            cached = lemma_candidates(word)
            lemma_cache[word] = cached
        return cached

    for text in texts:
        for match in _ENGLISH_WORD_PATTERN.finditer(text):
            surface = match.group(0).lower().replace("’", "'")
            if surface in STOPWORDS:
                continue
            matched_term = surface if surface in item_statuses else next(
                (candidate for candidate in _lemmas(surface) if candidate in item_statuses),
                None,
            )
            vocabulary.setdefault(matched_term or surface, item_statuses.get(matched_term) if matched_term else None)

    total_words = len(vocabulary)
    learned_words = sum(
        1
        for statuses in vocabulary.values()
        if statuses and any(status != "archived" and priority != "skip" for status, priority, _score, _stability in statuses)
    )
    fully_mastered_words = sum(
        1
        for statuses in vocabulary.values()
        if statuses and any(
            status != "archived" and priority != "skip" and score >= 80
            for status, priority, score, _stability in statuses
        )
    )
    reading_mastered_words = fully_mastered_words
    kaoyan_terms = book_terms.get(config.KAOYAN_WORD_BOOK_ID, set())
    kaoyan_words = sum(
        1
        for term in vocabulary
        if term in kaoyan_terms or any(candidate in kaoyan_terms for candidate in _lemmas(term))
    )
    target_book_id, target_label = _EXAM_VOCAB_TARGETS.get(
        exam_category or "",
        (config.KAOYAN_WORD_BOOK_ID, "考研"),
    )
    if target_book_id == config.KAOYAN_WORD_BOOK_ID:
        target_words = kaoyan_words
    else:
        target_terms = book_terms.get(target_book_id, set())
        target_words = sum(
            1
            for term in vocabulary
            if term in target_terms or any(candidate in target_terms for candidate in _lemmas(term))
        )
    return {
        "total_words": total_words,
        "learned_words": learned_words,
        "mastered_words": fully_mastered_words,
        "reading_mastered_words": reading_mastered_words,
        "fully_mastered_words": fully_mastered_words,
        "kaoyan_words": kaoyan_words,
        "learned_percent": round(learned_words * 100 / total_words, 1) if total_words else 0,
        "mastered_percent": round(fully_mastered_words * 100 / total_words, 1) if total_words else 0,
        "reading_mastered_percent": round(reading_mastered_words * 100 / total_words, 1) if total_words else 0,
        "fully_mastered_percent": round(fully_mastered_words * 100 / total_words, 1) if total_words else 0,
        "kaoyan_percent": round(kaoyan_words * 100 / total_words, 1) if total_words else 0,
        "coverage_book_id": target_book_id,
        "coverage_label": target_label,
        "coverage_words": target_words,
        "coverage_percent": round(target_words * 100 / total_words, 1) if total_words else 0,
    }


def _paper_vocab_texts(conn, paper_id: str) -> list[str]:
    """Collect all text-bearing fields used by the paper progress summary."""
    texts = [
        row["content"] or ""
        for row in conn.execute(
            "SELECT content FROM exam_content_blocks WHERE paper_id = ? ORDER BY position",
            (paper_id,),
        )
    ]
    question_rows = conn.execute(
        "SELECT prompt, options_json FROM exam_questions WHERE paper_id = ? ORDER BY position",
        (paper_id,),
    ).fetchall()
    for row in question_rows:
        texts.append(row["prompt"] or "")
        texts.extend(option.get("text", "") or "" for option in _json(row["options_json"], []) if isinstance(option, dict))
    for row in conn.execute("SELECT options_json FROM exam_option_groups WHERE paper_id = ?", (paper_id,)):
        texts.extend(option.get("text", "") or "" for option in _json(row["options_json"], []) if isinstance(option, dict))
    return texts


def paper_vocab_progress(conn, paper_id: str, user_id: str | None = None) -> dict[str, Any]:
    """Calculate a paper's vocabulary progress while keeping the lookup scoped."""
    item_statuses, book_terms = _vocab_progress_context(conn, user_id)
    category = conn.execute("SELECT exam_category FROM exam_papers WHERE id=?", (paper_id,)).fetchone()
    return _vocab_progress_for_texts(
        _paper_vocab_texts(conn, paper_id),
        item_statuses,
        book_terms,
        category["exam_category"] if category else None,
    )


def _batch_paper_vocab_progress(
    conn,
    paper_ids: list[str],
    user_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Calculate progress for multiple papers with one shared lookup context."""
    if not paper_ids:
        return {}
    placeholders = ",".join("?" for _ in paper_ids)
    vocab_texts = {paper_id: [] for paper_id in paper_ids}
    for row in conn.execute(
        f"SELECT paper_id,content FROM exam_content_blocks WHERE paper_id IN ({placeholders}) ORDER BY paper_id,position",
        paper_ids,
    ):
        vocab_texts[row["paper_id"]].append(row["content"] or "")
    for row in conn.execute(
        f"SELECT paper_id,prompt,options_json FROM exam_questions WHERE paper_id IN ({placeholders}) ORDER BY paper_id,position",
        paper_ids,
    ):
        vocab_texts[row["paper_id"]].append(row["prompt"] or "")
        vocab_texts[row["paper_id"]].extend(
            option.get("text", "") or ""
            for option in _json(row["options_json"], [])
            if isinstance(option, dict)
        )
    for row in conn.execute(
        f"SELECT paper_id,options_json FROM exam_option_groups WHERE paper_id IN ({placeholders})",
        paper_ids,
    ):
        vocab_texts[row["paper_id"]].extend(
            option.get("text", "") or ""
            for option in _json(row["options_json"], [])
            if isinstance(option, dict)
        )
    item_statuses, book_terms = _vocab_progress_context(conn, user_id)
    categories = {
        row["id"]: row["exam_category"]
        for row in conn.execute(
            f"SELECT id,exam_category FROM exam_papers WHERE id IN ({placeholders})",
            paper_ids,
        )
    }
    return {
        paper_id: _vocab_progress_for_texts(vocab_texts[paper_id], item_statuses, book_terms, categories.get(paper_id))
        for paper_id in paper_ids
    }


def list_paper_vocab_progress(user_id: str | None = None) -> dict[str, dict[str, Any]]:
    with deps.connect() as conn:
        paper_ids = [
            row["id"]
            for row in conn.execute(
                "SELECT id FROM exam_papers WHERE user_id IS ? ORDER BY created_at DESC",
                (user_id,),
            )
        ]
        return _batch_paper_vocab_progress(conn, paper_ids, user_id)
