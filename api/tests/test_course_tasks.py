from datetime import date, datetime, timezone

import pytest

from api import deps
from api.services import course_tasks
from api.services.study_calendar import study_day
from api.tests.helpers import fresh_app


def _answers():
    return {card["id"]: card["answer"] for course in course_tasks.catalog() for lesson in course["lessons"] for card in lesson["cards"]}


@pytest.mark.parametrize("course_id,lesson_id", [
    ("morphology", "prefix-un"),
    ("phonics", "long-a-spellings"),
    ("phonetic-chart", "chart"),
])
def test_lessons_become_individually_graded_cards_with_persisted_retry_and_completion(tmp_path, monkeypatch, course_id, lesson_id):
    client = fresh_app(tmp_path, monkeypatch)
    payload = {"course_id": course_id, "lesson_id": lesson_id}
    added = client.post("/api/learning/course-tasks", json=payload)
    assert added.status_code == 201, added.text
    lesson = added.json()
    assert lesson["card_count"] > 1
    assert client.post("/api/learning/course-tasks", json=payload).json()["id"] == lesson["id"]
    session = client.post("/api/learning/course-tasks/practice", json={}).json()
    tasks = session["tasks"]
    assert len(tasks) == lesson["card_count"]
    assert all("answer" not in task and "explanation" not in task for task in tasks)
    answers = _answers()
    first = tasks[0]
    wrong = next(option for option in first["options"] if option != answers[first["card_id"]])
    failed = client.post(f"/api/learning/course-tasks/practice/{first['id']}/submit", json={"user_answer": wrong}).json()
    assert not failed["correct"]
    assert failed["explanation"] and failed["examples"]
    assert failed["progress"]["completed_card_count"] == 0
    resumed = client.post("/api/learning/course-tasks/practice", json={}).json()
    assert [task["id"] for task in resumed["tasks"]] == [task["id"] for task in tasks]
    for index, task in enumerate(tasks):
        response = client.post(f"/api/learning/course-tasks/practice/{task['id']}/submit", json={"user_answer": answers[task["card_id"]]})
        assert response.status_code == 200, response.text
        assert response.json()["correct"]
        assert response.json()["progress"]["completed_card_count"] == index + 1
    assert client.post(f"/api/learning/course-tasks/practice/{first['id']}/submit", json={"user_answer": answers[first["card_id"]]}).status_code == 409
    for include_tasks in (True, False):
        today = client.get("/api/practice/today", params={"include_tasks": include_tasks}).json()
        assert today["course_tasks"]["pending_card_count"] == 0
        assert today["course_tasks"]["completed"] == 1
        assert today["review_count"] == 0 and today["tasks"] == []
    with deps.connect() as conn:
        assert conn.execute("SELECT attempt_count FROM course_card_tasks WHERE id = ?", (first["id"],)).fetchone()[0] == 2
        assert conn.execute("SELECT COUNT(*) FROM course_card_progress").fetchone()[0] == len(tasks)
    assert client.post(f"/api/learning/course-tasks/{lesson['id']}/complete").status_code in (404, 405)


