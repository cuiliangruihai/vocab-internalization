from __future__ import annotations

from api.tests.helpers import fresh_app


def test_batch_input_reuses_existing_progress_and_lists_unresolved_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    existing = client.post(
        "/api/items",
        json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"},
    ).json()
    boosted = client.post(f"/api/items/{existing['id']}/skills/reading/boost").json()
    assert boosted["skills"]["reading"] == 8

    response = client.post(
        "/api/learning/batch",
        json={
            "goal": "core",
            "source": "external",
            "items": [
                {"text": " Apple ", "item_type": "word"},
                {"text": " qzxvword ", "item_type": "word"},
                {"text": "hold on", "item_type": "phrase", "meaning_zh": "稍等", "goal": "recognize"},
            ],
        },
    )

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 2
    assert result["reused_count"] == 1
    assert result["needs_definition_count"] == 1
    reused = next(item for item in result["items"] if item["result"] == "reused")
    assert reused["id"] == existing["id"]
    assert reused["skills"]["reading"] == 8
    unresolved = next(item for item in result["items"] if item["text"] == "qzxvword")
    assert unresolved["needs_definition"] is True
    assert unresolved["priority"] == "core"
    overridden = next(item for item in result["items"] if item["text"] == "hold on")
    assert overridden["priority"] == "recognize"

    queue = client.get("/api/learning/queue").json()
    assert queue["queued_count"] == 3
    assert {item["text"] for item in queue["items"]} == {"apple", "qzxvword", "hold on"}
    queued_unresolved = next(item for item in queue["items"] if item["text"] == "qzxvword")
    assert queued_unresolved["needs_definition"] is True
    assert client.post(f"/api/items/{unresolved['id']}/practice").json()["tasks"] == []
    recognize_tasks = client.post(f"/api/items/{overridden['id']}/practice").json()["tasks"]
    assert len(recognize_tasks) == 1


def test_learning_settings_keep_global_item_limits(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    defaults = client.get("/api/learning/settings")
    assert defaults.status_code == 200
    assert defaults.json()["daily_new_limit"] == 10
    assert defaults.json()["daily_review_limit"] == 200

    updated = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 3, "daily_review_limit": 7},
    )

    assert updated.status_code == 200
    assert updated.json()["daily_new_limit"] == 3
    assert updated.json()["daily_review_limit"] == 7
    assert client.get("/api/learning/settings").json() == updated.json()
    assert client.put("/api/learning/settings", json={"daily_new_limit": 201}).status_code == 422

    selected = client.put("/api/learning/settings", json={"selected_book_id": "cet4-6"})
    assert selected.status_code == 200
    cleared = client.put("/api/learning/settings", json={"selected_book_id": None})
    assert cleared.status_code == 200
    assert cleared.json()["selected_book_id"] is None


def test_batch_uses_one_batched_lookup_for_missing_meanings(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    calls = []

    def lookup_batch(terms, load_env=None):
        calls.append(terms)
        return (
            {
                term: {"text": term, "meaning_zh": f"{term}释义", "example_sentence": f"Use {term}."}
                for term in terms
            },
            "test",
        )

    monkeypatch.setattr(agent_service, "sensenova_lookup_batch", lookup_batch)
    monkeypatch.setattr(agent_service, "sensenova_lookup", lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("single lookup used")))

    response = client.post(
        "/api/learning/batch",
        json={"items": [{"text": "batch-alpha"}, {"text": "batch-beta"}]},
    )

    assert response.status_code == 201
    assert calls == [["batch-alpha", "batch-beta"]]
    assert response.json()["needs_definition_count"] == 0


def test_plan_respects_enabled_skills_and_practice_scope(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setenv("PROGRESSIVE_PRACTICE_ENABLED", "true")
    monkeypatch.setenv("PRACTICE_ITEM_SCOPE", "cet4_6_only")
    batch = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "apple", "meaning_zh": "苹果"},
            {"text": "outside-scope", "meaning_zh": "范围外"},
        ]},
    ).json()
    apple_id = next(item["id"] for item in batch["items"] if item["text"] == "apple")
    outside_id = next(item["id"] for item in batch["items"] if item["text"] == "outside-scope")

    plan = client.get("/api/learning/plan").json()

    assert [item["id"] for item in plan["new_items"]] == [apple_id]
    assert outside_id not in {item["id"] for item in plan["new_candidates"]}
    assert plan["progress"]["today_prompts"]["total"] == 1
    today = client.get("/api/practice/today").json()
    assert {task["item_id"] for task in today["tasks"]} == {apple_id}
    assert {task["skill"] for task in today["tasks"]} == {"reading"}
    assert client.post(f"/api/items/{outside_id}/practice").status_code == 409
    failed = client.post(
        f"/api/practice/{today['tasks'][0]['id']}/submit",
        json={"user_answer": "__unknown__"},
    )
    assert failed.status_code == 200
    retry_task_id = failed.json()["retry_task_id"]
    cleared_new_plan = client.put("/api/learning/plan", json={"new_item_ids": []})
    assert cleared_new_plan.status_code == 200
    stale_retry = client.post(
        f"/api/practice/{retry_task_id}/submit",
        json={"user_answer": "__unknown__"},
    )
    assert stale_retry.status_code == 409
    review_plan = client.get("/api/learning/plan").json()
    assert review_plan["review_items"] == []
    apple = client.get(f"/api/items/{apple_id}").json()
    reading = next(state for state in apple["skill_states"] if state["skill"] == "reading")
    assert reading["score"] == 0
    assert reading["review_count"] == 0
    assert reading["next_review_at"] is None
    review_today = client.get("/api/practice/today").json()
    assert apple_id not in {task["item_id"] for task in review_today["tasks"]}


