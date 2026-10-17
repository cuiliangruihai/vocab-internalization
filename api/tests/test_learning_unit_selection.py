from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from api import deps
from api.services import learning_progress
from api.services.learning_unit_selection import LearningUnitSelection
from api.services.study_calendar import study_day, study_day_start
from api.tests.helpers import fresh_app


def _assert_summary_matches_queue(client):
    # Starting practice changes started/queued progress; compare both read
    # paths after that authorized write has completed.
    assert client.get("/api/practice/today").status_code == 200
    queue_response = client.get("/api/practice/today")
    assert queue_response.status_code == 200
    queue = queue_response.json()
    with deps.connect() as conn:
        tasks_before = conn.execute("SELECT COUNT(*) FROM practice_tasks").fetchone()[0]
    summary_response = client.get("/api/practice/today?include_tasks=false")
    assert summary_response.status_code == 200
    summary = summary_response.json()
    assert summary["tasks"] == []
    assert {key: value for key, value in summary.items() if key != "tasks"} == {
        key: value for key, value in queue.items() if key != "tasks"
    }
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM practice_tasks").fetchone()[0] == tasks_before
    return queue["tasks"]


@pytest.mark.parametrize("source", ["video", "review", "reading_mastered"])
def test_summary_and_practice_share_selection_through_retry_and_partial_completion(tmp_path, monkeypatch, source):
    client = fresh_app(tmp_path, monkeypatch)
    if source == "video":
        imported = client.post("/api/learning/videos/import", json={
            "video_id": "selection-video", "title": "Selection video",
            "items": [{"text": "clear signal", "meaning_zh": "清晰信号",
                       "sentence": "We got a clear signal.", "start_seconds": 3.0}],
        })
        assert imported.status_code == 201
        learning_set = imported.json()["learning_set"]
        client.put("/api/learning/settings", json={
            "selected_learning_set_ids": [learning_set["id"]], "daily_new_limit": 2,
        })
        expected_skills = ["listening", "speaking"]
    else:
        created = client.post("/api/items", json={
            "text": "selection example", "item_type": "phrase", "meaning_zh": "选择示例",
            "primary_skill": "reading", "practice_skills": ["reading", "listening"],
        })
        assert created.status_code == 201
        item_id = created.json()["id"]
        with deps.connect() as conn:
            if source == "review":
                previous_day = study_day(datetime.now(timezone.utc)) - timedelta(days=2)
                conn.execute(
                    "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
                    (study_day_start(previous_day).isoformat(), item_id),
                )
                conn.execute(
                    """UPDATE item_skill_states SET score = 20, review_count = 1, next_review_at = ?
                       WHERE item_id = ? AND skill IN ('reading', 'listening')""",
                    (study_day_start(previous_day + timedelta(days=1)).isoformat(), item_id),
                )
                expected_skills = ["reading", "listening"]
            else:
                conn.execute(
                    "UPDATE item_skill_states SET score = 80 WHERE item_id = ? AND skill = 'reading'",
                    (item_id,),
                )
                expected_skills = ["listening"]

    initial_tasks = _assert_summary_matches_queue(client)
    assert [task["skill"] for task in initial_tasks] == expected_skills
    first_task = initial_tasks[0]
    wrong = client.post(f"/api/practice/{first_task['id']}/submit", json={"user_answer": "__unknown__"})
    assert wrong.status_code == 200
    assert wrong.json()["retry_required"] is True
    retried_tasks = _assert_summary_matches_queue(client)
    assert [task["skill"] for task in retried_tasks] == expected_skills
    retry = next(task for task in retried_tasks if task["id"] == wrong.json()["retry_task_id"])
    correct = client.post(f"/api/practice/{retry['id']}/submit", json={"user_answer": retry["correct_answer"]})
    assert correct.status_code == 200
    assert correct.json()["unit_complete"] is True
    remaining = _assert_summary_matches_queue(client)
    assert [task["skill"] for task in remaining] == expected_skills[1:]


