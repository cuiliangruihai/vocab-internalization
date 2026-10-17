from __future__ import annotations

import pytest

from api import deps
from api.schemas import ItemCreate, LearningBatchInput
from api.services import learning_item_intake, learning_workflow
from api.services.learning_item_intake import LearningSetTarget, SQLiteIntakePersistence, intake_learning_item
from api.tests.helpers import fresh_app


@pytest.mark.parametrize("shared_connection", [False, True])
def test_learning_set_failure_rolls_back_new_item(tmp_path, monkeypatch, shared_connection):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        persistence = SQLiteIntakePersistence(connection=conn) if shared_connection else SQLiteIntakePersistence()
        with pytest.raises(ValueError, match="learning set not found"):
            intake_learning_item(
                ItemCreate(item_type="phrase", text="new orphan", meaning_zh="新孤立项"),
                persistence=persistence,
                learning_set=LearningSetTarget(set_id="missing-set"),
            )
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items WHERE text = 'new orphan'").fetchone()[0] == 0


def test_learning_set_failure_preserves_reused_item_and_its_progress(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    original = intake_learning_item(
        ItemCreate(item_type="phrase", text="keep original", meaning_zh="原释义", priority="recognize"),
        source_type="wordbook",
    )["item"]
    with deps.connect() as conn:
        conn.execute("UPDATE item_skill_states SET score = 37 WHERE item_id = ? AND skill = 'reading'", (original["id"],))
        before = dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (original["id"],)).fetchone())
        before_skills = [dict(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? ORDER BY skill", (original["id"],))]

    with pytest.raises(ValueError, match="learning set not found"):
        intake_learning_item(
            ItemCreate(item_type="phrase", text="KEEP ORIGINAL", meaning_zh="新释义", priority="core", example_sentence="Keep this original."),
            source_type="external",
            explicit_import=True,
            allow_new_sense=True,
            learning_set=LearningSetTarget(set_id="missing-set"),
        )

    with deps.connect() as conn:
        assert dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (original["id"],)).fetchone()) == before
        assert [dict(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? ORDER BY skill", (original["id"],))] == before_skills
        assert conn.execute("SELECT COUNT(*) FROM item_senses WHERE item_id = ?", (original["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM item_examples WHERE item_id = ?", (original["id"],)).fetchone()[0] == 0


def test_batch_reports_membership_failure_and_continues_with_later_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.execute("""CREATE TRIGGER reject_one_membership BEFORE INSERT ON learning_set_memberships
                        WHEN NEW.normalized_text = 'membership-fail'
                        BEGIN SELECT RAISE(ABORT, 'forced membership failure'); END""")
    response = client.post("/api/learning/batch", json={"items": [
        {"text": "first-good", "meaning_zh": "第一项"},
        {"text": "membership-fail", "meaning_zh": "归属失败"},
        {"text": "last-good", "meaning_zh": "最后一项"},
    ]})

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 2
    assert result["failed_count"] == 1
    assert [(item["text"], item["result"]) for item in result["items"]] == [
        ("first-good", "created"), ("membership-fail", "failed"), ("last-good", "created"),
    ]
    entries = client.get("/api/learning/sets/personal:anonymous/entries").json()["entries"]
    assert [entry["text"] for entry in entries] == ["first-good", "last-good"]
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items WHERE text = 'membership-fail'").fetchone()[0] == 0


def test_batch_resolves_later_missing_meaning_before_any_item_write(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        calls = []

        def lookup(connection, terms):
            calls.append(terms)
            assert connection is conn
            assert not conn.in_transaction
            assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 0
            return {"later-missing": {"meaning_zh": "后面的缺释义项"}}

        monkeypatch.setattr(learning_item_intake, "lookup_missing_meanings", lookup)
        result = learning_workflow.add_batch(conn, LearningBatchInput(items=[
            {"text": "first-defined", "meaning_zh": "先有释义"},
            {"text": "later-missing"},
        ]), None)

    assert calls == [[("later-missing", "word")]]
    assert result["created_count"] == 2
    assert result["items"][1]["meaning_zh"] == "后面的缺释义项"


@pytest.mark.parametrize("failure_table", ["learning_set_memberships", "video_contexts"])
def test_video_item_failure_restores_skipped_item_and_keeps_other_successes(tmp_path, monkeypatch, failure_table):
    client = fresh_app(tmp_path, monkeypatch)
    original = client.post("/api/items", json={
        "text": "video-fail", "item_type": "phrase", "meaning_zh": "保留原项", "priority": "skip", "practice_skills": ["reading"],
    }).json()
    with deps.connect() as conn:
        before = dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (original["id"],)).fetchone())
        before_skills = [dict(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? ORDER BY skill", (original["id"],))]
        predicate = "NEW.normalized_text = 'video-fail'" if failure_table == "learning_set_memberships" else "NEW.item_id = '" + original["id"] + "'"
        conn.execute(f"""CREATE TRIGGER reject_video_item BEFORE INSERT ON {failure_table}
                         WHEN {predicate}
                         BEGIN SELECT RAISE(ABORT, 'forced video item failure'); END""")
    response = client.post("/api/learning/videos/import", json={
        "video_id": "partial-video", "title": "部分失败视频", "items": [
            {"text": "video-first", "meaning_zh": "第一项", "sentence": "First.", "start_seconds": 1},
            {"text": "video-fail", "meaning_zh": "新释义", "sentence": "Failed.", "start_seconds": 2},
            {"text": "video-last", "meaning_zh": "最后项", "sentence": "Last.", "start_seconds": 3},
        ],
    })

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 2
    assert result["failed_count"] == 1
    assert [(item["text"], item["import_result"]) for item in result["items"]] == [
        ("video-first", "created"), ("video-fail", "failed"), ("video-last", "created"),
    ]
    entries = client.get(f"/api/learning/sets/{result['learning_set']['id']}/entries").json()["entries"]
    assert [entry["text"] for entry in entries] == ["video-first", "video-last"]
    with deps.connect() as conn:
        assert dict(conn.execute("SELECT * FROM learning_items WHERE id = ?", (original["id"],)).fetchone()) == before
        assert [dict(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? ORDER BY skill", (original["id"],))] == before_skills
        assert conn.execute("SELECT COUNT(*) FROM video_contexts WHERE item_id = ?", (original["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM item_senses WHERE item_id = ?", (original["id"],)).fetchone()[0] == 0


def test_batch_keeps_items_when_definition_lookup_fails(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    def unavailable_lookup(connection, terms):
        assert not connection.in_transaction
        raise RuntimeError("definition provider unavailable")

    monkeypatch.setattr(learning_item_intake, "lookup_missing_meanings", unavailable_lookup)
    response = client.post("/api/learning/batch", json={"items": [
        {"text": "lookup-failed-first"}, {"text": "lookup-failed-last"},
    ]})

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 2
    assert result["failed_count"] == 0
    assert result["needs_definition_count"] == 2
    entries = client.get("/api/learning/sets/personal:anonymous/entries").json()["entries"]
    assert [entry["text"] for entry in entries] == ["lookup-failed-first", "lookup-failed-last"]


def test_failed_new_video_context_leaves_no_item_or_membership(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        conn.execute("""CREATE TRIGGER reject_new_video_context BEFORE INSERT ON video_contexts
                        BEGIN SELECT RAISE(ABORT, 'forced context failure'); END""")
    response = client.post("/api/learning/videos/import", json={
        "video_id": "new-video-failure", "title": "语境失败", "items": [
            {"text": "new-video-orphan", "meaning_zh": "新视频孤立项", "sentence": "Orphan.", "start_seconds": 1},
        ],
    })

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 0
    assert result["failed_count"] == 1
    assert result["learning_set"]["item_count"] == 0
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items WHERE text = 'new-video-orphan'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM learning_set_entries WHERE normalized_text = 'new-video-orphan'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM learning_set_memberships WHERE normalized_text = 'new-video-orphan'").fetchone()[0] == 0


def test_only_explicit_video_selection_reenables_skipped_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    original = client.post("/api/items", json={
        "text": "selected again", "item_type": "phrase", "meaning_zh": "再次选择", "priority": "skip",
        "practice_skills": ["reading"],
    }).json()
    batch = client.post("/api/learning/batch", json={"items": [
        {"text": "SELECTED AGAIN", "meaning_zh": "再次选择", "goal": "core"},
    ]}).json()
    assert batch["skipped_count"] == 1
    assert batch["items"][0]["priority"] == "skip"

    imported = client.post("/api/learning/videos/import", json={
        "video_id": "explicit-selection", "title": "明确选择", "items": [
            {"text": "SELECTED AGAIN", "meaning_zh": "再次选择", "sentence": "Selected again.", "start_seconds": 2},
        ],
    }).json()
    assert imported["reused_count"] == 1
    item = imported["items"][0]
    assert item["id"] == original["id"]
    assert item["priority"] == "core"
    assert item["source_type"] == "manual"
    assert item["practice_skills"] == ["reading", "listening", "speaking"]


def test_video_provider_failure_preserves_items_and_reenables_selected_skip(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    original = client.post("/api/items", json={
        "text": "skipped unresolved video", "item_type": "phrase", "meaning_zh": "待补充释义", "priority": "skip",
    }).json()
    calls = []

    def unavailable_provider(terms, load_env=None):
        calls.append(terms)
        raise RuntimeError("provider unavailable")

    monkeypatch.setattr(learning_item_intake.agent_service, "sensenova_lookup_batch", unavailable_provider)
    response = client.post("/api/learning/videos/import", json={
        "video_id": "lookup-outage", "title": "查义失败视频", "items": [
            {"text": "skipped unresolved video", "sentence": "Selected again.", "start_seconds": 1},
            {"text": "new unresolved video", "sentence": "A new item.", "start_seconds": 2},
        ],
    })

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 1
    assert result["reused_count"] == 1
    assert result["failed_count"] == 0
    assert calls == [["skipped unresolved video", "new unresolved video"]]
    assert result["items"][0]["id"] == original["id"]
    assert all(item["priority"] == "core" and item["needs_definition"] for item in result["items"])
    entries = client.get(f"/api/learning/sets/{result['learning_set']['id']}/entries").json()["entries"]
    assert [entry["text"] for entry in entries] == ["skipped unresolved video", "new unresolved video"]


def test_selected_set_materializes_missing_items_during_provider_failure(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post("/api/learning/sets", json={"name": "缺释义学习集", "entries": [
        {"text": "unresolved selected first"},
        {"text": "unresolved selected last"},
    ]})
    assert created.status_code == 201
    set_id = created.json()["id"]
    calls = []

    def unavailable_provider(terms, load_env=None):
        calls.append(terms)
        raise RuntimeError("provider unavailable")

    monkeypatch.setattr(learning_item_intake.agent_service, "sensenova_lookup_batch", unavailable_provider)
    settings = client.put("/api/learning/settings", json={
        "selected_learning_set_ids": [set_id], "daily_new_limit": 2, "daily_review_limit": 0,
    })
    assert settings.status_code == 200
    response = client.get("/api/learning/plan")

    assert response.status_code == 200
    assert response.json()["new_items"] == []
    assert ["unresolved selected first", "unresolved selected last"] in calls
    with deps.connect() as conn:
        rows = conn.execute("""SELECT learning_items.text, learning_items.meaning_zh
                               FROM learning_items JOIN learning_set_memberships
                                 ON learning_set_memberships.item_id = learning_items.id
                               WHERE learning_set_memberships.learning_set_id = ?
                               ORDER BY learning_set_memberships.position""", (set_id,)).fetchall()
    assert [(row["text"], row["meaning_zh"]) for row in rows] == [
        ("unresolved selected first", "待补充释义"), ("unresolved selected last", "待补充释义"),
    ]


def test_lookup_preserves_local_and_other_batches_when_one_provider_batch_fails(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    calls = []
    remote_terms = [f"remote-term-{index}" for index in range(81)]

    def partial_provider(terms, load_env=None):
        calls.append(terms)
        if len(calls) == 2:
            raise RuntimeError("middle provider batch failed")
        return {term: {"meaning_zh": f"远端释义{term}"} for term in terms}, "test"

    monkeypatch.setattr(learning_item_intake.agent_service, "sensenova_lookup_batch", partial_provider)
    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET meaning_zh = '本地释义' WHERE text = 'apple'")
        conn.commit()
        results = learning_item_intake.lookup_missing_meanings(conn, [(term, "word") for term in ["APPLE", *remote_terms]])

    assert calls == [remote_terms[:40], remote_terms[40:80], remote_terms[80:]]
    assert results["apple"]["meaning_zh"] == "本地释义"
    assert results[remote_terms[0]]["meaning_zh"] == f"远端释义{remote_terms[0]}"
    assert results[remote_terms[40]]["meaning_zh"] == "待补充释义"
    assert results[remote_terms[80]]["meaning_zh"] == f"远端释义{remote_terms[80]}"
    assert len(results) == 82
