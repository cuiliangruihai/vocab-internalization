from __future__ import annotations

import time

from api.tests.helpers import fresh_app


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
    assert contexts["examples"][0]["source_type"] == "article"
    assert contexts["examples"][0]["source_id"] == article_id
    saved_item = client.get(f"/api/items/{item_id}")
    assert saved_item.status_code == 200
    saved_payload = saved_item.json()
    assert saved_payload["example_sentence"] == "We need a different approach."
    assert saved_payload["example_translation"] == "我们需要一种不同的方法。"
    assert len(saved_payload["examples"]) == 2
    examples = {
        example["sentence"]: {
            "translation": example["translation"],
            "source_type": example["source_type"],
            "source_id": example["source_id"],
        }
        for example in saved_payload["examples"]
    }
    assert examples == {
        "We use this approach every day.": {"translation": "我们每天使用这种方法。", "source_type": "article", "source_id": article_id},
        "A practical approach can save time.": {"translation": "实用的方法可以节省时间。", "source_type": "article", "source_id": article_id},
    }
    lookup = client.post("/api/lookup", json={"text": "approach"}).json()
    assert {example["sentence"]: example["source_id"] for example in lookup["item"]["examples"]} == {
        "We use this approach every day.": article_id,
        "A practical approach can save time.": article_id,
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
    item_id = response.json()["item_id"]
    assert item_id
    saved_item = client.get(f"/api/items/{item_id}").json()
    assert saved_item["example_sentence"] == "Serendipity sometimes appears while reading an unexpected article."
    assert saved_item["example_source_type"] == "article"
    assert saved_item["example_source_id"] == article_id
    plan = client.get("/api/learning/plan").json()
    assert any(item["id"] == response.json()["item_id"] for item in plan["new_candidates"])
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
