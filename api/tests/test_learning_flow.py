from __future__ import annotations

import json
import time

from fastapi.testclient import TestClient


def fresh_app(tmp_path, monkeypatch):
    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "false")
    monkeypatch.setenv("MIXED_PRACTICE_SKILLS", "reading,listening,spelling,speaking,usage")
    monkeypatch.setenv("PRACTICE_ITEM_SCOPE", "all")
    monkeypatch.setenv("PROGRESSIVE_PRACTICE_ENABLED", "false")
    monkeypatch.delenv("PROGRESSIVE_UNLOCK_RULES", raising=False)
    word_list = tmp_path / "word-list.txt"
    word_list.write_text("apple\nbanana\naccording to\nache achieve\n", encoding="utf-8")
    monkeypatch.setenv("CET_WORD_LIST_PATH", str(word_list))
    cet4_list = tmp_path / "cet4.txt"
    cet4_list.write_text("access\nproject\n", encoding="utf-8")
    monkeypatch.setenv("CET4_WORD_LIST_PATH", str(cet4_list))
    cet6_list = tmp_path / "cet6.txt"
    cet6_list.write_text("consistent\nbattery\n", encoding="utf-8")
    monkeypatch.setenv("CET6_WORD_LIST_PATH", str(cet6_list))
    from api import deps
    import api.main as main

    monkeypatch.setattr(deps, "DB_PATH", tmp_path / "test.sqlite")
    monkeypatch.setattr(deps, "env_path", lambda: tmp_path / "settings.env")
    main.init_db()
    return TestClient(main.app)


def test_create_item_creates_five_skill_states(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    response = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
            "priority": "core",
        },
    )

    assert response.status_code == 201
    item_id = response.json()["id"]
    detail = client.get(f"/api/items/{item_id}").json()
    assert detail["skills"] == {"listening": 0, "reading": 0, "speaking": 0, "spelling": 0, "usage": 0}


def test_authenticated_learning_items_are_isolated_by_account(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    def register(email: str) -> dict[str, str]:
        response = client.post("/api/auth/register", json={"email": email, "password": "password123"})
        assert response.status_code == 200
        return {"Authorization": f"Bearer {response.json()['access_token']}"}

    alice = register("alice@example.com")
    bob = register("bob@example.com")
    created = client.post(
        "/api/items",
        headers=alice,
        json={"text": "apple", "item_type": "word", "meaning_zh": "苹果", "priority": "core"},
    )
    assert created.status_code == 201
    item_id = created.json()["id"]

    assert [item["id"] for item in client.get("/api/items", headers=alice).json()["items"]] == [item_id]
    assert client.get("/api/items", headers=bob).json()["items"] == []
    assert client.get(f"/api/items/{item_id}", headers=bob).status_code == 404
    alice_today = client.get("/api/practice/today", headers=alice)
    assert alice_today.status_code == 200
    assert alice_today.json()["review_count"] == 5
    assert client.get("/api/practice/today", headers=bob).json()["review_count"] == 0
    assert client.post(f"/api/items/{item_id}/practice", headers=bob).status_code == 404
    task_id = alice_today.json()["tasks"][0]["id"]
    assert client.post(
        f"/api/practice/{task_id}/submit",
        headers=bob,
        json={"user_answer": "", "self_rating": "failed"},
    ).status_code == 404
    article = client.post(
        "/api/reading/articles",
        headers=alice,
        json={
            "title": "Private reading",
            "content": "This private article belongs only to Alice and contains enough words for analysis.",
            "source_type": "paste",
        },
    )
    assert article.status_code == 201
    article_id = article.json()["id"]
    assert [row["id"] for row in client.get("/api/reading/articles", headers=alice).json()["articles"]] == [article_id]
    assert client.get("/api/reading/articles", headers=bob).json()["articles"] == []
    assert client.get(f"/api/reading/articles/{article_id}", headers=bob).status_code == 404
    assert client.post(
        f"/api/reading/articles/{article_id}/events",
        headers=bob,
        json={"token": "private", "lemma": "private", "sentence": "This private article belongs only to Alice.", "event_type": "unknown_word"},
    ).status_code == 404
    assert client.get("/api/stats", headers=alice).json()["summary"]["total_items"] == 1
    bob_stats = client.get("/api/stats", headers=bob)
    assert bob_stats.status_code == 200
    assert bob_stats.json()["summary"]["total_items"] == 0
    assert bob_stats.json()["summary"]["total_results"] == 0
    assert client.put("/api/wordbook/settings", headers=alice, json={"daily_new_goal": 27}).status_code == 200
    assert client.get("/api/wordbook", headers=alice).json()["word_book"]["daily_new_goal"] == 27
    assert client.get("/api/wordbook", headers=bob).json()["word_book"]["daily_new_goal"] == 10
    alice_entries = client.get("/api/wordbook/entries?search=apple", headers=alice).json()["entries"]
    bob_entries = client.get("/api/wordbook/entries?search=apple", headers=bob).json()["entries"]
    assert alice_entries and alice_entries[0]["item_id"] == item_id
    assert bob_entries and bob_entries[0]["item_id"] is None
    deck = client.post(
        "/api/decks",
        headers=alice,
        json={"name": "Alice deck", "description": "private", "color": "teal", "entries": [{"text": "apple", "meaning_zh": "苹果"}]},
    )
    assert deck.status_code == 201
    deck_id = deck.json()["deck"]["id"]
    assert deck_id in [row["id"] for row in client.get("/api/decks", headers=alice).json()["decks"]]
    assert deck_id not in [row["id"] for row in client.get("/api/decks", headers=bob).json()["decks"]]
    assert client.post("/api/decks/preview", headers=bob, json={"deck_ids": [deck_id], "mode": "union"}).status_code == 404
    bob_agent = client.post("/api/agent/chat", headers=bob, json={"message": "学习 apple"})
    assert bob_agent.status_code == 200
    assert bob_agent.json()["created_items"] and bob_agent.json()["created_items"][0]["user_id"] != created.json()["user_id"]


def test_context_reading_tracks_decisions_and_saves_context(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法",
            "example_sentence": "We need a different approach.",
            "example_translation": "我们需要一种不同的方法。",
        },
    ).json()["id"]
    article = client.post(
        "/api/reading/articles",
        json={
            "title": "A practical approach",
            "content": "A practical approach can make difficult work easier. We use this approach every day.",
            "source_type": "paste",
        },
    )
    assert article.status_code == 201
    article_id = article.json()["id"]

    known = client.post(
        f"/api/reading/articles/{article_id}/events",
        json={"token": "approach", "lemma": "approach", "sentence": "A practical approach can make difficult work easier.", "event_type": "known"},
    )
    assert known.status_code == 200
    refreshed = client.post(f"/api/reading/articles/{article_id}/reanalyze").json()
    approach_tokens = [
        segment for paragraph in refreshed["analysis"]["paragraphs"]
        for sentence in paragraph["sentences"] for segment in sentence["segments"]
        if segment.get("lemma") == "approach"
    ]
    assert approach_tokens and all(token["state"] == "known" for token in approach_tokens)

    client.post(
        f"/api/reading/articles/{article_id}/events",
        json={"token": "approach", "lemma": "approach", "sentence": "We use this approach every day.", "event_type": "save_sense", "meaning_zh": "处理问题的方法"},
    )
    client.post(
        f"/api/reading/articles/{article_id}/events",
        json={"token": "approach", "lemma": "approach", "sentence": "We use this approach every day.", "event_type": "save_example", "translation": "我们每天使用这种方法。"},
    )
    client.post(
        f"/api/reading/articles/{article_id}/events",
        json={"token": "approach", "lemma": "approach", "sentence": "A practical approach can save time.", "event_type": "save_example", "translation": "实用的方法可以节省时间。"},
    )
    client.post(
        f"/api/reading/articles/{article_id}/events",
        json={"token": "approach", "lemma": "approach", "sentence": "We use this approach every day.", "event_type": "save_example", "translation": "我们每天使用这种方法。"},
    )
    contexts = client.get(f"/api/reading/items/{item_id}/contexts").json()
    assert contexts["senses"][0]["meaning_zh"] == "处理问题的方法"
    assert contexts["examples"][0]["source_article_id"] == article_id
    saved_item = client.get(f"/api/items/{item_id}")
    assert saved_item.status_code == 200
    saved_payload = saved_item.json()
    assert saved_payload["example_sentence"] == "We need a different approach."
    assert saved_payload["example_translation"] == "我们需要一种不同的方法。"
    assert len(saved_payload["examples"]) == 2
    examples = {example["sentence"]: example["translation"] for example in saved_payload["examples"]}
    assert examples == {
        "We use this approach every day.": "我们每天使用这种方法。",
        "A practical approach can save time.": "实用的方法可以节省时间。",
    }


