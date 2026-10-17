from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

from api.schemas import ItemCreate
from api.services.learning_item_intake import (
    SQLiteIntakePersistence,
    intake_learning_item,
    lookup_missing_meanings,
)
from api.tests.helpers import fresh_app


def test_single_item_intake_reuses_normalized_item_and_preserves_progress(
    tmp_path, monkeypatch
):
    client = fresh_app(tmp_path, monkeypatch)
    persistence = SQLiteIntakePersistence(tmp_path / "test.sqlite")
    lookup_calls: list[str] = []

    def lookup(text: str, item_type: str):
        lookup_calls.append(text)
        return {
            "meaning_zh": "船舶",
            "phonetic": "/ʃɪp/",
            "example_sentence": "The ship sailed.",
            "example_translation": "船航行了。",
        }

    first = intake_learning_item(
        ItemCreate(
            text="  ship  ",
            item_type="word",
            meaning_zh="待补充释义",
            priority="recognize",
        ),
        source_type="wordbook",
        persistence=persistence,
        lookup_adapter=lookup,
    )
    assert first["outcome"] == "created"
    assert first["item"]["meaning_zh"] == "船舶"
    assert first["item"]["source_type"] == "wordbook"
    assert lookup_calls == ["ship"]

    boosted = client.post(f"/api/items/{first['item']['id']}/skills/reading/boost")
    assert boosted.status_code == 200

    reused = intake_learning_item(
        ItemCreate(
            text=" SHIP ",
            item_type="phrase",
            meaning_zh="舰船",
            priority="core",
            example_sentence="The ship crossed the bay.",
            example_translation="船驶过了海湾。",
        ),
        source_type="external",
        persistence=persistence,
        lookup_adapter=lookup,
        explicit_priority=False,
        explicit_import=True,
        allow_new_sense=True,
    )

    assert reused["outcome"] == "reused"
    assert reused["item"]["id"] == first["item"]["id"]
    assert reused["item"]["text"] == "ship"
    assert reused["item"]["item_type"] == "word"
    assert reused["item"]["source_type"] == "wordbook"
    assert reused["item"]["priority"] == "recognize"
    assert reused["item"]["skills"]["reading"] == 8
    assert reused["item"]["queue_priority"] == 1
    assert reused["item"]["senses"] == [
        {"meaning_zh": "舰船", "part_of_speech": None, "is_primary": 0}
    ]
    examples = reused["item"]["examples"]
    assert [
        {key: example[key] for key in ("sentence", "translation")}
        for example in examples
    ] == [{"sentence": "The ship crossed the bay.", "translation": "船驶过了海湾。"}]
    assert examples[0]["source_type"] == "ai"
    assert lookup_calls == ["ship"]

    upgraded = intake_learning_item(
        ItemCreate(text="ship", item_type="word", meaning_zh="船舶", priority="core"),
        source_type="external",
        persistence=persistence,
        explicit_priority=True,
        explicit_import=False,
    )
    assert upgraded["outcome"] == "reused"
    assert upgraded["item"]["priority"] == "core"
    assert upgraded["item"]["skills"]["reading"] == 8
    assert set(upgraded["item"]["skills"]) == {"reading", "listening", "spelling", "speaking", "usage"}
    assert upgraded["item"]["source_type"] == "wordbook"


