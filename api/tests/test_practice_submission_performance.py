import pytest

from api import deps
from api.services import items as items_service
from api.services.study_calendar import next_study_day_at
from api.tests.helpers import fresh_app


@pytest.mark.parametrize(('future_days', 'expected_days', 'decode_limit'), [
    (120, 1, 10),
    (1, 2, 210),
])
def test_submit_only_decodes_needed_review_capacity(tmp_path, monkeypatch, future_days, expected_days, decode_limit):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post('/api/items', json={
        'text': 'quick-submit', 'meaning_zh': '快速提交', 'item_type': 'word',
        'practice_skills': ['reading'],
    }).json()
    task = client.post(f"/api/items/{item['id']}/practice").json()['tasks'][0]
    with deps.connect() as conn:
        conn.executemany(
            """INSERT INTO learning_items
               (id, text, item_type, meaning_zh, priority, practice_skills, started_at, status)
               VALUES (?, ?, 'word', '未来复习', 'recognize', '["reading"]', CURRENT_TIMESTAMP, 'learning')""",
            [(f'future-{index}', f'future-{index}') for index in range(1000)],
        )
        conn.executemany(
            """INSERT INTO item_skill_states (id, item_id, skill, review_count, next_review_at)
               VALUES (?, ?, 'reading', 1, ?)""",
            [(f'future-state-{index}', f'future-{index}', next_study_day_at(future_days)) for index in range(1000)],
        )
    decoded = 0
    original = items_service.selected_practice_skills

    def count_decoded(value):
        nonlocal decoded
        decoded += 1
        return original(value)

    monkeypatch.setattr(items_service, 'selected_practice_skills', count_decoded)
    response = client.post(f"/api/practice/{task['id']}/submit", json={'user_answer': task['correct_answer']})
    assert response.status_code == 200
    assert response.json()['new_skill_score'] == 12
    assert response.json()['next_review_at'] == next_study_day_at(expected_days)
    assert decoded < decode_limit, f'Submission decoded {decoded} items beyond the needed review capacity'
    assert client.get(f"/api/items/{item['id']}").json()['skills']['reading'] == 12
