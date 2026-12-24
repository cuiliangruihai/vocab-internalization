from __future__ import annotations

from api import deps
from api.schemas import ItemCreate
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import wordbook_workflow
from api.tests.helpers import fresh_app


def test_recognize_bulk_uses_local_enrichment_without_ai(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)

    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE word_book_entries
            SET meaning_zh = CASE text WHEN 'apple' THEN '苹果' ELSE '香蕉' END,
                phonetic = CASE text WHEN 'apple' THEN '/ˈæpəl/' ELSE '/bəˈnænə/' END,
                example_sentence = CASE text WHEN 'apple' THEN 'I ate an apple.' ELSE 'I ate a banana.' END,
                example_translation = CASE text WHEN 'apple' THEN '我吃了一个苹果。' ELSE '我吃了一根香蕉。' END,
                enrichment_status = 'completed'
            WHERE book_id = 'cet4-6' AND text IN ('apple', 'banana')
            """
        )

    def unexpected_lookup(*_args, **_kwargs):
        raise AssertionError("批量标记认识不应调用模型")

    monkeypatch.setattr(agent_service, "sensenova_lookup", unexpected_lookup)
    with deps.connect() as conn:
        result = wordbook_workflow.recognize_word_book_entries(
            conn,
            "cet4-6",
            ["APPLE", "banana", "not-in-book", "apple"],
        )

    assert result["recognized_count"] == 2
    assert result["created_count"] == 2
    assert result["already_enrolled_count"] == 0
    assert result["not_found_texts"] == ["not-in-book"]

    with deps.connect() as conn:
        items = {
            row["text"]: row
            for row in conn.execute("SELECT id, text, priority FROM learning_items").fetchall()
        }
        assert items["apple"]["priority"] == "recognize"
        assert items["banana"]["priority"] == "recognize"
        for text in ("apple", "banana"):
            scores = items_service.get_skill_scores(conn, items[text]["id"])
            assert scores["reading"] == 80

        repeated = wordbook_workflow.recognize_word_book_entries(conn, "cet4-6", ["apple"])
    assert repeated["recognized_count"] == 1
    assert repeated["created_count"] == 0
    assert repeated["already_enrolled_count"] == 1


def test_queue_recognition_and_restore_preserve_other_skill_scores(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE word_book_entries
            SET meaning_zh = CASE text
                WHEN 'apple' THEN '苹果'
                WHEN 'banana' THEN '香蕉'
                WHEN 'according to' THEN '根据'
                ELSE meaning_zh
            END,
            enrichment_status = CASE text
                WHEN 'apple' THEN 'completed'
                WHEN 'banana' THEN 'completed'
                WHEN 'according to' THEN 'completed'
                ELSE enrichment_status
            END
            WHERE book_id = 'cet4-6' AND text IN ('apple', 'banana', 'according to')
            """
        )
        apple = items_service.create_learning_item(
            conn,
            ItemCreate(
                text="apple", item_type="word", meaning_zh="苹果", priority="core",
                primary_skill="reading", practice_skills=["reading", "listening"],
            ),
        )
        according = items_service.create_learning_item(
            conn,
            ItemCreate(
                text="according to", item_type="phrase", meaning_zh="根据", priority="core",
                primary_skill="reading", practice_skills=["reading", "listening"],
            ),
        )
        conn.execute(
            "UPDATE item_skill_states SET score = 0 WHERE item_id = ? AND skill = 'reading'",
            (apple["id"],),
        )
        conn.execute(
            "UPDATE item_skill_states SET score = 17 WHERE item_id = ? AND skill = 'listening'",
            (apple["id"],),
        )
        conn.execute(
            "UPDATE item_skill_states SET score = 8 WHERE item_id = ? AND skill = 'reading'",
            (according["id"],),
        )
        conn.execute(
            "UPDATE item_skill_states SET score = 23 WHERE item_id = ? AND skill = 'listening'",
            (according["id"],),
        )

        initial = wordbook_workflow.list_word_book_entries(conn, "cet4-6", limit=100, queue="todo")
        initial_by_text = {entry["text"]: entry for entry in initial["entries"]}
        assert initial_by_text["apple"]["reading_score"] == 0
        assert initial_by_text["according to"]["reading_score"] == 8
        assert initial_by_text["apple"]["quick_reviewed"] is False

        result = wordbook_workflow.recognize_word_book_entries(
            conn,
            "cet4-6",
            ["apple", "according to"],
            not_known_texts=["banana"],
        )
        assert result["recognized_count"] == 2
        assert result["not_known_count"] == 1
        assert result["already_at_target_count"] == 0

        apple_skills = items_service.get_skill_scores(conn, apple["id"])
        according_skills = items_service.get_skill_scores(conn, according["id"])
        assert apple_skills["reading"] == 80
        assert apple_skills["listening"] == 17
        assert according_skills["reading"] == 80
        assert according_skills["listening"] == 23
        assert conn.execute(
            "SELECT 1 FROM learning_items WHERE lower(text) = 'banana'"
        ).fetchone() is None

        todo = wordbook_workflow.list_word_book_entries(conn, "cet4-6", limit=100, queue="todo")
        assert not {"apple", "according to", "banana"} & {entry["text"] for entry in todo["entries"]}
        reviewed = wordbook_workflow.list_word_book_entries(conn, "cet4-6", limit=100, queue="reviewed")
        reviewed_by_text = {entry["text"]: entry for entry in reviewed["entries"]}
        assert reviewed_by_text["banana"]["reading_score"] == 0
        assert reviewed_by_text["banana"]["quick_reviewed"] is True
        all_entries = wordbook_workflow.list_word_book_entries(conn, "cet4-6", limit=100, queue="all")["entries"]
        all_by_text = {entry["text"]: entry for entry in all_entries}
        assert all_by_text["apple"]["reading_score"] == 80
        assert all_by_text["banana"]["quick_reviewed"] is True

        restored = wordbook_workflow.restore_word_book_quick_review(conn, "cet4-6", ["banana"])
        assert restored == {"restored_count": 1, "items": ["banana"]}
        assert wordbook_workflow.list_word_book_entries(
            conn, "cet4-6", limit=100, queue="reviewed"
        )["total"] == 0
        restored_todo = wordbook_workflow.list_word_book_entries(conn, "cet4-6", limit=100, queue="todo")
        assert "banana" in {entry["text"] for entry in restored_todo["entries"]}


def test_recognition_enrolls_word_with_unavailable_meaning_and_reports_it(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent_service, "sensenova_lookup", lambda *_args: (None, "disabled"))
    with deps.connect() as conn:
        conn.execute(
            "UPDATE word_book_entries SET text = 'unlistedqaword', meaning_zh = NULL WHERE book_id = 'cet4-6' AND text = 'banana'"
        )
        result = wordbook_workflow.recognize_word_book_entries(conn, "cet4-6", ["unlistedqaword"])

    assert result["recognized_count"] == 1
    assert result["incomplete_texts"] == ["unlistedqaword"]
    with deps.connect() as conn:
        item = conn.execute(
            "SELECT id, meaning_zh, priority FROM learning_items WHERE text = 'unlistedqaword'"
        ).fetchone()
        assert item["meaning_zh"] == "待补充释义"
        assert item["priority"] == "recognize"
        assert items_service.get_skill_scores(conn, item["id"])["reading"] == 80
