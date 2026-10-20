from datetime import timedelta

from api import deps
from api.services import daily_plan
from api.services.learning_unit_selection import LearningUnitSelection
from api.services.study_calendar import study_day, study_day_start
from api.tests.helpers import fresh_app


def test_overdue_summary_only_loads_due_or_initial_video_items(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    now = study_day_start(study_day()) + timedelta(hours=2)
    yesterday = (now - timedelta(days=1)).isoformat()
    future = (now + timedelta(days=30)).isoformat()
    with deps.connect() as conn:
        conn.executemany(
            """INSERT INTO learning_items
               (id,text,normalized_text,item_type,meaning_zh,primary_skill,practice_skills,started_at)
               VALUES(?,?,?,'word','性能样例','reading','["reading"]',?)""",
            [(f'future-{i}', f'future-{i}', f'future-{i}', yesterday) for i in range(1000)]
            + [('due', 'due', 'due', yesterday), ('linked', 'linked', 'linked', yesterday),
               ('video', 'video', 'video', now.isoformat()),
               ('today', 'today', 'today', now.isoformat())],
        )
        conn.executemany(
            """INSERT INTO item_skill_states(id,item_id,skill,review_count,next_review_at)
               VALUES(?,?,'reading',1,?)""",
            [(f'state-{i}', f'future-{i}', future) for i in range(1000)]
            + [('due-state', 'due', yesterday), ('today-state', 'today', yesterday)],
        )
        conn.execute(
            """INSERT INTO item_skill_states(id,item_id,skill,linked_review_count,next_review_at)
               VALUES('linked-state','linked','reading',1,?)""", (yesterday,),
        )
        conn.execute("INSERT INTO item_skill_states(id,item_id,skill) VALUES('video-state','video','listening')")
        conn.execute("UPDATE learning_items SET practice_skills='[\"listening\",\"speaking\"]' WHERE id='video'")
        conn.execute("INSERT INTO learning_sets(id,owner_scope,name,source_kind,source_id) VALUES('video-set','anonymous','视频','video','video')")
        conn.execute(
            """INSERT INTO video_contexts
               (id,owner_scope,item_id,learning_set_id,video_id,sentence,start_seconds)
               VALUES('context','anonymous','video','video-set','video','A video.',0)""",
        )
    batches = []

    class MeasuredSelection(LearningUnitSelection):
        def __init__(self, conn, items, now=None):
            items = list(items)
            batches.append(len(items))
            super().__init__(conn, items, now)

    monkeypatch.setattr(daily_plan, 'LearningUnitSelection', MeasuredSelection)
    with deps.connect() as conn:
        count = daily_plan._stored_overdue_review_count(conn, None, {('due', 'reading')}, now)
    assert count == 3  # Linked reading plus the video's two initial abilities.
    assert sum(batches) <= 4, f'Overdue summary loaded {sum(batches)} items including future reviews'


def test_overdue_summary_filters_mixed_timestamps_without_losing_due_units(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    now = study_day_start(study_day()) + timedelta(hours=2)
    with deps.connect() as conn:
        conn.execute(
            """INSERT INTO learning_items
               (id,text,item_type,meaning_zh,practice_skills,started_at)
               VALUES('clock','clock','word','时钟','["reading"]',?)""",
            ((now - timedelta(days=1)).isoformat(),),
        )
        conn.execute(
            """INSERT INTO item_skill_states(id,item_id,skill,review_count)
               VALUES('clock-state','clock','reading',1)""",
        )
        cases = [
            ((now - timedelta(seconds=1)).isoformat(), 1),
            (now.isoformat(), 1),
            (now.isoformat().replace('+00:00', 'Z'), 1),
            (now.strftime('%Y-%m-%d %H:%M:%S'), 1),
            ((now + timedelta(hours=8)).replace(tzinfo=None).isoformat() + '+08:00', 1),
            ((now + timedelta(seconds=1)).isoformat(), 0),
            ('invalid-date', 0),
            (None, 0),
        ]
        for due_at, expected in cases:
            conn.execute("UPDATE item_skill_states SET next_review_at=? WHERE id='clock-state'", (due_at,))
            assert daily_plan._stored_overdue_review_count(conn, None, set(), now) == expected, due_at
