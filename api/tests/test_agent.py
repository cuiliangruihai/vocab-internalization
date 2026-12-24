from __future__ import annotations

import json

from api.tests.helpers import fresh_app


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


def test_agent_adds_requested_words(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    first = client.post("/api/agent/chat", json={"message": "我想学习 apple，banana 的单词"}).json()

    assert [item["text"] for item in first["created_items"]] == ["apple", "banana"]
    assert first["created_items"][0]["meaning_zh"] == "苹果"
    assert first["created_items"][1]["meaning_zh"] == "香蕉"
    plan = client.get("/api/learning/plan").json()
    assert {item["text"] for item in plan["new_candidates"]} >= {"apple", "banana"}

    second = client.post("/api/agent/chat", json={"message": "学习 apple，banana"}).json()
    assert second["created_items"] == []
    assert [item["text"] for item in second["existing_items"]] == ["apple", "banana"]


def test_agent_uses_function_tool_calls(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "true")
    monkeypatch.setenv("SENSENOVA_API_KEY", "test-key")

    from api.services import agent as agent_service
    from api.services.agent_tools import ADD_LEARNING_ITEMS_TOOL

    monkeypatch.setattr(agent_service, "sensenova_inflection", lambda *_: {
        "status": "independent", "certain": True,
    })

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


def test_agent_key_acquire_respects_caller_timeout_and_fails_fast_when_all_keys_cooling_down(monkeypatch):
    import time
    from api.services import agent as agent_service

    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "true")
    monkeypatch.setenv("SENSENOVA_API_KEYS", "key-one,key-two")
    monkeypatch.delenv("SENSENOVA_API_KEY", raising=False)
    monkeypatch.setattr(agent_service, "_AGENT_KEY_STATES", {
        "key-one": {"in_flight": 0, "cooldown_until": time.monotonic() + 30.0, "failures": 1},
        "key-two": {"in_flight": 0, "cooldown_until": time.monotonic() + 30.0, "failures": 1},
    })

    calls = []
    monkeypatch.setattr(agent_service.httpx, "post", lambda *a, **kw: calls.append(a))

    t0 = time.monotonic()
    result, provider = agent_service._sensenova_post(
        {"model": "m", "messages": []},
        lambda: None,
        timeout=5.0,
        parse_response=lambda data: data,
    )
    elapsed = time.monotonic() - t0
    assert result is None and provider == "busy"
    assert elapsed < 0.2
    assert calls == []

    monkeypatch.setattr(agent_service, "_AGENT_KEY_STATES", {
        "key-one": {"in_flight": 1, "cooldown_until": 0.0, "failures": 0},
        "key-two": {"in_flight": 1, "cooldown_until": 0.0, "failures": 0},
    })
    t0 = time.monotonic()
    result, provider = agent_service._sensenova_post(
        {"model": "m", "messages": []},
        lambda: None,
        timeout=0.25,
        parse_response=lambda data: data,
    )
    elapsed = time.monotonic() - t0
    assert result is None and provider == "busy"
    assert 0.2 <= elapsed < 0.6
    assert calls == []


def test_sensenova_inflection_disables_reasoning_and_caps_total_budget(monkeypatch):
    import time
    import httpx
    from api.services import agent as agent_service

    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "true")
    monkeypatch.setenv("SENSENOVA_API_KEYS", "key-one,key-two")
    monkeypatch.delenv("SENSENOVA_API_KEY", raising=False)
    monkeypatch.setattr(agent_service, "_AGENT_KEY_CURSOR", 0)
    monkeypatch.setattr(agent_service, "_AGENT_KEY_STATES", {})
    monkeypatch.setattr(agent_service, "INFLECTION_TIMEOUT_SECONDS", 0.3)

    captured = []

    def slow_timeout(*_args, **kwargs):
        captured.append(kwargs)
        time.sleep(kwargs["timeout"])
        raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(agent_service.httpx, "post", slow_timeout)

    t0 = time.monotonic()
    result = agent_service.sensenova_inflection("crucial", "", "关键的", [], lambda: None)
    elapsed = time.monotonic() - t0

    assert result is None
    assert len(captured) == 1
    assert captured[0]["json"]["reasoning_effort"] == "none"
    assert elapsed < 0.6
