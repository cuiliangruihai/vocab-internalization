from __future__ import annotations

from api.tests.helpers import fresh_app


def test_batch_input_reuses_existing_progress_and_lists_unresolved_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    existing = client.post(
        "/api/items",
        json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"},
    ).json()
    boosted = client.post(f"/api/items/{existing['id']}/skills/reading/boost").json()
    assert boosted["skills"]["reading"] == 60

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
    assert reused["skills"]["reading"] == 60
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
    assert len(recognize_tasks) == 2


def test_learning_settings_keep_global_item_limits(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    defaults = client.get("/api/learning/settings")
    assert defaults.status_code == 200
    assert defaults.json()["daily_new_limit"] == 10
    assert defaults.json()["daily_review_limit"] == 20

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
    cleared_new_plan = client.put("/api/learning/plan", json={"new_item_ids": []})
    assert cleared_new_plan.status_code == 200
    review_plan = client.get("/api/learning/plan").json()
    assert [item["id"] for item in review_plan["review_items"]] == [apple_id]
    assert review_plan["review_items"][0]["prompt_count"] == 1
    review_today = client.get("/api/practice/today").json()
    assert {task["skill"] for task in review_today["tasks"]} == {"reading"}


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
    client.put("/api/learning/settings", json={"daily_new_limit": 3, "daily_review_limit": 1})
    client.put("/api/learning/plan", json={"new_item_ids": [new_item_ids[0]]})

    plan = client.get("/api/learning/plan")
    assert plan.status_code == 200
    first_plan = plan.json()
    assert [item["text"] for item in first_plan["new_items"]] == ["new-one"]
    assert len(first_plan["review_items"]) == 1
    assert first_plan["review_items"][0]["id"] in old_review_ids
    assert first_plan["overdue_review_count"] == 1

    changed = client.put(
        "/api/learning/plan",
        json={"new_item_ids": [new_item_ids[1]]},
    )
    assert changed.status_code == 200
    assert [item["id"] for item in changed.json()["new_items"]] == [new_item_ids[1]]

    today = client.get("/api/practice/today").json()
    assert {task["item_id"] for task in today["tasks"]} == {new_item_ids[1], first_plan["review_items"][0]["id"]}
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
    assert progress["today_items"] == {"completed": 3, "total": 4}
    assert progress["today_prompts"] == {"completed": 3, "total": 25}

    client.put("/api/learning/settings", json={"daily_new_limit": 3, "daily_review_limit": 1})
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
    assert client.get(f"/api/items/{first_id}").json()["started_at"] is None
    assert client.get(f"/api/items/{second_id}").json()["started_at"]


def test_practice_task_cannot_be_submitted_twice(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post(
        "/api/items",
        json={"text": "single-submit", "item_type": "word", "meaning_zh": "只计一次"},
    ).json()
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    payload = {"user_answer": "__unknown__"}

    first = client.post(f"/api/practice/{task['id']}/submit", json=payload)
    duplicate = client.post(f"/api/practice/{task['id']}/submit", json=payload)

    assert first.status_code == 200
    assert duplicate.status_code == 409
    from api import deps
    with deps.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM practice_results WHERE task_id = ?", (task["id"],)
        ).fetchone()[0] == 1


def test_legacy_custom_plan_does_not_restore_deselected_rows(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    batch = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "legacy-selection-one", "meaning_zh": "旧计划一"},
            {"text": "legacy-selection-two", "meaning_zh": "旧计划二"},
        ]},
    ).json()
    item_ids = [item["id"] for item in batch["items"]]
    client.put("/api/learning/settings", json={"daily_new_limit": 2})
    assert client.put("/api/learning/plan", json={"new_item_ids": item_ids}).status_code == 200
    assert client.put("/api/learning/plan", json={"new_item_ids": [item_ids[0]]}).status_code == 200

    from api import deps
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_daily_plan_state SET new_selection_json = NULL WHERE plan_date = date('now')"
        )

    assert client.put("/api/learning/settings", json={"daily_new_limit": 1}).status_code == 200
    assert client.put("/api/learning/settings", json={"daily_new_limit": 2}).status_code == 200
    plan = client.get("/api/learning/plan").json()

    assert [item["id"] for item in plan["new_items"]] == [item_ids[0]]
    assert item_ids[1] not in {item["id"] for item in plan["new_items"]}


def test_direct_practice_keeps_custom_new_plan_selection_active(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    batch = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "direct-plan-one", "meaning_zh": "直接计划一"},
            {"text": "direct-plan-two", "meaning_zh": "直接计划二"},
        ]},
    ).json()
    client.put("/api/learning/settings", json={"daily_new_limit": 1})
    assert client.put("/api/learning/plan", json={"new_item_ids": []}).status_code == 200
    item_id = batch["items"][0]["id"]

    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    assert tasks
    plan = client.get("/api/learning/plan").json()
    assert [item["id"] for item in plan["new_items"]] == [item_id]
    result = client.post(
        f"/api/practice/{tasks[0]['id']}/submit", json={"user_answer": "__unknown__"}
    )

    assert result.status_code == 200


