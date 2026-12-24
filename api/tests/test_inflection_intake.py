from __future__ import annotations

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest

from api import deps
from api.schemas import ItemCreate
from api.services import agent, inflections, items, learning_sets
from api.services.learning_item_intake import SQLiteIntakePersistence, intake_learning_item
from api.tests.helpers import fresh_app


def payload(text, **extra):
    return {"text": text, "item_type": "word", "meaning_zh": "工作", **extra}


def legacy(conn, text, **extra):
    return items.create_learning_item(conn, ItemCreate(**payload(text, **extra)))


@pytest.mark.parametrize("word,base", [("working", "work"), ("works", "work"), ("worked", "work"), ("went", "go"), ("children", "child"), ("studied", "study")])
def test_reviewed_forms_do_not_need_model(word, base):
    def no_model(*_args):
        pytest.fail("Reviewed inflections must not require a provider")
    assert inflections.resolve_form(word, "word", judgment_adapter=no_model).base == base


@pytest.mark.parametrize("word", ["worker", "homework", "news", "business"])
def test_derivations_compounds_and_independent_words_are_not_suffix_merged(word):
    result = inflections.resolve_form(word, "word", judgment_adapter=lambda *_: None)
    assert result.base == word
    assert not result.resolved


def test_unknown_suffix_is_only_a_candidate_and_invalid_model_output_cannot_merge():
    for judgment in (None, {"status": "inflection", "base": "flower", "certain": False},
                     {"status": "inflection", "base": "flower", "certain": True, "candidates": ["flower", "flow"]},
                     {"status": "inflection", "base": "two words", "certain": True}):
        result = inflections.resolve_form("flowers", "word", judgment_adapter=lambda *_, j=judgment: j)
        assert result.status == "pending"
        assert result.base == "flowers"
        assert "flower" in result.candidates
    assert inflections.resolve_form("working on", "phrase").base == "working on"
    unavailable = inflections.resolve_form("swam", "word", judgment_adapter=lambda *_: None)
    assert unavailable.status == "pending" and unavailable.base == "swam"


def test_model_receives_context_and_only_an_explicit_unique_judgment_merges(monkeypatch):
    captured = []
    def post(request, _env, *, timeout, parse_response):
        captured.append(json.loads(request["messages"][1]["content"]))
        return parse_response({"choices": [{"message": {"content": json.dumps({
            "status": "inflection", "certain": True, "base": "flower", "candidates": ["flower"],
        })}}]}), "sensenova"
    monkeypatch.setattr(agent, "_sensenova_post", post)
    result = inflections.resolve_form("flowers", "word", "The flowers opened.", "花", load_env=lambda: None)
    assert result.status == "model" and result.base == "flower"
    assert captured[0]["sentence"] == "The flowers opened."
    assert captured[0]["meaning_zh"] == "花"


