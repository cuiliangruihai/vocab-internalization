from __future__ import annotations

from contextlib import contextmanager

from api import deps
from api.tests.helpers import fresh_app


def test_item_pages_are_bounded_stable_and_filtered(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    for index in range(7):
        response = client.post('/api/items', json={
            'text': f'page-word-{index}', 'meaning_zh': '分页测试', 'item_type': 'word',
        })
        assert response.status_code == 201
    first = client.get('/api/items?limit=3&offset=0').json()
    second = client.get('/api/items?limit=3&offset=3').json()
    assert first['total'] == second['total'] == 7
    assert len(first['items']) == len(second['items']) == 3
    assert not ({item['id'] for item in first['items']} & {item['id'] for item in second['items']})
    assert client.get('/api/items?limit=0').status_code == 422
    assert client.get('/api/items?offset=-1').status_code == 422
    assert client.get('/api/items?status=learning&limit=3').json()['total'] == 0


def test_item_listing_query_count_does_not_grow_per_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post('/api/learning/batch', json={'items': [
        {'text': f'query-budget-{index}', 'meaning_zh': '查询预算'} for index in range(60)
    ]})
    statements = []
    original = deps.connect

    @contextmanager
    def traced_connect():
        with original() as conn:
            conn.set_trace_callback(statements.append)
            yield conn

    monkeypatch.setattr(deps, 'connect', traced_connect)
    response = client.get('/api/items?limit=50')
    assert response.status_code == 200
    assert len(response.json()['items']) == 50
    assert len(statements) <= 12


def test_learning_set_pages_and_moves_across_page_boundaries(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post('/api/learning/sets', json={'name': '分页顺序', 'entries': [
        {'text': f'entry-{index}', 'meaning_zh': '条目'} for index in range(45)
    ]}).json()
    url = f"/api/learning/sets/{created['id']}/entries"
    first = client.get(url + '?limit=40').json()
    assert first['total'] == 45
    assert len(first['entries']) == 40
    moved = client.patch(url + '/move', json={'text': 'entry-39', 'direction': 1, 'expected_position': 39})
    assert moved.status_code == 200
    assert client.get(url + '?limit=40').json()['entries'][-1]['text'] == 'entry-40'
    assert client.get(url + '?limit=40&offset=40').json()['entries'][0]['text'] == 'entry-39'
    assert client.patch(url + '/move', json={'text': 'entry-39', 'direction': -1, 'expected_position': 39}).status_code == 409


def test_repeated_plan_and_progress_reads_do_not_write_and_intake_invalidates(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    assert client.get('/api/learning/plan').status_code == 200
    writes = []
    original = deps.connect

    @contextmanager
    def traced_connect():
        with original() as conn:
            conn.set_trace_callback(lambda sql: writes.append(sql) if sql.lstrip().upper().startswith(
                ('INSERT', 'UPDATE', 'DELETE', 'BEGIN IMMEDIATE')) else None)
            yield conn

    monkeypatch.setattr(deps, 'connect', traced_connect)
    assert client.get('/api/learning/plan').status_code == 200
    assert client.get('/api/learning/progress').status_code == 200
    assert client.get('/api/practice/today?include_tasks=false').status_code == 200
    assert writes == []
    created = client.post('/api/items', json={'text': 'invalidates-plan', 'meaning_zh': '刷新计划', 'item_type': 'word'})
    assert created.status_code == 201
    summary = client.get('/api/practice/today?include_tasks=false').json()
    assert summary['learning_count'] == 1
    assert client.get('/api/learning/plan').json()['new_items'][0]['id'] == created.json()['id']


def test_video_summary_detail_and_range_are_separate(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, 'VIDEO_LIBRARY_DIR', tmp_path / 'videos')
    content = b'0123456789' * 10
    clip = client.post('/api/learning/video-library', files={'file': ('sample.mp4', content, 'video/mp4')}).json()
    url = f"/api/learning/video-library/{clip['id']}"
    client.put(url, json={'sentences': [{'id': 's1', 'text': 'Small video.', 'start': 0, 'end': 1}], 'learned_words': ['Small']})
    summary = client.get('/api/learning/video-library?summary=true').json()['clips'][0]
    assert summary['sentenceCount'] == 1
    assert 'sentences' not in summary and 'learnedWords' not in summary
    detail = client.get(url)
    assert detail.status_code == 200
    assert detail.json()['sentences'][0]['text'] == 'Small video.'
    part = client.get(url + '/file', headers={'Range': 'bytes=10-19'})
    assert part.status_code == 206
    assert part.content == content[10:20]
    assert part.headers['content-range'] == 'bytes 10-19/100'


def test_term_matches_find_items_outside_first_page_and_preserve_ownership(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    headers = []
    for name in ('alice', 'bob'):
        registered = client.post('/api/auth/register', json={'email': f'{name}@example.test', 'password': 'password123'})
        headers.append({'Authorization': f"Bearer {registered.json()['access_token']}"})
    client.post('/api/learning/batch', headers=headers[0], json={'items': [
        {'text': f'match-{index}', 'meaning_zh': '匹配'} for index in range(60)
    ]})
    page = client.get('/api/items?limit=50', headers=headers[0]).json()['items']
    outside = next(f'match-{index}' for index in range(60) if f'match-{index}' not in {item['text'] for item in page})
    found = client.post('/api/items/matches', headers=headers[0], json={'terms': [outside]}).json()['items']
    assert [item['text'] for item in found] == [outside]
    assert set(found[0]['skills']) == {'reading', 'listening', 'spelling', 'speaking', 'usage'}
    assert client.post('/api/items/matches', headers=headers[1], json={'terms': [outside]}).json()['items'] == []


def test_practiced_today_respects_four_am_boundary_and_mixed_timestamp_formats(tmp_path, monkeypatch):
    from datetime import date
    from api.services import study_calendar

    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(study_calendar, 'study_day', lambda: date(2026, 10, 8))
    item = client.post('/api/items', json={'text': 'boundary', 'meaning_zh': '边界', 'item_type': 'word'}).json()
    task = client.post(f"/api/items/{item['id']}/practice").json()['tasks'][0]
    for index, (stamp, expected) in enumerate([
        ('2026-10-07 19:59:59', False),
        ('2026-10-07 20:00:00', True),
        ('2026-10-08T03:59:59+08:00', False),
        ('2026-10-08T04:00:00+08:00', True),
        ('2026-10-08 19:59:59', True),
        ('2026-10-08T20:00:00+00:00', False),
    ]):
        with deps.connect() as conn:
            conn.execute('DELETE FROM practice_results WHERE item_id=?', (item['id'],))
            conn.execute("INSERT INTO practice_results(id,task_id,item_id,skill,task_type,created_at) VALUES(?,?,?,'reading','choice',?)",
                         (f'boundary-{index}', task['id'], item['id'], stamp))
        assert client.get(f"/api/items/{item['id']}").json()['practiced_today'] is expected


def test_plan_version_is_scoped_and_day_and_settings_changes_invalidate(tmp_path, monkeypatch):
    from api.services import daily_plan
    client = fresh_app(tmp_path, monkeypatch)
    headers = []
    for name in ('version-alice', 'version-bob'):
        registered = client.post('/api/auth/register', json={'email': f'{name}@example.test', 'password': 'password123'}).json()
        headers.append((registered['user']['id'], {'Authorization': f"Bearer {registered['access_token']}"}))
    for _, auth in headers:
        client.get('/api/learning/plan', headers=auth)
    client.post('/api/items', headers=headers[1][1], json={'text': 'bob-only', 'meaning_zh': '隔离', 'item_type': 'word'})
    with deps.connect() as conn:
        assert daily_plan._current_plan_version(conn, headers[0][0])
        assert not daily_plan._current_plan_version(conn, headers[1][0])
        conn.execute("UPDATE learning_daily_plan_state SET plan_date='2000-01-01' WHERE user_scope=?", (f'user:{headers[0][0]}',))
        assert not daily_plan._current_plan_version(conn, headers[0][0])
    client.get('/api/learning/plan', headers=headers[0][1])
    monkeypatch.setenv('MIXED_PRACTICE_SKILLS', 'reading')
    with deps.connect() as conn:
        assert not daily_plan._current_plan_version(conn, headers[0][0])


def test_plan_waiting_list_matches_queue_excluding_scheduled_and_started_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post('/api/learning/batch', json={'items': [
        {'text': f'waiting-{i}', 'meaning_zh': '待安排'} for i in range(3)
    ]})
    client.put('/api/learning/settings', json={'daily_new_limit': 1})
    plan = client.get('/api/learning/plan').json()
    queue = client.get('/api/learning/queue').json()
    assert {item['id'] for item in plan['waiting_items']} == {item['id'] for item in queue['items']}
    assert len(plan['waiting_items']) == 2
    assert not ({item['id'] for item in plan['waiting_items']} & {item['id'] for item in plan['new_items']})
    client.get('/api/practice/today')
    after = client.get('/api/learning/plan').json()
    queue_after = client.get('/api/learning/queue').json()
    assert {item['id'] for item in after['waiting_items']} == {item['id'] for item in queue_after['items']}
    with deps.connect() as conn:
        for item in after['waiting_items']:
            assert conn.execute('SELECT started_at FROM learning_items WHERE id=?', (item['id'],)).fetchone()[0] is None


def test_video_entries_with_duplicate_positions_can_move(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    for text in ('first', 'second', 'third'):
        result = client.post('/api/learning/videos/import', json={
            'video_id': 'batch-order', 'title': '多次导入', 'items': [
                {'text': text, 'meaning_zh': '顺序', 'sentence': text, 'start_seconds': 0},
            ],
        })
        assert result.status_code == 201
    set_id = result.json()['learning_set']['id']
    url = f'/api/learning/sets/{set_id}/entries'
    before = client.get(url).json()['entries']
    assert [item['position'] for item in before] == [0, 0, 0]
    assert client.patch(url + '/move', json={'text': 'first', 'direction': 1, 'expected_position': 0}).status_code == 200
    after = client.get(url).json()['entries']
    assert [item['text'] for item in after] == ['second', 'first', 'third']
    assert [item['position'] for item in after] == [0, 1, 2]
    with deps.connect() as conn:
        memberships = conn.execute('SELECT normalized_text, position FROM learning_set_memberships WHERE learning_set_id=? ORDER BY position', (set_id,)).fetchall()
        assert [(row['normalized_text'], row['position']) for row in memberships] == [('second', 0), ('first', 1), ('third', 2)]


def test_progress_read_uses_one_snapshot_during_concurrent_write(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post('/api/items', json={'text': 'read-snapshot', 'meaning_zh': '读快照', 'item_type': 'word'}).json()
    client.put('/api/learning/settings', json={'daily_new_limit': 0})
    client.get('/api/learning/plan')
    original = deps.connect
    changed = False

    @contextmanager
    def concurrent_write_connect():
        with original() as conn:
            def write_between_queries(sql):
                nonlocal changed
                if not changed and 'AS started_count' in sql:
                    changed = True
                    with original() as writer:
                        writer.execute("UPDATE learning_items SET started_at='2026-10-01T00:00:00+00:00',status='learning' WHERE id=?", (item['id'],))
            conn.set_trace_callback(write_between_queries)
            yield conn

    monkeypatch.setattr(deps, 'connect', concurrent_write_connect)
    progress = client.get('/api/learning/progress').json()
    assert changed
    assert (progress['queued_items'], progress['started_items']) == (1, 0)
    after = client.get('/api/learning/progress').json()
    assert (after['queued_items'], after['started_items']) == (0, 1)


def test_morphology_uses_precomputed_family_index_without_scanning_full_lexicon(tmp_path, monkeypatch):
    from api.services import morphology

    client = fresh_app(tmp_path, monkeypatch)
    sample_word = next(
        word for word, record in morphology.reviewed_lexicon().items()
        if record.get('category') != 'simple_or_opaque'
    )
    warm = client.get(f'/api/morphology?text={sample_word}')
    assert warm.status_code == 200
    expected = warm.json()
    assert expected['analysis'] is not None

    def fail_if_rescanned(*_args, **_kwargs):
        raise AssertionError('warm morphology lookup should use the precomputed family index')

    monkeypatch.setattr(morphology, '_family_cores', fail_if_rescanned)
    cached = client.get(f'/api/morphology?text={sample_word}')
    assert cached.status_code == 200
    assert cached.json() == expected


def test_practice_task_word_card_snapshot_includes_inflection_state_and_video_contexts(tmp_path, monkeypatch):
    from api.services import agent

    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, 'sensenova_inflection', lambda *_: None)
    imported = client.post('/api/learning/videos/import', json={
        'video_id': 'perf-card-video',
        'title': '词卡上下文视频',
        'items': [
            {'text': 'working', 'meaning_zh': '工作', 'sentence': 'I am working now.', 'start_seconds': 5},
        ],
    })
    assert imported.status_code == 201
    set_id = imported.json()['learning_set']['id']
    client.put('/api/learning/settings', json={'selected_learning_set_ids': [set_id], 'daily_new_limit': 5})

    today = client.get('/api/practice/today')
    assert today.status_code == 200
    tasks = today.json()['tasks']
    assert tasks
    card = tasks[0]['word_card_item']
    assert card['inflection_checked'] is True
    assert any(form['text'] == 'working' for form in card['inflection_forms'])
    assert card['video_contexts'] and card['video_contexts'][0]['video_id'] == 'perf-card-video'


def test_reopening_practice_round_reuses_pending_tasks_without_writes(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post('/api/learning/batch', json={'items': [
        {'text': f'reopen-{index}', 'meaning_zh': f'重开释义{index}'} for index in range(5)
    ]})
    first = client.get('/api/practice/today?skill=reading')
    assert first.status_code == 200
    first_tasks = first.json()['tasks']
    assert len(first_tasks) == 5

    writes = []
    original = deps.connect

    @contextmanager
    def traced_connect():
        with original() as conn:
            conn.set_trace_callback(lambda sql: writes.append(sql) if sql.lstrip().upper().startswith(
                ('INSERT', 'UPDATE', 'DELETE')) else None)
            yield conn

    monkeypatch.setattr(deps, 'connect', traced_connect)
    second = client.get('/api/practice/today?skill=reading')
    assert second.status_code == 200
    second_tasks = second.json()['tasks']
    assert writes == []
    assert [(task['id'], task['options']) for task in second_tasks] == [
        (task['id'], task['options']) for task in first_tasks
    ]

    # Updating an item's gloss still refreshes its pending task on reopen.
    target_id = first_tasks[0]['item_id']
    monkeypatch.setattr(deps, 'connect', original)
    updated = client.put(f'/api/items/{target_id}', json={'meaning_zh': '更新后的新释义'})
    assert updated.status_code == 200
    refreshed = client.get('/api/practice/today?skill=reading').json()['tasks']
    refreshed_target = next(task for task in refreshed if task['item_id'] == target_id)
    assert refreshed_target['correct_answer'] == '更新后的新释义'
    assert '更新后的新释义' in refreshed_target['options']


def test_word_book_overview_handles_direct_and_inflection_alias_matches(tmp_path, monkeypatch):
    from api.services import agent

    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, 'sensenova_inflection', lambda *_: None)
    # Direct match path (no resolved form decisions yet).
    assert client.post('/api/items', json={'text': 'apple', 'meaning_zh': '苹果', 'item_type': 'word'}).status_code == 201
    direct = client.get('/api/wordbook').json()['word_book']
    assert direct['matched_items'] == 1
    assert 'apple' not in direct['next_words']

    # Inflection alias path (a reviewed form decision exists for the learner).
    assert client.post('/api/items', json={'text': 'working', 'meaning_zh': '工作', 'item_type': 'word'}).status_code == 201
    aliased = client.get('/api/wordbook').json()['word_book']
    assert aliased['matched_items'] >= 1
    assert 'apple' not in aliased['next_words']
