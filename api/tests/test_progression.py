from __future__ import annotations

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
        json={"text": "banana", "item_type": "word", "meaning_zh": "香蕉"},
    ).json()["id"]

    locked = client.get("/api/practice/today").json()
    assert "spelling" not in {task["skill"] for task in locked["tasks"]}
    assert "listening" not in {task["skill"] for task in locked["tasks"]}
    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 0
    assert client.get("/api/practice/today?skill=listening").json()["review_count"] == 0

    from api import deps
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'reading'",
            (item_id,),
        )
        conn.execute(
            "UPDATE item_skill_states SET score = 50 WHERE item_id = ? AND skill = 'speaking'",
            (item_id,),
        )

    assert client.get("/api/practice/today?skill=spelling").json()["review_count"] == 1
    assert client.get("/api/practice/today?skill=listening").json()["review_count"] == 1


def test_progressive_practice_uses_custom_unlock_rules(tmp_path, monkeypatch):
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
                "unlock_rules": [
                    {"id": "r-s", "from_skill": "reading", "target_skill": "spelling", "min_score": 40},
                    {"id": "r-p", "from_skill": "reading", "target_skill": "speaking", "min_score": 40},
                    {"id": "p-l", "from_skill": "speaking", "target_skill": "listening", "min_score": 80},
                ],
            },
        },
    )
    item_id = client.post(
        "/api/items",
        json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"},
    ).json()["id"]

    locked = client.get("/api/practice/today").json()
    assert "spelling" not in {task["skill"] for task in locked["tasks"]}
    assert "speaking" not in {task["skill"] for task in locked["tasks"]}

    from api import deps
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 40 WHERE item_id = ? AND skill = 'reading'", (item_id,))

    unlocked = client.get("/api/practice/today").json()
    skills = {task["skill"] for task in unlocked["tasks"]}
    assert {"spelling", "speaking"}.issubset(skills)
    assert "listening" not in skills


def test_progressive_practice_requires_all_direct_and_upstream_rules(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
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
    item_id = client.post("/api/items", json={"text": "orange", "item_type": "word", "meaning_zh": "橙子"}).json()["id"]

    from api import deps
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 10 WHERE item_id = ? AND skill = 'spelling'", (item_id,))

    skills_without_reading = {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}
    assert "speaking" not in skills_without_reading

    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 60 WHERE item_id = ? AND skill = 'reading'", (item_id,))

    skills_with_all_prerequisites = {task["skill"] for task in client.get("/api/practice/today").json()["tasks"]}
    assert "speaking" in skills_with_all_prerequisites


def test_stability_only_increases_after_due_interval(tmp_path, monkeypatch):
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
    assert first["interval_qualified"] is False
    assert first["stability_change"] == 0
    assert first["new_stability_level"] == 0

    from api import deps

    with deps.connect() as conn:
        conn.execute(
            """
            UPDATE item_skill_states
            SET next_review_at = '2000-01-01T00:00:00+00:00',
                last_reviewed_at = '1999-12-31T00:00:00+00:00'
            WHERE item_id = ? AND skill = 'reading'
            """,
            (item_id,),
        )
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    reading = next(task for task in tasks if task["task_type"] == "reading_choice")
    second = client.post(f"/api/practice/{reading['id']}/submit", json={"user_answer": "方法；接近"}).json()

    assert second["interval_qualified"] is True
    assert second["stability_change"] == 1
    assert second["new_stability_level"] == 1
