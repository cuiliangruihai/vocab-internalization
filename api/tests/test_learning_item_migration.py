from __future__ import annotations

import hashlib
import sqlite3

import pytest

from scripts.merge_duplicate_learning_items import execute_merge, preview_duplicates


def _database(path, *, with_duplicates=True):
    conn = sqlite3.connect(path)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(
        """
        CREATE TABLE learning_items (
            id TEXT PRIMARY KEY, user_id TEXT, text TEXT NOT NULL,
            normalized_text TEXT NOT NULL DEFAULT '', item_type TEXT NOT NULL,
            meaning_zh TEXT NOT NULL, phonetic TEXT, phonetic_parts TEXT,
            example_sentence TEXT, example_translation TEXT, priority TEXT,
            source_type TEXT, difficulty INTEGER, status TEXT, queue_priority INTEGER DEFAULT 0,
            note TEXT, started_at TEXT, created_at TEXT, updated_at TEXT
        );
        CREATE TABLE item_skill_states (
            id TEXT PRIMARY KEY, user_id TEXT, item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
            skill TEXT NOT NULL, score INTEGER DEFAULT 0, stability_level INTEGER DEFAULT 0,
            ease_level INTEGER DEFAULT 0, review_count INTEGER DEFAULT 0, retrieval_count INTEGER DEFAULT 0,
            mistake_count INTEGER DEFAULT 0, lapse_count INTEGER DEFAULT 0, consecutive_successes INTEGER DEFAULT 0,
            last_result TEXT, last_interval_days REAL DEFAULT 0, last_success_at TEXT, last_mistake_type TEXT,
            next_practice_focus TEXT, last_reviewed_at TEXT, next_review_at TEXT, created_at TEXT, updated_at TEXT,
            UNIQUE(item_id, skill)
        );
        CREATE TABLE practice_tasks (
            id TEXT PRIMARY KEY, user_id TEXT, item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
            skill TEXT NOT NULL, task_type TEXT, prompt TEXT, correct_answer TEXT, options TEXT,
            status TEXT DEFAULT 'pending', created_at TEXT, completed_at TEXT
        );
        CREATE TABLE practice_results (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES practice_tasks(id),
            item_id TEXT NOT NULL REFERENCES learning_items(id), skill TEXT, user_answer TEXT
        );
        CREATE TABLE mistakes (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES learning_items(id), skill TEXT, note TEXT
        );
        CREATE TABLE audio_assets (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
            provider TEXT NOT NULL, model TEXT NOT NULL, voice TEXT NOT NULL, format TEXT NOT NULL,
            file_path TEXT NOT NULL, created_at TEXT, UNIQUE(item_id, provider, model, voice, format)
        );
        CREATE TABLE item_senses (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
            meaning_zh TEXT NOT NULL, part_of_speech TEXT, source_article_id TEXT, source_sentence TEXT,
            is_primary INTEGER DEFAULT 0, created_at TEXT, UNIQUE(item_id, meaning_zh)
        );
        CREATE TABLE item_examples (
            id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
            sentence TEXT NOT NULL, translation TEXT, source_article_id TEXT, source_url TEXT, created_at TEXT,
            UNIQUE(item_id, sentence)
        );
        CREATE TABLE reading_events (
            id TEXT PRIMARY KEY, item_id TEXT REFERENCES learning_items(id) ON DELETE SET NULL, token TEXT
        );
        CREATE TABLE learning_daily_plan_items (
            user_scope TEXT NOT NULL, plan_date TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES learning_items(id),
            plan_kind TEXT NOT NULL, position INTEGER NOT NULL, prompt_count INTEGER DEFAULT 0,
            is_active INTEGER DEFAULT 1, created_at TEXT, PRIMARY KEY(user_scope, plan_date, item_id, plan_kind)
        );
        """
    )
    if with_duplicates:
        conn.executemany(
            """INSERT INTO learning_items
               (id, text, normalized_text, item_type, meaning_zh, priority, source_type, status,
                created_at, updated_at) VALUES (?, ?, ?, 'word', ?, 'core', ?, 'new', ?, ?)""",
            [
                ("canonical", "Apple", "apple", "苹果", "wordbook", "2024-01-01", "2024-01-01"),
                ("duplicate", " apple ", "apple", "苹果（水果）", "manual", "2024-02-01", "2024-02-01"),
            ],
        )
        conn.executemany(
            """INSERT INTO item_skill_states
               (id, item_id, skill, score, stability_level, ease_level, review_count, retrieval_count,
                mistake_count, lapse_count, next_review_at, updated_at)
               VALUES (?, ?, 'reading', ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                ("state-a", "canonical", 40, 3, 2, 2, 3, 1, 0, "2024-12-01", "2024-01-10"),
                ("state-b", "duplicate", 60, 1, 9, 5, 7, 2, 1, "2024-11-01", "2024-02-10"),
            ],
        )
        conn.executemany(
            "INSERT INTO practice_tasks (id, item_id, skill, status, created_at) VALUES (?, ?, 'reading', 'pending', ?)",
            [("task-old", "canonical", "2024-01-10"), ("task-new", "duplicate", "2024-02-10")],
        )
        conn.execute("INSERT INTO practice_results (id, task_id, item_id, skill, user_answer) VALUES ('result-a', 'task-old', 'canonical', 'reading', 'wrong')")
        conn.execute("INSERT INTO mistakes (id, item_id, skill, note) VALUES ('mistake-b', 'duplicate', 'reading', 'remembered context')")
        conn.execute("INSERT INTO item_senses (id, item_id, meaning_zh, created_at) VALUES ('sense-a', 'canonical', '苹果', '2024-01-01')")
        conn.execute("INSERT INTO item_senses (id, item_id, meaning_zh, created_at) VALUES ('sense-b', 'duplicate', '苹果', '2024-02-01')")
        conn.execute("INSERT INTO item_senses (id, item_id, meaning_zh, created_at) VALUES ('sense-c', 'duplicate', '苹果公司', '2024-02-02')")
        conn.execute("INSERT INTO item_examples (id, item_id, sentence, translation) VALUES ('example-b', 'duplicate', 'An apple fell.', '一个苹果掉下来了。')")
        conn.execute("INSERT INTO reading_events (id, item_id, token) VALUES ('event-b', 'duplicate', 'apple')")
        conn.executemany(
            "INSERT INTO learning_daily_plan_items VALUES ('anonymous', '2024-03-01', ?, 'new', ?, ?, 1, '2024-03-01')",
            [("canonical", 0, 1), ("duplicate", 1, 2)],
        )
    conn.commit()
    conn.close()


def test_preview_is_read_only_and_reports_only_duplicate_counts(tmp_path):
    path = tmp_path / "learning.sqlite"
    _database(path)
    before = hashlib.sha256(path.read_bytes()).hexdigest()

    summary = preview_duplicates(path)

    assert summary == {"duplicate_groups": 1, "duplicate_items": 1}
    assert hashlib.sha256(path.read_bytes()).hexdigest() == before


def test_execute_merges_history_creates_backup_and_installs_identity_indexes(tmp_path):
    path = tmp_path / "learning.sqlite"
    audio_dir = tmp_path / "audio"
    audio_dir.mkdir()
    (audio_dir / "canonical.wav").write_bytes(b"canonical audio")
    (audio_dir / "duplicate.wav").write_bytes(b"duplicate audio")
    _database(path)
    with sqlite3.connect(path) as conn:
        conn.executemany(
            "INSERT INTO audio_assets (id, item_id, provider, model, voice, format, file_path) VALUES (?, ?, 'mimo', 'm', 'v', 'wav', ?)",
            [("audio-a", "canonical", "canonical.wav"), ("audio-b", "duplicate", "duplicate.wav")],
        )
        conn.commit()

    result = execute_merge(path, backup_dir=tmp_path / "backups", audio_dir=audio_dir)

    assert result["groups_merged"] == 1
    assert result["duplicate_items_removed"] == 1
    assert result["backup_path"].is_file()
    with sqlite3.connect(result["backup_path"]) as backup:
        assert backup.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 2
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        assert conn.execute("SELECT id FROM learning_items").fetchall()[0]["id"] == "canonical"
        state = conn.execute("SELECT * FROM item_skill_states WHERE item_id='canonical' AND skill='reading'").fetchone()
        assert state["score"] == 60
        assert state["stability_level"] == 1
        assert state["ease_level"] == 9
        assert state["review_count"] == 7
        assert state["retrieval_count"] == 10
        assert state["mistake_count"] == 3
        assert state["lapse_count"] == 1
        assert state["next_review_at"] == "2024-11-01"
        assert conn.execute("SELECT status FROM practice_tasks WHERE id='task-old'").fetchone()[0] == "superseded"
        assert conn.execute("SELECT item_id FROM practice_results WHERE id='result-a'").fetchone()[0] == "canonical"
        assert conn.execute("SELECT item_id FROM mistakes WHERE id='mistake-b'").fetchone()[0] == "canonical"
        assert conn.execute("SELECT item_id FROM audio_assets").fetchone()[0] == "canonical"
        assert conn.execute("SELECT id FROM audio_assets").fetchone()[0] == "audio-a"
        assert conn.execute("SELECT COUNT(*) FROM item_senses WHERE item_id='canonical'").fetchone()[0] == 3
        assert conn.execute("SELECT item_id FROM item_examples WHERE id='example-b'").fetchone()[0] == "canonical"
        assert conn.execute("SELECT item_id FROM reading_events WHERE id='event-b'").fetchone()[0] == "canonical"
        plan = conn.execute("SELECT position, prompt_count FROM learning_daily_plan_items WHERE item_id='canonical'").fetchone()
        assert tuple(plan) == (0, 2)
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('uq_learning_items_anonymous_term', 'uq_learning_items_user_term')").fetchone()[0] == 2
        conn.execute(
            """INSERT INTO learning_items
               (id, user_id, text, normalized_text, item_type, meaning_zh)
               VALUES ('separate-user', 'learner-a', 'apple', 'apple', 'word', '苹果')"""
        )
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """INSERT INTO learning_items
                   (id, text, normalized_text, item_type, meaning_zh)
                   VALUES ('duplicate-anonymous', ' apple ', 'apple', 'word', '苹果')"""
            )
    assert (audio_dir / "canonical.wav").is_file()
    assert (audio_dir / "duplicate.wav").is_file()


def test_execute_uses_other_item_audio_when_canonical_file_is_missing(tmp_path):
    path = tmp_path / "learning.sqlite"
    audio_dir = tmp_path / "audio"
    audio_dir.mkdir()
    (audio_dir / "duplicate.wav").write_bytes(b"available audio")
    _database(path)
    with sqlite3.connect(path) as conn:
        conn.executemany(
            "INSERT INTO audio_assets (id, item_id, provider, model, voice, format, file_path) VALUES (?, ?, 'mimo', 'm', 'v', 'wav', ?)",
            [("audio-a", "canonical", "missing.wav"), ("audio-b", "duplicate", "duplicate.wav")],
        )
        conn.commit()

    execute_merge(path, backup_dir=tmp_path / "backups", audio_dir=audio_dir)

    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT id, item_id, file_path FROM audio_assets").fetchone() == (
            "audio-b", "canonical", "duplicate.wav"
        )
    assert (audio_dir / "duplicate.wav").is_file()


def test_execute_rolls_back_the_merge_when_sqlite_rejects_a_row_delete(tmp_path):
    path = tmp_path / "learning.sqlite"
    _database(path)
    with sqlite3.connect(path) as conn:
        conn.execute(
            "CREATE TRIGGER prevent_duplicate_delete BEFORE DELETE ON learning_items "
            "WHEN OLD.id='duplicate' BEGIN SELECT RAISE(ABORT, 'forced failure'); END"
        )
        conn.commit()

    with pytest.raises(sqlite3.IntegrityError, match="forced failure"):
        execute_merge(path, backup_dir=tmp_path / "backups", audio_dir=tmp_path)

    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 2
        assert conn.execute("SELECT COUNT(*) FROM item_skill_states").fetchone()[0] == 2
    assert list((tmp_path / "backups").glob("*.sqlite3"))
