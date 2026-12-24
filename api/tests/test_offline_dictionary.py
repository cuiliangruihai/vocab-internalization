from __future__ import annotations

from api.tests.helpers import fresh_app


def test_curated_learning_resources_are_available_through_lookup_and_item_creation(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services.offline_dictionary import lookup
    import json
    from pathlib import Path

    resources = json.loads((Path(__file__).resolve().parents[2] / "data/learner-dictionary.json").read_text())["entries"]
    for term, entry in resources.items():
        assert all(entry.get(field, "").strip() for field in ("meaning_zh", "phonetic", "example_sentence", "example_translation"))
        assert lookup(term)["example_sentence"] == entry["example_sentence"]
    result = client.post("/api/lookup", json={"text": "a"}).json()["lookup"]
    assert "[计]" not in result["meaning_zh"]
    assert result["phonetic"] == "/ə/"
    assert result["example_translation"] == resources["a"]["example_translation"]
    created = client.post("/api/items", json={"text": "access", "item_type": "word", "meaning_zh": ""})
    assert created.status_code == 201
    saved = client.get(f"/api/items/{created.json()['id']}").json()
    assert saved["example_sentence"] == resources["access"]["example_sentence"]
    assert saved["example_translation"] == resources["access"]["example_translation"]


def test_curated_resource_upgrade_replaces_bundled_fields_and_preserves_custom_materials(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services.offline_dictionary import fill_wordbook_definitions
    import json
    from pathlib import Path

    original = json.loads((Path(__file__).resolve().parents[2] / "data/offline-dictionary.json").read_text())["entries"]["access"]
    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET meaning_zh=?,phonetic=?,example_sentence=NULL,example_translation=NULL WHERE text='access'", (original["meaning_zh"], original["phonetic"]))
        conn.execute("UPDATE word_book_entries SET meaning_zh='我的项目释义',phonetic='/custom/',example_sentence='My own example.',example_translation='我的例句。' WHERE text='project'")
        before = conn.execute("SELECT id FROM word_book_entries WHERE text='access' ORDER BY id").fetchall()
        fill_wordbook_definitions(conn)
        fill_wordbook_definitions(conn)
        assert conn.execute("SELECT id FROM word_book_entries WHERE text='access' ORDER BY id").fetchall() == before
    access = client.post("/api/lookup", json={"text": "access"}).json()["lookup"]
    assert access["example_sentence"] == "Students have free access to the library."
    custom = client.post("/api/lookup", json={"text": "project"}).json()["lookup"]
    assert (custom["meaning_zh"], custom["phonetic"], custom["example_sentence"]) == ("我的项目释义", "/custom/", "My own example.")


def test_existing_learning_materials_upgrade_without_changing_scores_or_custom_examples(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.init_db import init_db
    from api.services.offline_dictionary import _entries
    from api import config

    old = _entries(config.RESOURCE_ROOT / "data/offline-dictionary.json")["access"]
    item = client.post("/api/items", json={"text": "access", "item_type": "word", "meaning_zh": old["meaning_zh"], "phonetic": old["phonetic"]}).json()
    client.post(f"/api/items/{item['id']}/skills/reading/boost")
    with deps.connect() as conn:
        states = [tuple(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id=?", (item["id"],))]
    init_db()
    updated = client.get(f"/api/items/{item['id']}").json()
    assert updated["example_sentence"] == "Students have free access to the library."
    with deps.connect() as conn:
        assert [tuple(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id=?", (item["id"],))] == states
        conn.execute("UPDATE learning_items SET meaning_zh='我的释义',example_sentence='An original sentence.',example_translation='自写翻译。' WHERE id=?", (item["id"],))
    init_db()
    custom = client.get(f"/api/items/{item['id']}").json()
    assert (custom["meaning_zh"], custom["example_sentence"], custom["example_translation"]) == ("我的释义", "An original sentence.", "自写翻译。")


def test_bundled_dictionary_covers_every_public_wordbook():
    import json
    from pathlib import Path
    from api.init_db import parse_word_list
    from api.services.offline_dictionary import lookup

    root = Path(__file__).resolve().parents[2]
    data = json.loads((root / "data/offline-dictionary.json").read_text(encoding="utf-8"))
    assert data["source"]["license"] == "MIT"
    assert "Copyright" in (root / "data/offline-dictionary-license.txt").read_text(encoding="utf-8")
    assert {"pron", "vi", "vt"}.isdisjoint(parse_word_list(root / "data/kaoyan-english-word-list.txt"))
    for path in (root / "data").glob("*word-list.txt"):
        terms = parse_word_list(path)
        assert data["coverage"][path.name] == {"total": len(terms), "defined": len(terms)}
        assert all(data["entries"][term]["meaning_zh"].strip() for term in terms)
        assert all(lookup(term)["phonetic"] for term in terms)


def test_existing_non_curated_word_receives_missing_phonetic_with_custom_materials_preserved(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.init_db import init_db
    from api.services.offline_dictionary import lookup

    item = client.post("/api/items", json={
        "text": "cat", "item_type": "word", "meaning_zh": "我的猫释义",
        "example_sentence": "My cat is sleeping.", "example_translation": "我的猫正在睡觉。",
    }).json()
    with deps.connect() as conn:
        conn.execute("UPDATE learning_items SET phonetic='  ' WHERE id=?", (item["id"],))
        states = [tuple(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id=?", (item["id"],))]
    from api import config
    from api.services.offline_dictionary import _entries
    legacy_phonetic = _entries(config.RESOURCE_ROOT / "data/offline-dictionary.json")["orchard"]["phonetic"]
    legacy_item = client.post("/api/items", json={
        "text": "orchard", "item_type": "word", "meaning_zh": "自写的果园释义", "phonetic": legacy_phonetic,
    }).json()
    init_db()
    init_db()
    updated = client.get(f"/api/items/{item['id']}").json()
    assert updated["phonetic"] == lookup("cat")["phonetic"]
    assert (updated["meaning_zh"], updated["example_sentence"], updated["example_translation"]) == (
        "我的猫释义", "My cat is sleeping.", "我的猫正在睡觉。",
    )
    with deps.connect() as conn:
        assert [tuple(row) for row in conn.execute("SELECT * FROM item_skill_states WHERE item_id=?", (item["id"],))] == states
    legacy_updated = client.get(f"/api/items/{legacy_item['id']}").json()
    assert legacy_updated["phonetic"] == lookup("orchard")["phonetic"]
    assert legacy_updated["meaning_zh"] == "自写的果园释义"


def test_fresh_profile_can_lookup_public_vocabulary_without_ai(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent

    calls = []
    monkeypatch.setattr(agent, "sensenova_lookup", lambda *args: (calls.append(args) or None, "disabled"))
    result = client.post("/api/lookup", json={"text": "abandon"})
    assert result.status_code == 200
    assert "放弃" in result.json()["lookup"]["meaning_zh"]
    assert result.json()["lookup"]["phonetic"]
    assert calls == []


def test_valid_book_definition_without_examples_is_used_before_fallback(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET meaning_zh = '词书已复核的释义', example_sentence = NULL, example_translation = NULL, enrichment_status = 'pending' WHERE text = 'apple'")
    result = client.post("/api/lookup", json={"text": "apple"}).json()
    assert result["source"] == "wordbook"
    assert result["lookup"]["meaning_zh"] == "词书已复核的释义"
    assert result["lookup"]["example_sentence"] is None


def test_explicit_ai_lookup_can_enrich_a_word_with_bundled_materials(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent

    monkeypatch.setattr(agent, "sensenova_lookup", lambda *_: ({"text": "abandon", "meaning_zh": "指定的 AI 补全结果"}, "qa_ai"))
    result = client.post("/api/lookup", json={"text": "abandon", "force_ai": True}).json()
    assert result["source"] == "qa_ai"
    assert result["lookup"]["meaning_zh"] == "指定的 AI 补全结果"


def test_first_wordbook_plan_has_definitions_without_configuring_ai(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent

    calls = []
    monkeypatch.setattr(agent, "sensenova_lookup_batch", lambda *args: (calls.append(args) or {}, "disabled"))
    import api.main as main
    (tmp_path / "cet4.txt").write_text("abandon\nconsistent\n", encoding="utf-8")
    main.init_db()
    settings = client.put("/api/learning/settings", json={"selected_book_id": "cet4", "daily_new_limit": 2})
    assert settings.status_code == 200
    today = client.get("/api/practice/today").json()
    tasks = today["tasks"]
    assert {task["item_text"] for task in tasks} == {"abandon", "consistent"}
    assert all(task["correct_answer"] != "待补充释义" for task in tasks)
    assert calls == []


def test_wordbook_resource_update_keeps_existing_materials_and_learning_progress(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    import api.main as main

    item = client.post("/api/items", json={"text": "project", "item_type": "word", "meaning_zh": "我的项目释义"}).json()
    client.post(f"/api/items/{item['id']}/skills/reading/boost")
    with deps.connect() as conn:
        conn.execute("UPDATE word_book_entries SET meaning_zh = '已补全的资料' WHERE book_id = 'cet4' AND text = 'project'")
        before = dict(conn.execute("SELECT * FROM word_book_entries WHERE book_id = 'cet4' AND text = 'project'").fetchone())
    (tmp_path / "cet4.txt").write_text("abandon\nproject\n", encoding="utf-8")
    main.init_db()
    with deps.connect() as conn:
        rows = conn.execute("SELECT text FROM word_book_entries WHERE book_id = 'cet4' ORDER BY position").fetchall()
        after = dict(conn.execute("SELECT * FROM word_book_entries WHERE book_id = 'cet4' AND text = 'project'").fetchone())
    assert [row["text"] for row in rows] == ["abandon", "project"]
    assert after["id"] == before["id"]
    assert after["meaning_zh"] == "已补全的资料"
    restored = client.get(f"/api/items/{item['id']}").json()
    assert restored["meaning_zh"] == "我的项目释义"
    assert restored["skills"]["reading"] == 8