def test_started_item_consumes_daily_new_quota_after_book_switch(tmp_path, monkeypatch):
    kaoyan_list = tmp_path / "kaoyan.txt"
    kaoyan_list.write_text("quota-unique-word\n", encoding="utf-8")
    monkeypatch.setenv("KAOYAN_WORD_LIST_PATH", str(kaoyan_list))
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup_batch",
        lambda terms, load_env=None: ({
            term: {"text": term, "item_type": "word", "meaning_zh": f"{term}释义"}
            for term in terms
        }, "test"),
    )
    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "selected_book_id": "kaoyan-english"},
    )
    first = client.get("/api/learning/plan").json()["new_items"][0]
    task = client.post(f"/api/items/{first['id']}/practice").json()["tasks"][0]
    assert client.post(
        f"/api/practice/{task['id']}/submit", json={"user_answer": "__unknown__"}
    ).status_code == 200

    assert client.put(
        "/api/learning/settings", json={"selected_book_id": "cet4"}
    ).status_code == 200
    plan = client.get("/api/learning/plan").json()

    assert [item["id"] for item in plan["new_items"]] == [first["id"]]

def test_started_item_task_remains_usable_when_new_limit_is_zero(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post(
        "/api/learning/batch",
        json={"items": [{"text": "started-before-zero", "meaning_zh": "降额前已开始"}]},
    ).json()["items"][0]
    client.put("/api/learning/settings", json={"daily_new_limit": 1})
    client.get("/api/learning/plan")
    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    assert len(tasks) >= 2
    assert client.post(
        f"/api/practice/{tasks[0]['id']}/submit", json={"user_answer": "__unknown__"}
    ).status_code == 200

    assert client.put("/api/learning/settings", json={"daily_new_limit": 0}).status_code == 200
    continued = client.post(
        f"/api/practice/{tasks[1]['id']}/submit", json={"user_answer": "__unknown__"}
    )

    assert continued.status_code == 200


def test_lowering_daily_new_limit_invalidates_pending_tasks_immediately(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    batch = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "daily-cap-one", "meaning_zh": "每日上限一"},
            {"text": "daily-cap-two", "meaning_zh": "每日上限二"},
        ]},
    ).json()
    client.put("/api/learning/settings", json={"daily_new_limit": 1})
    plan = client.get("/api/learning/plan").json()
    assert len(plan["new_items"]) == 1
    task = client.post(f"/api/items/{plan['new_items'][0]['id']}/practice").json()["tasks"][0]

    lowered = client.put("/api/learning/settings", json={"daily_new_limit": 0})
    assert lowered.status_code == 200
    submitted = client.post(
        f"/api/practice/{task['id']}/submit", json={"user_answer": "__unknown__"}
    )

    assert submitted.status_code == 409
    assert client.get(f"/api/items/{plan['new_items'][0]['id']}").json()["started_at"] is None


def test_started_new_item_consumes_quota_when_custom_plan_is_reduced(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 2})
    items = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "quota-started", "meaning_zh": "已开始"},
            {"text": "quota-pending", "meaning_zh": "待开始"},
        ]},
    ).json()["items"]
    started_id, pending_id = [item["id"] for item in items]
    assert client.put(
        "/api/learning/plan", json={"new_item_ids": [started_id, pending_id]}
    ).status_code == 200
    started_tasks = client.post(f"/api/items/{started_id}/practice").json()["tasks"]
    assert len(started_tasks) >= 2
    assert client.post(
        f"/api/practice/{started_tasks[0]['id']}/submit",
        json={"user_answer": "__unknown__"},
    ).status_code == 200
    pending_task = client.post(f"/api/items/{pending_id}/practice").json()["tasks"][0]

    assert client.put("/api/learning/settings", json={"daily_new_limit": 1}).status_code == 200
    plan = client.get("/api/learning/plan").json()
    assert [item["id"] for item in plan["new_items"]] == [started_id]
    continued = client.post(
        f"/api/practice/{started_tasks[1]['id']}/submit",
        json={"user_answer": "__unknown__"},
    )
    rejected = client.post(
        f"/api/practice/{pending_task['id']}/submit",
        json={"user_answer": "__unknown__"},
    )

    assert continued.status_code == 200
    assert rejected.status_code == 409
    assert client.get(f"/api/items/{pending_id}").json()["started_at"] is None


