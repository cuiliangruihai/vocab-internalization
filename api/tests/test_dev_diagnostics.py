from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient


def _client(tmp_path, monkeypatch) -> tuple[TestClient, Any, Any, Any]:
    from api import config, deps
    import api.main as main

    data_root = tmp_path / "runtime-data"
    database_path = tmp_path / "profile" / "vocab.sqlite"
    pronunciation_path = tmp_path / "profile" / "pronunciation-audio"
    settings_file = tmp_path / "settings.env"
    settings_file.write_text(
        "TTS_PROVIDER=gemini\n"
        "GEMINI_TTS_ENABLED=true\n"
        "GEMINI_API_KEY=diagnostic-secret-must-not-leak\n",
        encoding="utf-8",
    )
    monkeypatch.delenv("VOCAB_DESKTOP_TOKEN", raising=False)
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    monkeypatch.setattr(config, "DATA_ROOT", data_root)
    monkeypatch.setattr(deps, "DB_PATH", database_path)
    monkeypatch.setattr(deps, "PRONUNCIATION_AUDIO_DIR", pronunciation_path)
    monkeypatch.setattr(deps, "env_path", lambda: settings_file)
    client = TestClient(main.app, client=("127.0.0.1", 4321))
    return client, config, deps, main.app


def test_dev_diagnostics_report_active_runtime_paths_and_only_key_presence(
    tmp_path, monkeypatch
):
    client, config, deps, _ = _client(tmp_path, monkeypatch)

    response = client.get(
        "/api/dev/diagnostics", headers={"origin": "http://127.0.0.1:5173"}
    )

    assert response.status_code == 200
    assert response.json() == {
        "data_root": str(config.DATA_ROOT.resolve()),
        "database_path": str(deps.DB_PATH.resolve()),
        "pronunciation_audio_path": str(deps.PRONUNCIATION_AUDIO_DIR.resolve()),
        "gemini_tts_enabled": True,
        "gemini_api_key_configured": True,
        "elevenlabs_tts_enabled": False,
        "elevenlabs_api_key_configured": False,
    }
    assert "diagnostic-secret-must-not-leak" not in response.text


def test_dev_diagnostics_reject_non_loopback_requests(tmp_path, monkeypatch):
    client, _, _, app = _client(tmp_path, monkeypatch)
    remote_client = TestClient(app, client=("192.0.2.4", 4321))

    assert remote_client.get("/api/dev/diagnostics").status_code == 403
    assert client.get(
        "/api/dev/diagnostics", headers={"origin": "https://example.com"}
    ).status_code == 403
