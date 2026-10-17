from __future__ import annotations

import asyncio
import threading

import anyio
import httpx

from api import deps
from api.services import agent, apple_translation, browser_reading
from api.tests.helpers import fresh_app


def add_item(client, text: str, meaning: str, item_type: str = "word") -> dict:
    response = client.post(
        "/api/items",
        json={"text": text, "item_type": item_type, "meaning_zh": meaning, "priority": "recognize"},
    )
    assert response.status_code == 201
    return response.json()


def recognize(client, item: dict) -> None:
    response = client.post(f"/api/browser-reading/items/{item['id']}/recognize")
    assert response.status_code == 200


def use_fake_apple(monkeypatch, *, sentence=None, terms=None):
    sentence_calls: list[tuple[str, str]] = []
    term_calls: list[tuple[list[str], str]] = []

    def translate_sentence(text: str, source_language: str) -> str:
        sentence_calls.append((text, source_language))
        if sentence:
            return sentence(text, source_language)
        return text

    def translate_terms(texts: list[str], source_language: str) -> list[str]:
        term_calls.append((list(texts), source_language))
        if terms:
            return terms(texts, source_language)
        return [f"{text}词义" for text in texts]

    monkeypatch.setattr(apple_translation, "translate_sentence", translate_sentence)
    monkeypatch.setattr(apple_translation, "translate_terms", translate_terms)
    return sentence_calls, term_calls


