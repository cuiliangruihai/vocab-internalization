from __future__ import annotations

import os
import re
from pathlib import Path
from uuid import uuid4

from api import config
from api import db
from api import deps
from api.services import items as items_service
from api.services.study_calendar import REVIEW_UTC_DATE_BUCKET
from api.utils import normalize_term

CET_WORD_LIST_PATH = config.DEFAULT_CET_WORD_LIST_PATH
CET_WORD_BOOK_ID = config.CET_WORD_BOOK_ID
CET4_WORD_LIST_PATH = config.DEFAULT_CET4_WORD_LIST_PATH
CET4_WORD_BOOK_ID = config.CET4_WORD_BOOK_ID
CET6_WORD_LIST_PATH = config.DEFAULT_CET6_WORD_LIST_PATH
CET6_WORD_BOOK_ID = config.CET6_WORD_BOOK_ID
KAOYAN_WORD_LIST_PATH = config.DEFAULT_KAOYAN_WORD_LIST_PATH
KAOYAN_WORD_BOOK_ID = config.KAOYAN_WORD_BOOK_ID
IELTS_WORD_LIST_PATH = config.DEFAULT_IELTS_WORD_LIST_PATH
IELTS_WORD_BOOK_ID = config.IELTS_WORD_BOOK_ID

ensure_columns = db.ensure_columns


def parse_word_list(path: Path) -> list[str]:
    if not path.exists():
        return []
    terms: list[str] = []
    seen: set[str] = set()
    for raw_line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = normalize_term(raw_line)
        if not line:
            continue
        candidates = [line]
        if "/" in line:
            candidates.extend(part.strip() for part in line.split("/"))
        candidates.extend(re.findall(r"[a-z]+(?:'[a-z]+)?", line))
        for candidate in candidates:
            term = normalize_term(candidate)
            if not term or term in seen:
                continue
            seen.add(term)
            terms.append(term)
    return terms


def backfill_skill_states(conn) -> None:
    rows = conn.execute(
        """SELECT id, user_id FROM learning_items
           WHERE (SELECT COUNT(*) FROM item_skill_states
                  WHERE item_id = learning_items.id AND skill IN (?, ?, ?, ?, ?)) < ?""",
        (*config.SKILLS, len(config.SKILLS)),
    ).fetchall()
    for row in rows:
        items_service.create_skill_states(conn, row["id"], row["user_id"])


def _word_book_definitions() -> list[tuple[str, str, Path, str]]:
    return [
        (
            CET_WORD_BOOK_ID,
            "CET4/6 词汇表",
            Path(os.environ.get("CET_WORD_LIST_PATH", str(CET_WORD_LIST_PATH))),
            "teal",
        ),
        (
            CET4_WORD_BOOK_ID,
            "CET4 词汇表",
            Path(os.environ.get("CET4_WORD_LIST_PATH", str(CET4_WORD_LIST_PATH))),
            "teal",
        ),
        (
            CET6_WORD_BOOK_ID,
            "CET6 词汇表",
            Path(os.environ.get("CET6_WORD_LIST_PATH", str(CET6_WORD_LIST_PATH))),
            "blue",
        ),
        (
            KAOYAN_WORD_BOOK_ID,
            "考研英语词汇表",
            Path(os.environ.get("KAOYAN_WORD_LIST_PATH", str(KAOYAN_WORD_LIST_PATH))),
            "coral",
        ),
        (
            IELTS_WORD_BOOK_ID,
            "雅思英语词汇表",
            Path(os.environ.get("IELTS_WORD_LIST_PATH", str(IELTS_WORD_LIST_PATH))),
            "gold",
        ),
    ]


def seed_word_book(conn, book_id: str, name: str, source_path: Path) -> None:
    terms = parse_word_list(source_path)
    existing_count = conn.execute(
        "SELECT COUNT(*) AS count FROM word_book_entries WHERE book_id = ?",
        (book_id,),
    ).fetchone()["count"]
    total_words = len(terms) if terms else existing_count
    conn.execute(
        """
        INSERT INTO word_books (id, name, source_path, total_words)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          source_path = excluded.source_path,
          total_words = excluded.total_words,
          updated_at = CURRENT_TIMESTAMP
        """,
        (book_id, name, str(source_path), total_words),
    )
    conn.execute(
        """
        INSERT OR IGNORE INTO word_book_progress (book_id, is_active, daily_new_goal)
        VALUES (?, 0, 10)
        """,
        (book_id,),
    )
    if not terms:
        return
    existing = conn.execute(
        "SELECT id, text, position FROM word_book_entries WHERE book_id = ? ORDER BY position", (book_id,)
    ).fetchall()
    if [row["text"] for row in existing] == terms:
        return
    desired = set(terms)
    by_term = {row["text"]: row for row in existing}
    conn.executemany("DELETE FROM word_book_entries WHERE id = ?", [(row["id"],) for row in existing if row["text"] not in desired])
    conn.executemany(
        "UPDATE word_book_entries SET position = ? WHERE id = ?",
        [(index + 1, by_term[term]["id"]) for index, term in enumerate(terms) if term in by_term and by_term[term]["position"] != index + 1],
    )
    conn.executemany(
        """
        INSERT INTO word_book_entries (id, book_id, text, position)
        VALUES (?, ?, ?, ?)
        """,
        [(str(uuid4()), book_id, term, index + 1) for index, term in enumerate(terms) if term not in by_term],
    )


def seed_cet_word_book(conn) -> None:
    """Keep the legacy helper available for migrations and tests."""
    book_id, name, source_path, _color = _word_book_definitions()[0]
    seed_word_book(conn, book_id, name, source_path)


def seed_word_books(conn) -> None:
    for book_id, name, source_path, _color in _word_book_definitions():
        seed_word_book(conn, book_id, name, source_path)
    from api.services.offline_dictionary import fill_wordbook_definitions, update_bundled_learning_materials
    fill_wordbook_definitions(conn)
    update_bundled_learning_materials(conn)


