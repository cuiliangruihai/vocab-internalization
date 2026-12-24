from __future__ import annotations

from api.tests.helpers import fresh_app


def test_word_book_can_start_and_marks_practice_tasks(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "apple",
            "item_type": "word",
            "meaning_zh": "苹果",
        },
    ).json()["id"]

    initial = client.get("/api/wordbook").json()["word_book"]
    assert initial["total_words"] >= 3
    assert initial["matched_items"] == 1
    assert initial["is_active"] is False

    from api import deps
    from api.services import items as items_service
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 90, stability_level = 3 WHERE item_id = ? AND skill = 'reading'",
            (item_id,),
        )
        items_service.refresh_item_status(conn, item_id)
    reading_progress = client.get("/api/wordbook").json()["word_book"]
    assert reading_progress["reading_mastered_items"] == 1
    assert reading_progress["fully_mastered_items"] == 1

    started = client.post("/api/wordbook/start", json={"daily_new_goal": 25}).json()["word_book"]
    assert started["is_active"] is True
    assert started["daily_new_goal"] == 25
    assert started["today_new_items"] == 1
    assert started["remaining_words"] >= 2
    assert started["estimated_days"] >= 1

    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    assert tasks[0]["word_book"]["name"] == "CET4/6 词汇表"
    assert tasks[0]["word_book"]["is_active"] is True

    updated = client.put("/api/wordbook/settings", json={"daily_new_goal": 5}).json()["word_book"]
    assert updated["daily_new_goal"] == 5


def test_word_books_can_switch_to_kaoyan_without_changing_cet_progress(tmp_path, monkeypatch):
    kaoyan_list = tmp_path / "kaoyan.txt"
    kaoyan_list.write_text("aid\naim\nair\n", encoding="utf-8")
    monkeypatch.setenv("KAOYAN_WORD_LIST_PATH", str(kaoyan_list))
    ielts_list = tmp_path / "ielts.txt"
    ielts_list.write_text("ability\nacademic\n", encoding="utf-8")
    monkeypatch.setenv("IELTS_WORD_LIST_PATH", str(ielts_list))
    client = fresh_app(tmp_path, monkeypatch)

    catalog = client.get("/api/wordbook/books").json()["word_books"]
    assert [book["id"] for book in catalog] == ["cet4-6", "cet4", "cet6", "kaoyan-english", "ielts-english"]
    assert next(book for book in catalog if book["id"] == "cet4")["total_words"] == 2
    assert next(book for book in catalog if book["id"] == "cet6")["total_words"] == 2
    assert next(book for book in catalog if book["id"] == "kaoyan-english")["total_words"] == 3
    assert next(book for book in catalog if book["id"] == "ielts-english")["total_words"] == 2
    lightweight_catalog = client.get("/api/wordbook/catalog").json()["word_books"]
    assert lightweight_catalog == [
        {"id": "cet4-6", "name": "CET4/6 词汇表"},
        {"id": "cet4", "name": "CET4 词汇表"},
        {"id": "cet6", "name": "CET6 词汇表"},
        {"id": "kaoyan-english", "name": "考研英语词汇表"},
        {"id": "ielts-english", "name": "雅思英语词汇表"},
    ]

    selected = client.get("/api/wordbook?book_id=kaoyan-english").json()["word_book"]
    assert selected["id"] == "kaoyan-english"
    assert selected["name"] == "考研英语词汇表"
    assert client.get("/api/wordbook/entries?book_id=kaoyan-english&limit=3").json()["total"] == 3

    started = client.post("/api/wordbook/start", json={"book_id": "kaoyan-english", "daily_new_goal": 7}).json()["word_book"]
    assert started["is_active"] is True
    assert started["daily_new_goal"] == 7
    assert client.get("/api/wordbook").json()["word_book"]["is_active"] is False
    assert client.get("/api/wordbook").json()["word_book"]["daily_new_goal"] == 10

    ielts = client.get("/api/wordbook?book_id=ielts-english").json()["word_book"]
    assert ielts["name"] == "雅思英语词汇表"
    assert ielts["total_words"] == 2
    assert client.get("/api/wordbook/entries?book_id=ielts-english&limit=2").json()["total"] == 2


