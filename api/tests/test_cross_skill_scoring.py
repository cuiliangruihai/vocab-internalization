from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from api import deps
from api.services.study_calendar import study_day, study_day_start
from api.tests.helpers import fresh_app


def _register(client, email: str) -> dict[str, str]:
    response = client.post(
        "/api/auth/register",
        json={"email": email, "password": "cross-skill-test-password"},
    )
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _create_item(client, headers: dict[str, str], text: str, skill: str):
    response = client.post(
        "/api/items",
        headers=headers,
        json={
            "text": text,
            "item_type": "word",
            "meaning_zh": f"{text}释义",
            "primary_skill": skill,
            "practice_skills": [skill],
        },
    )
    assert response.status_code == 201
    return response.json()


def _learning_day(value: str):
    local = datetime.fromisoformat(value).astimezone(ZoneInfo("Asia/Shanghai"))
    return (local - timedelta(hours=4)).date()


def test_linked_speaking_score_is_saved_for_unselected_skill_and_shown_in_result(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    headers = _register(client, "listening-link@example.test")
    item = _create_item(client, headers, "listening-link", "listening")
    states_before = client.get(f"/api/items/{item['id']}", headers=headers).json()["skill_states"]
    assert {state["skill"] for state in states_before} == {
        "reading", "listening", "spelling", "speaking", "usage",
    }

    tasks = client.post(f"/api/items/{item['id']}/practice?skill=listening", headers=headers).json()["tasks"]
    task = tasks[0]
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 100 WHERE item_id = ? AND skill = 'listening'",
            (item["id"],),
        )

    response = client.post(
        f"/api/practice/{task['id']}/submit",
        headers=headers,
        json={"user_answer": task["correct_answer"]},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["score_change"] == 0
    assert result["new_skill_score"] == 100
    assert result["linked_skill"] == "speaking"
    assert result["linked_score_change"] == 3
    assert result["new_linked_skill_score"] == 3
    updated = client.get(f"/api/items/{item['id']}", headers=headers).json()
    speaking = next(state for state in updated["skill_states"] if state["skill"] == "speaking")
    assert speaking["score"] == 3
    assert speaking["review_count"] == 0
    assert speaking["linked_review_count"] == 1
    assert _learning_day(speaking["next_review_at"]) == study_day(datetime.now(timezone.utc)) + timedelta(days=1)
    assert updated["practice_skills"] == ["listening"]

    today = study_day(datetime.now(timezone.utc))
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ? WHERE id = ?",
            (study_day_start(today - timedelta(days=1)).isoformat(), item["id"]),
        )
        conn.execute(
            "UPDATE item_skill_states SET next_review_at = ? WHERE item_id = ? AND skill = 'speaking'",
            (study_day_start(today - timedelta(days=1)).isoformat(), item["id"]),
        )
        conn.execute(
            "DELETE FROM learning_daily_plan_items WHERE item_id = ? AND plan_date = date('now', '+4 hours') AND plan_kind = 'new'",
            (item["id"],),
        )
    assert item["id"] not in {
        planned["id"] for planned in client.get("/api/learning/plan", headers=headers).json()["review_items"]
    }
    selected = client.put(
        f"/api/items/{item['id']}",
        headers=headers,
        json={"practice_skills": ["listening", "speaking"]},
    )
    assert selected.status_code == 200
    review_items = client.get("/api/learning/plan", headers=headers).json()["review_items"]
    scheduled = next(planned for planned in review_items if planned["id"] == item["id"])
    assert scheduled["due_skills"] == ["speaking"]


