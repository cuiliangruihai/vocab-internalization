from __future__ import annotations

import json
from datetime import datetime, timezone
from uuid import uuid4

from api import deps
from api.services import course_tasks, learning_sync
from api.tests.helpers import fresh_app


def _public_item(client, text="apple"):
    response = client.post("/api/items", json={
        "text": text,
        "meaning_zh": "测试释义",
        "item_type": "word",
        "primary_skill": "reading",
        "practice_skills": ["reading"],
    })
    assert response.status_code == 201, response.text
    return response.json()


def test_practice_outbox_contains_progress_reference_without_vocabulary_or_answer(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    task = tasks[0]
    response = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    assert response.status_code == 200, response.text

    with deps.connect() as conn:
        rows = conn.execute("SELECT event_type, payload FROM learning_sync_outbox WHERE synced_at IS NULL").fetchall()
        assert len(rows) == 1
        assert rows[0]["event_type"] == "practice.result.v1"
        payload = json.loads(rows[0]["payload"])
        assert payload["catalog_id"] == "cet4-6"
        assert len(payload["item_ref"]) == 64
        assert "apple" not in rows[0]["payload"]
        assert task["correct_answer"] not in rows[0]["payload"]
        assert payload["states"][0]["skill"] == "reading"


def test_custom_item_practice_stays_local(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client, text="private custom expression")
    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    task = tasks[0]
    response = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    assert response.status_code == 200
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_sync_outbox").fetchone()[0] == 0
        assert learning_sync.preview(conn)["local_only_items"] == 1


def test_public_self_report_is_queued_without_vocabulary_text(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    response = client.post(f"/api/items/{item['id']}/skills/reading/boost")
    assert response.status_code == 200, response.text

    with deps.connect() as conn:
        row = conn.execute("SELECT event_type, payload FROM learning_sync_outbox").fetchone()
        assert row["event_type"] == "progress.delta.v1"
        payload = json.loads(row["payload"])
        assert payload["catalog_id"] == "cet4-6"
        assert payload["states"][0]["skill"] == "reading"
        assert payload["states"][0]["score_delta"] == 8
        assert "apple" not in row["payload"]


def test_custom_item_self_report_stays_local(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client, text="private custom expression")
    response = client.post(f"/api/items/{item['id']}/skills/reading/boost")
    assert response.status_code == 200
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_sync_outbox").fetchone()[0] == 0


def test_course_progress_outbox_does_not_contain_selected_answer(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    session = client.post("/api/learning/course-tasks/practice", json={"course_id": "morphology"}).json()
    task = session["tasks"][0]
    card = next(card for course in course_tasks.catalog() for lesson in course["lessons"] for card in lesson["cards"] if card["id"] == task["card_id"])
    response = client.post(
        f"/api/learning/course-tasks/practice/{task['id']}/submit",
        json={"user_answer": card["answer"]},
    )
    assert response.status_code == 200, response.text
    with deps.connect() as conn:
        row = conn.execute("SELECT event_type, payload FROM learning_sync_outbox").fetchone()
        assert row["event_type"] == "course.result.v1"
        payload = json.loads(row["payload"])
        assert payload == {"card_id": task["card_id"]}
        assert card["answer"] not in row["payload"]


def test_remote_snapshot_is_applied_once_to_matching_local_public_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    with deps.connect() as conn:
        book_id, item_ref = learning_sync.catalog_reference_for_item(conn, item["id"])
        event = {
            "sequence": "1",
            "event_id": str(uuid4()),
            "device_id": str(uuid4()),
            "event_type": "progress.snapshot.v1",
            "happened_at": datetime.now(timezone.utc).isoformat(),
            "payload": {
                "catalog_id": book_id,
                "item_ref": item_ref,
                "updated_at": "2026-10-19T01:00:00+00:00",
                "item_summary": {
                    "memory_review_count": 2,
                    "memory_next_review_at": "2026-10-20T20:00:00+00:00",
                    "updated_at": "2026-10-19T01:00:00+00:00",
                },
                "states": [{
                    "skill": "reading", "score": 68, "review_count": 3, "retrieval_count": 2,
                    "mistake_count": 1, "lapse_count": 0, "consecutive_successes": 2,
                    "last_result": "success", "last_interval_days": 1.0,
                    "last_success_at": "2026-10-19T01:00:00+00:00", "last_mistake_type": None,
                    "next_practice_focus": None, "last_reviewed_at": "2026-10-19T01:00:00+00:00",
                    "linked_review_count": 0, "next_review_at": "2026-10-20T20:00:00+00:00",
                    "updated_at": "2026-10-19T01:00:00+00:00",
                }],
            },
        }
        assert learning_sync._receive_page(conn, {"events": [event]}, str(uuid4())) == (1, 1)
        assert learning_sync._receive_page(conn, {"events": [event]}, str(uuid4())) == (0, 0)
        state = conn.execute("SELECT score, review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (item["id"],)).fetchone()
        assert tuple(state) == (68, 3)
        assert conn.execute("SELECT memory_review_count FROM learning_items WHERE id = ?", (item["id"],)).fetchone()[0] == 2
        assert conn.execute("SELECT memory_next_review_at FROM learning_items WHERE id = ?", (item["id"],)).fetchone()[0] == "2026-10-20T20:00:00+00:00"
        result = conn.execute("SELECT user_answer, correct_answer, feedback FROM practice_results WHERE item_id = ?", (item["id"],)).fetchall()
        assert result == []


def test_unmatched_progress_is_applied_after_matching_local_item_is_added(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        entry = conn.execute("SELECT text FROM word_book_entries WHERE text = 'banana' LIMIT 1").fetchone()
        assert entry
        book_id = "cet4-6"
        item_ref = learning_sync._content_reference(book_id, "banana")
        event = {
            "sequence": "1", "event_id": str(uuid4()), "device_id": str(uuid4()),
            "event_type": "progress.snapshot.v1", "happened_at": "2026-10-19T01:00:00+00:00",
            "payload": {
                "catalog_id": book_id, "item_ref": item_ref, "updated_at": "2026-10-19T01:00:00+00:00",
                "item_summary": {"memory_review_count": 1, "updated_at": "2026-10-19T01:00:00+00:00"},
                "states": [{"skill": "reading", "score": 40, "review_count": 1, "updated_at": "2026-10-19T01:00:00+00:00"}],
            },
        }
        learning_sync._receive_page(conn, {"events": [event]}, str(uuid4()))
        assert conn.execute("SELECT COUNT(*) FROM learning_sync_inbox WHERE applied_at IS NULL").fetchone()[0] == 1

    item = _public_item(client, text="banana")
    with deps.connect() as conn:
        assert learning_sync._apply_pending_inbox(conn) == 1
        state = conn.execute("SELECT score, review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (item["id"],)).fetchone()
        assert tuple(state) == (40, 1)


def test_remote_progress_delta_is_applied_once_without_fake_practice_result(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    with deps.connect() as conn:
        book_id, item_ref = learning_sync.catalog_reference_for_item(conn, item["id"])
        event = {
            "sequence": "1", "event_id": str(uuid4()), "device_id": str(uuid4()),
            "event_type": "progress.delta.v1", "happened_at": "2026-10-19T01:00:00+00:00",
            "payload": {
                "catalog_id": book_id,
                "item_ref": item_ref,
                "states": [{
                    "skill": "reading", "score_delta": 8, "review_count_delta": 1,
                    "retrieval_count_delta": 0, "mistake_count_delta": 0, "lapse_count_delta": 0,
                    "linked_review_count_delta": 0, "last_reviewed_at": "2026-10-19T01:00:00+00:00",
                    "next_review_at": "2026-10-20T20:00:00+00:00", "updated_at": "2026-10-19T01:00:00+00:00",
                }],
                "item_summary": {"memory_review_count_delta": 0, "updated_at": "2026-10-19T01:00:00+00:00"},
            },
        }
        assert learning_sync._receive_page(conn, {"events": [event]}, str(uuid4())) == (1, 1)
        assert learning_sync._receive_page(conn, {"events": [event]}, str(uuid4())) == (0, 0)
        state = conn.execute(
            "SELECT score, review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'",
            (item["id"],),
        ).fetchone()
        assert tuple(state) == (8, 1)
        assert conn.execute("SELECT COUNT(*) FROM practice_results WHERE item_id = ?", (item["id"],)).fetchone()[0] == 0


class FakeCloud:
    def __init__(self):
        self.events = []

    def push(self, events, _access_token):
        acknowledged = []
        for event in events:
            existing = next((row for row in self.events if row["event_id"] == event["event_id"]), None)
            if existing is None:
                existing = {**event, "sequence": str(len(self.events) + 1)}
                self.events.append(existing)
            acknowledged.append({"event_id": event["event_id"], "sequence": existing["sequence"]})
        return {"acknowledged": acknowledged}

    def pull(self, cursor, _access_token):
        start = int(cursor)
        events = [event for event in self.events if int(event["sequence"]) > start][:100]
        next_cursor = events[-1]["sequence"] if events else str(start)
        return {"events": events, "cursor": next_cursor, "has_more": False}


def test_initial_sync_uploads_baseline_and_retries_do_not_duplicate_events(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    cloud = FakeCloud()
    with deps.connect() as conn:
        first = learning_sync.run_sync(conn, cloud, "session", "account-one")
        second = learning_sync.run_sync(conn, cloud, "session", "account-one")
        assert first["bootstrapped_now"] is True
        assert first["uploaded"] >= 2
        assert second["uploaded"] == 0
        assert len(cloud.events) == first["uploaded"]
        assert all("apple" not in json.dumps(event["payload"]) for event in cloud.events)
        assert all("user_answer" not in event["payload"] for event in cloud.events)


def test_local_profile_cannot_change_sync_account_without_reset(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        learning_sync.bind_account(conn, "account-one")
        try:
            learning_sync.bind_account(conn, "account-two")
        except learning_sync.SyncAccountMismatch:
            pass
        else:
            raise AssertionError("changing the linked account must be rejected")