def test_daily_plan_applies_item_limits_and_reports_progress(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    def start_item(text: str) -> str:
        item = client.post(
            "/api/items",
            json={"text": text, "item_type": "word", "meaning_zh": "测试释义"},
        ).json()
        task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
        result = client.post(
            f"/api/practice/{task['id']}/submit",
            json={"user_answer": "__unknown__"},
        )
        assert result.status_code == 200
        return item["id"]

    old_review_ids = {start_item("review-one"), start_item("review-two")}
    from api import deps
    with deps.connect() as conn:
        for item_id in old_review_ids:
            conn.execute(
                "UPDATE learning_items SET started_at = '2000-01-01T00:00:00+00:00', memory_review_count = 1, memory_last_result = 'failed', memory_next_review_at = '2000-01-01T00:00:00+00:00' WHERE id = ?",
                (item_id,),
            )
            conn.execute(
                "UPDATE item_skill_states SET review_count = 1, next_review_at = '2000-01-01T00:00:00+00:00' WHERE item_id = ?",
                (item_id,),
            )
            conn.execute(
                "UPDATE practice_results SET created_at = '2000-01-01T00:00:00+00:00' WHERE item_id = ?",
                (item_id,),
            )
            conn.execute(
                """UPDATE learning_daily_plan_tasks SET plan_date = '2000-01-01'
                   WHERE task_id IN (SELECT id FROM practice_tasks WHERE item_id = ?)""",
                (item_id,),
            )
    batch = client.post(
        "/api/learning/batch",
        json={
            "items": [
                {"text": "new-one", "meaning_zh": "新词一"},
                {"text": "new-two", "meaning_zh": "新词二"},
            ]
        },
    ).json()
    new_item_ids = [item["id"] for item in batch["items"]]
    client.put("/api/learning/settings", json={"daily_new_limit": 1, "daily_review_limit": 2})
    client.put("/api/learning/plan", json={"new_item_ids": [new_item_ids[0]]})

    plan = client.get("/api/learning/plan")
    assert plan.status_code == 200
    first_plan = plan.json()
    assert [item["text"] for item in first_plan["new_items"]] == ["new-one"]
    assert len(first_plan["review_items"]) == 2
    assert {item["id"] for item in first_plan["review_items"]} == old_review_ids
    assert first_plan["overdue_review_count"] == 0

    changed = client.put(
        "/api/learning/plan",
        json={"new_item_ids": [new_item_ids[1]]},
    )
    assert changed.status_code == 200
    assert [item["id"] for item in changed.json()["new_items"]] == [new_item_ids[1]]

    today = client.get("/api/practice/today").json()
    assert {task["item_id"] for task in today["tasks"]} == {new_item_ids[1], *old_review_ids}
    new_task = next(task for task in today["tasks"] if task["item_id"] == new_item_ids[1])
    submitted = client.post(
        f"/api/practice/{new_task['id']}/submit",
        json={"user_answer": "__unknown__"},
    )
    assert submitted.status_code == 200
    assert client.get(f"/api/items/{new_item_ids[1]}").json()["started_at"]

    progress = client.get("/api/learning/plan").json()["progress"]
    assert progress["queued_items"] == 1
    assert progress["started_items"] == 3
    assert progress["mastered_items"] == 0
    assert progress["today_items"] == {"completed": 0, "total": 3}
    assert progress["today_prompts"] == {"completed": 1, "total": 4}

    client.put("/api/learning/settings", json={"daily_new_limit": 1, "daily_review_limit": 2})
    assert client.get("/api/learning/plan").json()["progress"] == progress
    saved_plan = client.get("/api/learning/plan").json()
    assert new_item_ids[1] in {item["id"] for item in saved_plan["new_candidates"]}
    replacing_a_started_item_would_exceed_the_daily_limit = client.put(
        "/api/learning/plan",
        json={"new_item_ids": [new_item_ids[0]]},
    )
    assert replacing_a_started_item_would_exceed_the_daily_limit.status_code == 400
    kept_started_item = client.put(
        "/api/learning/plan",
        json={"new_item_ids": [new_item_ids[1]]},
    )
    assert kept_started_item.status_code == 200
    assert [item["id"] for item in kept_started_item.json()["new_items"]] == [new_item_ids[1]]
    assert kept_started_item.json()["progress"]["today_items"] == progress["today_items"]
    assert kept_started_item.json()["progress"]["today_prompts"] == progress["today_prompts"]


def test_replaced_plan_item_invalidates_its_pending_practice_tasks(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    batch = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "reserved-one", "meaning_zh": "预留一"},
            {"text": "reserved-two", "meaning_zh": "预留二"},
        ]},
    ).json()
    first_id, second_id = [item["id"] for item in batch["items"]]
    client.put("/api/learning/settings", json={"daily_new_limit": 1})
    assert client.put("/api/learning/plan", json={"new_item_ids": [first_id]}).status_code == 200

    stale_task = client.post(f"/api/items/{first_id}/practice").json()["tasks"][0]
    assert client.put("/api/learning/plan", json={"new_item_ids": [second_id]}).status_code == 200
    current_task = client.post(f"/api/items/{second_id}/practice").json()["tasks"][0]

    stale_result = client.post(
        f"/api/practice/{stale_task['id']}/submit",
        json={"user_answer": "__unknown__"},
    )
    current_result = client.post(
        f"/api/practice/{current_task['id']}/submit",
        json={"user_answer": "__unknown__"},
    )

    assert stale_result.status_code == 409
    assert current_result.status_code == 200
    assert client.get(f"/api/items/{first_id}").json()["started_at"]
    assert client.get(f"/api/items/{second_id}").json()["started_at"]


