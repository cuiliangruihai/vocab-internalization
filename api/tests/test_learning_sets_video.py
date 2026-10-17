from __future__ import annotations

from datetime import datetime, timedelta, timezone

from api import deps
from api.services import daily_plan, learning_sets
from api.tests.helpers import fresh_app


def _create_set(client, name: str, entries: list[dict[str, str]]):
    response = client.post("/api/learning/sets", json={"name": name, "entries": entries})
    assert response.status_code == 201
    return response.json()


def test_existing_learning_items_are_migrated_when_app_starts(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    with deps.connect() as conn:
        conn.execute(
            """INSERT INTO learning_items
               (id, user_id, text, normalized_text, item_type, meaning_zh, source_type)
               VALUES (
                 'legacy-item', NULL, 'legacy-only-phrase-8472', 'legacy-only-phrase-8472',
                 'phrase', '仅用于迁移回归', 'manual'
               )"""
        )

    with client:
        response = client.get("/api/learning/sets/personal:anonymous/entries")

    assert response.status_code == 200
    assert [entry["text"] for entry in response.json()["entries"]] == ["legacy-only-phrase-8472"]


def test_get_learning_sets_does_not_resync_legacy_sources(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    with client:
        def unexpected_sync(_conn):
            raise AssertionError("legacy sources should be reconciled at startup or mutation time")

        monkeypatch.setattr(learning_sets, "sync_legacy_learning_sets", unexpected_sync)
        response = client.get("/api/learning/sets")

    assert response.status_code == 200


def test_reading_existing_learning_settings_does_not_write(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    with client, deps.connect() as conn:
        daily_plan.get_settings(conn, None)
        changes_after_initialization = conn.total_changes

        daily_plan.get_settings(conn, None)

        assert conn.total_changes == changes_after_initialization


def test_legacy_deck_is_available_as_a_learning_set_and_keeps_its_learning_set_order(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    empty_plan = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 2, "daily_review_limit": 0, "selected_learning_set_ids": []},
    )
    assert empty_plan.status_code == 200
    existing_item = client.post(
        "/api/items",
        json={"text": "first phrase", "item_type": "phrase", "meaning_zh": "第一条", "priority": "skip"},
    )
    assert existing_item.status_code == 201
    created = client.post(
        "/api/decks",
        json={
            "name": "Podcast phrases",
            "entries": [
                {"text": "first phrase", "meaning_zh": "第一条"},
                {"text": "second phrase", "meaning_zh": "第二条"},
                {"text": "third phrase", "meaning_zh": "第三条"},
            ],
        },
    )
    assert created.status_code == 201
    set_id = f"deck:{created.json()['deck']['id']}"

    available_sets = client.get("/api/learning/sets").json()["learning_sets"]
    synced_set = next(learning_set for learning_set in available_sets if learning_set["id"] == set_id)
    assert synced_set["item_count"] == 3
    assert synced_set["learned_item_count"] == 1
    initial_entries = client.get(f"/api/learning/sets/{set_id}/entries")
    assert [entry["text"] for entry in initial_entries.json()["entries"]] == [
        "first phrase",
        "second phrase",
        "third phrase",
    ]

    reordered = client.patch(
        f"/api/learning/sets/{set_id}/entries/order",
        json={"ordered_terms": ["third phrase", "second phrase", "first phrase"]},
    )
    assert reordered.status_code == 200
    # Listing again reconciles legacy metadata without resetting the unified set's order.
    client.get("/api/learning/sets")
    settings = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 3, "daily_review_limit": 0, "selected_learning_set_ids": [set_id]},
    )
    plan = client.get("/api/learning/plan").json()

    assert settings.status_code == 200
    assert [item["text"] for item in plan["new_items"]] == ["third phrase", "second phrase"]
    reordered_entries = client.get(f"/api/learning/sets/{set_id}/entries")
    assert [entry["text"] for entry in reordered_entries.json()["entries"]] == [
        "third phrase",
        "second phrase",
        "first phrase",
    ]


