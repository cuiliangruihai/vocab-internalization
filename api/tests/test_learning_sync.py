from __future__ import annotations

import json
import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from threading import Barrier
from uuid import uuid4

import pytest

from api import deps
from api.services import course_tasks, learning_sync
from api.tests.helpers import fresh_app


def test_simultaneous_first_status_reads_share_one_device_without_resetting_state(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.execute("DELETE FROM learning_sync_local_state")

    ready_to_insert = Barrier(2)

    def device_id_after_both_reads():
        ready_to_insert.wait(timeout=3)
        return uuid4()

    monkeypatch.setattr(learning_sync, "uuid4", device_id_after_both_reads)

    def read_state():
        with deps.connect() as conn:
            return learning_sync.local_state(conn)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(read_state)
        second = pool.submit(read_state)
        states = [first.result(timeout=5), second.result(timeout=5)]

    assert states[0]["device_id"] == states[1]["device_id"]
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_sync_local_state").fetchone()[0] == 1
        conn.execute(
            "UPDATE learning_sync_local_state SET account_id = ?, cursor = ?, bootstrapped = 1",
            ("existing-account", "42"),
        )
        state = learning_sync.local_state(conn)
        assert state["device_id"] == states[0]["device_id"]
        assert state["account_id"] == "existing-account"
        assert state["cursor"] == "42"
        assert state["bootstrapped"] == 1


def test_async_sync_allows_answers_during_pull_and_push_without_losing_events(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    items = [_public_item(client, text) for text in ("apple", "orange")]
    tasks = [client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0] for item in items]

    async def exercise():
        pull_started, push_started = asyncio.Event(), asyncio.Event()
        allow_pull, allow_push = asyncio.Event(), asyncio.Event()
        uploaded = set()

        class Cloud:
            async def pull(self, _cursor, _token):
                assert not conn.in_transaction
                if not pull_started.is_set():
                    pull_started.set()
                    await allow_pull.wait()
                return {"events": [], "cursor": "0", "has_more": False}

            async def push(self, events, _token):
                assert not conn.in_transaction
                if not push_started.is_set():
                    push_started.set()
                    await allow_push.wait()
                uploaded.update(event["event_id"] for event in events)
                return {"acknowledged": [{"event_id": event["event_id"]} for event in events]}

        with deps.connect() as conn:
            sync = asyncio.create_task(learning_sync.run_sync_async(conn, Cloud(), "session", "account"))
            try:
                for entered, release, task in ((pull_started, allow_pull, tasks[0]), (push_started, allow_push, tasks[1])):
                    await asyncio.wait_for(entered.wait(), timeout=2)
                    response = client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
                    assert response.status_code == 200, response.text
                    release.set()
                result = await asyncio.wait_for(sync, timeout=2)
                assert result["uploaded"] == len(uploaded)
                assert result["pending_events"] == 0
                assert result["has_more"] is False
                queued = {row[0] for row in conn.execute("SELECT event_id FROM learning_sync_outbox")}
                assert uploaded == queued
            finally:
                sync.cancel()
                await asyncio.gather(sync, return_exceptions=True)
        assert [client.get(f"/api/items/{item['id']}").json()["skills"]["reading"] for item in items] == [12, 12]

    asyncio.run(exercise())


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


@pytest.mark.parametrize("conflicting", [False, True])
def test_sync_follows_only_unambiguous_existing_form_resolution(tmp_path, monkeypatch, conflicting):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    with deps.connect() as conn:
        conn.execute("INSERT INTO item_form_decisions(id,user_scope,form,context_key,item_id,base_text,status) VALUES (?,?,?,?,?,?,?)",
                     (str(uuid4()), "anonymous", "banana", "resolved", item["id"], "apple", "confirmed"))
        if conflicting:
            conn.execute("INSERT INTO item_form_decisions(id,user_scope,form,context_key,item_id,base_text,status) VALUES (?,?,?,?,?,?,?)",
                         (str(uuid4()), "anonymous", "banana", "pending", item["id"], "apple", "pending"))
        event = {"event_id": str(uuid4()), "device_id": str(uuid4()), "event_type": "progress.snapshot.v1",
                 "happened_at": "2026-10-19T01:00:00+00:00", "payload": {
                     "catalog_id": "cet4-6", "item_ref": learning_sync._content_reference("cet4-6", "banana"),
                     "updated_at": "2026-10-19T01:00:00+00:00",
                     "states": [{"skill": "reading", "score": 40, "review_count": 1, "updated_at": "2026-10-19T01:00:00+00:00"}],
                 }}
        _, applied = learning_sync._receive_page(conn, {"events": [event]}, str(uuid4()))
        assert applied == (0 if conflicting else 1)
        assert learning_sync._apply_pending_inbox(conn) == 0
        state = conn.execute("SELECT score,review_count FROM item_skill_states WHERE item_id=? AND skill='reading'", (item["id"],)).fetchone()
        assert tuple(state) == ((0, 0) if conflicting else (40, 1))
        assert conn.execute("SELECT count(*) FROM learning_items WHERE normalized_text='banana'").fetchone()[0] == 0


@pytest.mark.parametrize("resolution", ["independent", "different_target", "stale_base", "other_scope", "same_target", "exact_item"])
def test_sync_form_resolution_preserves_identity_boundaries(tmp_path, monkeypatch, resolution):
    client = fresh_app(tmp_path, monkeypatch)
    apple = _public_item(client)
    orange = _public_item(client, "orange")
    banana = _public_item(client, "banana") if resolution == "exact_item" else None
    with deps.connect() as conn:
        conn.execute(
            "INSERT INTO item_form_decisions(id,user_scope,form,context_key,item_id,base_text,status) VALUES (?,?,?,?,?,?,?)",
            (str(uuid4()), "other-account" if resolution == "other_scope" else "anonymous", "banana", "first", apple["id"],
             "orange" if resolution == "stale_base" else "apple", "independent" if resolution == "independent" else "confirmed"),
        )
        if resolution in {"different_target", "same_target"}:
            target = orange if resolution == "different_target" else apple
            conn.execute(
                "INSERT INTO item_form_decisions(id,user_scope,form,context_key,item_id,base_text,status) VALUES (?,?,?,?,?,?,?)",
                (str(uuid4()), "anonymous", "banana", "second", target["id"], target["text"], "reviewed"),
            )
        payload = {"catalog_id": "cet4-6", "item_ref": learning_sync._content_reference("cet4-6", "banana")}
        item = learning_sync._find_local_item(conn, payload, {})
        if resolution == "exact_item":
            assert item["id"] == banana["id"]
        elif resolution == "same_target":
            assert item["id"] == apple["id"]
        else:
            assert item is None


@pytest.mark.parametrize("status", ["model", "confirmed"])
def test_context_specific_form_does_not_receive_another_public_words_progress(tmp_path, monkeypatch, status):
    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client, "see")
    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET text='saw' WHERE book_id='cet4-6' AND text='banana'")
        conn.execute(
            """INSERT INTO item_form_decisions(id,user_scope,form,context_key,sentence,item_id,base_text,status)
               VALUES (?,?,?,?,?,?,?,?)""",
            (str(uuid4()), "anonymous", "saw", "past-tense-context", "I saw a bird.", item["id"], "see", status),
        )
        assert conn.execute("SELECT 1 FROM learning_item_terms WHERE normalized_text='saw'").fetchone() is None
        event = {
            "event_id": str(uuid4()), "device_id": str(uuid4()), "event_type": "progress.delta.v1",
            "happened_at": "2026-10-19T01:00:00+00:00",
            "payload": {
                "catalog_id": "cet4-6", "item_ref": learning_sync._content_reference("cet4-6", "saw"),
                "states": [{"skill": "reading", "score_delta": 12, "review_count_delta": 1}],
                "item_summary": {"memory_review_count_delta": 0},
            },
        }
        assert learning_sync._receive_page(conn, {"events": [event]}, str(uuid4())) == (1, 0)
        assert learning_sync._apply_pending_inbox(conn) == 0
        state = conn.execute("SELECT score,review_count FROM item_skill_states WHERE item_id=? AND skill='reading'", (item["id"],)).fetchone()
        assert tuple(state) == (0, 0)

    saw = _public_item(client, "saw")
    with deps.connect() as conn:
        assert learning_sync._apply_pending_inbox(conn) == 1
        assert learning_sync._apply_pending_inbox(conn) == 0
        state = conn.execute("SELECT score,review_count FROM item_skill_states WHERE item_id=? AND skill='reading'", (saw["id"],)).fetchone()
        assert tuple(state) == (12, 1)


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
            if existing is not None:
                assert {key: existing[key] for key in event} == event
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