def seed_system_decks(conn) -> None:
    """Mirror every built-in word book as a system deck without touching study data."""
    for book_id, name, _source_path, color in _word_book_definitions():
        conn.execute(
            """
            INSERT INTO decks (id, name, description, color, source_type, is_system)
            VALUES (?, ?, ?, ?, 'wordbook', 1)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              description = excluded.description,
              color = excluded.color,
              updated_at = CURRENT_TIMESTAMP
            """,
            (book_id, name, "系统词书，可与后续卡组自由组合。", color),
        )
        rows = conn.execute(
            "SELECT text, position FROM word_book_entries WHERE book_id = ? ORDER BY position",
            (book_id,),
        ).fetchall()
        desired = [(row["text"], normalize_term(row["text"]), row["position"]) for row in rows]
        existing = [tuple(row) for row in conn.execute(
            "SELECT text, normalized_text, position FROM deck_entries WHERE deck_id = ? ORDER BY position, rowid",
            (book_id,),
        )]
        if existing == desired:
            continue
        conn.execute("DELETE FROM deck_entries WHERE deck_id = ?", (book_id,))
        conn.executemany(
            """
            INSERT INTO deck_entries (id, deck_id, text, normalized_text, position)
            VALUES (?, ?, ?, ?, ?)
            """,
            [(str(uuid4()), book_id, *entry) for entry in desired],
        )


def _ensure_learning_item_identity_indexes(conn) -> None:
    ensure_columns(
        conn,
        "learning_items",
        {
            "normalized_text": "TEXT NOT NULL DEFAULT ''",
            "queue_priority": "INTEGER NOT NULL DEFAULT 0",
        },
    )
    for row in conn.execute("SELECT id, text, normalized_text FROM learning_items").fetchall():
        normalized = normalize_term(row["text"])
        if row["normalized_text"] != normalized:
            conn.execute("UPDATE learning_items SET normalized_text = ? WHERE id = ?", (normalized, row["id"]))
    has_duplicates = conn.execute(
        """SELECT 1 FROM learning_items WHERE normalized_text != ''
           GROUP BY user_id, normalized_text HAVING COUNT(*) > 1 LIMIT 1"""
    ).fetchone()
    if has_duplicates:
        return
    conn.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_items_anonymous_term
           ON learning_items(normalized_text)
           WHERE user_id IS NULL AND normalized_text != ''"""
    )
    conn.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_items_user_term
           ON learning_items(user_id, normalized_text)
           WHERE user_id IS NOT NULL AND normalized_text != ''"""
    )