def test_offline_practice_materials_are_opt_in_and_limited_to_current_session(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    standard = client.post("/api/learning/course-tasks/practice", json={"course_id": "morphology"}).json()
    assert standard["tasks"]
    assert all("correct_answer" not in task and "explanation" not in task for task in standard["tasks"])

    offline = client.post(
        "/api/learning/course-tasks/practice",
        json={"course_id": "morphology", "include_offline_materials": True},
    ).json()
    assert [task["id"] for task in offline["tasks"]] == [task["id"] for task in standard["tasks"]]
    cards = {card["id"]: card for course in course_tasks.catalog() for lesson in course["lessons"] for card in lesson["cards"]}
    for task in offline["tasks"]:
        card = cards[task["card_id"]]
        assert task["correct_answer"] == card["answer"]
        assert task["explanation"] == card["explanation"]
        assert task["examples"] == card["examples"]


def test_course_card_answers_and_removal_are_tenant_scoped(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    registered = client.post("/api/auth/register", json={"email": "course-owner@example.com", "password": "password123"}).json()
    headers = {"Authorization": f"Bearer {registered['access_token']}"}
    lesson = client.post("/api/learning/course-tasks", headers=headers, json={"course_id": "phonics", "lesson_id": "short-a-cvc"}).json()
    session = client.post("/api/learning/course-tasks/practice", headers=headers, json={}).json()
    task = session["tasks"][0]
    answer = {"user_answer": _answers()[task["card_id"]]}
    assert client.post(f"/api/learning/course-tasks/practice/{task['id']}/submit", json=answer).status_code == 404
    assert client.delete(f"/api/learning/course-tasks/{lesson['id']}").status_code == 404
    assert client.get("/api/learning/course-tasks").json()["total_card_count"] == 0
    assert client.post(f"/api/learning/course-tasks/practice/{task['id']}/submit", headers=headers, json=answer).status_code == 200
    assert client.delete(f"/api/learning/course-tasks/{lesson['id']}", headers=headers).status_code == 409


def test_new_card_selection_follows_course_order_and_completed_cards_return_when_due(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    before = datetime(2026, 10, 17, 19, 59, tzinfo=timezone.utc)
    after = datetime(2026, 10, 17, 20, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(course_tasks, "study_day", lambda: study_day(before))
    first = client.post("/api/learning/course-tasks/practice", json={"course_id": "morphology"}).json()
    assert {task["lesson_id"] for task in first["tasks"]} == {"prefix-un"}
    answers = _answers()
    for task in first["tasks"]:
        assert client.post(f"/api/learning/course-tasks/practice/{task['id']}/submit", json={"user_answer": answers[task["card_id"]]}).status_code == 200
    assert client.post("/api/learning/course-tasks/practice", json={}).json()["tasks"] == []
    next_lesson = client.post("/api/learning/course-tasks/practice", json={"course_id": "morphology"}).json()
    assert {task["lesson_id"] for task in next_lesson["tasks"]} == {"prefix-re"}
    monkeypatch.setattr(course_tasks, "study_day", lambda: study_day(after))
    assert course_tasks.study_day() == date(2026, 10, 18)
    summary = client.get("/api/learning/course-tasks").json()
    assert summary["pending_card_count"] == len(first["tasks"])
    reviewed = client.post("/api/learning/course-tasks/practice", json={}).json()["tasks"]
    assert {task["card_id"] for task in reviewed} == {task["card_id"] for task in first["tasks"]}
    assert all(not task["is_new"] for task in reviewed)
    assert client.post(f"/api/learning/course-tasks/practice/{first['tasks'][0]['id']}/submit", json={"user_answer": "__unknown__"}).status_code == 404
    task = reviewed[0]
    client.post(f"/api/learning/course-tasks/practice/{task['id']}/submit", json={"user_answer": answers[task["card_id"]]})
    with deps.connect() as conn:
        row = conn.execute("SELECT correct_count, review_date FROM course_card_progress WHERE card_id = ?", (task["card_id"],)).fetchone()
        assert row["correct_count"] == 2 and row["review_date"] == "2026-10-21"


@pytest.mark.parametrize("payload,status", [
    ({"course_id": "unknown", "lesson_id": "chart"}, 422),
    ({"course_id": "morphology", "lesson_id": "chart"}, 404),
    ({"course_id": "phonics", "lesson_id": "not-a-lesson"}, 404),
    ({"course_id": "phonics", "lesson_id": ""}, 422),
])
def test_course_cards_reject_unknown_lessons(tmp_path, monkeypatch, payload, status):
    client = fresh_app(tmp_path, monkeypatch)
    assert client.post("/api/learning/course-tasks", json=payload).status_code == status
    assert client.get("/api/learning/course-tasks").json()["total_card_count"] == 0


def test_course_catalog_has_unique_small_cards_and_unambiguous_answer_values():
    cards = [card for course in course_tasks.catalog() for lesson in course["lessons"] for card in lesson["cards"]]
    assert len(cards) > 100
    assert len({card["id"] for card in cards}) == len(cards)
    for card in cards:
        assert 2 <= len(card["options"]) <= 4
        assert len(set(card["options"])) == len(card["options"])
        assert card["options"].count(card["answer"]) == 1
        assert card["prompt"].strip() and card["explanation"].strip() and card["examples"]


def test_reference_lessons_do_not_generate_memory_tasks_and_retired_cards_do_not_block_practice(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    response = client.post("/api/learning/course-tasks", json={"course_id": "morphology", "lesson_id": "morphology-foundations"})
    assert response.status_code == 409
    session = client.post("/api/learning/course-tasks/practice", json={"course_id": "morphology"}).json()
    assert {task["lesson_id"] for task in session["tasks"]} == {"prefix-un"}
    parent = session["progress"]["tasks"][0]
    with deps.connect() as conn:
        conn.execute("INSERT INTO course_card_tasks(id,lesson_task_id,card_id) VALUES(?,?,?)", ("retired-card", parent["id"], "morphology/morphology-foundations/morpheme"))
    summary = client.get("/api/learning/course-tasks").json()
    assert summary["pending_card_count"] == len(session["tasks"])
    assert summary["lesson_card_counts"]["morphology"]["morphology-foundations"] == 0
    resumed = client.post("/api/learning/course-tasks/practice", json={}).json()
    assert len(resumed["tasks"]) == len(session["tasks"])
    assert all(task["is_new"] and task["study_hint"] for task in resumed["tasks"])