def test_first_sync_snapshot_preserves_skill_progress_on_second_device(tmp_path, monkeypatch):
    (tmp_path / "sender").mkdir()
    (tmp_path / "receiver").mkdir()
    sender = fresh_app(tmp_path / "sender", monkeypatch)
    item = _public_item(sender)
    task = sender.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    assert sender.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]}).status_code == 200
    expected = sender.get(f"/api/items/{item['id']}").json()["skill_states"]
    expected = next(row for row in expected if row["skill"] == "reading")
    with deps.connect() as conn:
        learning_sync.bootstrap_local_progress(conn)
        events = learning_sync.pending_events(conn)
    receiver = fresh_app(tmp_path / "receiver", monkeypatch)
    peer = _public_item(receiver)
    with deps.connect() as conn:
        learning_sync._receive_page(conn, {"events": events}, str(uuid4()))
    actual = receiver.get(f"/api/items/{peer['id']}").json()["skill_states"]
    actual = next(row for row in actual if row["skill"] == "reading")
    assert {field: actual[field] for field in ("score", "review_count", "next_review_at")} == {
        field: expected[field] for field in ("score", "review_count", "next_review_at")
    }


def test_remote_result_restores_schedule_on_a_newer_unpracticed_local_item(tmp_path, monkeypatch):
    (tmp_path / "sender").mkdir()
    (tmp_path / "receiver").mkdir()
    sender = fresh_app(tmp_path / "sender", monkeypatch)
    item = _public_item(sender)
    with deps.connect() as conn:
        learning_sync.bootstrap_local_progress(conn)
    task = sender.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    sender.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    expected = next(row for row in sender.get(f"/api/items/{item['id']}").json()["skill_states"] if row["skill"] == "reading")
    with deps.connect() as conn:
        events = learning_sync.pending_events(conn)
    receiver = fresh_app(tmp_path / "receiver", monkeypatch)
    peer = _public_item(receiver)
    with deps.connect() as conn:
        # Creating the receiving item later must not supersede a genuine review.
        conn.execute("UPDATE item_skill_states SET updated_at = '2099-01-01T00:00:00+00:00' WHERE item_id = ?", (peer["id"],))
        learning_sync._receive_page(conn, {"events": events}, str(uuid4()))
    actual = next(row for row in receiver.get(f"/api/items/{peer['id']}").json()["skill_states"] if row["skill"] == "reading")
    assert {field: actual[field] for field in ("score", "review_count", "next_review_at", "last_reviewed_at")} == {
        field: expected[field] for field in ("score", "review_count", "next_review_at", "last_reviewed_at")
    }


