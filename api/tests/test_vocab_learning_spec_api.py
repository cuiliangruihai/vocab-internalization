from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from api.services import study_calendar
from api import deps
from api.services.study_calendar import study_day, study_day_start
from api.tests.helpers import fresh_app


def _create_item(client, text: str, skills: list[str] | None = None):
    skills = skills or ["reading"]
    response = client.post(
        "/api/items",
        json={
            "text": text,
            "item_type": "word",
            "meaning_zh": f"{text}释义",
            "primary_skill": skills[0],
            "practice_skills": skills,
        },
    )
    assert response.status_code == 201
    return response.json()


def _set_review_state(item_id: str, scores: dict[str, int], due_days_ago: int = 1):
    now = datetime.now(timezone.utc)
    due_day = study_day(now) - timedelta(days=due_days_ago)
    due_at = study_day_start(due_day).isoformat()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, status = 'learning', memory_review_count = 1 WHERE id = ?",
            (study_day_start(due_day - timedelta(days=1)).isoformat(), item_id),
        )
        for skill, score in scores.items():
            conn.execute(
                """UPDATE item_skill_states
                   SET score = ?, next_review_at = ?, review_count = 1
                   WHERE item_id = ? AND skill = ?""",
                (score, due_at, item_id, skill),
            )
    return now


def _learning_day_of(value: str):
    local = datetime.fromisoformat(value).astimezone(ZoneInfo("Asia/Shanghai"))
    return (local - timedelta(hours=4)).date()


def test_first_practice_schedules_the_first_review_one_study_day_later(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _create_item(client, "first-review")
    today = study_day(datetime.now(timezone.utc))

    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    result = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"self_rating": "success"},
    )

    assert result.status_code == 200
    updated = client.get(f"/api/items/{item['id']}").json()
    assert "mastery_score" not in updated
    assert _learning_day_of(updated["skill_states"][0]["next_review_at"]) == today + timedelta(days=1)


def test_practice_schedules_each_ability_from_its_updated_score_interval(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 100, "daily_review_limit": 200})
    cases = [
        (0, 1),
        (38, 2),
        (48, 4),
        (58, 7),
        (68, 14),
        (78, 30),
        (83, 60),
        (88, 120),
        (93, 240),
        (97, 365),
    ]
    now = datetime.now(timezone.utc)
    today = study_day(now)

    for index, (starting_score, expected_interval) in enumerate(cases):
        item = _create_item(client, f"interval-{index}")
        _set_review_state(item["id"], {"reading": starting_score})
        tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
        assert len(tasks) == 1
        result = client.post(
            f"/api/practice/{tasks[0]['id']}/submit",
            json={"self_rating": "almost"},
        )

        assert result.status_code == 200
        updated = client.get(f"/api/items/{item['id']}").json()
        listed = next(row for row in client.get("/api/items").json()["items"] if row["id"] == item["id"])
        reading = next(state for state in updated["skill_states"] if state["skill"] == "reading")
        assert reading["score"] == min(starting_score + 2, 100)
        assert _learning_day_of(reading["next_review_at"]) == today + timedelta(days=expected_interval)
        assert updated["status"] == ("reading_mastered" if reading["score"] >= 80 else "learning")
        assert "mastery_score" not in listed
        assert listed["skills"]["reading"] == reading["score"]


