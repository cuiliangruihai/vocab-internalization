"""A word's form judgment depends on the word, not on its example sentence."""

from __future__ import annotations

import pytest

from api.services import agent, inflections
from api.tests.helpers import fresh_app


def payload(text, **extra):
    return {"text": text, "item_type": "word", "meaning_zh": "方法；接近", **extra}


def _judge_as_independent(monkeypatch):
    """Count provider judgments and answer that the word stands alone."""
    calls = []

    def judgment(*_args):
        calls.append(_args)
        return {"status": "independent", "certain": True, "reason": "测试判定为独立词"}

    def fake_inflection(text, sentence, meaning, candidates, load_env):
        return judgment(text, sentence, meaning, candidates)

    monkeypatch.setattr(agent, "sensenova_inflection", fake_inflection)
    return calls


def test_second_sentence_reuses_the_word_judgment(tmp_path, monkeypatch):
    """Opening a card with a refreshed sentence must not judge the word again."""
    client = fresh_app(tmp_path, monkeypatch)
    calls = _judge_as_independent(monkeypatch)

    first = client.post("/api/items", json=payload("approach", example_sentence="We need a different approach.")).json()
    assert len(calls) == 1
    client.post(f"/api/items/{first['id']}/resolve-inflection")

    # Same word, a new example sentence: this used to hash to a fresh context key
    # and pay for another provider judgment.
    second = client.post("/api/items", json=payload("approach", example_sentence="This approach fails.")).json()
    client.post(f"/api/items/{second['id']}/resolve-inflection")
    assert len(calls) == 1, "同一单词换了例句不应再次调用模型"


def test_homographs_still_get_a_fresh_context_judgment(tmp_path, monkeypatch):
    """"saw" can be a tool or the past of "see", so it must stay sentence-aware."""
    client = fresh_app(tmp_path, monkeypatch)
    calls = _judge_as_independent(monkeypatch)

    first = client.post("/api/items", json=payload("saw", example_sentence="A saw.")).json()
    client.post(f"/api/items/{first['id']}/resolve-inflection")
    second = client.post("/api/items", json=payload("saw", example_sentence="I saw it yesterday.")).json()
    client.post(f"/api/items/{second['id']}/resolve-inflection")
    assert len(calls) == 2, "同形异义词必须按语境重新判断"


@pytest.mark.parametrize("word,needs_review", [("journey", False), ("approach", False), ("bore", True), ("bound", True), ("saw", True), ("swam", True)])
def test_offline_dictionary_identifies_base_words_without_resolving_homographs(tmp_path, monkeypatch, word, needs_review):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, "sensenova_inflection", lambda *_: None)
    response = client.post("/api/items", json=payload(word))
    assert response.status_code == 201
    item = response.json()
    assert item["text"] == word
    assert bool(item["inflection_review"]) is needs_review


def test_rechecking_an_older_pending_base_word_preserves_its_progress(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    with monkeypatch.context() as legacy:
        legacy.setattr(inflections, "resolve_form", lambda text, *_args, **_kwargs: inflections.FormResolution(text, "pending"))
        item = client.post("/api/items", json=payload("journey")).json()
    decision = item["inflection_review"]["id"]
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    assert client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]}).status_code == 200
    monkeypatch.setattr(agent, "sensenova_inflection", lambda *_: None)
    response = client.post(f"/api/items/{item['id']}/resolve-inflection", json={"retry": True, "decision_id": decision})
    assert response.status_code == 200
    restored = response.json()
    assert restored["id"] == item["id"]
    assert restored["inflection_review"] is None
    assert restored["skills"]["reading"] == 12
    assert next(state for state in restored["skill_states"] if state["skill"] == "reading")["review_count"] == 1


def test_uncertain_context_judgment_keeps_the_base_word_pending(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, "sensenova_inflection", lambda *_: {"status": "independent", "certain": False})
    item = client.post("/api/items", json=payload("journey")).json()
    assert item["inflection_review"] is not None


def test_concurrent_auto_resolve_inflection_calls_provider_once(tmp_path, monkeypatch):
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor
    from fastapi.testclient import TestClient
    from api import deps
    from api.schemas import ItemCreate
    from api.services import items as items_service

    client = fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        created = items_service.create_learning_item(conn, ItemCreate(**payload("resilient", meaning_zh="有韧性的")))

    calls = []
    calls_lock = threading.Lock()
    barrier = threading.Barrier(2)

    def slow_judgment(*args):
        with calls_lock:
            calls.append(args)
        time.sleep(0.15)
        return {"status": "independent", "certain": True, "reason": "独立词"}

    monkeypatch.setattr(agent, "sensenova_inflection", slow_judgment)

    def call_resolve():
        local_client = TestClient(client.app)
        barrier.wait(timeout=5)
        return local_client.post(f"/api/items/{created['id']}/resolve-inflection")

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = [future.result() for future in (pool.submit(call_resolve), pool.submit(call_resolve))]

    assert [r.status_code for r in responses] == [200, 200]
    assert all(r.json()["inflection_checked"] for r in responses)
    assert len(calls) == 1
