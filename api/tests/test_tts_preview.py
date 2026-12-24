from __future__ import annotations

import asyncio
import base64
import io
import wave

import httpx
import pytest

from api.tests.helpers import fresh_app


@pytest.mark.parametrize("provider", ["gemini", "elevenlabs"])
def test_preview_awaits_provider_audio_without_threaded_requests(tmp_path, monkeypatch, provider):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import tts

    updated = client.put("/api/settings", json={"agent": {"enabled": False}, "tts": {
        "provider": provider, "enabled": True, "api_key": "qa-preview-key",
        "model": "gemini-3.8-flash-tts" if provider == "gemini" else "eleven_multilingual_v2",
        "voice": "Kore" if provider == "gemini" else "JBFqnCBsd6RMkjVDRZzb",
    }})
    assert updated.status_code == 200
    with io.BytesIO() as output:
        with wave.open(output, "wb") as wav:
            wav.setparams((1, 2, 24_000, 0, "NONE", "not compressed"))
            wav.writeframes(b"\0\0" * 240)
        audio = output.getvalue() if provider == "gemini" else b"ID3-qa-provider-audio"
    sent = []

    class ProviderClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            pass

        async def post(self, url, **kwargs):
            sent.append((url, kwargs))
            if provider == "gemini":
                return httpx.Response(200, json={"steps": [{"type": "model_output", "content": [{
                    "type": "audio", "data": base64.b64encode(audio).decode(),
                }]}]})
            return httpx.Response(200, content=audio)

    def unexpected_threaded_request(*_args, **_kwargs):
        raise AssertionError("Preview must await the provider without Python worker threads")

    monkeypatch.setattr(httpx, "AsyncClient", ProviderClient)
    monkeypatch.setattr(tts.requests, "post", unexpected_threaded_request)
    response = client.post("/api/settings/tts/preview", json={"text": "Have a wonderful day!"})
    assert response.status_code == 200
    assert response.content == audio
    assert response.headers["content-type"] == ("audio/wav" if provider == "gemini" else "audio/mpeg")
    assert response.headers["cache-control"] == "no-store"
    assert len(sent) == 1
    url, request = sent[0]
    if provider == "gemini":
        assert url == "https://generativelanguage.googleapis.com/v1beta/interactions"
        assert request["headers"]["x-goog-api-key"] == "qa-preview-key"
        assert request["json"]["input"][0]["content"][0]["text"] == "Have a wonderful day!"
    else:
        assert url.endswith("/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128")
        assert request["headers"]["xi-api-key"] == "qa-preview-key"
        assert request["json"]["text"] == "Have a wonderful day!"


@pytest.mark.parametrize("provider", ["gemini", "elevenlabs"])
@pytest.mark.parametrize("failure", ["offline", "deadline", "provider", "invalid_audio"])
def test_preview_surfaces_retryable_failures_and_preserves_credentials(tmp_path, monkeypatch, provider, failure):
    client = fresh_app(tmp_path, monkeypatch)
    from api.services import tts

    client.put("/api/settings", json={"agent": {"enabled": False}, "tts": {
        "provider": provider, "enabled": True, "api_key": "qa-preview-key",
    }})
    monkeypatch.setattr(tts, "GEMINI_TTS_DEADLINE_SECONDS", 0.03)
    monkeypatch.setattr(tts, "ELEVENLABS_TTS_DEADLINE_SECONDS", 0.03)

    class ProviderClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            pass

        async def post(self, *_args, **_kwargs):
            if failure == "offline":
                raise httpx.ConnectError("QA offline")
            if failure == "deadline":
                await asyncio.Event().wait()
            if failure == "provider":
                return httpx.Response(401, json={"error": {"message": "QA refused"}, "detail": "QA refused"})
            return httpx.Response(200, json={} if provider == "gemini" else None, content=b"" if provider == "elevenlabs" else None)

    monkeypatch.setattr(httpx, "AsyncClient", ProviderClient)
    response = client.post("/api/settings/tts/preview", json={"text": "Try again."})
    assert response.status_code == (504 if failure == "deadline" else 502)
    detail = response.json()["detail"]
    assert ("超时" if failure == "deadline" else "TTS") in detail
    settings = client.get("/api/settings").json()
    assert settings["tts"]["api_key"]["configured"] is True
    assert "qa-preview-key" not in response.text