def test_cet_word_book_is_available_as_a_system_deck_and_can_be_composed(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post("/api/items", json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"})
    client.post("/api/items", json={"text": "banana", "item_type": "word", "meaning_zh": "香蕉"})

    decks = client.get("/api/decks").json()["decks"]
    cet = next(deck for deck in decks if deck["id"] == "cet4-6")
    assert cet["is_system"] is True
    assert cet["entry_count"] >= 3
    assert cet["learning_item_count"] == 2

    custom = client.post(
        "/api/decks",
        json={
            "name": "水果",
            "color": "coral",
            "entries": [{"text": "apple"}, {"text": "orange"}],
        },
    )
    assert custom.status_code == 201
    custom_id = custom.json()["deck"]["id"]

    union = client.post("/api/decks/preview", json={"deck_ids": ["cet4-6", custom_id], "mode": "union"}).json()
    intersection = client.post("/api/decks/preview", json={"deck_ids": ["cet4-6", custom_id], "mode": "intersection"}).json()
    assert union["entry_count"] >= cet["entry_count"]
    assert union["ready_count"] == 2
    assert intersection["entry_count"] == 1
    assert intersection["samples"] == ["apple"]

    study = client.post("/api/decks/study", json={"deck_ids": ["cet4-6", custom_id], "mode": "intersection"})
    assert study.status_code == 200
    assert len(study.json()["tasks"]) == 1

    deleted = client.delete(f"/api/decks/{custom_id}")
    assert deleted.status_code == 204
    assert custom_id not in [deck["id"] for deck in client.get("/api/decks").json()["decks"]]
    assert client.delete("/api/decks/cet4-6").status_code == 403


def test_word_book_random_add_creates_learning_items_without_duplicates(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    def fake_lookup(term, load_env):
        return (
            {
                "text": term,
                "item_type": "word",
                "meaning_zh": f"{term} 的释义",
                "phonetic": "",
                "phonetic_parts": None,
                "example_sentence": f"I learned {term}.",
                "example_translation": f"我学习了 {term}。",
                "priority": "core",
            },
            "fake",
        )

    monkeypatch.setattr(agent_service, "sensenova_lookup", fake_lookup)

    first = client.post("/api/wordbook/add-random", json={"count": 2}).json()
    assert first["added_count"] == 2
    assert first["skipped_count"] == 0
    assert first["word_book"]["is_active"] is True
    assert first["word_book"]["matched_items"] == 2
    assert first["word_book"]["daily_new_goal"] == 2

    items = client.get("/api/items").json()["items"]
    assert len(items) == 2
    assert all(item["meaning_zh"] != "待补充释义" for item in items)
    from api.services.offline_dictionary import lookup
    # Bundled meanings need no generated example; unlisted terms still use
    # the configured provider, whose complete materials must be preserved.
    assert all(item["example_sentence"] or lookup(item["text"]) for item in items)
    assert all(set(item["skills"]) == {"reading", "listening", "spelling", "speaking", "usage"} for item in items)
    assert all(item["practice_skills"] == ["reading"] for item in items)

    second = client.post("/api/wordbook/add-random", json={"count": 200}).json()
    assert second["added_count"] >= 1
    all_items = client.get("/api/items").json()["items"]
    texts = [item["text"] for item in all_items]
    assert len(texts) == len(set(texts))
    assert second["word_book"]["matched_items"] == len(all_items)


def test_word_book_random_add_keeps_terms_when_lookup_has_no_meaning(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import agent as agent_service

    monkeypatch.setattr(agent_service, "sensenova_lookup", lambda *_args: (None, "disabled"))
    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET text = 'unlistedqaword', meaning_zh = NULL, phonetic = NULL WHERE book_id = 'cet4-6' AND text = 'apple'")
        texts = [
            row["text"]
            for row in conn.execute(
                "SELECT text FROM word_book_entries WHERE book_id = 'cet4-6' ORDER BY position"
            )
        ]
    target, *already_added = texts
    for text in already_added:
        response = client.post(
            "/api/items",
            json={"text": text, "item_type": "word", "meaning_zh": f"{text} 的释义"},
        )
        assert response.status_code == 201

    result = client.post("/api/wordbook/add-random", json={"count": 1}).json()
    assert result["added_count"] == 1
    assert result["items"][0]["text"] == target
    item = next(item for item in client.get("/api/items").json()["items"] if item["text"] == target)
    assert item["meaning_zh"] == "待补充释义"


def test_word_book_workflow_http_contracts(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE word_book_entries
            SET meaning_zh = CASE text WHEN 'apple' THEN '苹果' ELSE '香蕉' END,
                enrichment_status = 'completed'
            WHERE book_id = 'cet4-6' AND text IN ('apple', 'banana')
            """
        )

    entries = client.get("/api/wordbook/entries?book_id=cet4-6&queue=all&limit=2")
    assert entries.status_code == 200
    assert set(entries.json()) == {"entries", "total", "page", "limit", "queue", "pages"}
    assert set(entries.json()["entries"][0]) == {
        "text",
        "position",
        "item_id",
        "meaning_zh",
        "phonetic",
        "phonetic_parts",
        "example_sentence",
        "example_translation",
        "enrichment_status",
        "reading_score",
        "quick_reviewed",
        "skills",
    }
    invalid_queue = client.get("/api/wordbook/entries?queue=invalid")
    assert invalid_queue.status_code == 400
    assert invalid_queue.json()["detail"] == "无效的词书处理队列"

    recognized = client.post(
        "/api/wordbook/recognize",
        json={"book_id": "cet4-6", "entry_texts": ["apple"], "not_known_texts": ["banana"]},
    )
    assert recognized.status_code == 200
    assert set(recognized.json()) == {
        "recognized_count",
        "created_count",
        "already_enrolled_count",
        "already_at_target_count",
        "not_found_texts",
        "incomplete_texts",
        "skipped_texts",
        "not_known_count",
        "not_known_texts",
        "reading_score",
        "items",
    }
    assert recognized.json()["recognized_count"] == 1
    assert recognized.json()["not_known_count"] == 1

    empty_recognition = client.post(
        "/api/wordbook/recognize",
        json={"book_id": "cet4-6", "entry_texts": [], "not_known_texts": []},
    )
    assert empty_recognition.status_code == 400
    assert empty_recognition.json()["detail"] == "请先选择或输入要处理的词"

    restored = client.post(
        "/api/wordbook/quick-review/restore",
        json={"book_id": "cet4-6", "entry_texts": ["banana"]},
    )
    assert restored.status_code == 200
    assert restored.json() == {"restored_count": 1, "items": ["banana"]}