def test_new_inflection_reuses_base_and_keeps_original_sentence_and_form(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    calls = []
    def lookup(text, item_type):
        calls.append(text)
        return {"meaning_zh": "工作", "phonetic": "/wɜːk/"}
    created = intake_learning_item(
        ItemCreate(**payload("working", meaning_zh="正在工作", phonetic="/wrong-surface/", example_sentence="I am working.")),
        persistence=SQLiteIntakePersistence(), lookup_adapter=lookup,
    )["item"]
    assert created["text"] == "work"
    assert created["input_text"] == "working"
    assert created["phonetic"] == "/wɜːk/" and calls == ["work"]
    assert created["example_sentence"] == "I am working."
    assert created["inflection_forms"] == [{"text": "working", "sentence": "I am working.", "meaning_zh": "正在工作"}]
    boosted = client.post(f"/api/items/{created['id']}/skills/reading/boost").json()
    repeated = client.post("/api/items", json=payload("worked", example_sentence="I worked yesterday.")).json()
    assert repeated["id"] == created["id"]
    assert repeated["skills"]["reading"] == boosted["skills"]["reading"]
    assert client.get("/api/items").json()["total"] == 1
    assert client.post("/api/lookup", json={"text": "working"}).json()["item"]["id"] == created["id"]


def test_ambiguous_form_waits_for_choice_and_declining_is_remembered(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    original = client.post("/api/items", json=payload("axes")).json()
    review = original["inflection_review"]
    assert {"axis", "axe"} <= set(review["candidates"])
    assert original["text"] == "axes"
    invalid = client.post(f"/api/items/{original['id']}/resolve-inflection", json={"decision_id": review["id"], "base_text": "unrelated"})
    assert invalid.status_code == 400
    kept = client.post(f"/api/items/{original['id']}/resolve-inflection", json={"decision_id": review["id"], "keep_separate": True}).json()
    assert kept["text"] == "axes" and kept["inflection_review"] is None
    def no_repeat_judgment(*_args):
        pytest.fail("Opening an already checked item must not repeat its judgment")
    monkeypatch.setattr(agent, "sensenova_inflection", no_repeat_judgment)
    assert client.post(f"/api/items/{original['id']}/resolve-inflection").json()["inflection_review"] is None
    looked_up = client.post("/api/lookup", json={"text": "axes"}).json()["item"]
    assert looked_up["inflection_checked"] and looked_up["inflection_review"] is None
    repeated = client.post("/api/items", json=payload("axes")).json()
    assert repeated["id"] == original["id"] and repeated["inflection_review"] is None


def test_confirmed_choice_merges_only_own_progress_and_preserves_old_url(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    base = client.post("/api/items", json=payload("axis")).json()
    surface = client.post("/api/items", json=payload("axes", example_sentence="The axes intersect.")).json()
    client.post(f"/api/items/{base['id']}/skills/reading/boost")
    client.post(f"/api/items/{surface['id']}/skills/reading/boost")
    client.post(f"/api/items/{surface['id']}/skills/reading/boost")
    expected = client.get(f"/api/items/{surface['id']}").json()["skills"]["reading"]
    response = client.post(f"/api/items/{surface['id']}/resolve-inflection", json={
        "decision_id": surface["inflection_review"]["id"], "base_text": "axis",
    })
    assert response.status_code == 200
    merged = response.json()
    assert merged["id"] == base["id"] and merged["text"] == "axis"
    assert merged["inflection_review"] is None
    assert merged["skills"]["reading"] == expected
    assert client.get(f"/api/items/{surface['id']}").json()["id"] == base["id"]
    assert client.get("/api/items").json()["total"] == 1
    # A different account cannot resolve the old ID or inspect the candidate.
    registration = client.post("/api/auth/register", json={"email": "other@example.test", "password": "test-password"}).json()
    assert client.post(f"/api/items/{surface['id']}/resolve-inflection", headers={"Authorization": f"Bearer {registration['access_token']}"}).status_code == 404


def test_model_decisions_are_specific_to_the_encountered_context(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    seen = []
    def judgment(text, sentence, meaning, candidates, load_env):
        seen.append(sentence)
        if "yesterday" in sentence:
            return {"status": "inflection", "certain": True, "base": "see", "candidates": ["see"]}
        return {"status": "independent", "certain": True}
    monkeypatch.setattr(agent, "sensenova_inflection", judgment)
    past = client.post("/api/items", json=payload("saw", meaning_zh="看见了", example_sentence="I saw it yesterday.")).json()
    noun = client.post("/api/items", json=payload("saw", meaning_zh="锯子", example_sentence="This saw is sharp.")).json()
    assert past["text"] == "see" and noun["text"] == "saw"
    assert past["id"] != noun["id"]
    repeated = client.post("/api/items", json=payload("saw", meaning_zh="看见了", example_sentence="I saw it yesterday.")).json()
    assert repeated["id"] == past["id"]
    assert client.get(f"/api/items/{noun['id']}").json()["text"] == "saw"
    assert client.get("/api/items").json()["total"] == 2
    assert seen.count("I saw it yesterday.") == 1


def test_history_memberships_and_video_collisions_survive_incremental_merge(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        base = legacy(conn, "work", example_sentence="I work.", practice_skills=["reading", "listening"])
        surface = legacy(conn, "working", example_sentence="I am working.", example_source_type="article", example_source_id="article-1", practice_skills=["reading", "spelling"])
        for item, reading, listening, due in ((base, 30, 65, "2026-11-01"), (surface, 75, 20, "2026-10-01")):
            conn.execute("UPDATE item_skill_states SET score = CASE skill WHEN 'reading' THEN ? WHEN 'listening' THEN ? ELSE score END, review_count = 2, linked_review_count = 1, next_review_at = ? WHERE item_id = ?", (reading, listening, due, item["id"]))
        set_data = learning_sets.create_learning_set(conn, "Source", [], None)
        for item in (base, surface):
            learning_sets.add_item_to_set(conn, set_id=set_data["id"], user_id=None, item=item)
            conn.execute("INSERT INTO video_contexts (id,owner_scope,video_id,learning_set_id,item_id,sentence,start_seconds) VALUES (?,?,?,?,?,?,?)", ("video-"+item["id"], "anonymous", "v1", set_data["id"], item["id"], item["example_sentence"], 1 if item==base else 2))
            conn.execute("INSERT INTO learning_daily_plan_items(user_scope,plan_date,item_id,plan_kind,position,prompt_count) VALUES('anonymous','2026-10-20',?,'review',0,2)", (item["id"],))
        conn.execute("INSERT INTO practice_tasks (id,item_id,skill,task_type,prompt,correct_answer,status) VALUES ('old-task',?,'spelling','spelling_input','original prompt','working','completed')", (surface["id"],))
        conn.execute("INSERT INTO practice_results (id,task_id,item_id,skill,task_type,is_correct) VALUES ('old-result','old-task',?,'spelling','spelling_input',1)", (surface["id"],))
        conn.execute("INSERT INTO item_senses (id,item_id,meaning_zh) VALUES ('old-sense',?,'正在工作')", (surface["id"],))
    response = client.post(f"/api/items/{surface['id']}/resolve-inflection")
    assert response.status_code == 200
    merged = response.json()
    assert merged["id"] == base["id"]
    assert merged["skills"]["reading"] == 75 and merged["skills"]["listening"] == 65
    assert set(merged["practice_skills"]) == {"reading", "listening", "spelling"}
    assert any(example["sentence"] == "I am working." and example["source_type"] == "article" for example in merged["examples"])
    with deps.connect() as conn:
        state = conn.execute("SELECT * FROM item_skill_states WHERE item_id = ? AND skill = 'reading'", (base["id"],)).fetchone()
        assert state["next_review_at"] == "2026-10-01" and state["review_count"] == 4 and state["linked_review_count"] == 2
        assert conn.execute("SELECT item_id FROM practice_results WHERE id='old-result'").fetchone()[0] == base["id"]
        assert conn.execute("SELECT correct_answer FROM practice_tasks WHERE id='old-task'").fetchone()[0] == "working"
        assert conn.execute("SELECT COUNT(*) FROM learning_set_memberships WHERE learning_set_id = ?", (set_data["id"],)).fetchone()[0] == 1
        assert learning_sets.learning_set_entries(conn, set_data["id"], None) == [{"text": "work", "item_type": "word", "position": 0}]
        assert conn.execute("SELECT COUNT(*) FROM video_contexts WHERE item_id = ?", (base["id"],)).fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM learning_daily_plan_items WHERE item_id = ?", (base["id"],)).fetchone()[0] == 1
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    client.post(f"/api/items/{surface['id']}/resolve-inflection")
    with deps.connect() as conn:
        assert conn.execute("SELECT review_count FROM item_skill_states WHERE item_id = ? AND skill='reading'", (base["id"],)).fetchone()[0] == 4


def test_startup_and_reads_leave_history_until_encountered_and_missing_base_keeps_id(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        surface = legacy(conn, "working", phonetic="/surface/", example_sentence="Still working.")
        conn.execute("UPDATE item_skill_states SET score=75,review_count=3,next_review_at='2027-01-01' WHERE item_id=? AND skill='reading'", (surface["id"],))
    import api.main as main
    main.init_db()
    assert client.get(f"/api/items/{surface['id']}").json()["text"] == "working"
    merged = client.post(f"/api/items/{surface['id']}/resolve-inflection").json()
    assert merged["text"] == "work" and merged["id"] == surface["id"]
    assert merged["skills"]["reading"] == 75 and merged.get("phonetic") != "/surface/"
    with deps.connect() as conn:
        assert conn.execute("SELECT next_review_at FROM item_skill_states WHERE item_id=? AND skill='reading'", (surface["id"],)).fetchone()[0] == "2027-01-01"


def test_failed_merge_rolls_back_progress_history_and_redirects(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    with deps.connect() as conn:
        base = legacy(conn, "work")
        surface = legacy(conn, "working")
        conn.execute("UPDATE item_skill_states SET score=75 WHERE item_id=? AND skill='reading'", (surface["id"],))
        conn.execute(f"CREATE TRIGGER prevent_merge BEFORE DELETE ON learning_items WHEN OLD.id='{surface['id']}' BEGIN SELECT RAISE(ABORT, 'reject'); END")
    with pytest.raises(sqlite3.IntegrityError):
        intake_learning_item(ItemCreate(**payload("working")))
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 2
        assert conn.execute("SELECT score FROM item_skill_states WHERE item_id=? AND skill='reading'", (base["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM item_redirects").fetchone()[0] == 0


def test_concurrent_base_and_inflection_intakes_share_one_item(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    def add(text):
        return intake_learning_item(ItemCreate(**payload(text)))["item"]["id"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = list(pool.map(add, ["work", "working", "worked", "works"]))
    assert len(set(ids)) == 1
    with deps.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM learning_items").fetchone()[0] == 1


def test_video_intake_keeps_surface_results_but_only_one_learning_item(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    result = client.post("/api/learning/videos/import", json={"video_id": "v1", "title": "Work", "items": [
        {"text": "working", "sentence": "I am working.", "start_seconds": 1, "meaning_zh": "工作"},
        {"text": "work", "sentence": "I work here.", "start_seconds": 2, "meaning_zh": "工作"},
    ]}).json()
    assert result["created_count"] == 1 and result["reused_count"] == 1
    assert [item["input_text"] for item in result["items"]] == ["working", "work"]
    assert len({item["id"] for item in result["items"]}) == 1
    entries = client.get(f"/api/learning/sets/{result['learning_set']['id']}/entries").json()["entries"]
    assert [entry["text"] for entry in entries] == ["work"]
    saved = client.get(f"/api/items/{result['items'][0]['id']}").json()
    assert saved["inflection_forms"][0]["sentence"] == "I am working."


def test_reading_does_not_preempt_word_form_judgment_with_suffix_guess(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post("/api/items", json=payload("new", meaning_zh="新的"))
    base = client.post("/api/items", json=payload("work")).json()
    article = client.post("/api/reading/articles", json={
        "title": "Word forms", "content": "The news says she is working.", "source_type": "paste",
    }).json()
    tokens = {segment["text"].lower(): segment for paragraph in article["analysis"]["paragraphs"]
              for sentence in paragraph["sentences"] for segment in sentence["segments"] if segment["kind"] == "word"}
    assert tokens["news"]["lemma"] == "news" and tokens["news"]["item_id"] is None
    assert tokens["working"]["item_id"] == base["id"]
    event = client.post(f"/api/reading/articles/{article['id']}/events", json={
        "token": "working", "lemma": "work", "sentence": "The news says she is working.",
        "event_type": "unknown_word", "meaning_zh": "工作",
    }).json()
    assert event["item_id"] == base["id"]
    saved = client.get(f"/api/items/{base['id']}").json()
    assert any(form["text"] == "working" for form in saved["inflection_forms"])


def test_wordbook_forms_share_progress_without_phantom_remaining_entries(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post("/api/items", json=payload("working"))
    from api.services.wordbook import word_book_overview
    with deps.connect() as conn:
        conn.execute("DELETE FROM word_book_entries WHERE book_id = 'cet4'")
        conn.execute("UPDATE word_books SET total_words = 2 WHERE id = 'cet4'")
        for index, text in enumerate(("work", "working")):
            conn.execute("INSERT INTO word_book_entries (id,book_id,text,position) VALUES (?, 'cet4', ?, ?)", (f"form-{index}", text, index))
        overview = word_book_overview(conn, None, "cet4")
        assert overview["matched_items"] == 2 and overview["remaining_words"] == 0
        assert overview["next_words"] == []


@pytest.mark.parametrize('word,base', [('bore', 'bear'), ('wound', 'wind')])
def test_opaque_morphology_still_allows_model_to_identify_irregular_inflection(word, base):
    calls = []
    def judgment(*args):
        calls.append(args)
        return {'status': 'inflection', 'certain': True, 'base': base, 'candidates': [base]}
    result = inflections.resolve_form(word, 'word', judgment_adapter=judgment)
    assert calls and result.status == 'model' and result.base == base


@pytest.mark.parametrize('source', ['video', 'reading'])
def test_confirming_new_encounter_preserves_independent_homograph_and_restores_source(tmp_path, monkeypatch, source):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, 'sensenova_inflection', lambda *_: {'status': 'independent', 'certain': True})
    noun = client.post('/api/items', json=payload('saw', meaning_zh='锯子', example_sentence='This saw is sharp.')).json()
    client.post(f"/api/items/{noun['id']}/skills/reading/boost")
    before = client.get(f"/api/items/{noun['id']}").json()
    monkeypatch.setattr(agent, 'sensenova_inflection', lambda *_: None)
    sentence = 'I saw it yesterday.'
    if source == 'video':
        result = client.post('/api/learning/videos/import', json={'video_id': 'homograph-video', 'title': 'Saw', 'items': [
            {'text': 'saw', 'sentence': sentence, 'start_seconds': 4, 'meaning_zh': '看见了'},
        ]}).json()
        assert result['pending_count'] == 1 and result['reused_count'] == 0
        pending = result['items'][0]
        set_id = result['learning_set']['id']
    else:
        article = client.post('/api/reading/articles', json={'title': 'Saw', 'content': sentence + ' It was clear.', 'source_type': 'paste'}).json()
        result = client.post(f"/api/reading/articles/{article['id']}/events", json={
            'token': 'saw', 'lemma': 'saw', 'sentence': sentence, 'event_type': 'unknown_word', 'meaning_zh': '看见了',
        }).json()
        assert result['item_id'] is None
        pending = result['pending_item']
    current = client.get(f"/api/items/{noun['id']}").json()
    assert current['skills'] == before['skills']
    assert current['example_sentence'] == 'This saw is sharp.'
    assert not any(example['sentence'] == sentence for example in current['examples'])
    with deps.connect() as conn:
        assert conn.execute('SELECT COUNT(*) FROM video_contexts WHERE item_id=?', (noun['id'],)).fetchone()[0] == 0
    confirmed = client.post(f"/api/items/{noun['id']}/resolve-inflection", json={
        'decision_id': pending['inflection_review']['id'], 'base_text': 'see',
    }).json()
    assert confirmed['text'] == 'see' and confirmed['id'] != noun['id']
    saved_noun = client.get(f"/api/items/{noun['id']}").json()
    assert saved_noun['text'] == 'saw' and saved_noun['skills'] == before['skills']
    assert confirmed['skills']['reading'] == 0
    with deps.connect() as conn:
        if source == 'video':
            assert conn.execute('SELECT item_id FROM video_contexts WHERE video_id=?', ('homograph-video',)).fetchone()[0] == confirmed['id']
            assert conn.execute('SELECT item_id FROM learning_set_memberships WHERE learning_set_id=?', (set_id,)).fetchone()[0] == confirmed['id']
        else:
            assert conn.execute("SELECT item_id FROM reading_events WHERE event_type='unknown_word'").fetchone()[0] == confirmed['id']
            assert confirmed['example_source_id'] == article['id']
        assert not conn.execute('PRAGMA foreign_key_check').fetchall()


def test_pending_reading_sources_do_not_overwrite_each_other_and_independent_choice_links_event(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, 'sensenova_inflection', lambda *_: {'status': 'independent', 'certain': True})
    noun = client.post('/api/items', json=payload('saw', meaning_zh='锯子', example_sentence='A saw.')).json()
    monkeypatch.setattr(agent, 'sensenova_inflection', lambda *_: None)
    sentence = 'I saw it yesterday.'
    for index in range(2):
        article = client.post('/api/reading/articles', json={'title': f'Saw {index}', 'content': sentence + ' It was clear.', 'source_type': 'paste'}).json()
        response = client.post(f"/api/reading/articles/{article['id']}/events", json={
            'token': 'saw', 'lemma': 'saw', 'sentence': sentence, 'event_type': 'unknown_word', 'meaning_zh': '看见了',
        }).json()
        assert response['item_id'] is None
    with deps.connect() as conn:
        decisions = conn.execute("SELECT id FROM item_form_decisions WHERE status='pending' ORDER BY id").fetchall()
        assert len(decisions) == 2
    for decision in decisions:
        response = client.post(f"/api/items/{noun['id']}/resolve-inflection", json={
            'decision_id': decision['id'], 'keep_separate': True,
        })
        assert response.status_code == 200
    with deps.connect() as conn:
        events = conn.execute("SELECT item_id FROM reading_events WHERE event_type='unknown_word'").fetchall()
        assert len(events) == 2 and all(row['item_id'] == noun['id'] for row in events)


def test_phrase_intake_does_not_reuse_single_word_inflection_cache(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    word = intake_learning_item(ItemCreate(**payload('working')))
    phrase = intake_learning_item(ItemCreate(**payload('working', item_type='phrase')))
    assert word['item']['text'] == 'work'
    assert phrase['item']['text'] == 'working' and phrase['item']['item_type'] == 'phrase'
    assert phrase['item']['id'] != word['item']['id']
