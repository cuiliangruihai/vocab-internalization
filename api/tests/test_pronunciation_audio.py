from __future__ import annotations

import io
import json
import threading
import time
import wave

import requests

from api.tests.helpers import fresh_app


def test_later_human_recording_takes_priority_over_cached_synthetic_voices(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from tools import pronunciation_elevenlabs_complete, pronunciation_macos_complete

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    pronunciation_macos_complete.save_asset("sample", b"system-voice", "Eddy")
    pronunciation_elevenlabs_complete.save_asset("sample", b"quality-voice")
    with deps.connect() as conn:
        conn.execute("UPDATE pronunciation_audio_assets SET created_at = '2000-01-01' WHERE provider = 'macos_say'")
        conn.execute("UPDATE pronunciation_audio_assets SET created_at = '2000-01-02' WHERE provider = 'elevenlabs'")

    uploaded = client.post(
        "/api/pronunciation/cache",
        data={"text": "sample", "provider": "lingua_libre", "speaker": "Human speaker"},
        files={"audio": ("sample.wav", b"human-voice", "audio/wav")},
    )
    assert uploaded.status_code == 200
    result = client.get("/api/pronunciation/saved?text=sample").json()
    assert result["provider"] == "lingua_libre"
    assert [client.get(entry["audio_url"]).content for entry in result["phonetics"]] == [
        b"human-voice", b"quality-voice", b"system-voice",
    ]


def test_bulk_quality_voice_upgrades_system_cache_and_is_immediately_traceable(tmp_path, monkeypatch):
    import sys
    from api import deps
    from tools import pronunciation_elevenlabs_complete as eleven, pronunciation_macos_complete

    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    assert client.post("/api/items", json={
        "text": "sample", "item_type": "word", "meaning_zh": "样本",
    }).status_code == 201
    pronunciation_macos_complete.save_asset("sample", b"system-voice", "Eddy")
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key")
    monkeypatch.setattr(sys, "argv", ["elevenlabs", "--workers", "1"])

    class Response:
        status_code = 200
        content = b"ID3" + b"x" * 2000

    calls = []
    def synthesize(url, **kwargs):
        calls.append(kwargs["json"]["text"])
        return Response()
    monkeypatch.setattr(eleven.requests, "post", synthesize)

    assert eleven.main() == 0
    result = client.get("/api/pronunciation/saved?text=sample").json()
    assert result["provider"] == "elevenlabs"
    assert result["phonetics"][0]["source_url"] == "https://elevenlabs.io/"
    assert result["phonetics"][0]["license_url"] == "https://elevenlabs.io/terms"
    assert result["phonetics"][0]["speaker"]
    assert eleven.main() == 0
    assert calls == ["sample"]


def test_saved_pronunciation_imports_legacy_wiktionary_audio(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    legacy_audio_dir = tmp_path / "audio"
    pronunciation_audio_dir = tmp_path / "pronunciation-audio"
    state_path = tmp_path / "kaikki_wiktionary_audio_state.json"
    monkeypatch.setattr(deps, "AUDIO_DIR", legacy_audio_dir)
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", pronunciation_audio_dir)
    monkeypatch.setattr(deps, "KAIKKI_AUDIO_STATE_PATH", state_path)

    legacy_audio_dir.mkdir()
    audio_bytes = b"RIFFlegacy-human-wav"
    (legacy_audio_dir / "legacy-abstract.wav").write_bytes(audio_bytes)
    source_url = (
        "https://upload.wikimedia.org/wikipedia/commons/transcoded/9/98/"
        "LL-Q1860_%28eng%29-Vealhurl-abstract_%28noun%29.wav/"
        "LL-Q1860_%28eng%29-Vealhurl-abstract_%28noun%29.wav.ogg"
    )
    state_path.write_text(
        json.dumps({"map": {"abstract": source_url}, "replaced": ["abstract"]}),
        encoding="utf-8",
    )
    with deps.connect() as conn:
        conn.execute(
            """INSERT INTO word_book_audio_assets
               (id, normalized_text, text, provider, model, voice, format, file_path)
               VALUES ('legacy-abstract', 'abstract', 'abstract', 'mimo',
                       'model', 'voice', 'wav', 'legacy-abstract.wav')"""
        )

    response = client.get("/api/pronunciation/saved?text=abstract")

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "kaikki_wiktionary"
    assert len(result["phonetics"]) == 1
    audio_url = result["phonetics"][0]["audio_url"]
    source_page = result["phonetics"][0]["source_url"]
    assert audio_url.startswith("/api/pronunciation-audio/")
    assert source_page.startswith("https://commons.wikimedia.org/wiki/File:")
    served_audio = client.get(audio_url)
    assert served_audio.status_code == 200
    assert served_audio.content == audio_bytes


def test_saved_pronunciation_imports_legacy_audio_without_source_url(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    legacy_audio_dir = tmp_path / "audio"
    pronunciation_audio_dir = tmp_path / "pronunciation-audio"
    state_path = tmp_path / "kaikki_wiktionary_audio_state.json"
    monkeypatch.setattr(deps, "AUDIO_DIR", legacy_audio_dir)
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", pronunciation_audio_dir)
    monkeypatch.setattr(deps, "KAIKKI_AUDIO_STATE_PATH", state_path)

    legacy_audio_dir.mkdir()
    audio_bytes = b"RIFFlegacy-local-wav"
    (legacy_audio_dir / "legacy-abstract.wav").write_bytes(audio_bytes)
    state_path.write_text(
        json.dumps({"map": {}, "replaced": ["abstract"]}),
        encoding="utf-8",
    )
    with deps.connect() as conn:
        conn.execute(
            """INSERT INTO word_book_audio_assets
               (id, normalized_text, text, provider, model, voice, format, file_path)
               VALUES ('legacy-abstract', 'abstract', 'abstract', 'mimo',
                       'model', 'voice', 'wav', 'legacy-abstract.wav')"""
        )

    response = client.get("/api/pronunciation/saved?text=abstract")

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "kaikki_wiktionary"
    assert len(result["phonetics"]) == 1
    assert result["phonetics"][0]["source_url"] is None
    served_audio = client.get(result["phonetics"][0]["audio_url"])
    assert served_audio.status_code == 200
    assert served_audio.content == audio_bytes


def test_listening_audio_endpoint_is_gone_after_switch_to_human_pronunciation(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    monkeypatch.setattr(deps, "AUDIO_DIR", tmp_path / "audio")
    calls = []

    def fake_tts(text):
        calls.append(text)
        return b"RIFFfake-wav", "mimo-v2.5-tts", "Chloe"

    monkeypatch.setattr(deps, "generate_mimo_tts", fake_tts)
    item_id = client.post(
        "/api/items",
        json={
            "text": "apple",
            "item_type": "word",
            "meaning_zh": "苹果",
        },
    ).json()["id"]

    first = client.post(f"/api/items/{item_id}/audio/listening")
    second = client.post(f"/api/items/{item_id}/audio/listening")
    regenerated = client.post(f"/api/items/{item_id}/audio/listening?force=true")

    assert calls == []
    assert first.status_code == 410
    assert second.status_code == 410
    assert regenerated.status_code == 410


def test_lingua_libre_pronunciation_downloads_and_saves_audio(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import pronunciation as pronunciation_service

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")

    class FakeAudioResponse:
        status_code = 200
        content = b"RIFFfake-wav"
        headers = {"content-type": "audio/wav"}

        def raise_for_status(self):
            return None

    class FakeSearchResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "query": {
                    "pages": {
                        "123": {
                            "title": "File:LL-Q1860 (eng)-Speaker-canvas.wav",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/wikipedia/commons/c/canvas.wav?utm_source=commons.wikimedia.org",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-Speaker-canvas.wav",
                                "extmetadata": {
                                    "Artist": {"value": "Speaker"},
                                    "LicenseShortName": {"value": "CC BY 4.0"},
                                    "LicenseUrl": {"value": "https://creativecommons.org/licenses/by/4.0/"},
                                },
                            }],
                        },
                    },
                },
            }

    def fake_get(url, **kwargs):
        if url == pronunciation_service.WIKIMEDIA_COMMONS_API_URL:
            assert kwargs["params"]["gsrsearch"].endswith("-canvas\\.wav/")
            assert kwargs["follow_redirects"] is True
            return FakeSearchResponse()
        assert url.startswith("https://upload.wikimedia.org/")
        return FakeAudioResponse()

    monkeypatch.setattr(pronunciation_service.httpx, "get", fake_get)
    response = client.get("/api/pronunciation?text=canvas")

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "lingua_libre"
    assert result["phonetics"][0]["accent"] == "真人录音"
    assert result["phonetics"][0]["license_name"] == "CC BY 4.0"
    assert result["phonetics"][0]["source_url"].startswith("https://commons.wikimedia.org")
    assert result["phonetics"][0]["speaker"] == "Speaker"
    assert result["phonetics"][0]["saved"] is True
    assert result["phonetics"][0]["audio_url"].startswith("/api/pronunciation-audio/")
    assert result["phonetics"][0]["audio_url"].endswith(".wav")
    # The recording is persisted locally for later reuse.
    stored_name = result["phonetics"][0]["audio_url"].rsplit("/", 1)[1]
    assert (deps.PRONUNCIATION_AUDIO_DIR / stored_name).exists()
    saved = client.get("/api/pronunciation/saved?text=canvas").json()
    assert saved["phonetics"][0]["audio_url"] == result["phonetics"][0]["audio_url"]


def test_browser_fetched_pronunciation_can_be_cached_locally(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    response = client.post(
        "/api/pronunciation/cache",
        data={
            "text": "afford",
            "provider": "lingua_libre",
            "source_url": "https://commons.wikimedia.org/wiki/File:afford.wav",
            "accent": "真人录音",
            "speaker": "Grendelkhan",
            "license_name": "CC0",
        },
        files={"audio": ("afford.wav", b"RIFFbrowser-fetched-wav", "audio/wav")},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "lingua_libre"
    assert result["phonetics"][0]["speaker"] == "Grendelkhan"
    assert result["phonetics"][0]["saved"] is True
    stored_name = result["phonetics"][0]["audio_url"].rsplit("/", 1)[1]
    assert (deps.PRONUNCIATION_AUDIO_DIR / stored_name).read_bytes() == b"RIFFbrowser-fetched-wav"


def test_free_dictionary_pronunciation_is_fallback_when_wikimedia_is_unavailable(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from fastapi import HTTPException
    from api import deps
    from api.services import pronunciation as pronunciation_service

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")

    def unavailable(_text):
        raise HTTPException(status_code=502, detail="Wikimedia 真人发音服务暂时不可用")

    class FakeAudioResponse:
        status_code = 200
        content = b"ID3fake-mp3"
        headers = {"content-type": "audio/mpeg"}

        def raise_for_status(self):
            return None

    class FakeDictionaryResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return [{
                "word": "canvas",
                "phonetics": [{
                    "text": "/ˈkæn.vəs/",
                    "audio": "//ssl.gstatic.com/dictionary/static/sounds/20200429/canvas--_gb_1.mp3",
                }],
            }]

    def fake_get(url, **kwargs):
        if url.startswith("https://ssl.gstatic.com/"):
            return FakeAudioResponse()
        assert url.endswith("/canvas")
        return FakeDictionaryResponse()

    monkeypatch.setattr(pronunciation_service, "lookup_lingua_libre", unavailable)
    monkeypatch.setattr(pronunciation_service.httpx, "get", fake_get)
    response = client.get("/api/pronunciation?text=canvas")

    assert response.status_code == 200
    result = response.json()
    assert result["provider"] == "free_dictionary"
    assert result["phonetics"][0]["accent"] == "英式"
    assert result["phonetics"][0]["saved"] is True
    assert result["phonetics"][0]["audio_url"].startswith("/api/pronunciation-audio/")
    assert result["phonetics"][0]["audio_url"].endswith(".mp3")


def test_pronunciation_is_saved_and_reused_without_repeated_lookups(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import pronunciation as pronunciation_service

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    external_calls: list[str] = []

    class FakeAudioResponse:
        status_code = 200
        content = b"RIFFfake-wav"
        headers = {"content-type": "audio/wav"}

        def raise_for_status(self):
            return None

    class FakeSearchResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "query": {
                    "pages": {
                        "123": {
                            "title": "File:LL-Q1860 (eng)-Speaker-canvas.wav",
                            "imageinfo": [{
                                "url": "https://upload.wikimedia.org/wikipedia/commons/c/canvas.wav",
                                "descriptionurl": "https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-Speaker-canvas.wav",
                                "extmetadata": {
                                    "Artist": {"value": "Speaker"},
                                    "LicenseShortName": {"value": "CC BY 4.0"},
                                },
                            }],
                        },
                    },
                },
            }

    def fake_get(url, **kwargs):
        external_calls.append(url)
        if url == pronunciation_service.WIKIMEDIA_COMMONS_API_URL:
            return FakeSearchResponse()
        return FakeAudioResponse()

    monkeypatch.setattr(pronunciation_service.httpx, "get", fake_get)
    first = client.get("/api/pronunciation?text=canvas").json()
    assert len(external_calls) == 2  # search + audio download

    second = client.get("/api/pronunciation?text=canvas").json()
    assert len(external_calls) == 2  # cached: no new external requests
    assert second["phonetics"][0]["audio_url"] == first["phonetics"][0]["audio_url"]
    assert second["saved"] is True

    saved = client.get("/api/pronunciation/saved?text=canvas").json()
    assert saved["phonetics"][0]["audio_url"] == first["phonetics"][0]["audio_url"]


def test_gemini_tts_pronunciation_is_saved_and_reused_without_regeneration(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import pronunciation as pronunciation_service

    audio_dir = tmp_path / "pronunciation-audio"
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", audio_dir)
    monkeypatch.setattr(
        deps,
        "setting_value",
        lambda key, default="": {
            "TTS_PROVIDER": "gemini",
            "GEMINI_TTS_ENABLED": "true",
        }.get(key, default),
    )
    monkeypatch.setattr(
        deps,
        "key_status",
        lambda key: {"configured": key == "GEMINI_API_KEY"},
    )

    with io.BytesIO() as buffer:
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(24_000)
            wav_file.writeframes(b"\x00\x00" * 240)
        audio_bytes = buffer.getvalue()

    generator_calls: list[str] = []

    def fake_gemini_tts(text: str) -> tuple[bytes, str, str]:
        generator_calls.append(text)
        return audio_bytes, "gemini-3.8-flash-tts", "Kore"

    def unexpected_external_lookup(_text: str):
        raise AssertionError("configured Gemini TTS should handle a pronunciation cache miss")

    monkeypatch.setattr(deps, "generate_gemini_tts", fake_gemini_tts)
    monkeypatch.setattr(pronunciation_service, "lookup_pronunciation", unexpected_external_lookup)

    first_response = client.get("/api/pronunciation?text=austere")

    assert first_response.status_code == 200
    first = first_response.json()
    assert first["provider"] == "Gemini 3.8 Flash TTS · gemini-3.8-flash-tts"
    assert generator_calls == ["austere"]
    assert len(first["phonetics"]) == 1
    first_audio = first["phonetics"][0]
    assert first_audio["saved"] is True
    assert first_audio["audio_url"].startswith("/api/pronunciation-audio/")
    stored_path = audio_dir / first_audio["audio_url"].rsplit("/", 1)[1]
    assert stored_path.read_bytes() == audio_bytes

    served_audio = client.get(first_audio["audio_url"])
    assert served_audio.status_code == 200
    assert served_audio.headers["content-type"] == "audio/wav"
    assert served_audio.content == audio_bytes

    second_response = client.get("/api/pronunciation?text=austere")

    assert second_response.status_code == 200
    second = second_response.json()
    assert second["provider"] == "Gemini 3.8 Flash TTS · gemini-3.8-flash-tts"
    assert second["phonetics"][0]["audio_url"] == first_audio["audio_url"]
    assert second["saved"] is True
    assert generator_calls == ["austere"]


def test_elevenlabs_tts_pronunciation_is_saved_and_reused(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import pronunciation as pronunciation_service

    audio_dir = tmp_path / "pronunciation-audio"
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", audio_dir)
    monkeypatch.setattr(
        deps,
        "setting_value",
        lambda key, default="": {
            "TTS_PROVIDER": "elevenlabs",
            "ELEVENLABS_TTS_ENABLED": "true",
        }.get(key, default),
    )
    monkeypatch.setattr(
        deps,
        "key_status",
        lambda key: {"configured": key == "ELEVENLABS_API_KEY"},
    )

    fake_mp3_bytes = b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x64" + b"\x00" * 100
    calls: list[str] = []

    def fake_elevenlabs_tts(text: str) -> tuple[bytes, str, str, str]:
        calls.append(text)
        return fake_mp3_bytes, "eleven_multilingual_v2", "JBFqnCBsd6RMkjVDRZzb", "mp3"

    monkeypatch.setattr(deps, "generate_elevenlabs_tts", fake_elevenlabs_tts)
    monkeypatch.setattr(pronunciation_service, "lookup_pronunciation", lambda _t: {"word": _t, "provider": "err", "phonetics": [], "source_urls": []})

    response = client.get("/api/pronunciation?text=serendipity")
    assert response.status_code == 200
    data = response.json()
    assert data["provider"] == "ElevenLabs TTS · eleven_multilingual_v2"
    assert len(data["phonetics"]) == 1
    audio_url = data["phonetics"][0]["audio_url"]
    assert audio_url.endswith(".mp3")

    served = client.get(audio_url)
    assert served.status_code == 200
    assert served.headers["content-type"] == "audio/mpeg"
    assert served.content == fake_mp3_bytes

    # Second request reuses cache without calling generator
    response2 = client.get("/api/pronunciation?text=serendipity")
    assert response2.status_code == 200
    assert len(calls) == 1


def test_gemini_tts_gives_up_at_deadline_instead_of_blocking_on_unreachable_host(monkeypatch):
    """An unreachable TTS host must fail the lookup quickly and retryably."""
    from fastapi import HTTPException

    from api.services import tts as tts_service

    released = threading.Event()
    attempts: list[dict[str, object]] = []

    def hanging_post(*_args: object, **kwargs: object) -> None:
        attempts.append(kwargs)
        released.wait(30)
        raise requests.exceptions.ConnectTimeout("blocked network")

    monkeypatch.setattr(tts_service.requests, "post", hanging_post)
    monkeypatch.setattr(tts_service, "GEMINI_TTS_DEADLINE_SECONDS", 0.2)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")

    started = time.monotonic()
    try:
        try:
            tts_service.generate_gemini_tts("locally", lambda: None)
        except HTTPException as exc:
            assert exc.status_code == 504
            assert "超时" in exc.detail
        else:
            raise AssertionError("a hanging Gemini TTS call must not block the request")
    finally:
        released.set()

    assert time.monotonic() - started < 5
    assert attempts
    assert attempts[0]["timeout"] == (
        tts_service.GEMINI_TTS_CONNECT_TIMEOUT_SECONDS,
        tts_service.GEMINI_TTS_READ_TIMEOUT_SECONDS,
    )


def test_audio_import_transcribes_in_background_and_reuses_reading_analysis(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    from api import deps
    from api.services import asr as asr_service
    from api.services import audio_transcription as transcription_service

    monkeypatch.setattr(deps, "AUDIO_DIR", tmp_path / "audio")
    monkeypatch.setattr(transcription_service, "_launch", lambda _article_id: None)
    monkeypatch.setattr(
        asr_service,
        "transcribe_mimo_audio",
        lambda audio, mime, filename, load_env: (
            "Learning through context helps vocabulary become useful.",
            "mimo-v2.5-asr",
        ),
    )
    context_item_id = client.post(
        "/api/items",
        json={
            "text": "context", "item_type": "word", "meaning_zh": "语境",
            "primary_skill": "listening", "practice_skills": ["reading", "listening"],
        },
    ).json()["id"]

    imported = client.post(
        "/api/reading/audio-import",
        data={"title": "Podcast episode 1"},
        files={"file": ("episode.mp3", b"fake-audio", "audio/mpeg")},
    )
    assert imported.status_code == 201
    article_id = imported.json()["id"]
    assert imported.json()["source_type"] == "audio"
    assert imported.json()["transcription"]["status"] == "queued"

    transcription_service._run(article_id)
    status = client.get(f"/api/reading/articles/{article_id}/transcription").json()
    assert status["status"] == "completed"
    assert status["model"] == "mimo-v2.5-asr"
    article = client.get(f"/api/reading/articles/{article_id}").json()
    assert article["content"].startswith("Learning through context")
    assert article["analysis"]["metrics"]["word_count"] == 7
    assert client.get(f"/api/reading/articles/{article_id}/audio").status_code == 200

    practice = client.post(f"/api/reading/articles/{article_id}/listening-practice")
    assert practice.status_code == 200
    tasks = practice.json()["tasks"]
    context_task = next(task for task in tasks if task["item_id"] == context_item_id)
    assert context_task["task_type"] == "listening_choice"
    assert context_task["source_article_id"] == article_id
    assert context_task["source_audio_url"].endswith(f"/api/reading/articles/{article_id}/audio")
    assert context_task["source_sentence"] == "Learning through context helps vocabulary become useful."
    assert context_task["source_start_ratio"] == 0
    assert context_task["source_end_ratio"] == 1

    started = client.post(f"/api/items/{context_item_id}/practice?skill=listening")
    assert started.status_code == 201
    daily_plan = client.get("/api/practice/today?skill=listening")
    assert daily_plan.status_code == 200
    daily_task = next(task for task in daily_plan.json()["tasks"] if task["item_id"] == context_item_id)
    assert daily_task["source_article_id"] == article_id
    assert daily_task["source_audio_url"].endswith(f"/api/reading/articles/{article_id}/audio")
    assert daily_task["source_sentence"] == "Learning through context helps vocabulary become useful."

    registered = client.post("/api/auth/register", json={"email": "alice@example.com", "password": "password123"})
    assert registered.status_code == 200
    alice = {"Authorization": f"Bearer {registered.json()['access_token']}"}
    alice_item = client.post(
        "/api/items",
        headers=alice,
        json={
            "text": "context", "item_type": "word", "meaning_zh": "语境",
            "primary_skill": "listening", "practice_skills": ["listening"],
        },
    )
    assert alice_item.status_code == 201
    alice_item_id = alice_item.json()["id"]
    alice_audio = client.post(
        "/api/reading/audio-import",
        headers=alice,
        data={"title": "Alice's podcast"},
        files={"file": ("alice-episode.mp3", b"alice-audio", "audio/mpeg")},
    )
    assert alice_audio.status_code == 201
    alice_article_id = alice_audio.json()["id"]
    transcription_service._run(alice_article_id)

    # A newer anonymous article containing the same item must never win for Alice.
    anonymous_analysis = {
        "paragraphs": [{"sentences": [{
            "text": "A different anonymous source sentence.",
            "translation": "匿名来源。",
            "word_count": 6,
            "segments": [{"item_id": alice_item_id}],
        }]}],
    }
    with deps.connect() as conn:
        conn.execute(
            "UPDATE reading_articles SET analysis_json = ?, created_at = '2999-01-01 00:00:00' WHERE id = ?",
            (json.dumps(anonymous_analysis, ensure_ascii=False), article_id),
        )
    alice_started = client.post(f"/api/items/{alice_item_id}/practice?skill=listening", headers=alice)
    assert alice_started.status_code == 201
    alice_plan = client.get("/api/practice/today?skill=listening", headers=alice)
    assert alice_plan.status_code == 200
    alice_task = next(task for task in alice_plan.json()["tasks"] if task["item_id"] == alice_item_id)
    assert alice_task["source_article_id"] == alice_article_id
    assert alice_task["source_sentence"] == "Learning through context helps vocabulary become useful."


def test_commons_download_retries_rate_limited_responses(tmp_path, monkeypatch):
    """Commons answers bulk media downloads with HTTP 429; the downloader must
    retry with backoff instead of reporting the term as failed."""
    from api import deps
    from tools import pronunciation_human_audio_complete as human

    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    monkeypatch.setattr(human.time, "sleep", lambda _seconds: None)
    attempts: list[str] = []
    responses = [
        type("Response", (), {"status_code": 429, "is_error": False, "content": b""})(),
        type("Response", (), {
            "status_code": 200,
            "is_error": False,
            "content": b"RIFF" + b"x" * 2000,
            "headers": {"content-type": "audio/wav"},
        })(),
    ]

    def fake_get(url, **_kwargs):
        attempts.append(url)
        return responses[min(len(attempts) - 1, len(responses) - 1)]

    monkeypatch.setattr(human.httpx, "get", fake_get)
    info = {
        "url": "https://upload.wikimedia.org/wikipedia/commons/c/canvas.wav",
        "page_url": "https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-Speaker-canvas.wav",
        "accent": "en",
    }

    term, status, audio_bytes = human.download_one("canvas", info)

    assert status == "downloaded"
    assert audio_bytes == b"RIFF" + b"x" * 2000
    assert not deps.PRONUNCIATION_AUDIO_DIR.exists()
    assert len(attempts) == 2
    assert human.save_assets([(term, info, audio_bytes)]) == 1
    assert human.save_assets([(term, info, audio_bytes)]) == 0
    saved = client.get("/api/pronunciation/saved?text=canvas").json()
    assert saved["provider"] == "wikimedia_commons"
    assert len(saved["phonetics"]) == 1
    assert client.get(saved["phonetics"][0]["audio_url"]).content == audio_bytes


def test_commons_download_gives_up_after_retry_budget(tmp_path, monkeypatch):
    """A term that keeps answering 429 must end as a failure, not loop forever."""
    from api import deps
    from tools import pronunciation_human_audio_complete as human

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    monkeypatch.setattr(human.time, "sleep", lambda _seconds: None)
    attempts: list[str] = []

    def fake_get(url, **_kwargs):
        attempts.append(url)
        return type("Response", (), {"status_code": 429, "is_error": False, "content": b""})()

    monkeypatch.setattr(human.httpx, "get", fake_get)
    info = {
        "url": "https://upload.wikimedia.org/wikipedia/commons/c/canvas.wav",
        "page_url": "https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-Speaker-canvas.wav",
        "accent": "en",
    }

    term, status, audio_bytes = human.download_one("canvas", info)

    assert status == "download_failed"
    assert audio_bytes is None
    assert len(attempts) == len(human.RETRY_BACKOFF_SECONDS)


def test_web_import_keeps_human_recordings_and_stores_web_audio(tmp_path, monkeypatch):
    """Web-generated audio is only a fallback: a term that already has a human
    recording must not be replaced by it."""
    from api import db
    from api import deps
    from tools import pronunciation_web_import

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    monkeypatch.setattr(deps, "DB_PATH", tmp_path / "vocab.sqlite")
    monkeypatch.setattr(deps, "connect", lambda: db.connect(tmp_path / "vocab.sqlite"))
    source = tmp_path / "web"
    source.mkdir()
    (source / "canvas.mp3").write_bytes(b"ID3" + b"x" * 2000)
    (source / "harbor.wav").write_bytes(b"RIFF" + b"x" * 2000)
    deps.PRONUNCIATION_AUDIO_DIR.mkdir()
    (deps.PRONUNCIATION_AUDIO_DIR / "harbor.wav").write_bytes(b"existing-human-recording")

    with deps.connect() as conn:
        conn.execute(
            """CREATE TABLE pronunciation_audio_assets
               (id TEXT PRIMARY KEY, normalized_text TEXT, text TEXT, provider TEXT,
                accent TEXT, speaker TEXT, phonetic TEXT, license_name TEXT,
                license_url TEXT, source_url TEXT, audio_key TEXT, format TEXT,
                file_path TEXT)"""
        )
        conn.execute(
            """INSERT INTO pronunciation_audio_assets
               (id, normalized_text, text, provider, accent, speaker, phonetic,
                license_name, license_url, source_url, audio_key, format, file_path)
               VALUES ('human', 'harbor', 'harbor', 'wikimedia_commons', 'en', 'Speaker',
                       NULL, 'CC BY 4.0', 'https://example.org/license',
                       'https://commons.wikimedia.org/wiki/File:harbor.wav',
                       'harbor-key', 'wav', 'harbor.wav')"""
        )

    import sys

    argv = sys.argv
    sys.argv = ["pronunciation_web_import", "--dir", str(source)]
    try:
        assert pronunciation_web_import.main() == 0
    finally:
        sys.argv = argv

    with deps.connect() as conn:
        rows = {
            row["normalized_text"]: row["provider"]
            for row in conn.execute("SELECT normalized_text, provider FROM pronunciation_audio_assets")
        }
        stored = conn.execute(
            "SELECT format, file_path FROM pronunciation_audio_assets WHERE normalized_text = 'canvas'"
        ).fetchone()

    assert rows["canvas"] == "minimax_web"
    assert rows["harbor"] == "wikimedia_commons"
    assert stored["format"] == "mp3"
    assert (tmp_path / "pronunciation-audio" / stored["file_path"]).is_file()


def test_elevenlabs_tool_synthesizes_and_records_missing_terms(tmp_path, monkeypatch):
    """The ElevenLabs bulk tool stores one cached asset per synthesized term."""
    from api import db
    from api import deps
    from tools import pronunciation_elevenlabs_complete as eleven

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    monkeypatch.setattr(deps, "DB_PATH", tmp_path / "vocab.sqlite")
    monkeypatch.setattr(deps, "connect", lambda: db.connect(tmp_path / "vocab.sqlite"))
    monkeypatch.setenv("ELEVENLABS_API_KEY", "sk_test")

    calls: list[dict] = []

    class FakeResponse:
        status_code = 200
        content = b"ID3" + b"x" * 2000

    def fake_post(url, headers=None, json=None, timeout=None):
        calls.append({"url": url, "json": json})
        return FakeResponse()

    monkeypatch.setattr(eleven.requests, "post", fake_post)

    with deps.connect() as conn:
        conn.execute(
            """CREATE TABLE pronunciation_audio_assets
               (id TEXT PRIMARY KEY, normalized_text TEXT, text TEXT, provider TEXT,
                accent TEXT, speaker TEXT, phonetic TEXT, license_name TEXT,
                license_url TEXT, source_url TEXT, audio_key TEXT, format TEXT,
                file_path TEXT)"""
        )

    term, audio_bytes, status = eleven.synthesize("orchestrate", "sk_test", "https://api.test/v1", "model", "voice")

    assert status == "downloaded"
    assert audio_bytes is not None
    assert calls[0]["json"]["text"] == "orchestrate"

    file_name = eleven.save_asset(term, audio_bytes)
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT provider, format, file_path FROM pronunciation_audio_assets WHERE normalized_text = 'orchestrate'"
        ).fetchone()
    assert row["provider"] == "elevenlabs"
    assert row["format"] == "mp3"
    assert row["file_path"] == file_name
    assert (tmp_path / "pronunciation-audio" / file_name).is_file()


def test_elevenlabs_tool_retries_rate_limited_responses(monkeypatch):
    """A 429 must be retried with backoff instead of failing the term."""
    from tools import pronunciation_elevenlabs_complete as eleven

    monkeypatch.setattr(eleven.time, "sleep", lambda _seconds: None)
    responses = [
        type("Response", (), {"status_code": 429, "content": b""})(),
        type("Response", (), {"status_code": 200, "content": b"ID3" + b"x" * 2000})(),
    ]
    attempts: list[int] = []

    def fake_post(url, headers=None, json=None, timeout=None):
        attempts.append(1)
        return responses[min(len(attempts) - 1, len(responses) - 1)]

    monkeypatch.setattr(eleven.requests, "post", fake_post)

    term, audio_bytes, status = eleven.synthesize("orchestrate", "sk_test", "https://api.test/v1", "model", "voice")

    assert status == "downloaded"
    assert audio_bytes is not None
    assert len(attempts) == 2


def test_elevenlabs_tool_reports_missing_api_key(monkeypatch, capsys):
    """Without a key the tool must stop instead of issuing requests."""
    import sys

    from tools import pronunciation_elevenlabs_complete as eleven

    monkeypatch.setenv("ELEVENLABS_API_KEY", "")

    argv = sys.argv
    sys.argv = ["pronunciation_elevenlabs_complete"]
    try:
        assert eleven.main() == 1
    finally:
        sys.argv = argv
    assert "ELEVENLABS_API_KEY" in capsys.readouterr().err


def test_macos_tool_synthesizes_and_records_missing_terms(tmp_path, monkeypatch):
    """The macOS fallback voice is stored like any other cached pronunciation."""
    from pathlib import Path

    from api import db
    from api import deps
    from tools import pronunciation_macos_complete as macos

    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", tmp_path / "pronunciation-audio")
    monkeypatch.setattr(deps, "DB_PATH", tmp_path / "vocab.sqlite")
    monkeypatch.setattr(deps, "connect", lambda: db.connect(tmp_path / "vocab.sqlite"))

    class FakeResult:
        returncode = 0

    def fake_run(command, **_kwargs):
        output = Path(command[-2] if command[0] == "say" else command[-1])
        if command[0] == "say":
            output.write_bytes(b"FORMfake-aiff")
        else:
            output.write_bytes(b"\x00\x00\x00\x18ftypM4A " + b"x" * 2000)
        return FakeResult()

    monkeypatch.setattr(macos.subprocess, "run", fake_run)

    term, audio_bytes, status = macos.synthesize("orchestrate", "Eddy")

    assert status == "downloaded"
    assert audio_bytes is not None

    with deps.connect() as conn:
        conn.execute(
            """CREATE TABLE pronunciation_audio_assets
               (id TEXT PRIMARY KEY, normalized_text TEXT, text TEXT, provider TEXT,
                accent TEXT, speaker TEXT, phonetic TEXT, license_name TEXT,
                license_url TEXT, source_url TEXT, audio_key TEXT, format TEXT,
                file_path TEXT)"""
        )

    file_name = macos.save_asset(term, audio_bytes, "Eddy")
    with deps.connect() as conn:
        row = conn.execute(
            "SELECT provider, format, file_path FROM pronunciation_audio_assets WHERE normalized_text = 'orchestrate'"
        ).fetchone()
    assert row["provider"] == "macos_say"
    assert row["format"] == "m4a"
    assert row["file_path"] == file_name
    assert (tmp_path / "pronunciation-audio" / file_name).is_file()


def test_macos_tool_reports_missing_say_command(tmp_path, monkeypatch):
    """Without the system speech command the tool must report a clear status."""
    from tools import pronunciation_macos_complete as macos

    monkeypatch.setattr(macos.shutil, "which", lambda _name: None)

    term, audio_bytes, status = macos.synthesize("orchestrate", "Eddy")

    assert status == "say_not_found"
    assert audio_bytes is None
