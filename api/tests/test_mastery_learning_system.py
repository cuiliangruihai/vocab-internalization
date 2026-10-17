from __future__ import annotations

from datetime import datetime, timedelta, timezone

from api.tests.helpers import fresh_app


def test_learning_settings_expose_two_recurring_daily_quantities(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    defaults = client.get("/api/learning/settings").json()
    assert defaults["daily_new_limit"] == 10
    assert defaults["daily_review_limit"] == 200
    assert "daily_target" not in defaults
    assert "daily_cap" not in defaults

    updated = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 6, "daily_review_limit": 9},
    )
    assert updated.status_code == 200
    assert updated.json()["daily_new_limit"] == 6
    assert updated.json()["daily_review_limit"] == 9


def test_daily_quantities_can_be_configured_independently(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    settings = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 9},
    )

    assert settings.status_code == 200
    assert settings.json()["daily_new_limit"] == 1
    assert settings.json()["daily_review_limit"] == 9


def test_selected_forms_keep_independent_scores_and_status(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post(
        "/api/items",
        json={
            "text": "contribute",
            "item_type": "word",
            "meaning_zh": "贡献",
            "primary_skill": "reading",
            "practice_skills": ["reading", "spelling"],
        },
    )
    assert created.status_code == 201
    item = created.json()
    assert item["primary_skill"] == "reading"
    assert item["practice_skills"] == ["reading", "spelling"]
    assert item["skills"] == {"reading": 0, "listening": 0, "spelling": 0, "speaking": 0, "usage": 0}
    assert "mastery_score" not in item

    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    assert {task["skill"] for task in tasks} == {"reading"}
    task = tasks[0]
    before = client.get(f"/api/items/{item['id']}").json()
    untouched_form_due_at = next(
        state["next_review_at"] for state in before["skill_states"] if state["skill"] == "spelling"
    )
    assert untouched_form_due_at is None
    result = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"user_answer": task["correct_answer"]},
    ).json()

    assert result["score_change"] == 12
    assert result["new_skill_score"] == 12
    updated = client.get(f"/api/items/{item['id']}").json()
    assert updated["skills"]["reading"] == 12
    assert updated["skills"]["spelling"] == 0
    assert "mastery_score" not in updated
    assert updated["status"] == "learning"
    assert next(state for state in updated["skill_states"] if state["skill"] == "reading")["next_review_at"]
    untouched_spelling = next(state for state in updated["skill_states"] if state["skill"] == "spelling")
    assert untouched_spelling["review_count"] == 0
    assert untouched_spelling["next_review_at"] == untouched_form_due_at


def test_reading_self_report_adds_eight_points_to_reading_evidence(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post(
        "/api/items",
        json={
            "text": "harvest",
            "item_type": "word",
            "meaning_zh": "收获",
            "primary_skill": "reading",
            "practice_skills": ["reading"],
        },
    ).json()
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]

    result = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"self_rating": "success"},
    ).json()

    assert result["score_change"] == 8
    assert client.get(f"/api/items/{item['id']}").json()["skills"]["reading"] == 8
    repeated = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"self_rating": "success"},
    )
    assert repeated.status_code == 409
    assert client.get(f"/api/items/{item['id']}").json()["skills"]["reading"] == 8


