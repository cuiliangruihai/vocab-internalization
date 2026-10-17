from __future__ import annotations

import pytest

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


@pytest.mark.parametrize("collection_kind", ["wordbook", "video"])
def test_collection_mastery_counts_skills_within_collection_and_user(tmp_path, monkeypatch, collection_kind):
    from api import deps
    from api.schemas import SKILLS

    client = fresh_app(tmp_path, monkeypatch)
    terms = ["apple", "banana", "according to", "ache achieve"]
    if collection_kind == "video":
        response = client.post("/api/learning/videos/import", json={
            "video_id": "skill-progress-video", "title": "分项能力视频", "items": [
                {"text": term, "meaning_zh": "测试释义", "sentence": term, "start_seconds": index}
                for index, term in enumerate(terms)
            ],
        })
        assert response.status_code == 201
        set_id = response.json()["learning_set"]["id"]
        query = {"learning_set_id": set_id, "activity_only": True}
        items = response.json()["items"]
    else:
        query = {"book_id": "cet4-6", "activity_only": True}
        items = [client.post("/api/items", json={"text": term, "item_type": "word", "meaning_zh": "测试释义"}).json() for term in terms]

    outside = client.post("/api/items", json={"text": "outside collection", "item_type": "phrase", "meaning_zh": "集合外"}).json()
    foreign_auth = client.post("/api/auth/register", json={
        "email": "another-learner@example.test", "password": "test-password",
    }).json()
    foreign_headers = {"Authorization": f"Bearer {foreign_auth['access_token']}"}
    foreign_item = client.post("/api/items", headers=foreign_headers, json={
        "text": "apple", "item_type": "word", "meaning_zh": "另一位学习者",
    }).json()
    with deps.connect() as conn:
        for item in [*items, outside, foreign_item]:
            conn.execute("UPDATE item_skill_states SET score = 100 WHERE item_id = ?", (item["id"],))
        for item, scores in zip(items[:2], [(80, 79, 79, 80, 0), (79, 80, 0, 80, 81)]):
            for skill, score in zip(SKILLS, scores):
                conn.execute("UPDATE item_skill_states SET score = ? WHERE item_id = ? AND skill = ?",
                             (score, item["id"], skill))
        conn.execute("UPDATE learning_items SET status = 'archived' WHERE id = ?", (items[2]["id"],))
        conn.execute("UPDATE learning_items SET priority = 'skip' WHERE id = ?", (items[3]["id"],))

    response = client.get("/api/stats", params=query)
    assert response.status_code == 200
    data = response.json()
    collection = data["learning_set"] if collection_kind == "video" else data["word_book"]
    total = collection["total_entries"] if collection_kind == "video" else collection["total_words"]
    assert total == (8 if collection_kind == "wordbook" else 4)
    assert collection["matched_items"] == 4
    assert collection["mastered_items"] == 1
    assert collection["skill_mastery"] == {
        "counts": {"reading": 1, "listening": 1, "spelling": 0, "speaking": 2, "usage": 1},
        "threshold": 80,
    }
    assert data["skill_mastery"]["total_items"] == 3
    if collection_kind == "video":
        assert client.get("/api/stats", params=query, headers=foreign_headers).status_code == 404