def test_context_reading_creates_unknown_learning_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    article_id = client.post(
        "/api/reading/articles",
        json={"title": "New vocabulary", "content": "Serendipity sometimes appears while reading an unexpected article.", "source_type": "paste"},
    ).json()["id"]
    response = client.post(
        f"/api/reading/articles/{article_id}/events",
        json={"token": "Serendipity", "lemma": "serendipity", "sentence": "Serendipity sometimes appears while reading an unexpected article.", "event_type": "unknown_word", "meaning_zh": "意外发现美好事物的能力"},
    )
    assert response.status_code == 200
    assert response.json()["item_id"]
    refreshed = client.post(f"/api/reading/articles/{article_id}/reanalyze").json()
    token = next(
        segment for paragraph in refreshed["analysis"]["paragraphs"]
        for sentence in paragraph["sentences"] for segment in sentence["segments"]
        if segment.get("lemma") == "serendipity"
    )
    assert token["state"] == "unknown"


def test_context_lookup_resolves_and_persists_polysemy(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={"text": "words", "item_type": "word", "meaning_zh": "单词；话语"},
    ).json()["id"]
    article_id = client.post(
        "/api/reading/articles",
        json={
            "title": "Polysemy",
            "content": "The unfamiliar words were useful for this reading exercise.",
            "source_type": "paste",
        },
    ).json()["id"]
    from api.services import agent

    monkeypatch.setattr(
        agent,
        "sensenova_article_contexts",
        lambda entries, load_env: ([{"key": "current", "context_meaning_zh": "单词", "sentence_translation": "这些陌生的单词对这次阅读练习很有用。"}], "sensenova"),
    )
    response = client.post(
        f"/api/reading/articles/{article_id}/context-lookup",
        json={"token": "words", "lemma": "words", "sentence": "The unfamiliar words were useful for this reading exercise."},
    )
    assert response.status_code == 200
    assert response.json()["context_meaning_zh"] == "单词"
    analysis = client.get(f"/api/reading/articles/{article_id}").json()["analysis"]
    token = next(
        segment for paragraph in analysis["paragraphs"]
        for sentence in paragraph["sentences"] for segment in sentence["segments"]
        if segment.get("text") == "words"
    )
    assert token["context_meaning_zh"] == "单词"
    assert client.get(f"/api/reading/items/{item_id}/contexts").json()["senses"][0]["meaning_zh"] == "单词"


def test_spelling_submit_updates_score_and_mistakes(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")

    ok = client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": " Approach "}).json()
    assert ok["is_correct"] is True
    assert ok["new_skill_score"] == 5

    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")
    bad = client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": "aproach"}).json()
    assert bad["is_correct"] is False
    assert bad["new_skill_score"] == 0

    detail = client.get(f"/api/items/{item_id}").json()
    assert detail["mistakes"][0]["mistake_type"] == "spelling_error"
    spelling_state = next(state for state in detail["skill_states"] if state["skill"] == "spelling")
    assert spelling_state["next_practice_focus"] == "spelling"


def test_failed_practice_stays_in_today_queue_after_leaving_session(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={"text": "strawberry", "item_type": "word", "meaning_zh": "草莓"},
    ).json()["id"]
    task = next(
        task for task in client.post(f"/api/items/{item_id}/practice").json()["tasks"]
        if task["task_type"] == "spelling_input"
    )

    result = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"user_answer": "strawbery"},
    ).json()

    assert result["is_correct"] is False
    today = client.get("/api/practice/today?skill=spelling").json()
    assert today["review_count"] == 1
    assert today["tasks"][0]["item_id"] == item_id


