from __future__ import annotations

from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier

from api import deps
from api.services import study_calendar, daily_plan
from api.tests.helpers import fresh_app


def _add_due_reviews(client, count: int):
    added = client.post(
        "/api/learning/batch",
        json={
            "items": [
                {"text": f"due-review-{index}", "meaning_zh": f"到期复习{index}"}
                for index in range(count)
            ]
        },
    )
    assert added.status_code == 201
    from api.services.study_calendar import study_day, study_day_start

    today = study_day(datetime.now(timezone.utc))
    started_at = study_day_start(today - timedelta(days=2)).isoformat()
    due_at = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    with deps.connect() as conn:
        for item in added.json()["items"]:
            conn.execute(
                "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
                (started_at, item["id"]),
            )
            conn.execute(
                """UPDATE item_skill_states
                   SET review_count = 1, next_review_at = ?
                   WHERE item_id = ? AND skill = 'reading'""",
                (due_at, item["id"]),
            )
    return added.json()["items"]


def test_concurrent_plan_reads_serialize_sqlite_updates(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    start_together = Barrier(2)

    def read_plan():
        with deps.connect() as conn:
            start_together.wait(timeout=5)
            return daily_plan.get_plan(conn, None)

    with ThreadPoolExecutor(max_workers=2) as executor:
        plans = list(executor.map(lambda _: read_plan(), range(2)))

    assert [plan["new_item_count"] for plan in plans] == [0, 0]
    assert [plan["review_item_count"] for plan in plans] == [0, 0]


def test_daily_new_and_review_quantities_are_independent_and_do_not_top_up(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    updated = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 3, "daily_review_limit": 2},
    )
    assert updated.status_code == 200
    client.post(
        "/api/learning/batch",
        json={
            "items": [
                {"text": f"new-independent-{index}", "meaning_zh": f"新学{index}"}
                for index in range(5)
            ]
        },
    )
    _add_due_reviews(client, 4)

    plan = client.get("/api/learning/plan").json()

    assert len(plan["new_items"]) == 3
    assert len(plan["review_items"]) == 2
    assert plan["overdue_review_count"] == 2
    assert plan["settings"]["daily_new_limit"] == 3
    assert plan["settings"]["daily_review_limit"] == 2


def test_settings_immediately_rebuild_today_and_preserve_completed_new_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 1, "daily_review_limit": 0})
    added = client.post(
        "/api/learning/batch",
        json={
            "items": [
                {"text": f"change-count-{index}", "meaning_zh": f"调整数量{index}"}
                for index in range(4)
            ]
        },
    ).json()
    initial = client.get("/api/learning/plan").json()
    assert len(initial["new_items"]) == 1
    completed_id = initial["new_items"][0]["id"]
    tasks = client.get("/api/practice/today").json()["tasks"]
    completed_tasks = [task for task in tasks if task["item_id"] == completed_id]
    assert completed_tasks
    for task in completed_tasks:
        assert client.post(
            f"/api/practice/{task['id']}/submit",
            json={"user_answer": task["correct_answer"]},
        ).status_code == 200

    expanded = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 3, "daily_review_limit": 0},
    )
    expanded_plan = client.get("/api/learning/plan").json()
    assert expanded.status_code == 200
    assert len(expanded_plan["new_items"]) == 3
    assert completed_id in {item["id"] for item in expanded_plan["new_items"]}

    reduced = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 0, "daily_review_limit": 0},
    )
    reduced_plan = client.get("/api/learning/plan").json()
    assert reduced.status_code == 200
    assert [item["id"] for item in reduced_plan["new_items"]] == [completed_id]
    assert reduced_plan["new_item_count"] == 1
    assert len(added["items"]) == 4
    assert client.put(
        "/api/learning/plan",
        json={"new_item_ids": [completed_id]},
    ).status_code == 200


