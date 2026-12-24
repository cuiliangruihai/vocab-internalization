from __future__ import annotations

from datetime import datetime, timezone

from api.services import study_calendar
from api import deps
from api.services import learning_progress
from api.services.study_calendar import next_study_day_at
from api.tests.helpers import fresh_app


def _create_recognize_item(client, text: str) -> str:
    response = client.post(
        "/api/items",
        json={
            "text": text,
            "item_type": "word",
            "meaning_zh": f"{text}释义",
            "priority": "recognize",
            "primary_skill": "reading",
            "practice_skills": ["reading"],
        },
    )
    assert response.status_code == 201
    return response.json()["id"]


def test_browser_recognition_uses_next_day_with_capacity_after_score_interval(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_review_limit": 1})
    occupied_item_id = _create_recognize_item(client, "occupied-review-day")
    recognized_item_id = _create_recognize_item(client, "spaced-review-day")
    fixed_now = datetime(2026, 10, 9, 12, tzinfo=timezone.utc)
    due_day = next_study_day_at(30, fixed_now)
    monkeypatch.setattr(study_calendar, "utc_now", lambda now=None: fixed_now)

    with deps.connect() as conn:
        conn.execute(
            """UPDATE learning_items SET started_at = ?, status = 'reading_mastered'
               WHERE id = ?""",
            (fixed_now.isoformat(), occupied_item_id),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET score = 80, review_count = 1, last_reviewed_at = ?, next_review_at = ?
               WHERE item_id = ? AND skill = 'reading'""",
            (fixed_now.isoformat(), due_day, occupied_item_id),
        )

        result = learning_progress.record_wordbook_recognition(
            conn, recognized_item_id, now=fixed_now
        )
        assert result is not None
        scheduled = conn.execute(
            "SELECT next_review_at FROM item_skill_states WHERE item_id = ? AND skill = 'reading'",
            (recognized_item_id,),
        ).fetchone()["next_review_at"]

    assert scheduled == next_study_day_at(31, fixed_now)


def test_capacity_checks_successive_days_and_only_counts_eligible_skill_units(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_review_limit": 2})
    target = _create_recognize_item(client, "capacity-target")
    occupied = _create_recognize_item(client, "capacity-occupied")
    disabled = _create_recognize_item(client, "capacity-disabled")
    archived = _create_recognize_item(client, "capacity-archived")
    untranslated = _create_recognize_item(client, "capacity-untranslated")
    unstarted = _create_recognize_item(client, "capacity-unstarted")
    registered = client.post("/api/auth/register", json={
        "email": "capacity-other@example.test", "password": "qa-only-password",
    }).json()
    other = client.post("/api/items", headers={
        "Authorization": f"Bearer {registered['access_token']}",
    }, json={"text": "capacity-other", "meaning_zh": "其他账户", "item_type": "word"}).json()["id"]
    fixed_now = datetime(2026, 10, 9, 12, tzinfo=timezone.utc)
    available_day = next_study_day_at(3, fixed_now)

    with deps.connect() as conn:
        conn.execute("UPDATE learning_items SET started_at = ?, status = 'learning'", (fixed_now.isoformat(),))
        conn.execute("UPDATE learning_items SET practice_skills = ? WHERE id = ?",
                     ('["reading", "listening", "speaking", "spelling"]', occupied))
        # Two independent skill units fill each of the first two days. Both
        # UTC and local timestamps must honor the 04:00 study-day boundary.
        for skill, stamp in (
            ("reading", next_study_day_at(1, fixed_now)),
            ("listening", "2026-10-10T04:00:00+08:00"),
            ("speaking", next_study_day_at(2, fixed_now)),
            ("spelling", "2026-10-12T03:59:59+08:00"),
        ):
            conn.execute("""UPDATE item_skill_states SET linked_review_count = 1, next_review_at = ?
                            WHERE item_id = ? AND skill = ?""", (stamp, occupied, skill))
        for item_id, skill in ((target, "reading"), (disabled, "speaking"), (archived, "reading"),
                               (untranslated, "reading"), (unstarted, "reading"), (other, "reading")):
            conn.execute("UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ? AND skill = ?",
                         (available_day, item_id, skill))
        conn.execute("UPDATE learning_items SET status = 'archived' WHERE id = ?", (archived,))
        conn.execute("UPDATE learning_items SET meaning_zh = '待补充释义' WHERE id = ?", (untranslated,))
        conn.execute("UPDATE learning_items SET started_at = NULL WHERE id = ?", (unstarted,))
        scheduled = learning_progress.next_review_at_with_capacity(conn, target, "reading", 1, fixed_now)

    assert scheduled == available_day


def test_capacity_lookup_work_is_independent_of_unrelated_future_reviews(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    now = datetime(2026, 10, 9, 12, tzinfo=timezone.utc)
    with deps.connect() as conn:
        def measure():
            ticks = 0

            def tick():
                nonlocal ticks
                ticks += 1
                return 0

            conn.set_progress_handler(tick, 100)
            try:
                due = learning_progress.next_review_at_with_capacity(conn, "target", "reading", 1, now)
            finally:
                conn.set_progress_handler(None, 0)
            assert due == next_study_day_at(1, now)
            return ticks

        measure()  # Exclude first-use schema compilation from the VM work comparison.
        empty = measure()
        conn.executemany(
            "INSERT INTO learning_items(id,text,item_type,meaning_zh,started_at) VALUES(?,?,'word','释义',?)",
            [(f"later-{i}", f"later-{i}", now.isoformat()) for i in range(1000)],
        )
        conn.executemany(
            """INSERT INTO item_skill_states(id,item_id,skill,next_review_at,review_count)
               VALUES(?,?,'reading',?,1)""",
            [(f"state-{i}", f"later-{i}", next_study_day_at(90, now)) for i in range(1000)],
        )
        populated = measure()
    assert populated <= empty + 5, f"SQLite VM ticks (100 instructions): {empty} empty vs {populated} populated"


def test_capacity_date_prefilter_keeps_exact_boundaries_and_legacy_dates(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put("/api/learning/settings", json={"daily_review_limit": 1})
    occupied = _create_recognize_item(client, "boundary-neighbor")
    now = datetime(2026, 10, 9, 12, tzinfo=timezone.utc)
    with deps.connect() as conn:
        conn.execute("UPDATE learning_items SET started_at = ? WHERE id = ?", (now.isoformat(), occupied))
        for timestamp, expected_offset in (
            ("2026-10-09T19:59:59.999999Z", 1),
            ("2026-10-09 20:00:00", 2),
            ("2026-10-10T04:00:00+08:00", 2),
            ("2026-10-10T15:59:59.999999-04:00", 2),
            ("2026-10-10T20:00:00.000000Z", 1),
            ("20261009T200000Z", 2),  # Python accepts basic and ISO week dates.
            ("2026-W41-5T20:00:00Z", 2),
            ("2026-10-09T20:00:30+00:00:30", 2),
            (None, 1), ("invalid", 1),
        ):
            conn.execute("UPDATE item_skill_states SET review_count=1, next_review_at=? WHERE item_id=? AND skill='reading'",
                         (timestamp, occupied))
            due = learning_progress.next_review_at_with_capacity(conn, "target", "reading", 1, now)
            assert due == next_study_day_at(expected_offset, now), timestamp