def test_today_tasks_reuse_pending_tasks(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post(
        "/api/items",
        json={
            "text": "give up",
            "item_type": "phrase",
            "meaning_zh": "放弃",
        },
    )

    first = client.get("/api/practice/today").json()["tasks"]
    second = client.get("/api/practice/today").json()["tasks"]

    assert len(first) == 5
    assert [task["id"] for task in second] == [task["id"] for task in first]


def test_today_summary_can_skip_task_payload(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post(
        "/api/items",
        json={
            "text": "look up",
            "item_type": "phrase",
            "meaning_zh": "查找",
        },
    )

    response = client.get("/api/practice/today?include_tasks=false")

    assert response.status_code == 200
    assert response.json()["review_count"] == 5
    assert response.json()["tasks"] == []


def test_listening_and_usage_tasks_update_scores(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "give up",
            "item_type": "phrase",
            "meaning_zh": "放弃",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    listening = next(task for task in tasks if task["task_type"] == "listening_choice")
    usage = next(task for task in tasks if task["task_type"] == "usage_self_check")

    listening_result = client.post(
        f"/api/practice/{listening['id']}/submit",
        json={"user_answer": "放弃"},
    ).json()
    usage_result = client.post(
        f"/api/practice/{usage['id']}/submit",
        json={"user_answer": "I will not give up.", "self_rating": "success"},
    ).json()

    assert listening_result["is_correct"] is True
    assert listening_result["new_skill_score"] == 5
    assert usage_result["is_correct"] is True
    assert usage_result["new_skill_score"] == 5


def test_stats_returns_dashboard_sections(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "maintain motivation",
            "item_type": "collocation",
            "meaning_zh": "保持动力",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")
    client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": "maintain motivation"})

    stats = client.get("/api/stats").json()

    assert stats["summary"]["total_items"] == 1
    assert stats["summary"]["total_results"] == 1
    assert stats["summary"]["accuracy_rate"] == 100
    assert stats["skill_stats"]
    assert "review_load" in stats
    assert "word_book" in stats
    assert len(stats["heatmap"]) == 365
    assert stats["heatmap"][-1]["count"] == 1
    assert stats["weak_items"][0]["text"] == "maintain motivation"


def test_stats_activity_view_returns_only_dashboard_data(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "maintain motivation",
            "item_type": "collocation",
            "meaning_zh": "保持动力",
        },
    ).json()["id"]
    task = next(
        task for task in client.post(f"/api/items/{item_id}/practice").json()["tasks"]
        if task["task_type"] == "spelling_input"
    )
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": "maintain motivation"})

    activity = client.get("/api/stats?activity_only=true").json()

    assert set(activity) == {"word_book", "heatmap", "streak"}
    assert len(activity["heatmap"]) == 183
    assert activity["heatmap"][-1]["count"] == 1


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


def test_decks_can_be_listed_with_selected_word_book_context(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    matching = client.post(
        "/api/decks",
        json={"name": "CET4 重点", "entries": [{"text": "access"}, {"text": "orange"}]},
    ).json()["deck"]
    unrelated = client.post(
        "/api/decks",
        json={"name": "阅读素材", "entries": [{"text": "orange"}]},
    ).json()["deck"]

    response = client.get("/api/decks?book_id=cet4")
    assert response.status_code == 200
    context_decks = response.json()["decks"]
    by_id = {deck["id"]: deck for deck in context_decks}
    assert set(by_id) == {matching["id"], unrelated["id"]}
    assert all(deck["is_system"] is False for deck in context_decks)
    assert by_id[matching["id"]]["word_book_entry_count"] == 1
    assert by_id[matching["id"]]["entry_count"] == 2
    assert by_id[unrelated["id"]]["word_book_entry_count"] == 0
    assert by_id[unrelated["id"]]["entry_count"] == 1

    assert client.get("/api/decks?book_id=missing-book").status_code == 404


def test_deck_path_supports_mixed_union_and_intersection(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post("/api/items", json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"})
    client.post("/api/items", json={"text": "banana", "item_type": "word", "meaning_zh": "香蕉"})
    apple = client.post("/api/decks", json={"name": "apple", "entries": [{"text": "apple"}]}).json()["deck"]
    banana = client.post("/api/decks", json={"name": "banana", "entries": [{"text": "banana"}]}).json()["deck"]

    path = client.post(
        "/api/decks/path/preview",
        json={"deck_ids": [banana["id"], apple["id"], "cet4-6"], "operators": ["union", "intersection"]},
    )
    assert path.status_code == 200
    assert path.json()["entry_count"] == 2
    assert path.json()["ready_count"] == 2


def test_deck_tree_supports_group_to_group_intersection(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    for text, meaning in [("apple", "苹果"), ("banana", "香蕉"), ("orange", "橙子")]:
        client.post("/api/items", json={"text": text, "item_type": "word", "meaning_zh": meaning})
    apple = client.post("/api/decks", json={"name": "apple", "entries": [{"text": "apple"}]}).json()["deck"]
    banana = client.post("/api/decks", json={"name": "banana", "entries": [{"text": "banana"}]}).json()["deck"]
    orange = client.post("/api/decks", json={"name": "orange", "entries": [{"text": "orange"}]}).json()["deck"]

    tree = {
        "id": "root", "kind": "group", "operator": "intersection", "children": [
            {"id": "left", "kind": "group", "operator": "union", "children": [
                {"id": "cet", "kind": "deck", "deck_id": "cet4-6"},
                {"id": "banana", "kind": "deck", "deck_id": banana["id"]},
            ]},
            {"id": "right", "kind": "group", "operator": "union", "children": [
                {"id": "apple", "kind": "deck", "deck_id": apple["id"]},
                {"id": "orange", "kind": "deck", "deck_id": orange["id"]},
            ]},
        ],
    }
    response = client.post("/api/decks/tree/preview", json={"tree": tree})
    assert response.status_code == 200
    assert response.json()["samples"] == ["apple"]


def test_common_tree_can_update_materials_and_enroll_words(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    custom = client.post(
        "/api/decks",
        json={"name": "共同词测试", "entries": [{"text": "apple"}]},
    ).json()["deck"]
    tree = {
        "id": "root", "kind": "group", "operator": "intersection", "children": [
            {"id": "system", "kind": "deck", "deck_id": "cet4-6"},
            {"id": "custom", "kind": "deck", "deck_id": custom["id"]},
        ],
    }

    enriched = client.post("/api/decks/tree/enrich", json={"tree": tree, "batch_size": 1})
    assert enriched.status_code == 200
    assert enriched.json()["updated_words"] == 1
    assert client.get("/api/wordbook/entries?search=apple").json()["entries"][0]["enrichment_status"] == "completed"

    enrolled = client.post("/api/decks/tree/add-random", json={"tree": tree, "count": 1})
    assert enrolled.status_code == 200
    assert enrolled.json()["added_count"] == 1
    assert enrolled.json()["items"][0]["text"] == "apple"
    assert client.post("/api/decks/tree/preview", json={"tree": tree}).json()["learning_item_count"] == 1


def test_common_tree_can_collect_all_materials_in_background(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    def fake_lookup(term, load_env):
        return (
            {
                "text": term,
                "item_type": "word",
                "meaning_zh": f"{term} 的释义",
                "phonetic": f"/{term}/",
                "phonetic_parts": None,
                "example_sentence": f"I learned {term}.",
                "example_translation": f"我学习了 {term}。",
                "priority": "core",
            },
            "fake",
        )

    monkeypatch.setattr(agent_service, "sensenova_lookup", fake_lookup)
    custom = client.post(
        "/api/decks",
        json={"name": "后台采集测试", "entries": [{"text": "apple"}]},
    ).json()["deck"]
    tree = {
        "id": "root", "kind": "group", "operator": "intersection", "children": [
            {"id": "system", "kind": "deck", "deck_id": "cet4-6"},
            {"id": "custom", "kind": "deck", "deck_id": custom["id"]},
        ],
    }

    started = client.post("/api/decks/tree/enrich-all", json={"tree": tree, "batch_size": 1})
    assert started.status_code == 200
    assert started.json()["total_words"] == 1

    status = None
    for _ in range(20):
        status = client.post("/api/decks/tree/enrich-all/status", json={"tree": tree})
        if status.json()["status"] == "completed":
            break
        time.sleep(0.02)
    assert status is not None
    assert status.status_code == 200
    assert status.json()["status"] == "completed"
    assert status.json()["completed_words"] == 1
    assert status.json()["pending_words"] == 0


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


def test_composition_recognize_bulk_uses_selected_words_and_local_data(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import agent as agent_service

    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE word_book_entries
            SET meaning_zh = '苹果', enrichment_status = 'completed'
            WHERE book_id = 'cet4-6' AND text = 'apple'
            """
        )

    def unexpected_lookup(*_args, **_kwargs):
        raise AssertionError("共同词批量标记认识不应调用模型")

    monkeypatch.setattr(agent_service, "sensenova_lookup", unexpected_lookup)
    tree = {
        "id": "root",
        "kind": "group",
        "operator": "union",
        "children": [
            {"id": "cet", "kind": "deck", "deck_id": "cet4-6"},
            {"id": "cet4", "kind": "deck", "deck_id": "cet4"},
        ],
    }
    response = client.post(
        "/api/decks/tree/recognize",
        json={"tree": tree, "entry_texts": ["APPLE", "outside"]},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["recognized_count"] == 1
    assert result["created_count"] == 1
    assert result["not_found_texts"] == ["outside"]
    item = client.get("/api/items").json()["items"][0]
    assert item["text"] == "apple"
    assert item["priority"] == "recognize"
    assert item["skills"]["reading"] == 60
    assert set(item["skills"]) == {"reading", "listening"}


def test_composition_review_returns_ten_and_skips_words_marked_known(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE word_book_entries
            SET meaning_zh = '苹果', enrichment_status = 'completed'
            WHERE text = 'apple'
            """
        )
    tree = {
        "id": "root",
        "kind": "group",
        "operator": "union",
        "children": [
            {"id": "cet", "kind": "deck", "deck_id": "cet4-6"},
            {"id": "cet4", "kind": "deck", "deck_id": "cet4"},
        ],
    }

    response = client.post(
        "/api/decks/tree/review",
        json={"tree": tree, "limit": 10, "target_score": 30},
    )

    assert response.status_code == 200
    result = response.json()
    assert len(result["words"]) <= 10
    assert result["words"]
    assert result["remaining_count"] >= len(result["words"])
    first_text = result["words"][0]["text"]
    assert "meaning_zh" in result["words"][0]
    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE word_book_entries
            SET meaning_zh = '测试释义', enrichment_status = 'completed'
            WHERE lower(trim(text)) = ?
            """,
            (first_text,),
        )

    known = client.post(
        "/api/decks/tree/recognize",
        json={"tree": tree, "entry_texts": [first_text], "target_score": 30},
    )
    assert known.status_code == 200
    assert known.json()["recognized_count"] == 1
    assert known.json()["reading_score"] == 30
    undo_action = known.json()["undo_actions"][0]
    assert undo_action["created"] is True

    undone = client.post(
        "/api/decks/tree/review/undo",
        json={"tree": tree, "action": undo_action},
    )
    assert undone.status_code == 200
    assert undone.json()["deleted"] is True

    next_response = client.post("/api/decks/tree/review", json={"tree": tree, "limit": 10})
    assert next_response.status_code == 200
    assert first_text in {word["text"] for word in next_response.json()["words"]}


def test_placeholder_meanings_are_excluded_from_practice(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    placeholder_id = client.post(
        "/api/items",
        json={"text": "apple", "item_type": "word", "meaning_zh": "待补充释义"},
    ).json()["id"]
    in_progress_id = client.post(
        "/api/items",
        json={"text": "passages", "item_type": "word", "meaning_zh": "正在补全释义…"},
    ).json()["id"]
    unavailable_id = client.post(
        "/api/items",
        json={"text": "canvas", "item_type": "word", "meaning_zh": "释义暂时不可用"},
    ).json()["id"]
    real_id = client.post(
        "/api/items",
        json={"text": "banana", "item_type": "word", "meaning_zh": "香蕉"},
    ).json()["id"]
    client.post(
        "/api/items",
        json={"text": "approach", "item_type": "word", "meaning_zh": "方法；接近"},
    )

    today = client.get("/api/practice/today?skill=reading").json()
    assert today["review_count"] == 2
    assert all(task["correct_answer"] != "待补充释义" for task in today["tasks"])
    assert all("待补充释义" not in (task.get("options") or []) for task in today["tasks"])

    placeholder_tasks = client.post(f"/api/items/{placeholder_id}/practice").json()["tasks"]
    assert placeholder_tasks == []
    assert client.post(f"/api/items/{in_progress_id}/practice").json()["tasks"] == []
    assert client.post(f"/api/items/{unavailable_id}/practice").json()["tasks"] == []

    real_tasks = client.post(f"/api/items/{real_id}/practice").json()["tasks"]
    reading = next(task for task in real_tasks if task["task_type"] == "reading_choice")
    assert "待补充释义" not in reading["options"]


def test_choice_options_do_not_pin_correct_answer_to_first_position(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import practice as practice_service

    for text, meaning in [
        ("apple", "苹果"),
        ("banana", "香蕉"),
        ("approach", "方法；接近"),
        ("detect", "发现，察觉"),
    ]:
        client.post("/api/items", json={"text": text, "item_type": "word", "meaning_zh": meaning})

    with deps.connect() as conn:
        item = dict(conn.execute("SELECT * FROM learning_items WHERE text = 'apple'").fetchone())
        positions = [practice_service.meaning_options(conn, item).index("苹果") for _ in range(30)]

    assert any(position != 0 for position in positions)


def test_listening_audio_is_generated_once_and_cached(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    monkeypatch.setattr(deps, "AUDIO_DIR", tmp_path / "audio")
    calls = []

    def fake_tts(text):
        calls.append(text)
        return b"RIFFfake-wav", "mimo-v2.5-tts", "Chloe"

    monkeypatch.setattr(deps, "generate_mimo_tts", fake_tts)
    item_id = client.post(
        "/api/items",
        json={
            "text": "apple",
            "item_type": "word",
            "meaning_zh": "苹果",
        },
    ).json()["id"]

    first = client.post(f"/api/items/{item_id}/audio/listening").json()
    second = client.post(f"/api/items/{item_id}/audio/listening").json()
    regenerated = client.post(f"/api/items/{item_id}/audio/listening?force=true").json()

    assert calls == ["apple", "apple"]
    assert first["cached"] is False
    assert second["cached"] is True
    assert first["audio_url"] == second["audio_url"]
    assert regenerated["cached"] is False
    assert regenerated["audio_url"] != first["audio_url"]


def test_lingua_libre_pronunciation_returns_audio_and_attribution(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import pronunciation as pronunciation_service

    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "query": {
                    "pages": {
                        "123": {
                            "title": "File:LL-Q1860 (eng)-Speaker-canvas.wav",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/wikipedia/commons/c/canvas.wav?utm_source=commons.wikimedia.org",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-Speaker-canvas.wav",
                                "extmetadata": {
                                    "Artist": {"value": "Speaker"},
                                    "LicenseShortName": {"value": "CC BY 4.0"},
                                    "LicenseUrl": {"value": "https://creativecommons.org/licenses/by/4.0/"},
                                },
                            }],
                        },
                    },
                },
            }

    def fake_get(url, **kwargs):
        assert url == pronunciation_service.WIKIMEDIA_COMMONS_API_URL
        assert kwargs["params"]["gsrsearch"].endswith("-canvas\\.wav/")
        assert kwargs["follow_redirects"] is True
        return FakeResponse()

    monkeypatch.setattr(pronunciation_service.httpx, "get", fake_get)
    response = client.get("/api/pronunciation?text=canvas")

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "lingua_libre"
    assert result["phonetics"][0]["accent"] == "真人录音"
    assert result["phonetics"][0]["license_name"] == "CC BY 4.0"
    assert result["phonetics"][0]["source_url"].startswith("https://commons.wikimedia.org")
    assert result["phonetics"][0]["speaker"] == "Speaker"
    assert result["phonetics"][0]["audio_url"].endswith("canvas.wav")


def test_free_dictionary_pronunciation_is_fallback_when_wikimedia_is_unavailable(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from fastapi import HTTPException
    from api.services import pronunciation as pronunciation_service

    def unavailable(_text):
        raise HTTPException(status_code=502, detail="Wikimedia 真人发音服务暂时不可用")

    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return [{
                "word": "canvas",
                "phonetics": [{
                    "text": "/ˈkæn.vəs/",
                    "audio": "//ssl.gstatic.com/dictionary/static/sounds/20200429/canvas--_gb_1.mp3",
                }],
            }]

    def fake_get(url, **kwargs):
        assert url.endswith("/canvas")
        return FakeResponse()

    monkeypatch.setattr(pronunciation_service, "lookup_lingua_libre", unavailable)
    monkeypatch.setattr(pronunciation_service.httpx, "get", fake_get)
    response = client.get("/api/pronunciation?text=canvas")

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "free_dictionary"
    assert result["phonetics"][0]["accent"] == "英式"
    assert result["phonetics"][0]["audio_url"].startswith("https://")


def test_audio_import_transcribes_in_background_and_reuses_reading_analysis(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import asr as asr_service
    from api.services import audio_transcription as transcription_service

    monkeypatch.setattr(deps, "AUDIO_DIR", tmp_path / "audio")
    monkeypatch.setattr(transcription_service, "_launch", lambda _article_id: None)
    monkeypatch.setattr(
        asr_service,
        "transcribe_mimo_audio",
        lambda audio, mime, filename, load_env: (
            "Learning through context helps vocabulary become useful.",
            "mimo-v2.5-asr",
        ),
    )
    context_item_id = client.post(
        "/api/items",
        json={"text": "context", "item_type": "word", "meaning_zh": "语境"},
    ).json()["id"]

    imported = client.post(
        "/api/reading/audio-import",
        data={"title": "Podcast episode 1"},
        files={"file": ("episode.mp3", b"fake-audio", "audio/mpeg")},
    )
    assert imported.status_code == 201
    article_id = imported.json()["id"]
    assert imported.json()["source_type"] == "audio"
    assert imported.json()["transcription"]["status"] == "queued"

    transcription_service._run(article_id)
    status = client.get(f"/api/reading/articles/{article_id}/transcription").json()
    assert status["status"] == "completed"
    assert status["model"] == "mimo-v2.5-asr"
    article = client.get(f"/api/reading/articles/{article_id}").json()
    assert article["content"].startswith("Learning through context")
    assert article["analysis"]["metrics"]["word_count"] == 7
    assert client.get(f"/api/reading/articles/{article_id}/audio").status_code == 200

    practice = client.post(f"/api/reading/articles/{article_id}/listening-practice")
    assert practice.status_code == 200
    tasks = practice.json()["tasks"]
    context_task = next(task for task in tasks if task["item_id"] == context_item_id)
    assert context_task["task_type"] == "listening_choice"
    assert context_task["source_article_id"] == article_id
    assert context_task["source_audio_url"].endswith(f"/api/reading/articles/{article_id}/audio")
    assert context_task["source_sentence"] == "Learning through context helps vocabulary become useful."
    assert context_task["source_start_ratio"] == 0
    assert context_task["source_end_ratio"] == 1


def test_settings_update_masks_keys_and_persists_env(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    updated = client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": True,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
                "api_key": "agent-secret-123456",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
                "api_key": "tts-secret-abcdef",
            },
            "practice": {
                "mixed_skills": ["reading", "spelling"],
                "item_scope": "cet4_6_only",
                "progressive_enabled": True,
                "spelling_reading_min": 65,
                "listening_speaking_min": 55,
            },
        },
    ).json()

    assert updated["agent"]["api_key"] == {"configured": True, "preview": "...123456"}
    assert updated["agent"]["api_keys"] == [{"configured": True, "preview": "...123456"}]
    assert {
        "sensenova-6.8-flash-lite",
        "deepseek-v4-pro",
        "deepseek-v4-flash",
    }.issubset(updated["agent"]["model_options"])
    assert updated["tts"]["api_key"] == {"configured": True, "preview": "...abcdef"}
    assert updated["tts"]["enabled"] is False
    assert updated["practice"]["mixed_skills"] == ["reading", "spelling"]
    assert updated["practice"]["item_scope"] == "cet4_6_only"
    assert updated["practice"]["progressive_enabled"] is True
    assert updated["practice"]["spelling_reading_min"] == 65
    assert updated["practice"]["listening_speaking_min"] == 55

    fetched = client.get("/api/settings").json()
    assert fetched["agent"]["api_key"]["preview"] == "...123456"
    assert "agent-secret-123456" not in str(fetched)


def test_settings_update_persists_agent_key_pool(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    response = client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": True,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.8-flash-lite",
                "api_keys": ["key-one-123456", "key-two-abcdef"],
            },
            "tts": {"enabled": False, "base_url": "https://api.xiaomimimo.com/v1", "model": "mimo-v2.5-tts", "voice": "Chloe"},
        },
    )

    assert response.status_code == 200
    data = response.json()
    assert data["agent"]["model"] == "sensenova-6.8-flash-lite"
    assert data["agent"]["api_keys"] == [
        {"configured": True, "preview": "...123456"},
        {"configured": True, "preview": "...abcdef"},
    ]
    settings_file = tmp_path / "settings.env"
    assert "SENSENOVA_API_KEYS=key-one-123456,key-two-abcdef" in settings_file.read_text(encoding="utf-8")


def test_agent_rotates_key_pool_across_requests(monkeypatch):
    from api.services import agent as agent_service

    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "true")
    monkeypatch.setenv("SENSENOVA_API_KEYS", "key-one,key-two")
    monkeypatch.delenv("SENSENOVA_API_KEY", raising=False)
    monkeypatch.setattr(agent_service, "_AGENT_KEY_CURSOR", 0)
    authorizations = []

    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "choices": [{
                    "message": {
                        "content": '{"text":"approach","item_type":"word","meaning_zh":"方法"}',
                    }
                }]
            }

    def fake_post(*_args, **kwargs):
        authorizations.append(kwargs["headers"]["Authorization"])
        return FakeResponse()

    monkeypatch.setattr(agent_service.httpx, "post", fake_post)
    first, first_provider = agent_service.sensenova_lookup("approach", lambda: None)
    second, second_provider = agent_service.sensenova_lookup("maintain", lambda: None)

    assert first and second
    assert first_provider == second_provider == "sensenova"
    assert authorizations == ["Bearer key-one", "Bearer key-two"]


def test_agent_fails_over_to_next_key_after_provider_error(monkeypatch):
    from api.services import agent as agent_service

    import httpx

    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "true")
    monkeypatch.setenv("SENSENOVA_API_KEYS", "key-one,key-two")
    monkeypatch.delenv("SENSENOVA_API_KEY", raising=False)
    monkeypatch.setattr(agent_service, "_AGENT_KEY_CURSOR", 0)
    monkeypatch.setattr(agent_service, "_AGENT_KEY_STATES", {})
    authorizations = []

    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "choices": [{"message": {"content": '{"text":"approach","item_type":"word","meaning_zh":"方法"}'}}]
            }

    def fake_post(*_args, **kwargs):
        authorizations.append(kwargs["headers"]["Authorization"])
        if len(authorizations) == 1:
            raise httpx.ReadTimeout("first key timed out")
        return FakeResponse()

    monkeypatch.setattr(agent_service.httpx, "post", fake_post)
    result, provider = agent_service.sensenova_lookup("approach", lambda: None)

    assert result and result["meaning_zh"] == "方法"
    assert provider == "sensenova"
    assert authorizations == ["Bearer key-one", "Bearer key-two"]


def test_stats_respects_cet4_6_practice_scope(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post("/api/items", json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"})
    client.post("/api/items", json={"text": "outside", "item_type": "word", "meaning_zh": "外部"})

    client.put(
        "/api/settings",
        json={
            "agent": {"enabled": False},
            "tts": {"enabled": False},
            "practice": {"item_scope": "cet4_6_only", "mixed_skills": ["reading"]},
        },
    )

    scoped = client.get("/api/stats").json()
    assert scoped["summary"]["total_items"] == 1
    assert scoped["summary"]["due_today"] == 1
    assert scoped["review_load_by_skill"] == [{"skill": "reading", "due_count": 1}]


def test_mixed_practice_respects_enabled_skill_settings(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading"],
            },
        },
    )
    client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
        },
    )

    mixed = client.get("/api/practice/today").json()
    spelling = client.get("/api/practice/today?skill=spelling").json()

    assert mixed["review_count"] == 1
    assert {task["skill"] for task in mixed["tasks"]} == {"reading"}
    assert {task["skill"] for task in spelling["tasks"]} == {"spelling"}


def test_today_practice_can_scope_to_cet_word_book_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading"],
                "item_scope": "cet4_6_only",
            },
        },
    )
    client.post("/api/items", json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"})
    client.post("/api/items", json={"text": "approach", "item_type": "word", "meaning_zh": "方法；接近"})

    mixed = client.get("/api/practice/today").json()
    spelling = client.get("/api/practice/today?skill=spelling").json()

    assert mixed["learning_count"] == 1
    assert mixed["review_count"] == 1
    assert [task["correct_answer"] for task in mixed["tasks"]] == ["苹果"]
    assert spelling["review_count"] == 1
    assert [task["correct_answer"] for task in spelling["tasks"]] == ["apple"]


def test_progressive_practice_unlocks_output_skills_by_scores(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading", "listening", "spelling", "speaking", "usage"],
                "progressive_enabled": True,
                "spelling_reading_min": 60,
                "listening_speaking_min": 50,
            },
        },
    )
    item_id = client.post(
        "/api/items",
        json={"text": "banana", "item_type": "word", "meaning_zh": "香蕉"},
    ).json()["id"]

    locked = client.get("/api/practice/today").json()
    assert "spelling" not in {task["skill"] for task in locked["tasks"]}
    assert "listening" not in {task["skill"] for task in locked["tasks"]}
    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 0
    assert client.get("/api/practice/today?skill=listening").json()["review_count"] == 0

    from api import deps
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'reading'",
            (item_id,),
        )
        conn.execute(
            "UPDATE item_skill_states SET score = 50 WHERE item_id = ? AND skill = 'speaking'",
            (item_id,),
        )

    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 1
    assert client.get("/api/practice/today?skill=listening").json()["review_count"] == 1


def test_progressive_practice_uses_custom_unlock_rules(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading", "listening", "spelling", "speaking", "usage"],
                "progressive_enabled": True,
                "unlock_rules": [
                    {"id": "r-s", "from_skill": "reading", "target_skill": "spelling", "min_score": 40},
                    {"id": "r-p", "from_skill": "reading", "target_skill": "speaking", "min_score": 40},
                    {"id": "p-l", "from_skill": "speaking", "target_skill": "listening", "min_score": 80},
                ],
            },
        },
    )
    item_id = client.post(
        "/api/items",
        json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"},
    ).json()["id"]

    locked = client.get("/api/practice/today").json()
    assert "spelling" not in {task["skill"] for task in locked["tasks"]}
    assert "speaking" not in {task["skill"] for task in locked["tasks"]}

    from api import deps
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 40 WHERE item_id = ? AND skill = 'reading'", (item_id,))

    unlocked = client.get("/api/practice/today").json()
    skills = {task["skill"] for task in unlocked["tasks"]}
    assert {"spelling", "speaking"}.issubset(skills)
    assert "listening" not in skills


def test_progressive_practice_requires_all_direct_and_upstream_rules(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {"enabled": False, "api_url": "https://token.sensenova.cn/v1/chat/completions", "model": "sensenova-6.7-flash-lite"},
            "tts": {"enabled": False, "base_url": "https://api.xiaomimimo.com/v1", "model": "mimo-v2.5-tts", "voice": "Chloe"},
            "practice": {
                "mixed_skills": ["reading", "spelling", "speaking"],
                "progressive_enabled": True,
                "unlock_rules": [
                    {"id": "reading-spelling", "from_skill": "reading", "target_skill": "spelling", "min_score": 60},
                    {"id": "spelling-speaking", "from_skill": "spelling", "target_skill": "speaking", "min_score": 10},
                ],
            },
        },
    )
    item_id = client.post("/api/items", json={"text": "orange", "item_type": "word", "meaning_zh": "橙子"}).json()["id"]

    from api import deps
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 10 WHERE item_id = ? AND skill = 'spelling'", (item_id,))

    skills_without_reading = {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}
    assert "speaking" not in skills_without_reading

    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'reading'", (item_id,))

    skills_with_all_prerequisites = {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}
    assert "speaking" in skills_with_all_prerequisites


def test_stability_only_increases_after_due_interval(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    reading = next(task for task in tasks if task["task_type"] == "reading_choice")

    first = client.post(f"/api/practice/{reading['id']}/submit", json={"user_answer": "方法；接近"}).json()
    assert first["is_correct"] is True
    assert first["interval_qualified"] is False
    assert first["stability_change"] == 0
    assert first["new_stability_level"] == 0

    from api import deps

    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE item_skill_states
            SET next_review_at = '2000-01-01T00:00:00+00:00',
                last_reviewed_at = '1999-12-31T00:00:00+00:00'
            WHERE item_id = ? AND skill = 'reading'
            """,
            (item_id,),
        )
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    reading = next(task for task in tasks if task["task_type"] == "reading_choice")
    second = client.post(f"/api/practice/{reading['id']}/submit", json={"user_answer": "方法；接近"}).json()

    assert second["interval_qualified"] is True
    assert second["stability_change"] == 1
    assert second["new_stability_level"] == 1


def test_agent_adds_requested_words(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    first = client.post("/api/agent/chat", json={"message": "我想学习 apple，banana 的单词"}).json()

    assert [item["text"] for item in first["created_items"]] == ["apple", "banana"]
    assert first["created_items"][0]["meaning_zh"] == "苹果"
    assert first["created_items"][1]["meaning_zh"] == "香蕉"

    second = client.post("/api/agent/chat", json={"message": "学习 apple，banana"}).json()
    assert second["created_items"] == []
    assert [item["text"] for item in second["existing_items"]] == ["apple", "banana"]


def test_agent_uses_function_tool_calls(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "true")
    monkeypatch.setenv("SENSENOVA_API_KEY", "test-key")

    from api.services import agent as agent_service
    from api.services.agent_tools import ADD_LEARNING_ITEMS_TOOL

    captured: dict = {}

    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "tool_calls": [
                                {
                                    "id": "call_add_learning_items",
                                    "type": "function",
                                    "function": {
                                        "name": "add_learning_items",
                                        "arguments": json.dumps(
                                            {
                                                "items": [
                                                    {
                                                        "text": "resilient",
                                                        "item_type": "word",
                                                        "meaning_zh": "有韧性的",
                                                        "priority": "core",
                                                    }
                                                ]
                                            },
                                            ensure_ascii=False,
                                        ),
                                    },
                                }
                            ],
                        }
                    }
                ]
            }

    def fake_post(*args, **kwargs):
        captured["payload"] = kwargs["json"]
        return FakeResponse()

    monkeypatch.setattr(agent_service.httpx, "post", fake_post)

    result = client.post("/api/agent/chat", json={"message": "学习 resilient"}).json()

    assert captured["payload"]["tools"] == [ADD_LEARNING_ITEMS_TOOL]
    assert captured["payload"]["tool_choice"] == "auto"
    assert result["provider"] == "sensenova"
    assert [item["text"] for item in result["created_items"]] == ["resilient"]
    assert result["created_items"][0]["meaning_zh"] == "有韧性的"


def test_agent_extracts_dictionary_entries_without_definition_noise(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    dictionary_text = (
        "volatilize /vɒ'lætɪlaɪz/ vt. 使挥发；使气化 "
        "change or cause to change from a solid or liquid to a vapor. "
        "cellular /'seljʊlə/ adj. 细胞的 connected with the cells of a plant or animal. "
        "detect /dɪ'tekt/ vt. 发现；查明 notice or discover sth, especially sth that is not easy to see, hear, etc. "
        "olfactory sensory relating to or using senses of sight, hearing, smell, taste or touch. "
        "soldering iron circuit chip install technicality navigation prompt facial-recognition "
        "revive restore cardiac tablet monitor disengaged intense."
    )

    result = client.post("/api/agent/chat", json={"message": dictionary_text}).json()

    assert result["provider"] == "dictionary_parser"
    assert [item["text"] for item in result["created_items"]] == ["volatilize", "cellular", "detect"]
    assert result["created_items"][0]["meaning_zh"] == "使挥发；使气化"
    assert result["created_items"][1]["meaning_zh"] == "细胞的"
    assert result["created_items"][2]["meaning_zh"] == "发现；查明"
    assert "connected with the cells" not in [item["text"] for item in result["created_items"]]
    assert "vt" not in [item["text"] for item in result["created_items"]]
    assert result["existing_items"] == []
    items = client.get("/api/items").json()["items"]
    assert len(items) == 3


def test_agent_ignores_long_non_dictionary_text(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    long_text = (
        "This paragraph explains that a cellular process can be connected with the cells of a plant or animal. "
        "It may mention dedication, insert, revive, cardiac, tablet, monitor, intense, navigation and prompt, "
        "but it is not asking the system to create learning items and does not include dictionary entries. "
    ) * 4

    result = client.post("/api/agent/chat", json={"message": long_text}).json()

    assert result["created_items"] == []
    assert result["existing_items"] == []
    assert "没有识别到明确" in result["reply"]
    assert client.get("/api/items").json()["items"] == []


def test_lookup_returns_existing_item_or_preview(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "apple",
            "item_type": "word",
            "meaning_zh": "苹果",
        },
    ).json()["id"]

    existing = client.post("/api/lookup", json={"text": "Apple"}).json()
    assert existing["exists"] is True
    assert existing["item"]["id"] == item_id
    assert existing["lookup"]["meaning_zh"] == "苹果"

    preview = client.post("/api/lookup", json={"text": "banana"}).json()
    assert preview["exists"] is False
    assert preview["lookup"]["text"] == "banana"
    assert preview["lookup"]["meaning_zh"] == "香蕉"

    useful = client.post("/api/lookup", json={"text": "useful"}).json()
    become = client.post("/api/lookup", json={"text": "become"}).json()
    assert useful["lookup"]["meaning_zh"] == "有用的；有益的"
    assert become["lookup"]["meaning_zh"] == "变成；成为"


def test_lookup_force_ai_bypasses_existing_placeholder(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup",
        lambda term, load_env=None: (
            {
                "text": term,
                "item_type": "word",
                "meaning_zh": "挥发；使挥发",
                "example_sentence": "Heat can volatilize the liquid.",
                "example_translation": "加热会使这种液体挥发。",
            },
            "sensenova",
        ),
    )
    client.post(
        "/api/items",
        json={
            "text": "volatilize",
            "item_type": "word",
            "meaning_zh": "待补充释义",
        },
    )

    normal = client.post("/api/lookup", json={"text": "volatilize"}).json()
    forced = client.post("/api/lookup", json={"text": "volatilize", "force_ai": True}).json()

    assert normal["lookup"]["meaning_zh"] == "待补充释义"
    assert forced["exists"] is True
    assert forced["source"] == "sensenova"
    assert forced["lookup"]["meaning_zh"] == "挥发；使挥发"
