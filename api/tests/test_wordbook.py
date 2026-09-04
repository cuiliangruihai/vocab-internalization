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
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 90, stability_level = 3 WHERE item_id = ? AND skill = 'reading'",
            (item_id,),
        )
    reading_progress = client.get("/api/wordbook").json()["word_book"]
    assert reading_progress["reading_mastered_items"] == 1
    assert reading_progress["fully_mastered_items"] == 0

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
    assert len(study.json()["tasks"]) == 5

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
    assert all(item["example_sentence"] for item in items)
    assert all(set(item["skills"]) == {"reading", "listening", "spelling", "speaking", "usage"} for item in items)

    second = client.post("/api/wordbook/add-random", json={"count": 200}).json()
    assert second["added_count"] >= 1
    all_items = client.get("/api/items").json()["items"]
    texts = [item["text"] for item in all_items]
    assert len(texts) == len(set(texts))
    assert second["word_book"]["matched_items"] == len(all_items)


def test_word_book_recognize_bulk_uses_local_enrichment_without_ai(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import agent as agent_service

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
    response = client.post(
        "/api/wordbook/recognize",
        json={"book_id": "cet4-6", "entry_texts": ["APPLE", "banana", "not-in-book", "apple"]},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["recognized_count"] == 2
    assert result["created_count"] == 2
    assert result["already_enrolled_count"] == 0
    assert result["not_found_texts"] == ["not-in-book"]

    items = {item["text"]: item for item in client.get("/api/items").json()["items"]}
    assert items["apple"]["priority"] == "recognize"
    assert items["banana"]["priority"] == "recognize"
    assert items["apple"]["skills"]["reading"] == 60
    assert items["banana"]["skills"]["reading"] == 60

    repeated = client.post(
        "/api/wordbook/recognize",
        json={"book_id": "cet4-6", "entry_texts": ["apple"]},
    )
    assert repeated.status_code == 200
    assert repeated.json()["recognized_count"] == 1
    assert repeated.json()["created_count"] == 0
    assert repeated.json()["already_enrolled_count"] == 1
