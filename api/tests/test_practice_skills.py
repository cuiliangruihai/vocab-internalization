from __future__ import annotations

from api.tests.helpers import fresh_app


def test_spelling_submit_updates_score_and_mistakes(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "approach",
            "item_type": "word",
            "meaning_zh": "方法；接近",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")

    ok = client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": " Approach "}).json()
    assert ok["is_correct"] is True
    assert ok["new_skill_score"] == 5

    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    spelling = next(task for task in tasks if task["task_type"] == "spelling_input")
    bad = client.post(f"/api/practice/{spelling['id']}/submit", json={"user_answer": "aproach"}).json()
    assert bad["is_correct"] is False
    assert bad["new_skill_score"] == 0

    detail = client.get(f"/api/items/{item_id}").json()
    assert detail["mistakes"][0]["mistake_type"] == "spelling_error"
    spelling_state = next(state for state in detail["skill_states"] if state["skill"] == "spelling")
    assert spelling_state["next_practice_focus"] == "spelling"


def test_failed_practice_stays_in_today_queue_after_leaving_session(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={"text": "strawberry", "item_type": "word", "meaning_zh": "草莓"},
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

    assert len(first) == 5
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
    assert response.json()["review_count"] == 5
    assert response.json()["tasks"] == []


def test_listening_and_usage_tasks_update_scores(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item_id = client.post(
        "/api/items",
        json={
            "text": "give up",
            "item_type": "phrase",
            "meaning_zh": "放弃",
        },
    ).json()["id"]
    tasks = client.post(f"/api/items/{item_id}/practice").json()["tasks"]
    listening = next(task for task in tasks if task["task_type"] == "listening_choice")
    usage = next(task for task in tasks if task["task_type"] == "usage_self_check")

    listening_result = client.post(
        f"/api/practice/{listening['id']}/submit",
        json={"user_answer": "放弃"},
    ).json()
    usage_result = client.post(
        f"/api/practice/{usage['id']}/submit",
        json={"user_answer": "I will not give up.", "self_rating": "success"},
    ).json()

    assert listening_result["is_correct"] is True
    assert listening_result["new_skill_score"] == 5
    assert usage_result["is_correct"] is True
    assert usage_result["new_skill_score"] == 5


def test_placeholder_meanings_are_excluded_from_practice(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    placeholder_id = client.post(
        "/api/items",
        json={"text": "apple", "item_type": "word", "meaning_zh": "待补充释义"},
    ).json()["id"]
    in_progress_id = client.post(
        "/api/items",
        json={"text": "passages", "item_type": "word", "meaning_zh": "正在补全释义…"},
    ).json()["id"]
    unavailable_id = client.post(
        "/api/items",
        json={"text": "canvas", "item_type": "word", "meaning_zh": "释义暂时不可用"},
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
        },
    )

    mixed = client.get("/api/practice/today").json()
    spelling = client.get("/api/practice/today?skill=spelling").json()

    assert mixed["review_count"] == 1
    assert {task["skill"] for task in mixed["tasks"]} == {"reading"}
    assert {task["skill"] for task in spelling["tasks"]} == {"spelling"}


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
    assert spelling["review_count"] == 1
    assert [task["correct_answer"] for task in spelling["tasks"]] == ["apple"]