@pytest.mark.parametrize("phone_first", [False, True])
def test_copied_profile_sync_preserves_history_once_with_a_new_device(tmp_path, monkeypatch, phone_first):
    from api import db

    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    copied = tmp_path / "phone.sqlite"
    with deps.connect() as computer:
        import sqlite3
        with sqlite3.connect(copied) as target:
            computer.backup(target)
    with db.connect(copied) as phone:
        learning_sync.prepare_copied_profile(phone)
    cloud = FakeCloud()
    with deps.connect() as computer, db.connect(copied) as phone:
        first, second = (phone, computer) if phone_first else (computer, phone)
        learning_sync.run_sync(first, cloud, "session", "same-account")
        learning_sync.run_sync(second, cloud, "session", "same-account")
        learning_sync.run_sync(first, cloud, "session", "same-account")
        assert computer.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 1
        assert phone.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 1
        assert computer.execute("SELECT device_id FROM learning_sync_local_state").fetchone()[0] != phone.execute("SELECT device_id FROM learning_sync_local_state").fetchone()[0]


@pytest.mark.parametrize("recover_old_failed_upload", [False, True])
def test_first_sync_paginates_existing_cloud_before_bootstrapping_copied_history(tmp_path, monkeypatch, recover_old_failed_upload):
    import sqlite3
    from api import db

    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    copied = tmp_path / "phone.sqlite"
    with deps.connect() as computer, sqlite3.connect(copied) as target:
        computer.backup(target)

    class PagedCloud(FakeCloud):
        def pull(self, cursor, _access_token):
            remaining = [event for event in self.events if int(event["sequence"]) > int(cursor)]
            page = remaining[:1]
            return {"events": page, "cursor": page[-1]["sequence"] if page else cursor, "has_more": len(remaining) > len(page)}

    cloud = PagedCloud()
    cloud.push([{
        "event_id": str(uuid4()), "device_id": str(uuid4()), "event_type": "future.event.v1",
        "payload": {}, "happened_at": "2026-10-19T00:00:00+00:00",
    } for _ in range(20)], "session")
    with deps.connect() as computer:
        learning_sync.run_sync(computer, cloud, "session", "same-account")
    with db.connect(copied) as phone:
        learning_sync.prepare_copied_profile(phone)
        # Historical results keep their identity when a local term is edited.
        phone.execute("UPDATE learning_items SET text='banana', normalized_text='banana' WHERE id=?", (item["id"],))
        if recover_old_failed_upload:
            learning_sync.bootstrap_local_progress(phone)
            phone.execute("UPDATE learning_sync_local_state SET cursor=?", (cloud.events[-1]["sequence"],))
            phone.execute("DELETE FROM app_migrations WHERE name='learning-sync-history-envelopes-v1'")
            phone.commit()
            from api.init_db import init_db
            with monkeypatch.context() as context:
                context.setattr(deps, "DB_PATH", copied)
                init_db()
            assert learning_sync.local_state(phone)["cursor"] == "0"
        for _ in range(4):
            result = learning_sync.run_sync(phone, cloud, "session", "same-account")
            if not result["has_more"]:
                break
        assert result["has_more"] is False
        assert phone.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 1
        assert tuple(phone.execute(
            "SELECT score, review_count FROM item_skill_states WHERE item_id=? AND skill='reading'", (item["id"],)
        ).fetchone()) == (12, 1)
        assert sum(event["event_type"] == "practice.history.v1" for event in cloud.events) == 1
        assert learning_sync.run_sync(phone, cloud, "session", "same-account")["uploaded"] == 0
        phone.execute("UPDATE learning_sync_local_state SET cursor='7'")
        phone.commit()
        with monkeypatch.context() as context:
            context.setattr(deps, "DB_PATH", copied)
            from api.init_db import init_db
            init_db()
        assert learning_sync.local_state(phone)["cursor"] == "7"