def test_wrong_answer_requeues_same_ability_and_deducts_only_once_per_study_day(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _create_item(client, "retry")
    _set_review_state(item["id"], {"reading": 52})

    first_task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    first = client.post(
        f"/api/practice/{first_task['id']}/submit",
        json={"user_answer": "错误释义"},
    ).json()
    assert first["score_change"] == -12
    assert first["new_skill_score"] == 40
    assert first["retry_required"] is True

    retry_task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    assert retry_task["skill"] == "reading"
    second = client.post(
        f"/api/practice/{retry_task['id']}/submit",
        json={"user_answer": "仍然错误"},
    ).json()
    assert second["score_change"] == 0
    assert second["new_skill_score"] == 40
    assert second["retry_required"] is True

    final_task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    correct = client.post(
        f"/api/practice/{final_task['id']}/submit",
        json={"user_answer": final_task["correct_answer"]},
    ).json()
    assert correct["score_change"] == 12
    assert correct["new_skill_score"] == 52
    assert correct["retry_required"] is False


def test_daily_plan_merges_all_due_abilities_for_one_word(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _create_item(client, "combined-review", ["reading", "spelling", "listening"])
    now = datetime.now(timezone.utc)
    due_day = study_day(now) - timedelta(days=1)
    future_day = study_day(now) + timedelta(days=1)
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
            (study_day_start(due_day - timedelta(days=1)).isoformat(), item["id"]),
        )
        conn.execute(
            "UPDATE item_skill_states SET next_review_at = ?, review_count = 1 WHERE item_id = ? AND skill IN ('reading', 'spelling')",
            (study_day_start(due_day).isoformat(), item["id"]),
        )
        conn.execute(
            "UPDATE item_skill_states SET next_review_at = ?, review_count = 1 WHERE item_id = ? AND skill = 'listening'",
            (study_day_start(future_day).isoformat(), item["id"]),
        )

    plan = client.get("/api/learning/plan").json()
    assert [planned["id"] for planned in plan["review_items"]] == [item["id"]]
    assert plan["review_items"][0]["due_skills"] == ["reading", "spelling"]

    tasks = client.get("/api/practice/today").json()["tasks"]
    assert {task["skill"] for task in tasks} == {"reading", "spelling"}
    assert len({task["item_id"] for task in tasks}) == 1


def test_completed_ability_finishes_independently_of_other_due_abilities(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _create_item(client, "independent-review", ["reading", "spelling"])
    today = study_day(datetime.now(timezone.utc))
    due_at = study_day_start(today - timedelta(days=1)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            """UPDATE learning_items
               SET started_at = ?, status = 'learning', memory_review_count = 1
               WHERE id = ?""",
            (study_day_start(today - timedelta(days=2)).isoformat(), item["id"]),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET score = 40, review_count = 1, next_review_at = ?
               WHERE item_id = ? AND skill IN ('reading', 'spelling')""",
            (due_at, item["id"]),
        )

    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    reading_task = next(task for task in tasks if task["skill"] == "reading")
    result = client.post(
        f"/api/practice/{reading_task['id']}/submit",
        json={"user_answer": reading_task["correct_answer"]},
    )

    assert result.status_code == 200
    assert result.json()["unit_complete"] is True
    states = client.get(f"/api/items/{item['id']}").json()["skill_states"]
    reading = next(state for state in states if state["skill"] == "reading")
    spelling = next(state for state in states if state["skill"] == "spelling")
    assert reading["review_count"] == 2
    assert _learning_day_of(reading["next_review_at"]) == today + timedelta(days=4)
    assert spelling["review_count"] == 1
    assert _learning_day_of(spelling["next_review_at"]) == today - timedelta(days=1)
    progress = client.get("/api/learning/plan").json()["progress"]["today_items"]
    assert progress == {"completed": 1, "total": 2}


def test_unpracticed_selected_ability_has_a_start_practice_entry(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 3, "daily_review_limit": 5})
    item = _create_item(client, "first-listening", ["reading", "listening"])
    today = study_day(datetime.now(timezone.utc))
    due_at = study_day_start(today - timedelta(days=1)).isoformat()
    future_at = study_day_start(today + timedelta(days=1)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            """UPDATE learning_items
               SET started_at = ?, status = 'learning', memory_review_count = 1
               WHERE id = ?""",
            (study_day_start(today - timedelta(days=1)).isoformat(), item["id"]),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET score = 60, review_count = 1, next_review_at = ?
               WHERE item_id = ? AND skill = 'reading'""",
            (future_at, item["id"]),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET score = 0, review_count = 0, next_review_at = ?
               WHERE item_id = ? AND skill = 'listening'""",
            (due_at, item["id"]),
        )

    plan = client.get("/api/learning/plan").json()
    assert item["id"] not in {planned["id"] for planned in plan["review_items"]}
    response = client.post(f"/api/items/{item['id']}/practice?skill=listening")

    assert response.status_code == 201
    tasks = response.json()["tasks"]
    assert [task["skill"] for task in tasks] == ["listening"]
    scheduled_plan = client.get("/api/learning/plan").json()
    manual_item = next(planned for planned in scheduled_plan["review_items"] if planned["id"] == item["id"])
    assert manual_item["due_skills"] == []
    today_tasks = client.get("/api/practice/today").json()["tasks"]
    assert any(task["item_id"] == item["id"] and task["skill"] == "listening" for task in today_tasks)
    result = client.post(
        f"/api/practice/{tasks[0]['id']}/submit",
        json={"user_answer": tasks[0]["correct_answer"]},
    )

    assert result.status_code == 200
    assert result.json()["score_change"] == 12
    assert result.json()["review_interval_days"] == 1
    updated = client.get(f"/api/items/{item['id']}").json()
    listening = next(state for state in updated["skill_states"] if state["skill"] == "listening")
    assert updated["practiced_today"] is True
    assert listening["score"] == 12
    assert listening["review_count"] == 1
    assert _learning_day_of(listening["next_review_at"]) == today + timedelta(days=1)
    assert updated["skills"]["reading"] == 60


def test_secondary_form_waits_until_the_primary_form_has_been_practiced(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/settings", json={"practice": {"progressive_enabled": False}})
    item = _create_item(client, "primary-first", ["reading", "listening"])

    primary = client.post(f"/api/items/{item['id']}/practice")
    secondary = client.post(f"/api/items/{item['id']}/practice?skill=listening")

    assert secondary.status_code == 409
    assert secondary.json()["detail"] == "请先完成该单词主练能力的首次练习"
    assert [task["skill"] for task in primary.json()["tasks"]] == ["reading"]


def test_unpracticed_ability_cannot_exceed_daily_review_quantity(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 10, "daily_review_limit": 1})
    items = [
        _create_item(client, f"manual-cap-{index}", ["reading", "listening"])
        for index in range(2)
    ]
    started_at = study_day_start(study_day(datetime.now(timezone.utc)) - timedelta(days=1)).isoformat()
    with deps.connect() as conn:
        for item in items:
            conn.execute(
                "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
                (started_at, item["id"]),
            )
            conn.execute(
                """UPDATE item_skill_states
                   SET score = 60, review_count = 1, next_review_at = ?
                   WHERE item_id = ? AND skill = 'reading'""",
                (study_day_start(study_day(datetime.now(timezone.utc)) + timedelta(days=1)).isoformat(), item["id"]),
            )
        conn.execute(
            """UPDATE learning_daily_plan_items SET is_active = 0
               WHERE item_id IN (?, ?) AND plan_date = date('now', '+4 hours')""",
            (items[0]["id"], items[1]["id"]),
        )

    first = client.post(f"/api/items/{items[0]['id']}/practice?skill=listening")
    second = client.post(f"/api/items/{items[1]['id']}/practice?skill=listening")

    assert first.status_code == 201
    assert second.status_code == 409


def test_unpracticed_ability_cannot_start_a_second_unit_the_same_day(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/settings", json={"practice": {"progressive_enabled": False}})
    item = _create_item(client, "one-unit-per-day", ["reading", "listening"])

    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    submitted = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"user_answer": task["correct_answer"]},
    )

    assert submitted.status_code == 200
    detail = client.get(f"/api/items/{item['id']}").json()
    assert detail["practiced_today"] is True
    assert client.post(f"/api/items/{item['id']}/practice?skill=listening").status_code == 409


def test_first_review_boundary_is_four_am_through_practice_api(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    time_zone = ZoneInfo("Asia/Shanghai")
    next_boundary = datetime(2030, 1, 2, 4, 0, tzinfo=time_zone)

    for index, (practice_time, expected_due) in enumerate(
        (
            (next_boundary - timedelta(minutes=1), next_boundary),
            (next_boundary, next_boundary + timedelta(days=1)),
        )
    ):
        monkeypatch.setattr(study_calendar, "utc_now", lambda now=None, value=practice_time: value)
        before = client.get("/api/learning/plan").json()["progress"]
        assert before["today_items"]["completed"] == 0
        assert before["today_prompts"]["completed"] == 0
        item = _create_item(client, f"boundary-{index}")
        task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]

        result = client.post(
            f"/api/practice/{task['id']}/submit",
            json={"user_answer": task["correct_answer"]},
        )

        assert result.status_code == 200
        updated = client.get(f"/api/items/{item['id']}").json()
        reading = next(state for state in updated["skill_states"] if state["skill"] == "reading")
        assert reading["review_count"] == 1
        assert datetime.fromisoformat(reading["next_review_at"]) == expected_due.astimezone(timezone.utc)
        plan = client.get("/api/learning/plan").json()["progress"]
        progress = client.get("/api/learning/progress").json()
        summary = client.get("/api/practice/today?include_tasks=false").json()["plan_progress"]
        for result in (plan, progress, summary):
            assert result["today_items"] == plan["today_items"]
            assert result["today_prompts"] == plan["today_prompts"]
            assert result["today_items"]["completed"] == 1
            assert result["today_prompts"]["completed"] == 1


def test_submission_uses_its_starting_learning_day_when_the_clock_crosses_four_am(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    boundary = datetime(2030, 1, 2, 4, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
    before = boundary - timedelta(seconds=1)
    monkeypatch.setattr(study_calendar, "utc_now", lambda: before)
    item = _create_item(client, "crossing-boundary")
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    other = _create_item(client, "old-day-task")
    stale_task = client.post(f"/api/items/{other['id']}/practice").json()["tasks"][0]

    times = iter([before])
    monkeypatch.setattr(study_calendar, "utc_now", lambda: next(times, boundary))
    submitted = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    assert submitted.status_code == 200
    assert submitted.json()["unit_complete"] is True
    detail = client.get(f"/api/items/{item['id']}").json()
    reading = next(state for state in detail["skill_states"] if state["skill"] == "reading")
    assert reading["review_count"] == 1
    assert datetime.fromisoformat(reading["next_review_at"]) == boundary.astimezone(timezone.utc)
    # The next operation must see the new day, rather than inherit the prior snapshot.
    rejected = client.post(f"/api/practice/{stale_task['id']}/submit", json={"user_answer": stale_task["correct_answer"]})
    assert rejected.status_code == 409
