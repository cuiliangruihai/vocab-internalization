from __future__ import annotations

from api.tests.helpers import fresh_app


def test_local_phonetic_audio_is_served_from_runtime_cache(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    import api.routers.audio as audio_router

    audio_dir = tmp_path / "phonetic-audio"
    audio_dir.mkdir()
    audio_bytes = b"ID3-local-phoneme-audio"
    (audio_dir / "ph_ae.mp3").write_bytes(audio_bytes)
    monkeypatch.setattr(audio_router, "PHONETIC_AUDIO_DIR", audio_dir)

    response = client.get("/api/phonetic-audio/ph_ae.mp3")

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert response.content == audio_bytes
    assert client.get("/api/phonetic-audio/not-an-audio.mp3").status_code == 404
