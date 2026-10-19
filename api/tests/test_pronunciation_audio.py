from __future__ import annotations

import io
import json
import wave

from api.tests.helpers import fresh_app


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
    assert first["provider"] == "gemini_tts"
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
    assert second["provider"] == "gemini_tts"
    assert second["phonetics"][0]["audio_url"] == first_audio["audio_url"]
    assert second["saved"] is True
    assert generator_calls == ["austere"]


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
            "primary_skill": "reading", "practice_skills": ["reading", "listening"],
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
