from __future__ import annotations

import sqlite3

import pytest

from api import deps
from api.init_db import init_db
from api.tests.helpers import fresh_app


@pytest.mark.parametrize("authenticated", [False, True])
@pytest.mark.parametrize("has_membership", [False, True])
def test_deleted_manual_item_stays_deleted_after_restart_and_plan_generation(tmp_path, monkeypatch, authenticated, has_membership):
    client = fresh_app(tmp_path, monkeypatch)
    headers = {}
    if authenticated:
        session = client.post("/api/auth/register", json={"email": "delete@example.test", "password": "password123"})
        assert session.status_code == 200
        headers = {"Authorization": f"Bearer {session.json()['access_token']}"}
    payload = {"text": "journey", "item_type": "word", "meaning_zh": "旅行"}
    created = client.post("/api/items", headers=headers, json=payload)
    assert created.status_code == 201
    item_id = created.json()["id"]
    other_session = client.post("/api/auth/register", json={"email": "keep@example.test", "password": "password123"})
    other_headers = {"Authorization": f"Bearer {other_session.json()['access_token']}"}
    other = client.post("/api/items", headers=other_headers, json=payload)
    assert other.status_code == 201
    assert client.get("/api/practice/today", headers=headers).status_code == 200

    assert client.delete(f"/api/items/{item_id}", headers=other_headers).status_code == 204
    assert client.get(f"/api/items/{item_id}", headers=headers).status_code == 200
    if not has_membership:
        with deps.connect() as conn:
            conn.execute("DELETE FROM learning_set_memberships WHERE item_id=?", (item_id,))
    assert client.delete(f"/api/items/{item_id}", headers=headers).status_code == 204
    assert client.get("/api/items", headers=headers).json()["items"] == []
    init_db()
    assert client.get("/api/practice/today", headers=headers).status_code == 200
    assert client.get("/api/items", headers=headers).json()["items"] == []
    assert client.get(f"/api/items/{other.json()['id']}", headers=other_headers).status_code == 200
    with deps.connect() as conn:
        assert conn.execute(
            """SELECT COUNT(*) FROM learning_set_entries AS entries
               JOIN learning_sets AS sets ON sets.id=entries.learning_set_id
               WHERE sets.source_kind='personal' AND entries.normalized_text='journey'"""
        ).fetchone()[0] == 1


def test_failed_item_deletion_preserves_its_personal_learning_entry(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post("/api/items", json={"text": "journey", "item_type": "word", "meaning_zh": "旅行"}).json()
    with deps.connect() as conn:
        conn.execute("""CREATE TRIGGER fail_item_delete BEFORE DELETE ON learning_items
                        BEGIN SELECT RAISE(ABORT, 'interrupted delete'); END""")
    with pytest.raises(sqlite3.IntegrityError, match="interrupted delete"):
        client.delete(f"/api/items/{item['id']}")
    assert client.get(f"/api/items/{item['id']}").status_code == 200
    with deps.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM learning_set_entries WHERE learning_set_id='personal:anonymous' AND normalized_text='journey'"
        ).fetchone()[0] == 1


@pytest.mark.parametrize("has_membership", [False, True])
def test_deleting_item_removes_its_safe_legacy_personal_alias(tmp_path, monkeypatch, has_membership):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post("/api/items", json={"text": "walk", "item_type": "word", "meaning_zh": "步行"}).json()
    with deps.connect() as conn:
        conn.execute(
            """INSERT INTO item_form_decisions(id,user_scope,form,context_key,item_id,base_text,status)
               VALUES ('legacy-walked','anonymous','walked','legacy',?,'walk','reviewed')""",
            (item["id"],),
        )
        conn.execute(
            """UPDATE learning_set_entries SET text='walked',normalized_text='walked'
               WHERE learning_set_id='personal:anonymous' AND normalized_text='walk'"""
        )
        conn.execute("UPDATE learning_set_memberships SET normalized_text='walked' WHERE item_id=?", (item["id"],))
        if not has_membership:
            conn.execute("DELETE FROM learning_set_memberships WHERE item_id=?", (item["id"],))
        assert conn.execute("SELECT item_id FROM learning_item_terms WHERE normalized_text='walked'").fetchone()[0] == item["id"]
    assert client.delete(f"/api/items/{item['id']}").status_code == 204
    init_db()
    assert client.get("/api/practice/today").status_code == 200
    assert client.get("/api/items").json()["items"] == []


def test_create_item_defaults_to_primary_reading_form(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    response = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
            "example_sentence": "We need a different approach.",
            "example_translation": "我们需要一种不同的方法。",
            "priority": "core",
        },
    )

    assert response.status_code == 201
    item_id = response.json()["id"]
    detail = client.get(f"/api/items/{item_id}").json()
    assert detail["skills"] == {"reading": 0, "listening": 0, "spelling": 0, "speaking": 0, "usage": 0}
    assert detail["practice_skills"] == ["reading"]
    assert detail["example_source_type"] == "ai"
    assert detail["example_source_id"] is None


def test_item_example_video_and_exam_sources_round_trip(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    for source_type, source_id in (("video", "video-source-123"), ("exam", "paper-source-123")):
        created = client.post(
            "/api/items",
            json={
                "text": f"{source_type}source",
                "item_type": "word",
                "meaning_zh": "来源回归测试",
                "example_sentence": f"This {source_type} source is preserved.",
                "example_translation": "这个来源会被保存。",
                "example_source_type": source_type,
                "example_source_id": source_id,
            },
        )

        assert created.status_code == 201
        detail = client.get(f"/api/items/{created.json()['id']}").json()
        assert detail["example_source_type"] == source_type
        assert detail["example_source_id"] == source_id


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
    assert alice_today.json()["review_count"] == 1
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

    available_lookup = None

    def lookup(term, load_env=None):
        return (
            {"text": term, **available_lookup} if available_lookup else None,
            "sensenova" if available_lookup else "not_configured",
        )

    monkeypatch.setattr(agent_service, "sensenova_lookup", lookup)
    client.post(
        "/api/items",
        json={
            "text": "volatilize",
            "item_type": "word",
            "meaning_zh": "待补充释义",
        },
    )

    available_lookup = {
        "item_type": "word",
        "meaning_zh": "挥发；使挥发",
        "example_sentence": "Heat can volatilize the liquid.",
        "example_translation": "加热会使这种液体挥发。",
    }

    normal = client.post("/api/lookup", json={"text": "volatilize"}).json()
    forced = client.post("/api/lookup", json={"text": "volatilize", "force_ai": True}).json()

    assert normal["lookup"]["meaning_zh"] == "待补充释义"
    assert forced["exists"] is True
    assert forced["source"] == "sensenova"
    assert forced["lookup"]["meaning_zh"] == "挥发；使挥发"


def test_lookup_decodes_phonetic_parts_for_existing_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    phonetic_parts = [
        {"syllable": "hel", "phonetic": "/hə/"},
        {"syllable": "lo", "phonetic": "/ˈloʊ/"},
    ]
    created = client.post(
        "/api/items",
        json={
            "text": "hello",
            "item_type": "word",
            "meaning_zh": "你好",
            "phonetic_parts": phonetic_parts,
        },
    )
    assert created.status_code == 201

    response = client.post("/api/lookup", json={"text": "Hello"})

    assert response.status_code == 200
    assert response.json()["item"]["phonetic_parts"] == phonetic_parts