def test_cross_skill_switch_is_personal_persistent_and_stops_future_transfer(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    learner_headers = _register(client, "switch-owner@example.test")
    other_headers = _register(client, "switch-other@example.test")

    assert client.get("/api/settings", headers=learner_headers).json()["practice"]["cross_skill_scoring_enabled"] is True
    disabled = client.put(
        "/api/settings",
        headers=learner_headers,
        json={
            "agent": {"enabled": False},
            "tts": {"enabled": False},
            "practice": {"cross_skill_scoring_enabled": False},
        },
    )
    assert disabled.status_code == 200
    assert disabled.json()["practice"]["cross_skill_scoring_enabled"] is False
    assert client.get("/api/settings", headers=learner_headers).json()["practice"]["cross_skill_scoring_enabled"] is False
    assert client.get("/api/settings", headers=other_headers).json()["practice"]["cross_skill_scoring_enabled"] is True
    older_client_update = client.put(
        "/api/settings",
        headers=learner_headers,
        json={"agent": {"enabled": False}, "tts": {"enabled": False}, "practice": {"progressive_enabled": False}},
    )
    assert older_client_update.status_code == 200
    assert older_client_update.json()["practice"]["cross_skill_scoring_enabled"] is False

    item = _create_item(client, learner_headers, "switch-item", "listening")
    task = client.post(f"/api/items/{item['id']}/practice?skill=listening", headers=learner_headers).json()["tasks"][0]
    first = client.post(
        f"/api/practice/{task['id']}/submit",
        headers=learner_headers,
        json={"user_answer": task["correct_answer"]},
    )
    assert first.status_code == 200
    assert first.json()["linked_skill"] is None
    assert first.json()["linked_score_change"] == 0

    client.put(
        "/api/settings",
        headers=learner_headers,
        json={
            "agent": {"enabled": False},
            "tts": {"enabled": False},
            "practice": {"cross_skill_scoring_enabled": True},
        },
    )
    speaking = next(
        state for state in client.get(f"/api/items/{item['id']}", headers=learner_headers).json()["skill_states"]
        if state["skill"] == "speaking"
    )
    assert speaking["score"] == 0
    assert speaking["linked_review_count"] == 0


def test_wrong_spelling_evidence_deducts_reading_only_once_per_study_day(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    headers = _register(client, "spelling-link@example.test")
    item = _create_item(client, headers, "spelling-link", "spelling")
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 50 WHERE item_id = ? AND skill = 'reading'",
            (item["id"],),
        )

    task = client.post(f"/api/items/{item['id']}/practice?skill=spelling", headers=headers).json()["tasks"][0]
    today = study_day(datetime.now(timezone.utc))
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_daily_plan_items SET plan_kind = 'review' WHERE item_id = ?",
            (item["id"],),
        )
        conn.execute(
            "UPDATE learning_items SET started_at = ? WHERE id = ?",
            (study_day_start(today - timedelta(days=4)).isoformat(), item["id"]),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET review_count = 1, next_review_at = ?
               WHERE item_id = ? AND skill = 'spelling'""",
            (study_day_start(today - timedelta(days=3)).isoformat(), item["id"]),
        )
    first = client.post(
        f"/api/practice/{task['id']}/submit",
        headers=headers,
        json={"user_answer": "wrong spelling"},
    )
    assert first.status_code == 200
    assert first.json()["linked_skill"] == "reading"
    assert first.json()["linked_score_change"] == -5
    retry_id = first.json()["retry_task_id"]
    assert retry_id
    second = client.post(
        f"/api/practice/{retry_id}/submit",
        headers=headers,
        json={"user_answer": "still wrong"},
    )
    assert second.status_code == 200
    assert second.json()["linked_skill"] == "reading"
    assert second.json()["linked_score_change"] == 0
    third = client.post(
        f"/api/practice/{second.json()['retry_task_id']}/submit",
        headers=headers,
        json={"user_answer": task["correct_answer"]},
    )
    assert third.status_code == 200
    assert third.json()["linked_score_change"] == 5

    updated = client.get(f"/api/items/{item['id']}", headers=headers).json()
    reading = next(state for state in updated["skill_states"] if state["skill"] == "reading")
    assert reading["score"] == 50
    assert reading["linked_review_count"] == 2
    assert _learning_day(reading["next_review_at"]) == today + timedelta(days=4)


def test_spelling_evidence_can_complete_reading_mastery_without_direct_reading_practice(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    headers = _register(client, "reading-mastery-link@example.test")
    item = _create_item(client, headers, "reading-mastery-link", "spelling")
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 79 WHERE item_id = ? AND skill = 'reading'",
            (item["id"],),
        )

    task = client.post(f"/api/items/{item['id']}/practice?skill=spelling", headers=headers).json()["tasks"][0]
    result = client.post(
        f"/api/practice/{task['id']}/submit",
        headers=headers,
        json={"user_answer": task["correct_answer"]},
    )

    assert result.status_code == 200
    assert result.json()["linked_skill"] == "reading"
    assert result.json()["linked_score_change"] == 3
    updated = client.get(f"/api/items/{item['id']}", headers=headers).json()
    reading = next(state for state in updated["skill_states"] if state["skill"] == "reading")
    assert updated["status"] == "reading_mastered"
    assert reading["score"] == 82
    assert reading["review_count"] == 0
    assert reading["linked_review_count"] == 1