def test_started_custom_plan_can_be_saved_after_limit_drops_below_started_count(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 2})
    items = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "started-over-limit-one", "meaning_zh": "已开始一"},
            {"text": "started-over-limit-two", "meaning_zh": "已开始二"},
        ]},
    ).json()["items"]
    item_ids = [item["id"] for item in items]
    assert client.put("/api/learning/plan", json={"new_item_ids": item_ids}).status_code == 200
    tasks_by_item = {
        item_id: client.post(f"/api/items/{item_id}/practice").json()["tasks"]
        for item_id in item_ids
    }
    for item_id in item_ids:
        assert len(tasks_by_item[item_id]) >= 2
        assert client.post(
            f"/api/practice/{tasks_by_item[item_id][0]['id']}/submit",
            json={"user_answer": "__unknown__"},
        ).status_code == 200

    assert client.put("/api/learning/settings", json={"daily_new_limit": 1}).status_code == 200
    plan = client.get("/api/learning/plan").json()
    assert {item["id"] for item in plan["new_items"]} == set(item_ids)
    saved = client.put("/api/learning/plan", json={"new_item_ids": item_ids})
    assert saved.status_code == 200
    continued = [
        client.post(
            f"/api/practice/{tasks_by_item[item_id][1]['id']}/submit",
            json={"user_answer": "__unknown__"},
        ).status_code
        for item_id in item_ids
    ]

    assert continued == [200, 200]


def test_lowering_daily_review_limit_invalidates_pending_tasks_immediately(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 1, "daily_review_limit": 1})
    item = client.post(
        "/api/learning/batch",
        json={"items": [{"text": "review-cap", "meaning_zh": "复习上限"}]},
    ).json()["items"][0]
    first_task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    assert client.post(
        f"/api/practice/{first_task['id']}/submit", json={"user_answer": "__unknown__"}
    ).status_code == 200
    assert client.put("/api/learning/plan", json={"new_item_ids": []}).status_code == 200
    plan = client.get("/api/learning/plan").json()
    assert [row["id"] for row in plan["review_items"]] == [item["id"]]
    today = client.get("/api/practice/today").json()
    review_task = next(task for task in today["tasks"] if task["item_id"] == item["id"])

    lowered = client.put("/api/learning/settings", json={"daily_review_limit": 0})
    assert lowered.status_code == 200
    submitted = client.post(
        f"/api/practice/{review_task['id']}/submit", json={"user_answer": "__unknown__"}
    )

    assert submitted.status_code == 409


def test_custom_plan_keeps_old_word_book_item_editable_after_switch(tmp_path, monkeypatch):
    kaoyan_list = tmp_path / "kaoyan.txt"
    kaoyan_list.write_text("codexisolatedword\n", encoding="utf-8")
    monkeypatch.setenv("KAOYAN_WORD_LIST_PATH", str(kaoyan_list))
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup",
        lambda text, load_env=None: ({"text": text, "item_type": "word", "meaning_zh": f"{text}释义"}, "test"),
    )
    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 0, "selected_book_id": "kaoyan-english"},
    )
    added = client.post(
        "/api/wordbook/add-random",
        json={"count": 1, "book_id": "kaoyan-english"},
    ).json()
    assert added["items"][0]["text"] == "codexisolatedword"

    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "selected_book_id": "kaoyan-english"},
    )
    selected = client.get("/api/learning/plan").json()["new_items"]
    assert len(selected) == 1
    selected_id = selected[0]["id"]
    assert client.put(
        "/api/learning/plan", json={"new_item_ids": [selected_id]}
    ).status_code == 200

    reduced = client.put("/api/learning/settings", json={"daily_new_limit": 0})
    assert reduced.status_code == 200
    assert client.get("/api/learning/plan").json()["new_items"] == []

    switched = client.put("/api/learning/settings", json={"selected_book_id": "cet4"})
    assert switched.status_code == 200
    raised = client.put("/api/learning/settings", json={"daily_new_limit": 1})
    assert raised.status_code == 200
    current_plan = client.get("/api/learning/plan").json()
    assert [item["id"] for item in current_plan["new_items"]] == [selected_id]
    saved = client.put("/api/learning/plan", json={"new_item_ids": [selected_id]})
    assert saved.status_code == 200


def test_daily_plan_prioritizes_imports_then_word_book_order(tmp_path, monkeypatch):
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
    settings = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 3, "selected_book_id": "cet4-6"},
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
        json={"daily_new_limit": 0, "selected_book_id": "cet4-6"},
    )
    imported = client.post(
        "/api/wordbook/add-random",
        json={"count": 2, "book_id": "cet4-6"},
    ).json()
    assert imported["added_count"] == 2
    old_book_texts = {item["text"] for item in imported["items"]}

    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "selected_book_id": "cet4-6"},
    )
    previous_plan = client.get("/api/learning/plan").json()
    assert len(previous_plan["new_items"]) == 1
    assert previous_plan["new_items"][0]["text"] in old_book_texts

    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "selected_book_id": "cet4"},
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
        json={"daily_new_limit": 1, "selected_book_id": "cet4-6"},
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