def test_reading_self_report_adds_reading_to_an_item_focused_on_another_form(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post(
        "/api/items",
        json={
            "text": "listen",
            "item_type": "word",
            "meaning_zh": "听",
            "primary_skill": "listening",
            "practice_skills": ["listening"],
        },
    ).json()

    updated = client.post(f"/api/items/{item['id']}/skills/reading/boost").json()

    assert updated["practice_skills"] == ["listening", "reading"]
    assert updated["skills"]["reading"] == 8
    assert updated["skills"]["listening"] == 0
    assert updated["skills"]["reading"] == 8
    assert "mastery_score" not in updated


def test_review_skill_units_complete_independently(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post(
        "/api/items",
        json={
            "text": "measure",
            "item_type": "word",
            "meaning_zh": "测量",
            "primary_skill": "reading",
            "practice_skills": ["reading", "spelling"],
        },
    ).json()
    from api import deps

    from api.services.study_calendar import study_day, study_day_start
    due_day = study_day(datetime.now(timezone.utc)) - timedelta(days=4)
    due_at = study_day_start(due_day).isoformat()
    started_at = study_day_start(due_day - timedelta(days=2)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, memory_review_count = 1 WHERE id = ?",
            (started_at, item["id"]),
        )
        conn.execute(
            "UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ? AND skill IN ('reading', 'spelling')",
            (due_at, item["id"]),
        )

    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    assert {task["skill"] for task in tasks} == {"reading", "spelling"}
    reading_task = next(task for task in tasks if task["skill"] == "reading")
    spelling_task = next(task for task in tasks if task["skill"] == "spelling")

    partial = client.post(
        f"/api/practice/{reading_task['id']}/submit",
        json={"user_answer": reading_task["correct_answer"]},
    ).json()
    assert partial["unit_complete"] is True
    assert client.get(f"/api/items/{item['id']}").json()["skills"] == {
        "reading": 18, "listening": 0, "spelling": 0, "speaking": 0, "usage": 0,
    }
    partial_progress = client.get("/api/learning/plan").json()["progress"]
    assert partial_progress["today_items"] == {"completed": 1, "total": 2}
    assert partial_progress["today_prompts"] == {"completed": 1, "total": 2}

    complete = client.post(
        f"/api/practice/{spelling_task['id']}/submit",
        json={"user_answer": item["text"]},
    ).json()
    assert complete["unit_complete"] is True
    updated = client.get(f"/api/items/{item['id']}").json()
    assert updated["skills"]["reading"] == 23
    assert updated["skills"]["spelling"] == 18
    assert "mastery_score" not in updated
    assert next(state for state in updated["skill_states"] if state["skill"] == "reading")["next_review_at"]
    completed_progress = client.get("/api/learning/plan").json()["progress"]
    assert completed_progress["today_items"] == {"completed": 2, "total": 2}
    assert client.post(f"/api/items/{item['id']}/practice").json()["tasks"] == []
    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 0


def test_review_limit_counts_each_skill_for_the_same_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 0, "daily_review_limit": 1})
    item = client.post(
        "/api/items",
        json={
            "text": "separate",
            "item_type": "word",
            "meaning_zh": "分开",
            "primary_skill": "reading",
            "practice_skills": ["reading", "spelling"],
        },
    ).json()
    from api import deps
    from api.services.study_calendar import study_day, study_day_start

    due_day = study_day(datetime.now(timezone.utc)) - timedelta(days=3)
    due_at = study_day_start(due_day).isoformat()
    started_at = study_day_start(due_day - timedelta(days=2)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ? WHERE id = ?",
            (started_at, item["id"]),
        )
        conn.execute(
            "UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ? AND skill IN ('reading', 'spelling')",
            (due_at, item["id"]),
        )

    plan = client.get("/api/learning/plan").json()
    assert plan["review_item_count"] == 1
    assert len(plan["review_items"]) == 1
    assert len(plan["review_items"][0]["planned_skills"]) == 1
    assert plan["overdue_review_count"] == 1

    today = client.get("/api/practice/today").json()
    assert today["review_count"] == 1
    assert sum(today["skill_counts"].values()) == 1
    assert {task["skill"] for task in today["tasks"]} == set(plan["review_items"][0]["planned_skills"])


def test_review_plan_schedules_up_to_its_independent_quantity(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    client.put("/api/learning/settings", json={"daily_new_limit": 2, "daily_review_limit": 3})
    review_items = [
        client.post(
            "/api/items",
            json={"text": f"overdue-{index}", "item_type": "word", "meaning_zh": f"逾期{index}"},
        ).json()
        for index in range(4)
    ]
    for index in range(2):
        client.post(
            "/api/items",
            json={"text": f"new-{index}", "item_type": "word", "meaning_zh": f"新词{index}"},
        )
    from api.services.study_calendar import study_day, study_day_start
    due_day = study_day(datetime.now(timezone.utc)) - timedelta(days=4)
    due_at = study_day_start(due_day).isoformat()
    started_at = study_day_start(due_day - timedelta(days=2)).isoformat()
    with deps.connect() as conn:
        for index, item in enumerate(review_items):
            conn.execute(
                "UPDATE learning_items SET started_at = ? WHERE id = ?",
                (started_at, item["id"]),
            )
            conn.execute(
                "UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ?",
                (due_at, item["id"]),
            )

    plan = client.get("/api/learning/plan").json()
    assert len(plan["review_items"]) == 3
    assert len(plan["new_items"]) == 2


def test_zero_daily_quantities_schedule_nothing(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    client.post("/api/items", json={"text": "wait", "item_type": "word", "meaning_zh": "等待"})
    due = client.post("/api/items", json={"text": "overdue", "item_type": "word", "meaning_zh": "逾期"}).json()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = CURRENT_TIMESTAMP, memory_next_review_at = '2000-01-01T00:00:00+00:00', memory_last_result = 'failed' WHERE id = ?",
            (due["id"],),
        )
    client.put("/api/learning/settings", json={"daily_new_limit": 0, "daily_review_limit": 0})

    plan = client.get("/api/learning/plan").json()

    assert plan["new_items"] == []
    assert plan["review_items"] == []
