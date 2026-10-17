from __future__ import annotations

from api.tests.helpers import fresh_app


def test_stats_returns_dashboard_sections(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "maintain motivation",
            "item_type": "collocation",
            "meaning_zh": "保持动力",
            "primary_skill": "spelling",
            "practice_skills": ["spelling", "reading"],
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")
    client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": "maintain motivation"})

    stats = client.get("/api/stats").json()

    assert stats["summary"]["total_items"] == 1
    assert stats["summary"]["total_results"] == 1
    assert stats["summary"]["accuracy_rate"] == 100
    assert stats["skill_stats"]
    assert "review_load" in stats
    assert "word_book" in stats
    assert len(stats["heatmap"]) == 365
    assert stats["heatmap"][-1]["count"] == 1
    assert stats["weak_items"][0]["text"] == "maintain motivation"
    assert stats["weak_items"][0]["average_score"] == 7.5
    assert stats["weak_items"][0]["weakest_skill"] == "reading"
    assert stats["weak_items"][0]["next_review_at"] is not None


def test_stats_activity_view_returns_only_dashboard_data(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "maintain motivation",
            "item_type": "collocation",
            "meaning_zh": "保持动力",
            "primary_skill": "spelling",
            "practice_skills": ["spelling"],
        },
    ).json()["id"]
    task = next(
        task for task in client.post(f"/api/items/{item_id}/practice").json()["tasks"]
        if task["task_type"] == "spelling_input"
    )
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": "maintain motivation"})

    activity = client.get("/api/stats?activity_only=true").json()

    assert set(activity) == {"word_book", "skill_mastery", "heatmap", "streak"}
    assert activity["skill_mastery"] == {
        "counts": {skill: 0 for skill in ("reading", "listening", "spelling", "speaking", "usage")},
        "total_items": 1,
        "threshold": 80,
    }
    assert len(activity["heatmap"]) == 183
    assert activity["heatmap"][-1]["count"] == 1


def test_stats_respects_cet4_6_practice_scope(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post("/api/items", json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"})
    client.post("/api/items", json={"text": "outside", "item_type": "word", "meaning_zh": "外部"})

    client.put(
        "/api/settings",
        json={
            "agent": {"enabled": False},
            "tts": {"enabled": False},
            "practice": {"item_scope": "cet4_6_only", "mixed_skills": ["reading"]},
        },
    )
    from datetime import datetime, timezone
    from api import deps
    from api.services.study_calendar import study_day, study_day_start
    with deps.connect() as conn:
        due_at = study_day_start(study_day(datetime.now(timezone.utc))).isoformat()
        conn.execute(
            """UPDATE learning_items SET started_at = ? WHERE text = 'apple'""",
            (due_at,),
        )
        conn.execute(
            """UPDATE item_skill_states SET review_count = 1, next_review_at = ?
               WHERE item_id = (SELECT id FROM learning_items WHERE text = 'apple')""",
            (due_at,),
        )

    scoped = client.get("/api/stats").json()
    assert scoped["summary"]["total_items"] == 1
    assert scoped["summary"]["due_today"] == 1
    assert scoped["review_load_by_skill"] == [{"skill": "reading", "due_count": 1}]