def test_skipped_item_stays_skipped_until_edited_separately(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    persistence = SQLiteIntakePersistence(tmp_path / "test.sqlite")

    first = intake_learning_item(
        ItemCreate(text="skip me", item_type="phrase", meaning_zh="跳过", priority="skip"),
        persistence=persistence,
    )
    repeated = intake_learning_item(
        ItemCreate(text="SKIP  ME", item_type="word", meaning_zh="新的释义", priority="core"),
        persistence=persistence,
        explicit_priority=True,
        explicit_import=True,
        allow_new_sense=True,
    )

    assert first["outcome"] == "created"
    assert repeated["outcome"] == "skipped"
    assert repeated["item"]["id"] == first["item"]["id"]
    assert repeated["item"]["priority"] == "skip"


def test_single_and_batch_lookup_share_term_normalization(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import agent as agent_service

    with deps.connect() as conn:
        conn.execute(
            """UPDATE word_book_entries
               SET text = 'don’t   stop', meaning_zh = '不要停'
               WHERE book_id = 'cet4-6' AND text = 'apple'"""
        )

    def unexpected_external_lookup(*_args, **_kwargs):
        raise AssertionError("规范化后应命中本地词书释义")

    monkeypatch.setattr(agent_service, "sensenova_lookup", unexpected_external_lookup)
    monkeypatch.setattr(agent_service, "sensenova_lookup_batch", unexpected_external_lookup)
    result = intake_learning_item(
        ItemCreate(text="don't stop", item_type="phrase", meaning_zh="待补充释义"),
        persistence=SQLiteIntakePersistence(tmp_path / "test.sqlite"),
    )
    with deps.connect() as conn:
        batch_results = lookup_missing_meanings(conn, [("DON'T   STOP", "phrase")])

    assert result["outcome"] == "created"
    assert result["item"]["text"] == "don't stop"
    assert result["item"]["meaning_zh"] == "不要停"
    assert batch_results["don't stop"]["meaning_zh"] == "不要停"


def test_concurrent_normalized_intakes_create_one_item_per_user_scope(tmp_path, monkeypatch):
    fresh_app(tmp_path, monkeypatch)
    persistence = SQLiteIntakePersistence(tmp_path / "test.sqlite")

    def intake(_index: int):
        return intake_learning_item(
            ItemCreate(text="DON’T  STOP", item_type="phrase", meaning_zh="不要停"),
            user_id="learner-a",
            source_type="external",
            persistence=persistence,
        )

    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(intake, range(5)))

    assert len({result["item"]["id"] for result in results}) == 1
    assert sorted(result["outcome"] for result in results) == ["created", "reused", "reused", "reused", "reused"]
    other_scope = intake_learning_item(
        ItemCreate(text="don't stop", item_type="phrase", meaning_zh="不要停"),
        user_id="learner-b",
        persistence=persistence,
    )
    inflection = intake_learning_item(
        ItemCreate(text="stopped", item_type="word", meaning_zh="停止了"),
        user_id="learner-a",
        persistence=persistence,
    )
    assert other_scope["item"]["id"] != results[0]["item"]["id"]
    assert inflection["item"]["id"] != results[0]["item"]["id"]


def test_selected_word_book_daily_draw_uses_intake_and_reports_each_outcome(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import agent as agent_service

    monkeypatch.setattr(
        agent_service,
        "sensenova_lookup_batch",
        lambda terms, load_env=None: (
            {term: {"text": term, "meaning_zh": f"{term}释义"} for term in terms},
            "test",
        ),
    )
    client.put(
        "/api/learning/settings",
        json={"selected_book_id": "cet4", "daily_new_limit": 2},
    )

    plan = client.get("/api/learning/plan").json()

    assert [item["text"] for item in plan["new_items"]] == ["access", "project"]
    assert [result["result"] for result in plan["intake_results"]] == ["created", "created"]
    assert [result["id"] for result in plan["intake_results"]] == [item["id"] for item in plan["new_items"]]


def test_batch_keeps_successful_items_when_one_intake_fails(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    with deps.connect() as conn:
        conn.execute(
            """CREATE TRIGGER reject_one_learning_item BEFORE INSERT ON learning_items
               WHEN NEW.text = 'db-fail'
               BEGIN SELECT RAISE(ABORT, 'forced item failure'); END"""
        )

    response = client.post(
        "/api/learning/batch",
        json={"items": [
            {"text": "first-good", "meaning_zh": "第一项"},
            {"text": "db-fail", "meaning_zh": "失败项"},
            {"text": "last-good", "meaning_zh": "最后一项"},
        ]},
    )

    assert response.status_code == 201
    result = response.json()
    assert result["created_count"] == 2
    assert result["failed_count"] == 1
    assert [(item["text"], item["result"]) for item in result["items"]] == [
        ("first-good", "created"),
        ("db-fail", "failed"),
        ("last-good", "created"),
    ]
