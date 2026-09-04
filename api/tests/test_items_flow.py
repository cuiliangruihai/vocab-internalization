from __future__ import annotations

from api.tests.helpers import fresh_app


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
