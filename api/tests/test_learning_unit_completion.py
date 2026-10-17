from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from api import deps
from api.schemas import SubmitPractice
from api.services import practice_submission
from api.services.study_calendar import study_day, study_day_start
from api.tests.helpers import fresh_app


def _start(client, skills=None):
    skills = skills or ["reading"]
    response = client.post("/api/items", json={
        "text": "complete-unit", "meaning_zh": "完成学习单位", "item_type": "word",
        "primary_skill": skills[0], "practice_skills": skills,
    })
    assert response.status_code == 201
    item = response.json()
    if len(skills) > 1:
        with deps.connect() as conn:
            due_at = study_day_start(study_day(datetime.now(timezone.utc)) - timedelta(days=1)).isoformat()
            conn.execute(
                "UPDATE learning_items SET started_at = ?, memory_review_count = 1, status = 'learning' WHERE id = ?",
                (due_at, item["id"]),
            )
            conn.execute(
                "UPDATE item_skill_states SET review_count = 1, score = 40, next_review_at = ? WHERE item_id = ?",
                (due_at, item["id"]),
            )
    response = client.post(f"/api/items/{item['id']}/practice")
    assert response.status_code == 201
    return item, response.json()["tasks"]


def _submit(conn, task, answer=None):
    return practice_submission.submit_practice(
        conn, task["id"], SubmitPractice(user_answer=task["correct_answer"] if answer is None else answer)
    )


@pytest.mark.parametrize("invalidate", ["date", "inactive", "ability"])
def test_submission_rejects_an_ineligible_plan_without_recording_evidence(tmp_path, monkeypatch, invalidate):
    client = fresh_app(tmp_path, monkeypatch)
    item, tasks = _start(client)
    task = tasks[0]
    with deps.connect() as conn:
        if invalidate == "date":
            conn.execute("UPDATE learning_daily_plan_tasks SET plan_date = '2000-01-01' WHERE task_id = ?", (task["id"],))
        elif invalidate == "inactive":
            conn.execute("UPDATE learning_daily_plan_items SET is_active = 0 WHERE item_id = ?", (item["id"],))
        else:
            conn.execute("UPDATE learning_daily_plan_items SET planned_skills = '[]' WHERE item_id = ?", (item["id"],))
        changes_before = conn.total_changes
        with pytest.raises(practice_submission.PracticeTaskNotScheduledError):
            _submit(conn, task)
        assert conn.total_changes == changes_before
        assert conn.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 0
        assert conn.execute("SELECT status FROM practice_tasks WHERE id = ?", (task["id"],)).fetchone()[0] == "pending"

    response = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    assert response.status_code == 409
    assert response.json()["detail"] == "练习任务已不在今日计划中"


def test_submission_keeps_missing_completed_and_skill_state_error_mapping(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    _, tasks = _start(client)
    task = tasks[0]
    missing = client.post("/api/practice/missing/submit", json={"user_answer": "answer"})
    assert (missing.status_code, missing.json()["detail"]) == (404, "练习任务不存在")
    with deps.connect() as conn:
        state = dict(conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? AND skill = ?", (task["item_id"], task["skill"])).fetchone())
        conn.execute("DELETE FROM item_skill_states WHERE id = ?", (state["id"],))
    missing_state = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    assert (missing_state.status_code, missing_state.json()["detail"]) == (400, "能力维度不存在")
    with deps.connect() as conn:
        conn.execute("INSERT INTO item_skill_states (id, item_id, skill) VALUES (?, ?, ?)", (state["id"], task["item_id"], task["skill"]))
        _submit(conn, task)
        with pytest.raises(practice_submission.PracticeTaskAlreadyCompletedError):
            _submit(conn, task)
    repeated = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    assert (repeated.status_code, repeated.json()["detail"]) == (409, "练习任务已经提交")


@pytest.mark.parametrize("bound", [True, False])
def test_retry_stays_in_its_original_plan_and_completes_only_after_success(tmp_path, monkeypatch, bound):
    client = fresh_app(tmp_path, monkeypatch)
    item, tasks = _start(client)
    task = tasks[0]
    with deps.connect() as conn:
        if not bound:
            conn.execute("DELETE FROM learning_daily_plan_tasks WHERE task_id = ?", (task["id"],))
        original_binding = conn.execute("SELECT user_scope, plan_date FROM learning_daily_plan_tasks WHERE task_id = ?", (task["id"],)).fetchone()
        failed = _submit(conn, task, "wrong")
        assert failed["retry_required"] is True
        assert failed["unit_complete"] is False
        assert failed["unit_result"] is None
        assert conn.execute("SELECT review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (item["id"],)).fetchone()[0] == 0
        retry_binding = conn.execute("SELECT user_scope, plan_date FROM learning_daily_plan_tasks WHERE task_id = ?", (failed["retry_task_id"],)).fetchone()
        assert (tuple(retry_binding) if retry_binding else None) == (tuple(original_binding) if original_binding else None)
        retry = dict(conn.execute("SELECT * FROM practice_tasks WHERE id = ?", (failed["retry_task_id"],)).fetchone())
        repeated_failure = _submit(conn, retry, "wrong again")
        assert repeated_failure["score_change"] == 0
        final_retry = dict(conn.execute("SELECT * FROM practice_tasks WHERE id = ?", (repeated_failure["retry_task_id"],)).fetchone())
        completed = _submit(conn, final_retry)
        assert completed["unit_complete"] is True
        assert completed["unit_result"] == "success"
        assert completed["retry_required"] is False
        assert conn.execute("SELECT review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (item["id"],)).fetchone()[0] == 1
        assert conn.execute("SELECT memory_review_count FROM learning_items WHERE id = ?", (item["id"],)).fetchone()[0] == 1


def test_completion_ignores_other_days_and_finishes_abilities_independently(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item, tasks = _start(client, ["reading", "spelling"])
    reading = next(task for task in tasks if task["skill"] == "reading")
    spelling = next(task for task in tasks if task["skill"] == "spelling")
    with deps.connect() as conn:
        old_task_id = str(uuid4())
        conn.execute(
            """INSERT INTO practice_tasks (id, item_id, skill, task_type, prompt, correct_answer)
               VALUES (?, ?, 'reading', 'reading_choice', 'old task', 'old answer')""", (old_task_id, item["id"]),
        )
        conn.execute("INSERT INTO learning_daily_plan_tasks (task_id, user_scope, plan_date) VALUES (?, 'anonymous', '2000-01-01')", (old_task_id,))
        failed_spelling = _submit(conn, spelling, "wrong spelling")
        reading_result = _submit(conn, reading)
        assert reading_result["unit_complete"] is True
        assert reading_result["unit_result"] == "success"
        states = {row["skill"]: dict(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id = ?", (item["id"],))}
        assert states["reading"]["review_count"] == 2
        assert states["spelling"]["review_count"] == 1
        assert conn.execute("SELECT memory_review_count FROM learning_items WHERE id = ?", (item["id"],)).fetchone()[0] == 1
        retry = dict(conn.execute("SELECT * FROM practice_tasks WHERE id = ?", (failed_spelling["retry_task_id"],)).fetchone())
        assert _submit(conn, retry)["unit_complete"] is True
        assert conn.execute("SELECT memory_review_count FROM learning_items WHERE id = ?", (item["id"],)).fetchone()[0] == 2
        assert conn.execute("SELECT status FROM practice_tasks WHERE id = ?", (old_task_id,)).fetchone()[0] == "pending"