def test_copied_bound_profile_does_not_reapply_pending_results(tmp_path, monkeypatch):
    import sqlite3
    from api import db

    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    cloud = FakeCloud()
    with deps.connect() as computer:
        learning_sync.run_sync(computer, cloud, "session", "same-account")
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    copied = tmp_path / "phone.sqlite"
    with deps.connect() as computer, sqlite3.connect(copied) as target:
        computer.backup(target)
    with db.connect(copied) as phone:
        learning_sync.prepare_copied_profile(phone)
        learning_sync.run_sync(phone, cloud, "session", "same-account")
    with deps.connect() as computer, db.connect(copied) as phone:
        learning_sync.run_sync(computer, cloud, "session", "same-account")
        learning_sync.run_sync(phone, cloud, "session", "same-account")
        for conn in (computer, phone):
            assert conn.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 1
            assert conn.execute("SELECT review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (item["id"],)).fetchone()[0] == 1


def test_copied_profile_uploads_history_without_the_source_device(tmp_path, monkeypatch):
    import sqlite3
    from api import db

    client = fresh_app(tmp_path, monkeypatch)
    item = _public_item(client)
    task = client.post(f"/api/items/{item['id']}/practice").json()["tasks"][0]
    client.post(f"/api/practice/{task['id']}/submit", json={"user_answer": task["correct_answer"]})
    copied = tmp_path / "phone.sqlite"
    with deps.connect() as computer, sqlite3.connect(copied) as target:
        computer.backup(target)
    cloud = FakeCloud()
    with db.connect(copied) as phone:
        learning_sync.prepare_copied_profile(phone)
        learning_sync.run_sync(phone, cloud, "session", "same-account")
        assert phone.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 1

    receiver_path = tmp_path / "receiver"
    receiver_path.mkdir()
    receiver = fresh_app(receiver_path, monkeypatch)
    peer = _public_item(receiver)
    with deps.connect() as conn:
        learning_sync.run_sync(conn, cloud, "session", "same-account")
        assert conn.execute("SELECT COUNT(*) FROM practice_results").fetchone()[0] == 1
        assert conn.execute("SELECT review_count FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (peer["id"],)).fetchone()[0] == 1