def test_daily_plan_uses_selected_learning_set_order(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup",
        lambda text, load_env=None: ({"text": text, "item_type": "word", "meaning_zh": f"{text}释义"}, "test"),
    )
    imported = client.post(
        "/api/learning/batch",
        json={"source": "external", "items": [{"text": "my-import", "meaning_zh": "我的导入"}]},
    ).json()["items"][0]
    available_sets = client.get("/api/learning/sets").json()["learning_sets"]
    personal_set_id = next(item["id"] for item in available_sets if item["source_kind"] == "personal")
    settings = client.put(
        "/api/learning/settings",
        json={
            "daily_new_limit": 3,
            "selected_learning_set_ids": [personal_set_id, "wordbook:cet4-6"],
        },
    )
    assert settings.status_code == 200

    plan = client.get("/api/learning/plan").json()

    assert [item["text"] for item in plan["new_items"]] == ["my-import", "apple", "banana"]
    assert plan["new_items"][0]["id"] == imported["id"]
    assert [item["source_type"] for item in plan["new_items"]] == ["external", "wordbook", "wordbook"]


def test_switching_word_books_skips_unstarted_items_from_the_previous_book(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup",
        lambda text, load_env=None: ({"text": text, "item_type": "word", "meaning_zh": f"{text}释义"}, "test"),
    )
    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup_batch",
        lambda terms, load_env=None: ({
            term: {"text": term, "meaning_zh": f"{term}释义"} for term in terms
        }, "test"),
    )
    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 0, "daily_review_limit": 0, "selected_book_id": "cet4-6"},
    )
    imported = client.post(
        "/api/wordbook/add-random",
        json={"count": 2, "book_id": "cet4-6"},
    ).json()
    assert imported["added_count"] == 2
    old_book_texts = {item["text"] for item in imported["items"]}

    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 0, "selected_book_id": "cet4-6"},
    )
    previous_plan = client.get("/api/learning/plan").json()
    assert len(previous_plan["new_items"]) == 1
    assert previous_plan["new_items"][0]["text"] in old_book_texts

    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 0, "selected_book_id": "cet4"},
    )
    plan = client.get("/api/learning/plan").json()

    assert [item["text"] for item in plan["new_items"]] == ["access"]
    assert plan["new_items"][0]["text"] not in old_book_texts
    assert client.put(
        "/api/learning/plan",
        json={"new_item_ids": [previous_plan["new_items"][0]["id"]]},
    ).status_code == 400

    cleared_book = client.put("/api/learning/settings", json={"selected_book_id": None})
    assert cleared_book.status_code == 200
    no_book_plan = client.get("/api/learning/plan").json()
    assert no_book_plan["new_items"] == []
    assert all(item.get("source_type") != "wordbook" for item in no_book_plan["new_candidates"])


def test_started_word_book_item_remains_editable_after_changing_recommendation(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 0, "selected_book_id": "cet4-6"},
    )
    planned = client.get("/api/learning/plan").json()["new_items"][0]
    task = client.post(f"/api/items/{planned['id']}/practice").json()["tasks"][0]
    assert client.post(
        f"/api/practice/{task['id']}/submit",
        json={"user_answer": "__unknown__"},
    ).status_code == 200

    changed_book = client.put("/api/learning/settings", json={"selected_book_id": "cet4"})
    assert changed_book.status_code == 200
    assert client.put(
        "/api/learning/plan",
        json={"new_item_ids": [planned["id"]]},
    ).status_code == 200

    cleared_book = client.put("/api/learning/settings", json={"selected_book_id": None})
    assert cleared_book.status_code == 200
    assert client.put(
        "/api/learning/plan",
        json={"new_item_ids": [planned["id"]]},
    ).status_code == 200
