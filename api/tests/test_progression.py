from __future__ import annotations

from datetime import datetime, timedelta, timezone

from api.tests.helpers import fresh_app


def test_progressive_practice_unlocks_output_skills_by_scores(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading", "listening", "spelling", "speaking", "usage"],
                "progressive_enabled": True,
                "spelling_reading_min": 60,
                "listening_speaking_min": 50,
            },
        },
    )
    item_id = client.post(
        "/api/items",
        json={
            "text": "banana", "item_type": "word", "meaning_zh": "香蕉",
            "primary_skill": "reading",
            "practice_skills": ["reading", "spelling", "listening", "speaking", "usage"],
        },
    ).json()["id"]

    from api import deps
    started_at = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, memory_review_count = 1 WHERE id = ?",
            (started_at, item_id),
        )
        conn.execute("UPDATE item_skill_states SET review_count = 1 WHERE item_id = ?", (item_id,))

    locked = client.get("/api/practice/today").json()
    assert "spelling" not in {task["skill"] for task in locked["tasks"]}
    assert "listening" not in {task["skill"] for task in locked["tasks"]}
    assert client.get(f"/api/items/{item_id}").json()["unlocked_practice_skills"] == ["reading"]
    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 0
    assert client.get("/api/practice/today?skill=listening").json()["review_count"] == 0
    assert client.post(f"/api/items/{item_id}/practice?skill=spelling").status_code == 409

    from api import deps
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'reading'", (item_id,))
        conn.execute("UPDATE item_skill_states SET score = 50 WHERE item_id = ? AND skill = 'speaking'", (item_id,))

    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 1
    assert client.get("/api/practice/today?skill=listening").json()["review_count"] == 1
    assert set(client.get(f"/api/items/{item_id}").json()["unlocked_practice_skills"]) == {
        "reading", "spelling", "listening",
    }


def test_progressive_practice_uses_custom_unlock_rules(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading", "listening", "spelling", "speaking", "usage"],
                "progressive_enabled": True,
                "unlock_rules": [
                    {"id": "r-s", "from_skill": "reading", "target_skill": "spelling", "min_score": 40},
                    {"id": "s-p", "from_skill": "spelling", "target_skill": "speaking", "min_score": 60},
                    {"id": "p-l", "from_skill": "speaking", "target_skill": "listening", "min_score": 80},
                ],
            },
        },
    )
    item_id = client.post(
        "/api/items",
        json={
            "text": "apple", "item_type": "word", "meaning_zh": "苹果",
            "primary_skill": "reading",
            "practice_skills": ["reading", "spelling", "speaking", "listening"],
        },
    ).json()["id"]

    started_at = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, memory_review_count = 1 WHERE id = ?",
            (started_at, item_id),
        )
        conn.execute("UPDATE item_skill_states SET review_count = 1 WHERE item_id = ?", (item_id,))

    locked = client.get("/api/practice/today").json()
    assert "spelling" not in {task["skill"] for task in locked["tasks"]}
    assert "speaking" not in {task["skill"] for task in locked["tasks"]}

    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 40 WHERE item_id = ? AND skill = 'reading'", (item_id,))

    unlocked = client.get("/api/practice/today").json()
    skills = {task["skill"] for task in unlocked["tasks"]}
    assert "spelling" in skills
    assert "speaking" not in skills
    assert "listening" not in skills
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'spelling'", (item_id,))
    next_unit = client.get("/api/practice/today").json()
    assert "speaking" in {task["skill"] for task in next_unit["tasks"]}


def test_progressive_practice_requires_all_direct_and_upstream_rules(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    client.put(
        "/api/settings",
        json={
            "agent": {"enabled": False, "api_url": "https://token.sensenova.cn/v1/chat/completions", "model": "sensenova-6.7-flash-lite"},
            "tts": {"enabled": False, "base_url": "https://api.xiaomimimo.com/v1", "model": "mimo-v2.5-tts", "voice": "Chloe"},
            "practice": {
                "mixed_skills": ["reading", "spelling", "speaking"],
                "progressive_enabled": True,
                "unlock_rules": [
                    {"id": "reading-spelling", "from_skill": "reading", "target_skill": "spelling", "min_score": 60},
                    {"id": "spelling-speaking", "from_skill": "spelling", "target_skill": "speaking", "min_score": 10},
                ],
            },
        },
    )
    item_id = client.post("/api/items", json={
        "text": "orange", "item_type": "word", "meaning_zh": "橙子",
        "primary_skill": "reading", "practice_skills": ["reading", "spelling", "speaking"],
    }).json()["id"]

    started_at = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, memory_review_count = 1 WHERE id = ?",
            (started_at, item_id),
        )
        conn.execute("UPDATE item_skill_states SET review_count = 1 WHERE item_id = ?", (item_id,))
        conn.execute("UPDATE item_skill_states SET score = 9 WHERE item_id = ? AND skill = 'spelling'", (item_id,))

    skills_without_reading = {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}
    assert "speaking" not in skills_without_reading

    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'reading'", (item_id,))

    skills_with_all_prerequisites = {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}
    assert "speaking" not in skills_with_all_prerequisites
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 10 WHERE item_id = ? AND skill = 'spelling'", (item_id,))
    assert "speaking" in {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}


def test_first_practice_schedules_the_next_study_day_without_stability_scores(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    reading = next(task for task in tasks if task["task_type"] == "reading_choice")

    first = client.post(f"/api/practice/{reading['id']}/submit", json={"user_answer": "方法；接近"}).json()
    assert first["is_correct"] is True
    assert first["review_interval_days"] == 1
    assert first["next_review_at"]
    assert "interval_qualified" not in first