def test_deleted_legacy_deck_is_removed_from_selected_learning_sets(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post("/api/decks", json={"name": "Temporary set", "entries": []})
    assert created.status_code == 201
    deck_id = created.json()["deck"]["id"]
    set_id = f"deck:{deck_id}"
    selected = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 0, "selected_learning_set_ids": [set_id]},
    )
    assert selected.status_code == 200

    deleted = client.delete(f"/api/decks/{deck_id}")
    remaining_settings = client.get("/api/learning/settings").json()
    remaining_sets = client.get("/api/learning/sets").json()["learning_sets"]

    assert deleted.status_code == 204
    assert remaining_settings["selected_learning_set_ids"] == []
    assert all(learning_set["id"] != set_id for learning_set in remaining_sets)


def test_learning_sets_can_be_combined_in_selected_order_without_duplicate_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    first = _create_set(client, "第一组", [
        {"text": "shared term", "meaning_zh": "共享词"},
        {"text": "first only", "meaning_zh": "第一组"},
    ])
    second = _create_set(client, "第二组", [
        {"text": "SHARED TERM", "meaning_zh": "共享词"},
        {"text": "second only", "meaning_zh": "第二组"},
    ])

    settings = client.put(
        "/api/learning/settings",
        json={
            "daily_new_limit": 3,
            "daily_review_limit": 0,
            "selected_learning_set_ids": [second["id"], first["id"]],
        },
    )
    plan = client.get("/api/learning/plan").json()

    assert settings.status_code == 200
    assert settings.json()["selected_learning_set_ids"] == [second["id"], first["id"]]
    assert [item["text"] for item in plan["new_items"]] == [
        "shared term",
        "second only",
        "first only",
    ]
    assert len({item["id"] for item in plan["new_items"]}) == 3


