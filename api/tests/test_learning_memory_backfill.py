from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from api import deps
from api.services import items as items_service
from api.services import learning_progress as learning_progress_service
from api.services import study_calendar
from api.tests.helpers import fresh_app


@pytest.mark.parametrize("legacy_review_count", [0, 1])
def test_backfill_preserves_review_interval_for_skills_with_independent_history(
    tmp_path, monkeypatch, legacy_review_count
):
    client = fresh_app(tmp_path, monkeypatch)
    response = client.post(
        "/api/items",
        json={
            "text": "backfill-interval",
            "item_type": "word",
            "meaning_zh": "回填间隔",
            "primary_skill": "reading",
            "practice_skills": ["reading", "listening"],
        },
    )
    assert response.status_code == 201
    item_id = response.json()["id"]

    fixed_now = datetime(2026, 10, 9, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(
        learning_progress_service,
        "next_study_day_at",
        lambda days=1, now=None: study_calendar.next_study_day_at(days, fixed_now),
    )
    last_reviewed_at = fixed_now - timedelta(days=10)
    reading_due_at = study_calendar.next_study_day_at(30, last_reviewed_at)
    first_review_due_at = study_calendar.next_study_day_at(1, fixed_now)

    with deps.connect() as conn:
        conn.execute(
            """UPDATE learning_items
               SET started_at = ?, status = 'reading_mastered', skill_interval_version = 0,
                   memory_review_count = ?
               WHERE id = ?""",
            (fixed_now.isoformat(), legacy_review_count, item_id),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET score = 80, review_count = 1, last_reviewed_at = ?, next_review_at = ?
               WHERE item_id = ? AND skill = 'reading'""",
            (last_reviewed_at.isoformat(), reading_due_at, item_id),
        )
        conn.execute(
            """UPDATE item_skill_states
               SET score = 0, review_count = 0, linked_review_count = 0
               WHERE item_id = ? AND skill = 'listening'""",
            (item_id,),
        )

        items_service.backfill_learning_memory(conn)

        states = {
            row["skill"]: row["next_review_at"]
            for row in conn.execute(
                "SELECT skill, next_review_at FROM item_skill_states WHERE item_id = ?",
                (item_id,),
            )
        }
        version = conn.execute(
            "SELECT skill_interval_version FROM learning_items WHERE id = ?",
            (item_id,),
        ).fetchone()["skill_interval_version"]

    assert states["reading"] == reading_due_at
    assert states["listening"] == first_review_due_at
    assert version == 1