def test_one_time_action_adds_every_unscheduled_due_review_and_is_idempotent(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 0, "daily_review_limit": 1})
    due_items = _add_due_reviews(client, 3)

    regular = client.get("/api/learning/plan").json()
    assert len(regular["review_items"]) == 1
    assert regular["overdue_review_count"] == 2

    added = client.post("/api/learning/plan/add-unscheduled-reviews")

    assert added.status_code == 200
    result = added.json()
    assert result["added_review_count"] == 2
    plan = result["plan"]
    assert len(plan["review_items"]) == 3
    assert {item["id"] for item in plan["review_items"]} == {item["id"] for item in due_items}
    assert sum(bool(item["is_extra"]) for item in plan["review_items"]) == 2
    assert plan["settings"]["daily_review_limit"] == 1
    assert plan["overdue_review_count"] == 0

    repeated = client.post("/api/learning/plan/add-unscheduled-reviews").json()
    assert repeated["added_review_count"] == 0
    assert len(repeated["plan"]["review_items"]) == 3


def test_review_candidate_lookup_uses_batched_queries(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    _add_due_reviews(client, 80)

    statements = []
    with deps.connect() as conn:
        conn.set_trace_callback(statements.append)
        candidates = daily_plan._review_candidates(conn, None, set(), study_calendar.current_time().isoformat())

    selects = [statement for statement in statements if statement.lstrip().upper().startswith("SELECT")]
    assert len(candidates) == 80
    assert len(selects) <= 10


def test_add_unscheduled_reviews_uses_bounded_queries_for_large_synthetic_plan(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_new_limit": 0, "daily_review_limit": 1})
    due_items = _add_due_reviews(client, 240)

    initial_plan = client.get("/api/learning/plan").json()
    assert len(initial_plan["review_items"]) == 1
    assert initial_plan["overdue_review_count"] == 239

    statements = []
    connect = deps.connect

    @contextmanager
    def traced_connect():
        with connect() as conn:
            conn.set_trace_callback(statements.append)
            yield conn

    monkeypatch.setattr(deps, "connect", traced_connect)
    response = client.post("/api/learning/plan/add-unscheduled-reviews")

    assert response.status_code == 200
    result = response.json()
    assert result["added_review_count"] == 239
    plan = result["plan"]
    assert len(plan["review_items"]) == 240
    assert {item["id"] for item in plan["review_items"]} == {item["id"] for item in due_items}
    assert sum(bool(item["is_extra"]) for item in plan["review_items"]) == 239
    assert plan["overdue_review_count"] == 0

    selects = [statement for statement in statements if statement.lstrip().upper().startswith("SELECT")]
    # Query volume should stay bounded as the review count grows; 120 leaves
    # room for setup and batched reads while catching any per-item regressions.
    assert len(selects) <= 120


def test_first_run_migrates_existing_counts_once_and_clears_today_overrides(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.get("/api/learning/settings")
    client.get("/api/learning/plan")
    from api import main

    with deps.connect() as conn:
        conn.execute(
            "ALTER TABLE learning_daily_plan_state ADD COLUMN extra_units INTEGER NOT NULL DEFAULT 0"
        )
        conn.execute("ALTER TABLE learning_daily_plan_state ADD COLUMN new_item_count INTEGER")
        conn.execute("ALTER TABLE learning_daily_plan_state ADD COLUMN review_item_count INTEGER")
        conn.execute(
            """UPDATE user_learning_settings
               SET daily_new_limit = 67, daily_review_limit = 134
               WHERE user_scope = 'anonymous'"""
        )
        conn.execute(
            """UPDATE learning_daily_plan_state
               SET extra_units = 10, new_item_count = 67, review_item_count = 200
               WHERE user_scope = 'anonymous' AND plan_date = date('now', '+4 hours')"""
        )
        conn.execute("DELETE FROM app_migrations WHERE name = 'independent_daily_learning_counts_v1'")

    main.init_db()

    settings = client.get("/api/learning/settings").json()
    assert settings["daily_new_limit"] == 10
    assert settings["daily_review_limit"] == 200
    with deps.connect() as conn:
        state = conn.execute(
            """SELECT extra_units, new_item_count, review_item_count
               FROM learning_daily_plan_state
               WHERE user_scope = 'anonymous' AND plan_date = date('now', '+4 hours')"""
        ).fetchone()
    assert tuple(state) == (0, None, None)