def test_video_batch_reuses_progress_keeps_origin_and_saves_earliest_context(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post(
        "/api/items",
        json={
            "text": "signal boost",
            "item_type": "phrase",
            "meaning_zh": "信号增强",
            "example_sentence": "The boost was measurable.",
            "priority": "recognize",
            "practice_skills": ["reading"],
        },
    )
    assert created.status_code == 201
    item_id = created.json()["id"]
    with deps.connect() as conn:
        conn.execute(
            "UPDATE item_skill_states SET score = 37 WHERE item_id = ? AND skill = 'reading'",
            (item_id,),
        )

    imported_later_context = client.post(
        "/api/learning/videos/import",
        json={
            "video_id": "local-clip-1",
            "title": "Episode one",
            "items": [
                {
                    "text": "signal boost",
                    "item_type": "phrase",
                    "meaning_zh": "信号增强",
                    "sentence": "The signal boost arrived later.",
                    "start_seconds": 21.0,
                },
            ],
        },
    )

    assert imported_later_context.status_code == 201
    imported_earlier_context = client.post(
        "/api/learning/videos/import",
        json={
            "video_id": "local-clip-1",
            "title": "Episode one",
            "items": [
                {
                    "text": "SIGNAL BOOST",
                    "item_type": "phrase",
                    "meaning_zh": "信号增强",
                    "sentence": "This gives the signal a boost.",
                    "start_seconds": 7.5,
                }
            ],
        },
    )
    assert imported_earlier_context.status_code == 201
    result = imported_earlier_context.json()
    assert result["created_count"] == 0
    assert result["reused_count"] == 1
    assert result["learning_set"]["id"].startswith("video:")
    assert result["learning_set"]["source_id"] == "local-clip-1"
    item = result["items"][0]
    assert item["id"] == item_id
    assert item["source_type"] == "manual"
    assert item["priority"] == "core"
    assert item["skills"]["reading"] == 37
    assert item["practice_skills"] == ["reading", "listening", "speaking"]
    assert item["example_sentence"] == "The boost was measurable."
    assert "The signal boost arrived later." not in [example["sentence"] for example in item["examples"]]
    assert "This gives the signal a boost." not in [example["sentence"] for example in item["examples"]]
    assert item["video_contexts"] == [
        {
            "video_id": "local-clip-1",
            "video_title": "Episode one",
            "sentence": "This gives the signal a boost.",
            "start_seconds": 7.5,
            "replay_available": True,
        }
    ]


def test_video_learning_unit_starts_with_listening_then_speaking_and_reviews_stay_global(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    imported = client.post(
        "/api/learning/videos/import",
        json={
            "video_id": "local-clip-2",
            "title": "Listening source",
            "items": [
                {
                    "text": "clear signal",
                    "item_type": "phrase",
                    "meaning_zh": "清晰信号",
                    "sentence": "We got a clear signal.",
                    "start_seconds": 3.0,
                }
            ],
        },
    )
    assert imported.status_code == 201
    set_id = imported.json()["learning_set"]["id"]
    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 2, "daily_review_limit": 1, "selected_learning_set_ids": [set_id]},
    )

    outside = client.post(
        "/api/learning/batch",
        json={"items": [{"text": "outside collection", "meaning_zh": "集合外"}]},
    ).json()["items"][0]
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
            ((datetime.now(timezone.utc) - timedelta(days=3)).isoformat(), outside["id"]),
        )
        conn.execute(
            """UPDATE item_skill_states SET review_count = 1, next_review_at = ?
               WHERE item_id = ? AND skill = 'reading'""",
            ((datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(), outside["id"]),
        )

    plan = client.get("/api/learning/plan").json()
    tasks = client.get("/api/practice/today").json()["tasks"]
    video_item_id = imported.json()["items"][0]["id"]
    video_tasks = [task for task in tasks if task["item_id"] == video_item_id]

    assert [(task["skill"], task["task_type"]) for task in video_tasks] == [
        ("listening", "listening_choice"),
        ("speaking", "speaking_self_check"),
    ]
    assert [item["id"] for item in plan["review_items"]] == [outside["id"]]


def test_started_item_imported_from_video_gets_first_audio_practice_with_due_reviews(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post(
        "/api/items",
        json={
            "text": "already started phrase",
            "item_type": "phrase",
            "meaning_zh": "已开始的短语",
            "priority": "core",
            "practice_skills": ["reading"],
        },
    )
    assert created.status_code == 201
    item_id = created.json()["id"]
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
            ((datetime.now(timezone.utc) - timedelta(days=3)).isoformat(), item_id),
        )
        conn.execute(
            "UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ? AND skill = 'reading'",
            ((datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(), item_id),
        )

    imported = client.post(
        "/api/learning/videos/import",
        json={
            "video_id": "local-clip-started-item",
            "title": "Started item source",
            "items": [
                {
                    "text": "already started phrase",
                    "item_type": "phrase",
                    "meaning_zh": "已开始的短语",
                    "sentence": "The already started phrase is here.",
                    "start_seconds": 4.0,
                }
            ],
        },
    )
    assert imported.status_code == 201
    set_id = imported.json()["learning_set"]["id"]
    selected = client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 3, "selected_learning_set_ids": [set_id]},
    )
    assert selected.status_code == 200

    tasks = client.get("/api/practice/today").json()["tasks"]
    item_tasks = [task for task in tasks if task["item_id"] == item_id]

    assert [(task["skill"], task["task_type"]) for task in item_tasks] == [
        ("reading", "reading_choice"),
        ("listening", "listening_choice"),
        ("speaking", "speaking_self_check"),
    ]


