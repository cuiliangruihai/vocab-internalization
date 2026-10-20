from api import deps
from api.init_db import backfill_skill_states
from api.services import items as items_service
from api.tests.helpers import fresh_app


def test_completed_backfills_do_not_compete_with_live_learning_writes(tmp_path, monkeypatch):
    """A web reload must not rewrite migrated desktop data while a learner writes."""
    client = fresh_app(tmp_path, monkeypatch)
    client.post('/api/items', json={
        'text': 'shared-startup', 'item_type': 'word', 'meaning_zh': '共用启动',
    }).json()
    with deps.connect() as conn:
        backfill_skill_states(conn)
        items_service.backfill_learning_memory(conn)
    with deps.connect() as learner, deps.connect() as startup:
        learner.execute('BEGIN IMMEDIATE')
        startup.execute('PRAGMA busy_timeout = 50')
        backfill_skill_states(startup)
        items_service.backfill_learning_memory(startup)
        assert not startup.in_transaction
    assert client.get('/api/practice/today?include_tasks=false').status_code == 200


def test_homepage_can_refresh_while_another_client_initializes(tmp_path, monkeypatch):
    from contextlib import contextmanager
    import api.init_db as database_init

    client = fresh_app(tmp_path, monkeypatch)
    assert client.get('/api/practice/today?include_tasks=false').status_code == 200
    # A committed setting change makes the next homepage read refresh its plan.
    with deps.connect() as conn:
        conn.execute("UPDATE user_learning_settings SET daily_new_limit = daily_new_limit + 1")

    connect = deps.connect

    @contextmanager
    def short_wait_connect():
        with connect() as conn:
            conn.execute('PRAGMA busy_timeout = 50')
            yield conn

    seed_decks = database_init.seed_system_decks
    responses = []

    def seed_while_desktop_refreshes(conn):
        # Pause startup at a real boundary and make a second client's request.
        responses.append(client.get('/api/practice/today?include_tasks=false'))
        seed_decks(conn)

    monkeypatch.setattr(deps, 'connect', short_wait_connect)
    monkeypatch.setattr(database_init, 'seed_system_decks', seed_while_desktop_refreshes)
    database_init.init_db()
    assert [response.status_code for response in responses] == [200]


def test_unchanged_system_decks_keep_existing_entry_ids(tmp_path, monkeypatch):
    from api.init_db import seed_system_decks

    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        before = [tuple(row) for row in conn.execute('SELECT * FROM deck_entries ORDER BY id')]
        seed_system_decks(conn)
        after = [tuple(row) for row in conn.execute('SELECT * FROM deck_entries ORDER BY id')]
    assert after == before


def test_backfill_still_repairs_missing_skills_and_legacy_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post('/api/items', json={
        'text': 'legacy-startup', 'item_type': 'word', 'meaning_zh': '旧版启动',
    }).json()
    with deps.connect() as conn:
        conn.execute("DELETE FROM item_skill_states WHERE item_id=? AND skill='speaking'", (item['id'],))
        conn.execute('UPDATE learning_items SET skill_interval_version=0 WHERE id=?', (item['id'],))
        backfill_skill_states(conn)
        items_service.backfill_learning_memory(conn)
        assert conn.execute('SELECT COUNT(*) FROM item_skill_states WHERE item_id=?', (item['id'],)).fetchone()[0] == 5
        assert conn.execute('SELECT skill_interval_version FROM learning_items WHERE id=?', (item['id'],)).fetchone()[0] == 1


def test_system_decks_still_refresh_when_wordbook_changes(tmp_path, monkeypatch):
    from api.init_db import seed_system_decks

    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET text='changed-entry' WHERE book_id='cet4' AND position=1")
        seed_system_decks(conn)
        row = conn.execute("SELECT text, normalized_text FROM deck_entries WHERE deck_id='cet4' AND position=1").fetchone()
        assert tuple(row) == ('changed-entry', 'changed-entry')