def init_db() -> None:
    with deps.connect() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
              id TEXT PRIMARY KEY,
              email TEXT NOT NULL UNIQUE,
              password_hash TEXT NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS course_daily_tasks (
              id TEXT PRIMARY KEY,
              user_scope TEXT NOT NULL,
              study_date TEXT NOT NULL,
              course_id TEXT NOT NULL,
              lesson_id TEXT NOT NULL,
              course_title TEXT NOT NULL,
              title TEXT NOT NULL,
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              completed_at TEXT,
              UNIQUE(user_scope, study_date, course_id, lesson_id)
            );

            CREATE TABLE IF NOT EXISTS course_card_tasks (
              id TEXT PRIMARY KEY,
              lesson_task_id TEXT NOT NULL REFERENCES course_daily_tasks(id) ON DELETE CASCADE,
              card_id TEXT NOT NULL,
              attempt_count INTEGER NOT NULL DEFAULT 0,
              last_answer TEXT,
              completed_at TEXT,
              UNIQUE(lesson_task_id, card_id)
            );
            CREATE TABLE IF NOT EXISTS course_card_progress (
              user_scope TEXT NOT NULL,
              card_id TEXT NOT NULL,
              correct_count INTEGER NOT NULL DEFAULT 0,
              review_date TEXT NOT NULL,
              PRIMARY KEY(user_scope, card_id)
            );

            CREATE TABLE IF NOT EXISTS sync_changes (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              entity_type TEXT NOT NULL,
              entity_id TEXT NOT NULL,
              operation TEXT NOT NULL,
              payload TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(user_id, entity_type, entity_id, updated_at)
            );

            CREATE TABLE IF NOT EXISTS learning_sync_local_state (
              singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
              device_id TEXT NOT NULL,
              account_id TEXT,
              cursor TEXT NOT NULL DEFAULT '0',
              bootstrapped INTEGER NOT NULL DEFAULT 0,
              updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS learning_sync_outbox (
              event_id TEXT PRIMARY KEY,
              device_id TEXT NOT NULL,
              event_type TEXT NOT NULL,
              payload TEXT NOT NULL,
              happened_at TEXT NOT NULL,
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              synced_at TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_learning_sync_outbox_pending
              ON learning_sync_outbox(created_at, event_id) WHERE synced_at IS NULL;

            CREATE TABLE IF NOT EXISTS learning_sync_inbox (
              event_id TEXT PRIMARY KEY,
              device_id TEXT NOT NULL,
              event_type TEXT NOT NULL,
              payload TEXT NOT NULL,
              happened_at TEXT NOT NULL,
              applied_at TEXT,
              received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS learning_items (
              id TEXT PRIMARY KEY,
              user_id TEXT,
              text TEXT NOT NULL,
              normalized_text TEXT NOT NULL DEFAULT '',
              item_type TEXT NOT NULL,
              meaning_zh TEXT NOT NULL,
              phonetic TEXT,
              phonetic_parts TEXT,
              example_sentence TEXT,
              example_translation TEXT,
              example_source_type TEXT NOT NULL DEFAULT 'ai',
              example_source_id TEXT,
              priority TEXT DEFAULT 'core',
              primary_skill TEXT NOT NULL DEFAULT 'reading',
              practice_skills TEXT NOT NULL DEFAULT '[]',
              mastery_score INTEGER NOT NULL DEFAULT 0,
              skill_interval_version INTEGER NOT NULL DEFAULT 1,
              memory_interval_step INTEGER NOT NULL DEFAULT 0,
              memory_next_review_at TEXT,
              memory_last_result TEXT,
              memory_last_reviewed_at TEXT,
              memory_review_count INTEGER NOT NULL DEFAULT 0,
              source_type TEXT DEFAULT 'manual',
              difficulty INTEGER DEFAULT 3,
              status TEXT DEFAULT 'new',
              queue_priority INTEGER NOT NULL DEFAULT 0,
              note TEXT,
              started_at TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS user_learning_settings (
              user_scope TEXT PRIMARY KEY,
              daily_new_limit INTEGER NOT NULL DEFAULT 10,
              daily_review_limit INTEGER NOT NULL DEFAULT 200,
              cross_skill_scoring_enabled INTEGER NOT NULL DEFAULT 1,
              selected_book_id TEXT,
              selected_learning_set_ids TEXT NOT NULL DEFAULT '[]',
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS learning_sets (
              id TEXT PRIMARY KEY,
              owner_scope TEXT NOT NULL,
              name TEXT NOT NULL,
              description TEXT,
              source_kind TEXT NOT NULL,
              source_id TEXT NOT NULL,
              position INTEGER NOT NULL DEFAULT 0,
              replay_available INTEGER NOT NULL DEFAULT 1,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(owner_scope, source_kind, source_id)
            );

            CREATE TABLE IF NOT EXISTS learning_set_entries (
              id TEXT PRIMARY KEY,
              learning_set_id TEXT NOT NULL REFERENCES learning_sets(id) ON DELETE CASCADE,
              text TEXT NOT NULL,
              normalized_text TEXT NOT NULL,
              item_type TEXT NOT NULL DEFAULT 'word',
              meaning_zh TEXT,
              phonetic TEXT,
              phonetic_parts TEXT,
              example_sentence TEXT,
              example_translation TEXT,
              position INTEGER NOT NULL DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(learning_set_id, normalized_text)
            );

            CREATE INDEX IF NOT EXISTS idx_learning_set_entries_order
              ON learning_set_entries(learning_set_id, position);
            CREATE INDEX IF NOT EXISTS idx_learning_set_entries_term
              ON learning_set_entries(normalized_text);

            CREATE TABLE IF NOT EXISTS learning_set_memberships (
              user_scope TEXT NOT NULL,
              learning_set_id TEXT NOT NULL REFERENCES learning_sets(id) ON DELETE CASCADE,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              normalized_text TEXT NOT NULL,
              position INTEGER NOT NULL DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY(user_scope, learning_set_id, item_id)
            );

            CREATE INDEX IF NOT EXISTS idx_learning_set_memberships_item
              ON learning_set_memberships(user_scope, item_id);

            CREATE TABLE IF NOT EXISTS video_contexts (
              id TEXT PRIMARY KEY,
              owner_scope TEXT NOT NULL,
              video_id TEXT NOT NULL,
              learning_set_id TEXT NOT NULL REFERENCES learning_sets(id) ON DELETE CASCADE,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              sentence TEXT NOT NULL,
              start_seconds REAL NOT NULL CHECK(start_seconds >= 0),
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(owner_scope, video_id, item_id)
            );

            CREATE INDEX IF NOT EXISTS idx_video_contexts_item
              ON video_contexts(owner_scope, item_id);

            CREATE TABLE IF NOT EXISTS video_library_files (
              id TEXT NOT NULL,
              owner_scope TEXT NOT NULL,
              title TEXT NOT NULL,
              file_name TEXT NOT NULL,
              mime_type TEXT NOT NULL,
              size INTEGER NOT NULL,
              sentences_json TEXT NOT NULL DEFAULT '[]',
              learned_words_json TEXT NOT NULL DEFAULT '[]',
              transcription_status TEXT NOT NULL DEFAULT 'idle',
              transcription_error TEXT,
              transcription_model TEXT,
              source_type TEXT NOT NULL DEFAULT 'local',
              source_url TEXT,
              external_video_id TEXT,
              duration_seconds REAL,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              PRIMARY KEY(owner_scope, id)
            );

            CREATE TABLE IF NOT EXISTS learning_daily_plan_items (
              user_scope TEXT NOT NULL,
              plan_date TEXT NOT NULL,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              plan_kind TEXT NOT NULL CHECK(plan_kind IN ('new', 'review')),
              position INTEGER NOT NULL DEFAULT 0,
              prompt_count INTEGER NOT NULL DEFAULT 0,
              is_active INTEGER NOT NULL DEFAULT 1,
              is_extra INTEGER NOT NULL DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY(user_scope, plan_date, item_id, plan_kind)
            );

            CREATE INDEX IF NOT EXISTS idx_learning_daily_plan_scope_date
              ON learning_daily_plan_items(user_scope, plan_date, plan_kind, position);

            CREATE TABLE IF NOT EXISTS learning_daily_plan_state (
              user_scope TEXT NOT NULL,
              plan_date TEXT NOT NULL,
              new_is_customized INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY(user_scope, plan_date)
            );

            CREATE TABLE IF NOT EXISTS learning_daily_plan_tasks (
              task_id TEXT PRIMARY KEY REFERENCES practice_tasks(id) ON DELETE CASCADE,
              user_scope TEXT NOT NULL,
              plan_date TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS item_skill_states (
              id TEXT PRIMARY KEY,
              user_id TEXT,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              skill TEXT NOT NULL,
              score INTEGER DEFAULT 0,
              stability_level INTEGER DEFAULT 0,
              ease_level INTEGER DEFAULT 0,
              review_count INTEGER DEFAULT 0,
              retrieval_count INTEGER DEFAULT 0,
              mistake_count INTEGER DEFAULT 0,
              lapse_count INTEGER DEFAULT 0,
              consecutive_successes INTEGER DEFAULT 0,
              last_result TEXT,
              last_interval_days REAL DEFAULT 0,
              last_success_at TEXT,
              last_mistake_type TEXT,
              next_practice_focus TEXT,
              last_reviewed_at TEXT,
              linked_review_count INTEGER NOT NULL DEFAULT 0,
              next_review_at TEXT DEFAULT CURRENT_TIMESTAMP,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(item_id, skill)
            );

            CREATE TABLE IF NOT EXISTS practice_tasks (
              id TEXT PRIMARY KEY,
              user_id TEXT,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              skill TEXT NOT NULL,
              task_type TEXT NOT NULL,
              prompt TEXT NOT NULL,
              correct_answer TEXT,
              options TEXT,
              status TEXT DEFAULT 'pending',
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              completed_at TEXT
            );

            CREATE TABLE IF NOT EXISTS practice_results (
              id TEXT PRIMARY KEY,
              user_id TEXT,
              task_id TEXT NOT NULL REFERENCES practice_tasks(id) ON DELETE CASCADE,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              skill TEXT NOT NULL,
              task_type TEXT NOT NULL,
              user_answer TEXT,
              correct_answer TEXT,
              is_correct INTEGER,
              self_rating TEXT,
              score_change INTEGER,
              linked_skill TEXT,
              linked_score_change INTEGER,
              stability_change INTEGER DEFAULT 0,
              interval_qualified INTEGER DEFAULT 0,
              feedback TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS mistakes (
              id TEXT PRIMARY KEY,
              user_id TEXT,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              skill TEXT NOT NULL,
              task_type TEXT NOT NULL,
              user_answer TEXT,
              correct_answer TEXT,
              mistake_type TEXT,
              note TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS word_books (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              source_path TEXT,
              total_words INTEGER DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS word_book_entries (
              id TEXT PRIMARY KEY,
              book_id TEXT NOT NULL REFERENCES word_books(id) ON DELETE CASCADE,
              text TEXT NOT NULL,
              position INTEGER NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(book_id, text)
            );

            CREATE TABLE IF NOT EXISTS word_book_progress (
              book_id TEXT PRIMARY KEY REFERENCES word_books(id) ON DELETE CASCADE,
              is_active INTEGER DEFAULT 0,
              daily_new_goal INTEGER DEFAULT 10,
              started_at TEXT,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS user_word_book_progress (
              user_id TEXT,
              book_id TEXT NOT NULL REFERENCES word_books(id) ON DELETE CASCADE,
              is_active INTEGER DEFAULT 0,
              daily_new_goal INTEGER DEFAULT 10,
              started_at TEXT,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(user_id, book_id)
            );

            CREATE TABLE IF NOT EXISTS word_book_quick_review_states (
              id TEXT PRIMARY KEY,
              user_scope TEXT NOT NULL,
              book_id TEXT NOT NULL REFERENCES word_books(id) ON DELETE CASCADE,
              normalized_text TEXT NOT NULL,
              state TEXT NOT NULL DEFAULT 'not_known',
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(user_scope, book_id, normalized_text)
            );

            CREATE INDEX IF NOT EXISTS idx_word_book_quick_review_scope
              ON word_book_quick_review_states(user_scope, book_id, state);

            CREATE TABLE IF NOT EXISTS decks (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              description TEXT,
              color TEXT DEFAULT 'teal',
              source_type TEXT DEFAULT 'manual',
              is_system INTEGER DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS deck_entries (
              id TEXT PRIMARY KEY,
              deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
              text TEXT NOT NULL,
              normalized_text TEXT NOT NULL,
              meaning_zh TEXT,
              item_type TEXT,
              position INTEGER DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(deck_id, normalized_text)
            );

            CREATE INDEX IF NOT EXISTS idx_deck_entries_deck_normalized
              ON deck_entries(deck_id, normalized_text);
            CREATE INDEX IF NOT EXISTS idx_deck_entries_normalized
              ON deck_entries(normalized_text);
            CREATE INDEX IF NOT EXISTS idx_learning_items_normalized
              ON learning_items(lower(trim(text)));
            CREATE INDEX IF NOT EXISTS idx_learning_items_user_normalized
              ON learning_items(user_id, lower(trim(text)));
            CREATE INDEX IF NOT EXISTS idx_word_book_entries_book_position
              ON word_book_entries(book_id, position);

            CREATE TABLE IF NOT EXISTS audio_assets (
              id TEXT PRIMARY KEY,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              text TEXT NOT NULL,
              provider TEXT NOT NULL,
              model TEXT NOT NULL,
              voice TEXT NOT NULL,
              format TEXT NOT NULL,
              file_path TEXT NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(item_id, provider, model, voice, format)
            );

            CREATE TABLE IF NOT EXISTS word_book_audio_assets (
              id TEXT PRIMARY KEY,
              normalized_text TEXT NOT NULL,
              text TEXT NOT NULL,
              provider TEXT NOT NULL,
              model TEXT NOT NULL,
              voice TEXT NOT NULL,
              format TEXT NOT NULL,
              file_path TEXT NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(normalized_text, provider, model, voice, format)
            );

            CREATE INDEX IF NOT EXISTS idx_word_book_audio_assets_text
              ON word_book_audio_assets(normalized_text);

            CREATE TABLE IF NOT EXISTS pronunciation_audio_assets (
              id TEXT PRIMARY KEY,
              normalized_text TEXT NOT NULL,
              text TEXT NOT NULL,
              provider TEXT NOT NULL,
              accent TEXT NOT NULL,
              speaker TEXT,
              phonetic TEXT,
              license_name TEXT,
              license_url TEXT,
              source_url TEXT,
              audio_key TEXT NOT NULL,
              format TEXT NOT NULL,
              file_path TEXT NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(normalized_text, provider, audio_key)
            );

            CREATE INDEX IF NOT EXISTS idx_pronunciation_audio_text
              ON pronunciation_audio_assets(normalized_text);

CREATE TABLE IF NOT EXISTS reading_articles (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              content TEXT NOT NULL,
              source_type TEXT DEFAULT 'paste',
              source_url TEXT,
              source_name TEXT,
              analysis_json TEXT,
              word_count INTEGER DEFAULT 0,
              unique_word_count INTEGER DEFAULT 0,
              known_percent REAL DEFAULT 0,
              difficulty TEXT DEFAULT '适中',
              topic TEXT,
              status TEXT DEFAULT 'reading',
              last_read_at TEXT,
              completed_at TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reading_transcription_jobs (
              article_id TEXT PRIMARY KEY REFERENCES reading_articles(id) ON DELETE CASCADE,
              status TEXT NOT NULL DEFAULT 'queued',
              provider TEXT,
              model TEXT,
              original_name TEXT,
              error TEXT,
              started_at TEXT,
              finished_at TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reading_enrichment_jobs (
  article_id TEXT PRIMARY KEY REFERENCES reading_articles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'idle',
  include_examples INTEGER NOT NULL DEFAULT 1,
  total INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  updated_words INTEGER NOT NULL DEFAULT 0,
  translated_sentences INTEGER NOT NULL DEFAULT 0,
  saved_examples INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  current_word TEXT,
  provider TEXT,
  last_error TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

            CREATE TABLE IF NOT EXISTS item_senses (
              id TEXT PRIMARY KEY,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              meaning_zh TEXT NOT NULL,
              part_of_speech TEXT,
              source_article_id TEXT REFERENCES reading_articles(id) ON DELETE SET NULL,
              source_sentence TEXT,
              is_primary INTEGER DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(item_id, meaning_zh)
            );

            CREATE TABLE IF NOT EXISTS item_examples (
              id TEXT PRIMARY KEY,
              item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
              sentence TEXT NOT NULL,
              translation TEXT,
              source_type TEXT NOT NULL DEFAULT 'ai',
              source_id TEXT,
              source_article_id TEXT REFERENCES reading_articles(id) ON DELETE SET NULL,
              source_url TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(item_id, sentence)
            );

            CREATE TABLE IF NOT EXISTS reading_events (
              id TEXT PRIMARY KEY,
              article_id TEXT NOT NULL REFERENCES reading_articles(id) ON DELETE CASCADE,
              item_id TEXT REFERENCES learning_items(id) ON DELETE SET NULL,
              token TEXT NOT NULL,
              lemma TEXT NOT NULL,
              sentence TEXT,
              event_type TEXT NOT NULL,
              metadata_json TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_reading_events_article
              ON reading_events(article_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_reading_events_lemma
              ON reading_events(lemma, event_type);
            CREATE INDEX IF NOT EXISTS idx_item_examples_item
              ON item_examples(item_id, created_at);

            CREATE TABLE IF NOT EXISTS exam_papers (
              id TEXT PRIMARY KEY,
              user_id TEXT,
              title TEXT NOT NULL,
              original_name TEXT NOT NULL,
              original_path TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'queued',
              parser_version TEXT,
              total_questions INTEGER DEFAULT 0,
              total_pages INTEGER DEFAULT 0,
              answer_key_status TEXT DEFAULT 'missing',
              is_learning INTEGER NOT NULL DEFAULT 0,
              last_error TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_jobs (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              kind TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'queued',
              stage TEXT,
              progress INTEGER DEFAULT 0,
              error TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              started_at TEXT,
              finished_at TEXT,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_sections (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              title TEXT NOT NULL,
              instructions TEXT,
              position INTEGER NOT NULL,
              source_page INTEGER,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_audio_assets (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              section_id TEXT REFERENCES exam_sections(id) ON DELETE SET NULL,
              source_url TEXT NOT NULL,
              source_page_url TEXT,
              original_name TEXT NOT NULL,
              file_path TEXT NOT NULL,
              mime_type TEXT NOT NULL DEFAULT 'audio/mp4',
              format TEXT NOT NULL DEFAULT 'm4a',
              duration_ms INTEGER DEFAULT 0,
              file_size INTEGER DEFAULT 0,
              checksum TEXT,
              transcript TEXT,
              segments_json TEXT NOT NULL DEFAULT '[]',
              status TEXT NOT NULL DEFAULT 'pending',
              error TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(paper_id, source_url)
            );

            CREATE TABLE IF NOT EXISTS exam_content_blocks (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              section_id TEXT REFERENCES exam_sections(id) ON DELETE SET NULL,
              block_type TEXT NOT NULL,
              title TEXT,
              content TEXT NOT NULL,
              image_path TEXT,
              source_page INTEGER,
              source_bbox TEXT,
              position INTEGER NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_option_groups (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              label TEXT,
              options_json TEXT NOT NULL,
              source_page INTEGER,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_questions (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              section_id TEXT REFERENCES exam_sections(id) ON DELETE SET NULL,
              content_block_id TEXT REFERENCES exam_content_blocks(id) ON DELETE SET NULL,
              option_group_id TEXT REFERENCES exam_option_groups(id) ON DELETE SET NULL,
              number INTEGER NOT NULL,
              question_type TEXT NOT NULL,
              prompt TEXT NOT NULL,
              options_json TEXT,
              correct_answer TEXT,
              answer_source TEXT DEFAULT 'none',
              reference_answer TEXT,
              points REAL,
              source_page INTEGER,
              source_bbox TEXT,
              confidence REAL DEFAULT 1,
              issue_codes TEXT,
              position INTEGER NOT NULL,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(paper_id, number)
            );

            CREATE TABLE IF NOT EXISTS exam_answer_sources (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              source_type TEXT NOT NULL,
              original_name TEXT,
              file_path TEXT,
              raw_text TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_attempts (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              user_id TEXT,
              mode TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'in_progress',
              duration_seconds INTEGER,
              started_at TEXT DEFAULT CURRENT_TIMESTAMP,
              submitted_at TEXT,
              score REAL,
              correct_count INTEGER DEFAULT 0,
              graded_count INTEGER DEFAULT 0,
              unanswered_count INTEGER DEFAULT 0,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS exam_answers (
              id TEXT PRIMARY KEY,
              attempt_id TEXT NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
              question_id TEXT NOT NULL REFERENCES exam_questions(id) ON DELETE CASCADE,
              answer_json TEXT NOT NULL,
              is_correct INTEGER,
              feedback TEXT,
              submitted_at TEXT,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(attempt_id, question_id)
            );

            CREATE TABLE IF NOT EXISTS exam_attempt_audio_plays (
              id TEXT PRIMARY KEY,
              attempt_id TEXT NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
              audio_asset_id TEXT NOT NULL REFERENCES exam_audio_assets(id) ON DELETE CASCADE,
              scope_key TEXT NOT NULL,
              played_at TEXT DEFAULT CURRENT_TIMESTAMP,
              UNIQUE(attempt_id, audio_asset_id, scope_key)
            );

            CREATE TABLE IF NOT EXISTS exam_annotations (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL REFERENCES exam_papers(id) ON DELETE CASCADE,
              user_id TEXT,
              section_id TEXT REFERENCES exam_sections(id) ON DELETE SET NULL,
              content_block_id TEXT NOT NULL REFERENCES exam_content_blocks(id) ON DELETE CASCADE,
              question_id TEXT REFERENCES exam_questions(id) ON DELETE SET NULL,
              start_offset INTEGER NOT NULL,
              end_offset INTEGER NOT NULL,
              selected_text TEXT NOT NULL,
              color TEXT NOT NULL DEFAULT 'yellow',
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
              CHECK(start_offset >= 0),
              CHECK(end_offset > start_offset)
            );

            CREATE INDEX IF NOT EXISTS idx_exam_papers_user ON exam_papers(user_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_exam_jobs_paper ON exam_jobs(paper_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_exam_audio_assets_paper ON exam_audio_assets(paper_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_exam_questions_paper ON exam_questions(paper_id, position);
            CREATE INDEX IF NOT EXISTS idx_exam_answers_attempt ON exam_answers(attempt_id, updated_at);
            CREATE INDEX IF NOT EXISTS idx_exam_attempt_audio_plays_attempt ON exam_attempt_audio_plays(attempt_id, played_at);
            CREATE INDEX IF NOT EXISTS idx_exam_annotations_block ON exam_annotations(content_block_id, start_offset);
            CREATE INDEX IF NOT EXISTS idx_exam_annotations_paper ON exam_annotations(paper_id, created_at);
            """
        )
        ensure_columns(
            conn,
            "user_learning_settings",
            {
                "selected_learning_set_ids": "TEXT NOT NULL DEFAULT '[]'",
                "cross_skill_scoring_enabled": "INTEGER NOT NULL DEFAULT 1",
            },
        )
        ensure_columns(
            conn,
            "video_library_files",
            {
                "transcription_status": "TEXT NOT NULL DEFAULT 'idle'",
                "transcription_error": "TEXT",
                "transcription_model": "TEXT",
                "source_type": "TEXT NOT NULL DEFAULT 'local'",
                "source_url": "TEXT",
                "external_video_id": "TEXT",
                "duration_seconds": "REAL",
            },
        )
        ensure_columns(
            conn,
            "learning_items",
            {
                "phonetic_parts": "TEXT",
                "example_source_type": "TEXT NOT NULL DEFAULT 'ai'",
                "example_source_id": "TEXT",
                "queue_priority": "INTEGER NOT NULL DEFAULT 0",
                "normalized_text": "TEXT NOT NULL DEFAULT ''",
                "primary_skill": "TEXT NOT NULL DEFAULT 'reading'",
                "practice_skills": "TEXT NOT NULL DEFAULT '[]'",
                "mastery_score": "INTEGER NOT NULL DEFAULT 0",
                "skill_interval_version": "INTEGER NOT NULL DEFAULT 0",
                "memory_interval_step": "INTEGER NOT NULL DEFAULT 0",
                "memory_next_review_at": "TEXT",
                "memory_last_result": "TEXT",
                "memory_last_reviewed_at": "TEXT",
                "memory_review_count": "INTEGER NOT NULL DEFAULT 0",
            },
        )
        ensure_columns(
            conn,
            "item_examples",
            {
                "source_type": "TEXT NOT NULL DEFAULT 'ai'",
                "source_id": "TEXT",
            },
        )
        conn.execute(
            """UPDATE item_examples
               SET source_type = 'article', source_id = source_article_id
               WHERE source_article_id IS NOT NULL"""
        )
        ensure_columns(
            conn,
            "learning_daily_plan_items",
            {
                "prompt_count": "INTEGER NOT NULL DEFAULT 0",
                "planned_skills": "TEXT NOT NULL DEFAULT '[]'",
                "extra_skills": "TEXT NOT NULL DEFAULT '[]'",
                "is_active": "INTEGER NOT NULL DEFAULT 1",
                "is_extra": "INTEGER NOT NULL DEFAULT 0",
            },
        )
        conn.execute(
            """CREATE TABLE IF NOT EXISTS app_migrations (
                   name TEXT PRIMARY KEY,
                   applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
               )"""
        )
        history_envelope_migration = "learning-sync-history-envelopes-v1"
        if not conn.execute("SELECT 1 FROM app_migrations WHERE name=?", (history_envelope_migration,)).fetchone():
            # Replay once to recover canonical metadata for old copied-history
            # uploads. Applied inbox IDs keep grades and history idempotent.
            conn.execute(
                """UPDATE learning_sync_local_state SET cursor='0'
                   WHERE EXISTS (SELECT 1 FROM learning_sync_outbox
                     WHERE synced_at IS NULL AND event_type='practice.history.v1')"""
            )
            conn.execute("INSERT INTO app_migrations(name) VALUES (?)", (history_envelope_migration,))
        daily_count_migration = "independent_daily_learning_counts_v1"
        if not conn.execute("SELECT 1 FROM app_migrations WHERE name = ?", (daily_count_migration,)).fetchone():
            conn.execute(
                """UPDATE user_learning_settings
                   SET daily_new_limit = 10,
                       daily_review_limit = 200,
                       updated_at = CURRENT_TIMESTAMP"""
            )
            legacy_state_columns = {
                row["name"] for row in conn.execute("PRAGMA table_info(learning_daily_plan_state)")
            }
            legacy_state_updates = [
                f"{column} = {value}"
                for column, value in (
                    ("extra_units", "0"),
                    ("new_item_count", "NULL"),
                    ("review_item_count", "NULL"),
                )
                if column in legacy_state_columns
            ]
            if legacy_state_updates:
                conn.execute(
                    f"""UPDATE learning_daily_plan_state
                        SET {', '.join(legacy_state_updates)}
                        WHERE plan_date = date('now', '+4 hours')"""
                )
            conn.execute(
                """UPDATE learning_daily_plan_items
                   SET is_extra = 0
                   WHERE plan_date = date('now', '+4 hours') AND is_active = 1"""
            )
            conn.execute("INSERT INTO app_migrations (name) VALUES (?)", (daily_count_migration,))
        ensure_columns(
            conn,
            "exam_papers",
            {
                "exam_category": "TEXT DEFAULT 'other'",
                "exam_year": "INTEGER",
                "exam_variant": "TEXT",
                "completion_status": "TEXT DEFAULT 'not_started'",
                "completed_at": "TEXT",
                "audio_status": "TEXT DEFAULT 'not_required'",
                "is_learning": "INTEGER NOT NULL DEFAULT 0",
            },
        )
        # Existing uploads predate paper metadata. Backfill only the missing or
        # generic values so a user's manual categorisation remains intact.
        for paper in conn.execute("SELECT id,title,original_name,exam_category,exam_year,exam_variant FROM exam_papers").fetchall():
            haystack = f"{paper['title'] or ''} {paper['original_name'] or ''}"
            category = paper["exam_category"] if paper["exam_category"] not in (None, "", "other") else (
                "cet4" if re.search(r"\bCET\s*4\b|四级", haystack, re.I)
                else "cet6" if re.search(r"\bCET\s*6\b|六级", haystack, re.I)
                else "kaoyan" if re.search(r"考研|英语[_ -]?(?:one|two)|英语[（(]?[一二][）)]?", haystack, re.I)
                else "ielts" if re.search(r"IELTS|雅思", haystack, re.I)
                else "other"
            )
            year_match = re.search(r"\b(20\d{2})\b", haystack)
            year = paper["exam_year"] if paper["exam_year"] is not None else (int(year_match.group(1)) if year_match else None)
            variant = paper["exam_variant"]
            if not variant and category == "kaoyan":
                if re.search(r"英语\s*(?:二|Ⅱ|II)|english[_ -]?two", haystack, re.I):
                    variant = "英语二"
                elif re.search(r"英语\s*(?:一|Ⅰ|I)|english[_ -]?one", haystack, re.I):
                    variant = "英语一"
            conn.execute(
                "UPDATE exam_papers SET exam_category=?,exam_year=?,exam_variant=?,completion_status=COALESCE(completion_status,'not_started') WHERE id=?",
                (category, year, variant, paper["id"]),
            )
        # CET4/CET6 papers require a verified real listening file before the
        # answer screen can be opened. The status is recalculated here so an
        # existing database gets the same gate as newly imported papers.
        conn.execute(
            """
            UPDATE exam_papers
            SET audio_status = CASE
              WHEN exam_category IN ('cet4','cet6') AND EXISTS (
                SELECT 1 FROM exam_audio_assets
                WHERE exam_audio_assets.paper_id = exam_papers.id
                  AND exam_audio_assets.status = 'ready'
                  AND exam_audio_assets.file_path IS NOT NULL
              ) THEN 'ready'
              WHEN exam_category IN ('cet4','cet6') AND EXISTS (
                SELECT 1 FROM exam_audio_assets
                WHERE exam_audio_assets.paper_id = exam_papers.id
                  AND exam_audio_assets.status = 'failed'
              ) THEN 'failed'
              WHEN exam_category IN ('cet4','cet6') THEN 'pending'
              ELSE 'not_required'
            END,
            updated_at = CURRENT_TIMESTAMP
            """
        )
        conn.execute(
            "UPDATE exam_papers SET status='needs_audio' WHERE exam_category IN ('cet4','cet6') AND status='ready' AND audio_status <> 'ready'"
        )
        conn.execute(
            "UPDATE exam_papers SET status='ready' WHERE exam_category IN ('cet4','cet6') AND status='needs_audio' AND audio_status='ready'"
        )
        ensure_columns(conn, "exam_questions", {"answer_source": "TEXT DEFAULT 'none'"})
        # Early development imports used zero-based page values. Keep those
        # records usable with the public one-based page preview endpoint.
        for table in ("exam_sections", "exam_content_blocks", "exam_questions"):
            conn.execute(f"UPDATE {table} SET source_page=1 WHERE source_page IS NOT NULL AND source_page < 1")
        ensure_columns(conn, "reading_articles", {"user_id": "TEXT"})
        ensure_columns(
            conn,
            "reading_articles",
            {
                "audio_path": "TEXT",
                "audio_mime": "TEXT",
                "audio_name": "TEXT",
                "audio_size": "INTEGER",
            },
        )
        ensure_columns(conn, "reading_events", {"user_id": "TEXT"})
        ensure_columns(conn, "decks", {"user_id": "TEXT"})
        ensure_columns(
            conn,
            "item_skill_states",
            {
                "stability_level": "INTEGER DEFAULT 0",
                "retrieval_count": "INTEGER DEFAULT 0",
                "lapse_count": "INTEGER DEFAULT 0",
                "consecutive_successes": "INTEGER DEFAULT 0",
                "last_result": "TEXT",
                "last_interval_days": "REAL DEFAULT 0",
                "last_success_at": "TEXT",
                "last_mistake_type": "TEXT",
                "next_practice_focus": "TEXT",
                "linked_review_count": "INTEGER NOT NULL DEFAULT 0",
            },
        )
        ensure_columns(
            conn,
            "practice_results",
            {
                "stability_change": "INTEGER DEFAULT 0",
                "interval_qualified": "INTEGER DEFAULT 0",
                "linked_skill": "TEXT",
                "linked_score_change": "INTEGER",
            },
        )
        ensure_columns(
            conn,
            "word_book_progress",
            {
                "daily_new_goal": "INTEGER DEFAULT 10",
            },
        )
        ensure_columns(
            conn,
            "learning_items",
            {
                "source_type": "TEXT DEFAULT 'manual'",
                "started_at": "TEXT",
            },
        )
        conn.execute(
            """
            UPDATE learning_items
            SET started_at = COALESCE(created_at, CURRENT_TIMESTAMP)
            WHERE started_at IS NULL
              AND EXISTS (
                SELECT 1 FROM item_skill_states
                WHERE item_skill_states.item_id = learning_items.id
                  AND item_skill_states.review_count > 0
              )
            """
        )
        conn.execute(
            """
            CREATE TRIGGER IF NOT EXISTS mark_learning_item_started_after_practice
            AFTER INSERT ON practice_results
            BEGIN
              UPDATE learning_items
              SET started_at = COALESCE(started_at, NEW.created_at, CURRENT_TIMESTAMP)
              WHERE id = NEW.item_id;
            END
            """
        )
        ensure_columns(
            conn,
            "word_book_entries",
            {
                "meaning_zh": "TEXT",
                "phonetic": "TEXT",
                "phonetic_parts": "TEXT",
                "example_sentence": "TEXT",
                "example_translation": "TEXT",
                "enrichment_status": "TEXT DEFAULT 'pending'",
                "enrichment_error": "TEXT",
                "enriched_at": "TEXT",
            },
        )
        # Web and desktop can initialize the same profile independently. Release
        # each completed startup phase before scanning the next one, so a reload
        # does not hold the only SQLite writer throughout every migration.
        conn.commit()
        backfill_skill_states(conn)
        conn.commit()
        from api.services import items as items_service
        items_service.backfill_learning_memory(conn)
        conn.commit()
        _ensure_learning_item_identity_indexes(conn)
        conn.commit()
        from api.services.inflections import install_schema as install_inflections
        install_inflections(conn)
        seed_word_books(conn)
        conn.commit()
        seed_system_decks(conn)
        conn.commit()
        from api.services.learning_sets import ensure_legacy_learning_sets
        ensure_legacy_learning_sets(conn)
        from api.services.plan_versions import install_plan_versions
        install_plan_versions(conn)
        conn.executescript(f"""
            CREATE INDEX IF NOT EXISTS idx_practice_results_item_created ON practice_results(item_id, created_at, skill);
            CREATE INDEX IF NOT EXISTS idx_practice_results_item_time ON practice_results(item_id, julianday(created_at), skill);
            CREATE INDEX IF NOT EXISTS idx_practice_results_created ON practice_results(created_at, item_id);
            CREATE INDEX IF NOT EXISTS idx_practice_results_task ON practice_results(task_id);
            CREATE INDEX IF NOT EXISTS idx_practice_tasks_scope_status_item ON practice_tasks(user_id, status, item_id, skill);
            CREATE INDEX IF NOT EXISTS idx_practice_tasks_item ON practice_tasks(item_id);
            CREATE INDEX IF NOT EXISTS idx_skill_states_due ON item_skill_states(next_review_at, item_id)
              WHERE review_count > 0 OR linked_review_count > 0;
            CREATE INDEX IF NOT EXISTS idx_skill_states_review_utc_date
              ON item_skill_states(user_id, {REVIEW_UTC_DATE_BUCKET}, item_id)
              WHERE review_count > 0 OR linked_review_count > 0;
            DROP INDEX IF EXISTS idx_skill_states_review_day;
            CREATE INDEX IF NOT EXISTS idx_mistakes_item ON mistakes(item_id);
            CREATE INDEX IF NOT EXISTS idx_video_library_scope_updated ON video_library_files(owner_scope, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_video_contexts_scope_item ON video_contexts(owner_scope, item_id);
            CREATE INDEX IF NOT EXISTS idx_plan_task_scope_date ON learning_daily_plan_tasks(user_scope, plan_date, task_id);
            CREATE INDEX IF NOT EXISTS idx_learning_items_scope_created ON learning_items(user_id, created_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_learning_items_user_norm_state
              ON learning_items(user_id, normalized_text, started_at, status, priority);
            CREATE INDEX IF NOT EXISTS idx_learning_items_user_started
              ON learning_items(user_id, started_at)
              WHERE started_at IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_word_book_entries_text ON word_book_entries(text);
        """)