def test_started_video_item_gets_audio_practice_even_without_other_due_skills(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    created = client.post(
        "/api/items",
        json={
            "text": "started but not due",
            "item_type": "phrase",
            "meaning_zh": "已开始但未到期",
            "priority": "core",
            "practice_skills": ["reading"],
        },
    )
    assert created.status_code == 201
    item_id = created.json()["id"]
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_items SET started_at = ?, status = 'learning' WHERE id = ?",
            ((datetime.now(timezone.utc) - timedelta(days=3)).isoformat(), item_id),
        )

    imported = client.post(
        "/api/learning/videos/import",
        json={
            "video_id": "local-clip-started-not-due",
            "title": "No other due forms",
            "items": [{
                "text": "started but not due",
                "item_type": "phrase",
                "meaning_zh": "已开始但未到期",
                "sentence": "This item has not come due yet.",
                "start_seconds": 5.0,
            }],
        },
    )
    assert imported.status_code == 201
    set_id = imported.json()["learning_set"]["id"]
    client.put(
        "/api/learning/settings",
        json={"daily_new_limit": 1, "daily_review_limit": 2, "selected_learning_set_ids": [set_id]},
    )

    tasks = client.get("/api/practice/today").json()["tasks"]
    item_tasks = [task for task in tasks if task["item_id"] == item_id]

    assert [(task["skill"], task["task_type"]) for task in item_tasks] == [
        ("listening", "listening_choice"),
        ("speaking", "speaking_self_check"),
    ]


def test_deleting_local_video_keeps_item_and_caption_context_but_removes_replay(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    imported = client.post(
        "/api/learning/videos/import",
        json={
            "video_id": "local-clip-3",
            "title": "Saved context",
            "items": [
                {
                    "text": "saved context",
                    "item_type": "phrase",
                    "meaning_zh": "保存语境",
                    "sentence": "Keep this sentence after removing the file.",
                    "start_seconds": 13.25,
                }
            ],
        },
    )
    assert imported.status_code == 201
    item_id = imported.json()["items"][0]["id"]

    removed = client.delete("/api/learning/videos/local-clip-3/local-copy")
    item = client.get(f"/api/items/{item_id}").json()

    assert removed.status_code == 204
    assert item["id"] == item_id
    assert item["video_contexts"][0]["sentence"] == "Keep this sentence after removing the file."
    assert item["video_contexts"][0]["start_seconds"] == 13.25
    assert item["video_contexts"][0]["replay_available"] is False


def test_video_learning_sets_are_scoped_to_the_owner_and_deletion_stays_private(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    def register(email: str) -> tuple[str, dict[str, str]]:
        response = client.post("/api/auth/register", json={"email": email, "password": "password123"})
        assert response.status_code == 200
        return response.json()["user"]["id"], {"Authorization": f"Bearer {response.json()['access_token']}"}

    alice_id, alice_headers = register("video-alice@example.com")
    _bob_id, bob_headers = register("video-bob@example.com")
    with deps.connect() as conn:
        from api.services import learning_sets

        learning_sets._create_or_update_set(
            conn,
            set_id="video:shared-legacy-id",
            owner_scope=f"user:{alice_id}",
            name="Alice legacy title",
            source_kind="video",
            source_id="shared-legacy-id",
        )

    imported = client.post(
        "/api/learning/videos/import",
        headers=bob_headers,
        json={
            "video_id": "shared-legacy-id",
            "title": "Bob's video",
            "items": [{
                "text": "private video phrase",
                "item_type": "phrase",
                "meaning_zh": "私有视频短语",
                "sentence": "A private video phrase.",
                "start_seconds": 2.0,
            }],
        },
    )
    assert imported.status_code == 201
    bob_set = imported.json()["learning_set"]
    assert bob_set["id"] != "video:shared-legacy-id"
    assert all(item["id"] != bob_set["id"] for item in client.get("/api/learning/sets", headers=alice_headers).json()["learning_sets"])
    assert any(item["id"] == bob_set["id"] for item in client.get("/api/learning/sets", headers=bob_headers).json()["learning_sets"])

    deleted = client.delete("/api/learning/videos/shared-legacy-id/local-copy", headers=bob_headers)
    alice_legacy = client.get("/api/learning/sets", headers=alice_headers).json()["learning_sets"]
    bob_sets = client.get("/api/learning/sets", headers=bob_headers).json()["learning_sets"]

    assert deleted.status_code == 204
    assert next(item for item in alice_legacy if item["id"] == "video:shared-legacy-id")["replay_available"] is True
    assert next(item for item in bob_sets if item["id"] == bob_set["id"])["replay_available"] is False
