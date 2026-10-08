from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from api import deps
from api.services import learning_progress
from api.tests.helpers import fresh_app


def test_standalone_self_report_changes_only_its_skill_and_applies_timing_multiplier(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    operation_time = datetime(2026, 9, 29, 12, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
    monkeypatch.setattr(learning_progress, "current_time", lambda now=None: operation_time)
    due_times = {
        "early": (datetime(2026, 9, 30, 4, 0, tzinfo=ZoneInfo("Asia/Shanghai")), 4),
        "on-time": (datetime(2026, 9, 29, 4, 0, tzinfo=ZoneInfo("Asia/Shanghai")), 8),
        "overdue": (datetime(2026, 9, 26, 4, 0, tzinfo=ZoneInfo("Asia/Shanghai")), 12),
    }

    for text, (due_at, expected_change) in due_times.items():
        item = client.post(
            "/api/items",
            json={
                "text": text,
                "item_type": "word",
                "meaning_zh": f"{text}释义",
                "primary_skill": "reading",
                "practice_skills": ["reading", "listening"],
            },
        ).json()
        with deps.connect() as conn:
            conn.execute(
                "UPDATE item_skill_states SET next_review_at = ? WHERE item_id = ? AND skill = 'reading'",
                (due_at.isoformat(), item["id"]),
            )

        response = client.post(f"/api/items/{item['id']}/skills/reading/boost")

        assert response.status_code == 200
        updated = response.json()
        assert updated["skills"] == {
            "reading": expected_change, "listening": 0, "spelling": 0, "speaking": 0, "usage": 0,
        }
        assert updated["status"] == "new"
        assert updated["started_at"] is None
