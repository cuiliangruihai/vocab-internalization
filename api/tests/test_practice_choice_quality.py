from api import deps
from api.services import practice
from api.tests.helpers import fresh_app


def test_public_vocabulary_choices_use_its_wordbooks_in_single_and_batch_paths(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(practice.random, "shuffle", lambda values: None)
    with deps.connect() as conn:
        conn.executemany(
            "INSERT INTO learning_items(id,text,item_type,meaning_zh) VALUES(?,?,'word',?)",
            [
                ("apple", "apple", "苹果"),
                ("place", "Whangapoua", "旺阿波阿（新西兰地名）"),
                ("banana", "banana", "香蕉"),
                ("ache", "ache", "疼痛"),
                ("achieve", "achieve", "实现"),
            ],
        )
        item = dict(conn.execute("SELECT * FROM learning_items WHERE id='apple'").fetchone())
        candidates = practice.meaning_option_candidates(conn, None)
        for options in (
            practice.meaning_options(conn, item),
            practice.meaning_options_from_candidates(item, candidates),
        ):
            assert set(options) == {"苹果", "香蕉", "疼痛", "实现"}


def test_personal_terms_keep_personal_choices_and_public_terms_can_fill_small_pools(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.executemany(
            "INSERT INTO learning_items(id,text,item_type,meaning_zh) VALUES(?,?,'word',?)",
            [
                ("personal", "my-term", "自建词义"),
                ("place", "Whangapoua", "旺阿波阿（新西兰地名）"),
                ("apple", "apple", "苹果"),
            ],
        )
        candidates = practice.meaning_option_candidates(conn, None)
        personal = dict(conn.execute("SELECT * FROM learning_items WHERE id='personal'").fetchone())
        assert "旺阿波阿（新西兰地名）" in practice.meaning_options_from_candidates(personal, candidates)
        apple = dict(conn.execute("SELECT * FROM learning_items WHERE id='apple'").fetchone())
        options = practice.meaning_options_from_candidates(apple, candidates)
        assert len(options) == len(set(options)) == 4
        assert "苹果" in options
        assert "旺阿波阿（新西兰地名）" not in options


def test_choices_exclude_shared_meanings_despite_pos_punctuation_and_notes(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(practice.random, "shuffle", lambda values: None)
    with deps.connect() as conn:
        conn.executemany(
            "INSERT INTO learning_items(id,text,item_type,meaning_zh) VALUES(?,?,'word',?)",
            [
                ("target", "qa-affect", "v. 影响；左右"),
                ("overlap", "qa-impact", "n. 影响, 冲击"),
                ("annotated", "qa-control", "左右（控制局面的意思）"),
                ("discover", "qa-discover", "v. 发现"),
                ("protect", "qa-protect", "v. 保护"),
                ("environment", "qa-environment", "n. 环境"),
            ],
        )
        item = dict(conn.execute("SELECT * FROM learning_items WHERE id='target'").fetchone())
        for options in (
            practice.meaning_options(conn, item),
            practice.meaning_options_from_candidates(item, practice.meaning_option_candidates(conn, None)),
        ):
            assert set(options) == {"v. 影响；左右", "v. 发现", "v. 保护", "n. 环境"}


def test_fallback_choices_do_not_repeat_a_sense_of_the_correct_answer(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(practice.random, "sample", lambda values, count: list(values)[:count])
    with deps.connect() as conn:
        conn.execute("INSERT INTO learning_items(id,text,item_type,meaning_zh) VALUES('target','qa-target','word','v. 影响；n. 方法')")
        item = dict(conn.execute("SELECT * FROM learning_items WHERE id='target'").fetchone())
        options = practice.meaning_options(conn, item)
        assert len(options) == 4
        assert "v. 影响；n. 方法" in options
        assert "影响" not in options
        assert "方法" not in options


def test_batch_does_not_reparse_shared_glosses_for_every_question(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.executemany(
            "INSERT INTO learning_items(id,text,item_type,meaning_zh) VALUES(?,?,'word','重复释义')",
            [(f"dup-{index}", f"dup-{index}") for index in range(240)],
        )
        targets = [dict(row) for row in conn.execute("SELECT * FROM learning_items LIMIT 8")]
        parses = 0
        parse = practice._meaning_senses

        def counted(meaning):
            nonlocal parses
            parses += 1
            return parse(meaning)

        monkeypatch.setattr(practice, "_meaning_senses", counted)
        tasks = practice.create_tasks_batch(conn, [(item, "reading", None) for item in targets])
    assert len(tasks) == len(targets)
    for task in tasks:
        assert task["options"].count("重复释义") == 1
        assert len(set(task["options"])) == 4
    assert parses <= 1 + len(practice.FALLBACK_DISTRACTORS), f"parsed {parses} glosses for 8 questions"


def test_candidate_tiers_union_books_prefer_item_type_and_isolate_learners(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.executemany("INSERT INTO word_books(id,name,source_path) VALUES(?,?,'QA')", [("a", "A"), ("b", "B")])
        conn.executemany("INSERT INTO word_book_entries(id,book_id,text,position) VALUES(?,?,?,?)", [
            ("t1", "a", "target", 0), ("t2", "b", "target", 0), ("a1", "a", "one", 1),
            ("b1", "b", "two", 1), ("ab1", "a", "three", 2), ("ab2", "b", "three", 2),
            ("alt", "b", "two words", 3), ("foreign", "a", "private", 4),
        ])
        conn.executemany("INSERT INTO learning_items(id,text,item_type,meaning_zh,user_id) VALUES(?,?,?,?,?)", [
            ("q", "target", "word", "目标", None), ("a1", "one", "word", "第一", None),
            ("b1", "two", "word", "第二", None), ("ab", "three", "word", "第三", None),
            ("alt", "two words", "phrase", "不同类型", None), ("foreign", "private", "word", "另一账户", "other"),
        ])
        item = dict(conn.execute("SELECT * FROM learning_items WHERE id='q'").fetchone())
        pool = practice.meaning_option_candidates(conn, None)
        for _ in range(12):
            assert set(practice.meaning_options_from_candidates(item, pool)) == {"目标", "第一", "第二", "第三"}


def test_stale_prompt_does_not_use_its_own_updated_gloss_as_a_distractor(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.execute("INSERT INTO learning_items(id,text,item_type,meaning_zh) VALUES('q','qa-only','word','旧题义')")
        target = dict(conn.execute("SELECT * FROM learning_items WHERE id='q'").fetchone())
        conn.execute("UPDATE learning_items SET meaning_zh='新词义' WHERE id='q'")
        tasks = practice.create_tasks_batch(conn, [(target, 'reading', None)])
        assert '旧题义' in tasks[0]['options']
        assert '新词义' not in tasks[0]['options']