def test_local_profile_identifies_the_anonymous_local_data_scope(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    add_item(client, "existing", "现有")

    response = client.get("/api/browser-reading/profile")

    assert response.status_code == 200
    assert response.json() == {"item_count": 1, "scope": "anonymous_local_instance"}


def test_translation_does_not_compile_patterns_for_unrelated_english_terms(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = add_item(client, "installation", "安装")
    with deps.connect() as conn:
        conn.executemany(
            """INSERT INTO learning_items (id, text, item_type, meaning_zh)
               VALUES (?, ?, 'word', '无关词条')""",
            [(f"unrelated-{index}", f"unrelated-{index}") for index in range(1000)],
        )
    use_fake_apple(monkeypatch)
    checked_terms = []
    original = browser_reading._english_matches

    def check_matches(sentence, term):
        checked_terms.append(term)
        return original(sentence, term)

    monkeypatch.setattr(browser_reading, "_english_matches", check_matches)
    response = client.post("/api/browser-reading/translate", json={"text": "The installation works."})
    assert response.status_code == 200
    assert any(segment.get("item_id") == item["id"] for segment in response.json()["segments"])
    assert checked_terms == ["installation"]


def test_english_candidate_prefilter_preserves_unicode_case_boundaries_and_phrases(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    install = add_item(client, "install", "安装")
    phrase = add_item(client, "some kind", "某种", "phrase")
    cafe = add_item(client, "café", "咖啡馆")
    with deps.connect() as conn:
        candidates = browser_reading._load_candidates(
            conn, "Installation: İNSTALL, ınstall; ſome Kind of CAFÉ.", None, "en",
        )
    assert [(candidate["id"], candidate["matched_source"]) for candidate in candidates] == [
        (install["id"], "İNSTALL"),
        (install["id"], "ınstall"),
        (phrase["id"], "ſome Kind"),
        (cafe["id"], "CAFÉ"),
    ]


def test_browser_lookup_of_untracked_term_never_queries_cloud(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, "sensenova_lookup", lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("cloud lookup must not be called")))

    response = client.post("/api/browser-reading/lookup", json={"text": "traditional"})

    assert response.status_code == 200
    assert response.json() == {"source": "local", "item": None, "lookup": {}}


def test_browser_lookup_returns_current_reading_state(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = add_item(client, "write", "写；写字")
    response = client.post("/api/browser-reading/lookup", json={"text": " Write "})
    assert response.status_code == 200
    assert response.json()["item"]["state"] == "learning"

    recognize(client, item)
    response = client.post("/api/browser-reading/lookup", json={"text": "write"})

    assert response.status_code == 200
    result = response.json()
    assert result["item"]["id"] == item["id"]
    assert result["item"]["state"] == "mastered"
    assert result["lookup"]["meaning_zh"] == "写；写字"


def test_browser_lookup_rejects_non_english_term(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    response = client.post("/api/browser-reading/lookup", json={"text": "传统的"})
    assert response.status_code == 422


def test_chinese_translation_checks_mastery_of_generated_english_words(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    same = add_item(client, "same", "相同的；同样的")
    recognize(client, same)
    place = add_item(client, "place", "地方；地点")
    use_fake_apple(monkeypatch, sentence=lambda *_: "AI is the same in this place.")

    response = client.post("/api/browser-reading/translate", json={"text": "AI 也是一样的，在这个位置。"})

    assert response.status_code == 200
    terms = {segment["term"]: segment for segment in response.json()["segments"] if segment.get("term")}
    assert terms["same"]["state"] == "mastered"
    assert terms["same"]["item_id"] == same["id"]
    assert terms["same"]["text"] == "same"
    assert terms["place"]["state"] == "learning"
    assert terms["place"]["item_id"] == place["id"]
    assert terms["place"]["meaning_zh"] == "地方；地点"


def test_translation_uses_recognition_saved_while_it_was_running(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    work = add_item(client, "work", "工作")

    def translate(*_args):
        recognize(client, work)
        return "We work."

    use_fake_apple(monkeypatch, sentence=translate)
    response = client.post("/api/browser-reading/translate", json={"text": "我们工作。"})

    assert response.status_code == 200
    segment = next(segment for segment in response.json()["segments"] if segment.get("term") == "work")
    assert segment["state"] == "mastered"
    assert segment["text"] == "work"


def test_english_sentence_keeps_grammar_and_mastered_terms_and_translates_unmastered_terms(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    needs = add_item(client, "needs", "需要")
    solve = add_item(client, "solve", "解决")
    complex_item = add_item(client, "complex", "复杂的")
    problem = add_item(client, "problem", "问题")
    for item in (needs, solve, complex_item):
        recognize(client, item)
    use_fake_apple(monkeypatch)

    response = client.post(
        "/api/browser-reading/translate",
        json={"text": "She needs to solve the complex problem."},
    )

    assert response.status_code == 200
    segments = response.json()["segments"]
    assert "".join(segment["text"] for segment in segments) == "She needs to solve the complex 问题."
    by_term = {segment["term"]: segment for segment in segments if segment.get("term")}
    assert by_term["needs"]["state"] == "mastered"
    assert by_term["solve"]["state"] == "mastered"
    assert by_term["complex"]["item_id"] == complex_item["id"]
    assert by_term["problem"]["state"] == "learning"
    assert by_term["problem"]["item_id"] == problem["id"]


def test_untracked_english_vocabulary_uses_apple_local_translation_and_no_cloud_agent(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    needs = add_item(client, "needs", "需要")
    solve = add_item(client, "solve", "解决")
    recognize(client, needs)
    recognize(client, solve)
    sentence_calls, term_calls = use_fake_apple(
        monkeypatch,
        terms=lambda texts, source: ["谜团" if text == "mystery" else text for text in texts],
    )
    monkeypatch.setattr(agent, "sensenova_mixed_sentence", lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("cloud translation must not be called")))

    response = client.post(
        "/api/browser-reading/translate",
        json={"text": "She needs to solve this mystery."},
    )

    assert response.status_code == 200
    assert "".join(segment["text"] for segment in response.json()["segments"]) == "She needs to solve this 谜团."
    assert sentence_calls == []
    assert term_calls == [(["mystery"], "en")]
    untracked = next(segment for segment in response.json()["segments"] if segment.get("term") == "mystery")
    assert untracked["state"] == "untracked"
    assert untracked["item_id"] is None
    assert untracked["meaning_zh"] == "谜团"


def test_grammar_words_stay_english_even_when_they_are_learning_items(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    add_item(client, "to", "到")
    add_item(client, "and", "和")
    _, term_calls = use_fake_apple(
        monkeypatch,
        terms=lambda texts, _source: [
            {"wants": "想", "solve": "解决", "leave": "离开"}[text] for text in texts
        ],
    )

    response = client.post(
        "/api/browser-reading/translate",
        json={"text": "She wants to solve it and leave."},
    )

    assert response.status_code == 200
    segments = response.json()["segments"]
    assert "".join(segment["text"] for segment in segments) == "She 想 to 解决 it and 离开."
    assert not {"to", "and"}.intersection(segment.get("term") for segment in segments)
    assert term_calls == [(["wants", "solve", "leave"], "en")]


def test_chinese_sentence_is_translated_as_a_whole_and_restores_vocabulary_by_reading_state(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    needs = add_item(client, "needs", "需要")
    solve = add_item(client, "solve", "解决")
    problem = add_item(client, "problem", "问题")
    recognize(client, needs)
    recognize(client, solve)

    def translate(_sentence: str, source: str) -> str:
        assert source == "zh"
        return "She needs to solve this problem."

    sentence_calls, _ = use_fake_apple(monkeypatch, sentence=translate)
    response = client.post(
        "/api/browser-reading/translate",
        json={"text": "她需要解决这个问题。"},
    )

    assert response.status_code == 200
    segments = response.json()["segments"]
    assert response.json()["source_language"] == "zh"
    assert "".join(segment["text"] for segment in segments) == "She needs to solve this 问题."
    assert len(sentence_calls) == 1
    assert sentence_calls[0][1] == "zh"
    assert next(segment for segment in segments if segment.get("item_id") == problem["id"])["state"] == "learning"


def test_longer_english_phrase_match_takes_precedence_over_component_word(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    phrase = add_item(client, "in spite", "尽管", "phrase")
    add_item(client, "spite", "恶意")
    _, term_calls = use_fake_apple(
        monkeypatch,
        terms=lambda texts, _source: ["雨" if text == "rain" else "离开" for text in texts],
    )

    response = client.post(
        "/api/browser-reading/translate",
        json={"text": "In spite of the rain, we left."},
    )

    assert response.status_code == 200
    segments = response.json()["segments"]
    assert "".join(segment["text"] for segment in segments) == "尽管 of the 雨, we 离开."
    phrase_segment = next(segment for segment in segments if segment.get("term") == "in spite")
    assert phrase_segment["item_id"] == phrase["id"]
    assert term_calls == [(["rain", "left"], "en")]


def test_link_ranges_keep_link_identity_across_mixed_segments(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    _, term_calls = use_fake_apple(
        monkeypatch,
        terms=lambda texts, _source: [
            {"Read": "读", "article": "文章", "now": "现在"}[text] for text in texts
        ],
    )
    sentence = "😊 Read this article now."
    response = client.post(
        "/api/browser-reading/translate",
        json={
            "text": sentence,
            "links": [{"id": "link-0", "start": 8, "end": 20, "text": "this article"}],
        },
    )

    assert response.status_code == 200
    segments = response.json()["segments"]
    assert "".join(segment["text"] for segment in segments) == "😊 读 this 文章 现在."
    linked = [segment for segment in segments if segment.get("link_id") == "link-0"]
    assert "".join(segment["text"] for segment in linked) == "this 文章"
    assert term_calls == [(["Read", "article", "now"], "en")]


def test_invalid_link_text_range_is_rejected(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    response = client.post(
        "/api/browser-reading/translate",
        json={
            "text": "Read this article now.",
            "links": [{"id": "link-0", "start": 5, "end": 17, "text": "another phrase"}],
        },
    )

    assert response.status_code == 422


def test_chinese_link_text_is_translated_locally_and_keeps_its_anchor(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    article = add_item(client, "article", "文章")

    def translate(text: str, source: str) -> str:
        assert source == "zh"
        if text.startswith("这篇"):
            return "this article"
        marker = browser_reading._PLACEHOLDER.search(text)
        assert marker
        return f"Please read {marker.group(0)}."

    sentence_calls, term_calls = use_fake_apple(
        monkeypatch,
        sentence=translate,
        terms=lambda texts, _source: ["请" for _ in texts],
    )
    response = client.post(
        "/api/browser-reading/translate",
        json={
            "text": "请看这篇文章。",
            "links": [{"id": "link-0", "start": 2, "end": 6, "text": "这篇文章"}],
        },
    )

    assert response.status_code == 200
    segments = response.json()["segments"]
    assert "".join(segment["text"] for segment in segments) == "请 请 this 文章."
    linked = [segment for segment in segments if segment.get("link_id") == "link-0"]
    assert "".join(segment["text"] for segment in linked) == "this 文章"
    assert len(sentence_calls) == 2
    assert term_calls
    assert next(segment for segment in linked if segment.get("item_id"))["item_id"] == article["id"]


def test_reading_recognition_reaches_mastery_without_changing_other_skills(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    item = add_item(client, "recognize", "认识")
    client.post(f"/api/items/{item['id']}/skills/listening/boost")
    client.post(f"/api/items/{item['id']}/skills/listening/boost")
    listening_before = client.get(f"/api/items/{item['id']}").json()["skills"]["listening"]

    response = client.post(f"/api/browser-reading/items/{item['id']}/recognize")

    assert response.status_code == 200
    saved = client.get(f"/api/items/{item['id']}").json()
    assert saved["skills"]["reading"] == 80
    assert saved["skills"]["listening"] == listening_before


def test_local_word_actions_remain_responsive_while_translation_is_waiting(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    existing = add_item(client, "existing", "现有")
    started = threading.Event()
    release = threading.Event()

    def slow_translation(*_args):
        started.set()
        assert release.wait(5), "test translation was not released"
        return {"segments": []}

    monkeypatch.setattr(browser_reading, "translate_sentence", slow_translation)

    async def exercise():
        # A small pool reproduces the same starvation as many open page sentences.
        limiter = anyio.to_thread.current_default_thread_limiter()
        previous_tokens = limiter.total_tokens
        limiter.total_tokens = 2
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=client.app), base_url="http://test"
        ) as requests:
            translations = [asyncio.create_task(requests.post(
                "/api/browser-reading/translate", json={"text": "A sentence."}
            )) for _ in range(4)]

            async def local_actions():
                lookup = await requests.post("/api/browser-reading/lookup", json={"text": "like"})
                assert lookup.status_code == 200
                added = await requests.post("/api/items", json={
                    "text": "like", "item_type": "word", "meaning_zh": "类似", "priority": "recognize"
                })
                assert added.status_code == 201
                recognized = await requests.post(f"/api/browser-reading/items/{existing['id']}/recognize")
                assert recognized.status_code == 200
                assert recognized.json()["reading_score"] == 80

            actions = None
            try:
                for _ in range(100):
                    if started.is_set():
                        break
                    await asyncio.sleep(0.01)
                assert started.is_set(), "translation never started"
                await asyncio.sleep(0.05)
                actions = asyncio.create_task(local_actions())
                done, _ = await asyncio.wait({actions}, timeout=0.75)
                responsive = actions in done
            finally:
                release.set()
                await asyncio.gather(*translations)
                if actions is not None:
                    await actions
                limiter.total_tokens = previous_tokens
            assert responsive, "local lookup/add/recognize waited behind slow translations"

    asyncio.run(exercise())
