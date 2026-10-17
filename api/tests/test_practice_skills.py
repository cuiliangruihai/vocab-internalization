from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from api import deps
from api.tests.helpers import fresh_app
from api.services import daily_plan as daily_plan_service
from api.services import learning_sets as learning_sets_service


def test_mixed_today_queue_groups_prompts_by_skill(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    staff = client.post(
        "/api/items",
        json={
            "text": "staff",
            "item_type": "word",
            "meaning_zh": "员工",
            "primary_skill": "listening",
            "practice_skills": ["listening", "speaking"],
        },
    ).json()
    other_listening = client.post(
        "/api/items",
        json={
            "text": "listen",
            "item_type": "word",
            "meaning_zh": "听",
            "primary_skill": "listening",
            "practice_skills": ["listening"],
        },
    ).json()
    started_at = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    from api.services.study_calendar import study_day, study_day_start

    due_at = study_day_start(study_day(datetime.now(timezone.utc)) - timedelta(days=1)).isoformat()
    with deps.connect() as conn:
        for item in (staff, other_listening):
            conn.execute(
                "UPDATE learning_items SET started_at = ?, status = 'learning', memory_review_count = 1 WHERE id = ?",
                (started_at, item["id"]),
            )
        conn.execute(
            "UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ? AND skill IN ('listening', 'speaking')",
            (due_at, staff["id"]),
        )
        conn.execute(
            "UPDATE item_skill_states SET review_count = 1, next_review_at = ? WHERE item_id = ? AND skill = 'listening'",
            (due_at, other_listening["id"]),
        )

    planned = client.get("/api/learning/plan").json()
    assert {item["id"] for item in planned["review_items"]} == {staff["id"], other_listening["id"]}
    with deps.connect() as conn:
        conn.execute(
            "UPDATE learning_daily_plan_items SET position = 0 WHERE item_id = ? AND plan_kind = 'review'",
            (staff["id"],),
        )
        conn.execute(
            "UPDATE learning_daily_plan_items SET position = 1 WHERE item_id = ? AND plan_kind = 'review'",
            (other_listening["id"],),
        )

    today = client.get("/api/practice/today").json()
    tasks = today["tasks"]
    assert [(task["item_text"], task["skill"]) for task in tasks] == [
        ("staff", "listening"),
        ("listen", "listening"),
        ("staff", "speaking"),
    ]
    assert today["review_count"] == 3
    assert today["skill_counts"]["listening"] == 2
    assert today["skill_counts"]["speaking"] == 1


def test_practice_task_keeps_word_card_snapshot_aligned_with_answer(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = client.post(
        "/api/items",
        json={
            "text": "anxiety",
            "item_type": "word",
            "meaning_zh": "焦虑；不安",
            "phonetic": "/æŋˈzaɪəti/",
            "example_sentence": "She felt anxiety before the exam.",
            "example_translation": "她在考试前感到焦虑。",
        },
    ).json()
    tasks = client.post(f"/api/items/{item['id']}/practice").json()["tasks"]
    reading_task = next(task for task in tasks if task["skill"] == "reading")
    card = reading_task["word_card_item"]

    assert card["id"] == reading_task["item_id"] == item["id"]
    assert card["text"] == reading_task["item_text"] == reading_task["prompt"] == "anxiety"
    assert card["meaning_zh"] == reading_task["correct_answer"] == "焦虑；不安"
    assert card["example_sentence"] == reading_task["example_sentence"]
    assert card["example_translation"] == reading_task["example_translation"]

    client.put(
        f"/api/items/{item['id']}",
        json={"text": "uneasy", "meaning_zh": "不安的", "example_sentence": "He felt uneasy."},
    )
    assert client.get(f"/api/items/{item['id']}").json()["text"] == "uneasy"
    assert card["text"] == reading_task["prompt"] == "anxiety"
    assert card["meaning_zh"] == reading_task["correct_answer"] == "焦虑；不安"


def test_spelling_submit_updates_score_and_mistakes(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
            "primary_skill": "spelling",
            "practice_skills": ["spelling"],
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")

    ok = client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": " Approach "}).json()
    assert ok["is_correct"] is True
    assert ok["new_skill_score"] == 12

    second_id = client.post(
        "/api/items",
        json={
            "text": "separate",
            "item_type": "word",
            "meaning_zh": "分开",
            "primary_skill": "spelling",
            "practice_skills": ["spelling"],
        },
    ).json()["id"]
    spelling = client.post(f"/api/items/{second_id}/practice").json()["tasks"][0]
    bad = client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": "seperate"}).json()
    assert bad["is_correct"] is False
    assert bad["new_skill_score"] == 0

    detail = client.get(f"/api/items/{second_id}").json()
    assert detail["mistakes"][0]["mistake_type"] == "spelling_error"
    spelling_state = next(state for state in detail["skill_states"] if state["skill"] == "spelling")
    assert spelling_state["next_practice_focus"] == "spelling"
    assert spelling_state["score"] == 0


def test_failed_practice_stays_in_today_queue_after_leaving_session(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "strawberry",
            "item_type": "word",
            "meaning_zh": "草莓",
            "primary_skill": "spelling",
            "practice_skills": ["spelling"],
        },
    ).json()["id"]
    task = next(
        task for task in client.post(f"/api/items/{item_id}/practice").json()["tasks"]
        if task["task_type"] == "spelling_input"
    )

    result = client.post(
        f"/api/practice/{task['id']}/submit",
        json={"user_answer": "strawbery"},
    ).json()

    assert result["is_correct"] is False
    today = client.get("/api/practice/today?skill=spelling").json()
    assert today["review_count"] == 1
    assert today["tasks"][0]["item_id"] == item_id
    assert today["tasks"][0]["skill"] == "spelling"
    spelling_state = next(state for state in client.get(f"/api/items/{item_id}").json()["skill_states"] if state["skill"] == "spelling")
    assert spelling_state["review_count"] == 0
    assert spelling_state["next_review_at"] is None


def test_today_tasks_reuse_pending_tasks(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post(
        "/api/items",
        json={
            "text": "give up",
            "item_type": "phrase",
            "meaning_zh": "放弃",
        },
    )

    first = client.get("/api/practice/today").json()["tasks"]
    second = client.get("/api/practice/today").json()["tasks"]

    assert len(first) == 1
    assert [task["id"] for task in second] == [task["id"] for task in first]


def test_today_summary_can_skip_task_payload(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post(
        "/api/items",
        json={
            "text": "look up",
            "item_type": "phrase",
            "meaning_zh": "查找",
        },
    )

    response = client.get("/api/practice/today?include_tasks=false")

    assert response.status_code == 200
    assert response.json()["review_count"] == 1
    assert response.json()["tasks"] == []


def test_today_summary_reads_existing_plan_without_rebuilding(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.post(
        "/api/items",
        json={
            "text": "look up",
            "item_type": "phrase",
            "meaning_zh": "查找",
        },
    )
    initialized = client.get("/api/practice/today?include_tasks=false")
    assert initialized.status_code == 200
    client.get("/api/practice/today")
    reference = client.get("/api/practice/today").json()

    def fail_rebuild(*_args, **_kwargs):
        raise AssertionError("the dashboard summary should not rebuild an existing plan")

    monkeypatch.setattr(daily_plan_service, "ensure_daily_plan", fail_rebuild)
    response = client.get("/api/practice/today?include_tasks=false")

    assert response.status_code == 200
    summary = response.json()
    assert summary["tasks"] == []
    assert {key: value for key, value in summary.items() if key != "tasks"} == {
        key: value for key, value in reference.items() if key != "tasks"
    }


def test_today_summary_query_count_stays_bounded_at_library_scale(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_count = 3192
    planned_count = 213
    skills = ["reading", "listening", "spelling", "speaking", "usage"]
    personal_set_id = learning_sets_service.personal_set_id(None)
    small_set_id = "scale-small-set"

    with deps.connect() as conn:
        daily_plan_service.get_settings(conn, None)
        item_rows = []
        entry_rows = []
        state_rows = []
        plan_rows = []
        for index in range(item_count):
            item_id = f"scale-item-{index:04d}"
            text = f"scale-term-{index:04d}"
            item_rows.append((
                item_id,
                text,
                text,
                "word",
                "合成测试释义",
                json.dumps(skills),
            ))
            entry_rows.append((
                f"scale-entry-{index:04d}",
                personal_set_id,
                text,
                text,
                "word",
                "合成测试释义",
                index,
            ))
            state_rows.extend(
                (f"scale-state-{index:04d}-{skill}", item_id, skill)
                for skill in skills
            )
            if index < planned_count:
                plan_rows.append((item_id, index))

        conn.executemany(
            """INSERT INTO learning_items
               (id, text, normalized_text, item_type, meaning_zh, practice_skills)
               VALUES (?, ?, ?, ?, ?, ?)""",
            item_rows,
        )
        conn.executemany(
            """INSERT INTO learning_set_entries
               (id, learning_set_id, text, normalized_text, item_type, meaning_zh, position)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            entry_rows,
        )
        conn.execute(
            """INSERT INTO learning_sets
               (id, owner_scope, name, source_kind, source_id)
               VALUES (?, 'anonymous', 'Scale sample', 'personal', ?)""",
            (small_set_id, small_set_id),
        )
        conn.executemany(
            """INSERT INTO learning_set_entries
               (id, learning_set_id, text, normalized_text, item_type, meaning_zh, position)
               VALUES (?, ?, ?, ?, 'word', '合成测试释义', ?)""",
            [
                (f"small-entry-{index:04d}", small_set_id,
                 f"scale-term-{index:04d}", f"scale-term-{index:04d}", index)
                for index in range(10)
            ],
        )
        conn.executemany(
            "INSERT INTO item_skill_states (id, item_id, skill) VALUES (?, ?, ?)",
            state_rows,
        )
        conn.execute(
            """UPDATE user_learning_settings
               SET daily_new_limit = ?, daily_review_limit = 0,
                   selected_learning_set_ids = ?
               WHERE user_scope = 'anonymous'""",
            (planned_count, json.dumps([small_set_id])),
        )
        conn.execute(
            """INSERT INTO learning_daily_plan_state
               (user_scope, plan_date, new_is_customized)
               VALUES ('anonymous', date('now','+4 hours'), 1)"""
        )
        conn.executemany(
            """INSERT INTO learning_daily_plan_items
               (user_scope, plan_date, item_id, plan_kind, position, prompt_count, planned_skills)
               VALUES ('anonymous', date('now','+4 hours'), ?, 'new', ?, 1, '[\"reading\"]')""",
            [(item_id, position) for item_id, position in plan_rows],
        )

    # This fixture represents an already materialized plan for the current inputs.
    from api.services.plan_versions import input_version
    with deps.connect() as conn:
        conn.execute("UPDATE learning_daily_plan_state SET input_version = ?", (input_version(conn, None),))

    def fail_rebuild(*_args, **_kwargs):
        raise AssertionError("the dashboard summary should read the existing plan")

    monkeypatch.setattr(daily_plan_service, "ensure_daily_plan", fail_rebuild)

    def read_summary_with_query_count():
        with deps.connect() as conn:
            statements: list[str] = []
            conn.set_trace_callback(statements.append)
            changes_before = conn.total_changes
            summary = daily_plan_service.get_today_practice(
                conn,
                user_id=None,
                include_tasks=False,
            )
            assert conn.total_changes == changes_before

        selects = [
            statement for statement in statements
            if statement.lstrip().upper().startswith(("SELECT", "WITH"))
        ]
        return summary, len(selects)

    small_summary, small_query_count = read_summary_with_query_count()
    assert small_summary["plan_progress"]["queued_items"] == 10

    with deps.connect() as conn:
        conn.execute(
            """UPDATE user_learning_settings SET selected_learning_set_ids = ?
               WHERE user_scope = 'anonymous'""",
            (json.dumps([personal_set_id]),),
        )
        conn.execute("UPDATE learning_daily_plan_state SET input_version = ?", (input_version(conn, None),))

    summary, query_count = read_summary_with_query_count()

    assert query_count == small_query_count
    assert query_count <= 30
    assert summary["review_count"] == planned_count
    assert summary["skill_counts"] == {
        "reading": planned_count,
        "listening": 0,
        "spelling": 0,
        "speaking": 0,
        "usage": 0,
    }
    assert summary["learning_count"] == planned_count
    assert summary["new_item_count"] == planned_count
    assert summary["review_item_count"] == 0
    assert summary["overdue_review_count"] == 0
    assert summary["plan_progress"]["queued_items"] == item_count
    assert summary["plan_progress"]["today_items"] == {"completed": 0, "total": planned_count}
    assert summary["plan_progress"]["today_prompts"] == {"completed": 0, "total": planned_count}
    assert summary["tasks"] == []


def test_listening_and_usage_tasks_update_scores(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    listening_id = client.post(
        "/api/items",
        json={
            "text": "give up",
            "item_type": "phrase",
            "meaning_zh": "放弃",
            "primary_skill": "listening",
            "practice_skills": ["listening"],
        },
    ).json()["id"]
    listening = client.post(f"/api/items/{listening_id}/practice").json()["tasks"][0]

    listening_result = client.post(
        f"/api/practice/{listening['id']}/submit",
        json={"user_answer": listening["correct_answer"]},
    ).json()
    usage_id = client.post(
        "/api/items",
        json={
            "text": "carry on",
            "item_type": "phrase",
            "meaning_zh": "放弃",
            "primary_skill": "usage",
            "practice_skills": ["usage"],
        },
    ).json()["id"]
    usage = client.post(f"/api/items/{usage_id}/practice").json()["tasks"][0]
    usage_result = client.post(
        f"/api/practice/{usage['id']}/submit",
        json={"user_answer": "I will not give up.", "self_rating": "success"},
    ).json()

    assert listening_result["is_correct"] is True
    assert listening_result["new_skill_score"] == 12
    assert usage_result["is_correct"] is True
    assert usage_result["new_skill_score"] == 8


def test_placeholder_meanings_are_excluded_from_practice(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    placeholder_id = client.post(
        "/api/items",
        json={"text": "placeholder-only-xyz", "item_type": "word", "meaning_zh": "待补充释义"},
    ).json()["id"]
    in_progress_id = client.post(
        "/api/items",
        json={"text": "in-progress-only-xyz", "item_type": "word", "meaning_zh": "正在补全释义…"},
    ).json()["id"]
    unavailable_id = client.post(
        "/api/items",
        json={"text": "unavailable-only-xyz", "item_type": "word", "meaning_zh": "释义暂时不可用"},
    ).json()["id"]
    real_id = client.post(
        "/api/items",
        json={"text": "banana", "item_type": "word", "meaning_zh": "香蕉"},
    ).json()["id"]
    client.post(
        "/api/items",
        json={"text": "approach", "item_type": "word", "meaning_zh": "方法；接近"},
    )

    today = client.get("/api/practice/today?skill=reading").json()
    assert today["review_count"] == 2
    assert all(task["correct_answer"] != "待补充释义" for task in today["tasks"])
    assert all("待补充释义" not in (task.get("options") or []) for task in today["tasks"])

    placeholder_tasks = client.post(f"/api/items/{placeholder_id}/practice").json()["tasks"]
    assert placeholder_tasks == []
    assert client.post(f"/api/items/{in_progress_id}/practice").json()["tasks"] == []
    assert client.post(f"/api/items/{unavailable_id}/practice").json()["tasks"] == []

    real_tasks = client.post(f"/api/items/{real_id}/practice").json()["tasks"]
    reading = next(task for task in real_tasks if task["task_type"] == "reading_choice")
    assert "待补充释义" not in reading["options"]


def test_choice_options_do_not_pin_correct_answer_to_first_position(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import practice as practice_service

    for text, meaning in [
        ("apple", "苹果"),
        ("banana", "香蕉"),
        ("approach", "方法；接近"),
        ("detect", "发现，察觉"),
    ]:
        client.post("/api/items", json={"text": text, "item_type": "word", "meaning_zh": meaning})

    with deps.connect() as conn:
        item = dict(conn.execute("SELECT * FROM learning_items WHERE text = 'apple'").fetchone())
        positions = [practice_service.meaning_options(conn, item).index("苹果") for _ in range(30)]

    assert any(position != 0 for position in positions)


def test_mixed_practice_respects_enabled_skill_settings(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading"],
            },
        },
    )
    client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
            "primary_skill": "reading",
            "practice_skills": ["reading", "spelling"],
        },
    )

    mixed = client.get("/api/practice/today").json()
    spelling = client.get("/api/practice/today?skill=spelling").json()

    assert mixed["review_count"] == 1
    assert {task["skill"] for task in mixed["tasks"]} == {"reading"}
    assert spelling["review_count"] == 0
    assert spelling["tasks"] == []


def test_today_practice_can_scope_to_cet_word_book_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": False,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
            },
            "practice": {
                "mixed_skills": ["reading"],
                "item_scope": "cet4_6_only",
            },
        },
    )
    client.post("/api/items", json={"text": "apple", "item_type": "word", "meaning_zh": "苹果"})
    client.post("/api/items", json={"text": "approach", "item_type": "word", "meaning_zh": "方法；接近"})

    mixed = client.get("/api/practice/today").json()
    spelling = client.get("/api/practice/today?skill=spelling").json()

    assert mixed["learning_count"] == 1
    assert mixed["review_count"] == 1
    assert [task["correct_answer"] for task in mixed["tasks"]] == ["苹果"]
    assert spelling["review_count"] == 0
    assert spelling["tasks"] == []
