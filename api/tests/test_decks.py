from __future__ import annotations

import time

from api.tests.helpers import fresh_app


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
    assert item["skills"]["reading"] == 8
    assert set(item["skills"]) == {"reading", "listening", "spelling", "speaking", "usage"}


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
    assert known.json()["reading_score"] == 8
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


def test_tree_enrollment_keeps_terms_with_unavailable_meanings(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import agent as agent_service

    monkeypatch.setattr(agent_service, "sensenova_lookup", lambda *_args: (None, "disabled"))
    custom = client.post(
        "/api/decks",
        json={"name": "无释义卡组", "entries": [{"text": "freshterm"}, {"text": "otherterm"}]},
    ).json()["deck"]
    tree = {"id": "root", "kind": "deck", "deck_id": custom["id"]}

    added = client.post("/api/decks/tree/add-random", json={"tree": tree, "count": 1})
    assert added.status_code == 200
    assert added.json()["added_count"] == 1
    added_text = added.json()["items"][0]["text"]
    remaining_text = ({"freshterm", "otherterm"} - {added_text}).pop()

    recognized = client.post(
        "/api/decks/tree/recognize",
        json={"tree": tree, "entry_texts": [remaining_text]},
    )
    assert recognized.status_code == 200
    assert recognized.json()["recognized_count"] == 1
    assert recognized.json()["incomplete_texts"] == [remaining_text]
    with deps.connect() as conn:
        item = conn.execute(
            "SELECT meaning_zh, priority FROM learning_items WHERE text = ?",
            (remaining_text,),
        ).fetchone()
        assert item["meaning_zh"] == "待补充释义"
        assert item["priority"] == "recognize"