def test_selection_batches_its_reads_and_keeps_a_read_only_snapshot(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    # Cross the bind-variable batch size; selection must still issue a bounded
    # number of reads, even when every item's rule needs another ability.
    count = 501
    with deps.connect() as conn:
        conn.executemany(
            """INSERT INTO learning_items
               (id, text, normalized_text, item_type, meaning_zh, primary_skill, practice_skills)
               VALUES (?, ?, ?, 'word', '合成释义', 'reading', '["reading", "listening"]')""",
            [(f"selection-{index}", f"term-{index}", f"term-{index}") for index in range(count)],
        )
        conn.executemany(
            """INSERT INTO item_skill_states (id, item_id, skill, score)
               VALUES (?, ?, 'reading', 80)""",
            [(f"selection-state-{index}", f"selection-{index}") for index in range(count)],
        )
        items = [dict(row) for row in conn.execute("SELECT * FROM learning_items ORDER BY id")]
        statements = []
        conn.set_trace_callback(statements.append)
        changes_before = conn.total_changes
        selection = LearningUnitSelection(conn, items)
        assert all(selection.forms_for(item, "new") == ["listening"] for item in items)
        assert all(selection.forms_for(item, "new", planned_skills=["reading"]) == [] for item in items)
        assert conn.total_changes == changes_before
        reads = [statement for statement in statements if statement.lstrip().upper().startswith("SELECT")]
        assert len(reads) <= 9
        conn.set_trace_callback(None)

        conn.execute("UPDATE item_skill_states SET score = 0 WHERE item_id = ?", (items[0]["id"],))
        assert selection.forms_for(items[0], "new") == ["listening"]
        assert LearningUnitSelection(conn, [items[0]]).forms_for(items[0], "new") == ["reading"]


@pytest.mark.parametrize("timestamp_format", ["iso", "sqlite"])
def test_frozen_clock_does_not_make_future_review_abilities_due(tmp_path, monkeypatch, timestamp_format):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post("/api/items", json={
        "text": "future ability", "item_type": "phrase", "meaning_zh": "未来能力",
        "primary_skill": "reading", "practice_skills": ["reading", "listening"],
    })
    assert created.status_code == 201
    item_id = created.json()["id"]
    operation_time = datetime(2026, 10, 17, 6, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(learning_progress, "current_time", lambda now=None: operation_time)

    def timestamp(value):
        return value.isoformat() if timestamp_format == "iso" else value.strftime("%Y-%m-%d %H:%M:%S")

    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
            (timestamp(operation_time - timedelta(days=3)), item_id),
        )
        for skill, offset in (("reading", -1), ("listening", 1)):
            conn.execute(
                """UPDATE item_skill_states SET review_count = 1, next_review_at = ?
                   WHERE item_id = ? AND skill = ?""",
                (timestamp(operation_time + timedelta(days=offset)), item_id, skill),
            )
        item = dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone())
        selection = LearningUnitSelection(conn, [item])
        assert selection.forms_for(item, "review") == ["reading"]


    # Keep the due reading ability outside the plan first. Progress and the
    # summary must count it once, without treating tomorrow's listening as due.
    assert client.put("/api/learning/settings", json={"daily_review_limit": 0}).status_code == 200
    plan = client.get("/api/learning/plan").json()
    assert plan["review_items"] == []
    assert plan["overdue_review_count"] == 1
    summary = client.get("/api/practice/today?include_tasks=false").json()
    assert summary["review_count"] == 0
    assert summary["overdue_review_count"] == 1
    assert client.get("/api/learning/progress").json()["overdue_review_count"] == 1

    # With room in the plan, its decorated due abilities must use the same
    # eligibility rule as the summary's unscheduled-review count.
    assert client.put("/api/learning/settings", json={"daily_review_limit": 1}).status_code == 200
    plan = client.get("/api/learning/plan").json()
    assert len(plan["review_items"]) == 1
    assert plan["review_items"][0]["due_skills"] == ["reading"]
    assert plan["overdue_review_count"] == 0
    summary = client.get("/api/practice/today?include_tasks=false").json()
    assert summary["review_count"] == 1
    assert summary["skill_counts"]["listening"] == 0
    assert summary["overdue_review_count"] == 0
    assert client.get("/api/learning/progress").json()["overdue_review_count"] == 0

    with deps.connect() as conn:
        conn.execute("UPDATE learning_items SET started_at = NULL WHERE id = ?", (item_id,))
        unstarted = dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (item_id,)).fetchone())
        assert LearningUnitSelection(conn, [unstarted]).due_skills_for(unstarted) == []
