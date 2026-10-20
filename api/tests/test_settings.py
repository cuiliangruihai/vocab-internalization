from __future__ import annotations

from api import config
from api.tests.helpers import fresh_app


def test_settings_update_masks_keys_and_persists_env(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    updated = client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": True,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
                "api_key": "agent-secret-123456",
            },
            "tts": {
                "enabled": False,
                "base_url": "https://api.xiaomimimo.com/v1",
                "model": "mimo-v2.5-tts",
                "voice": "Chloe",
                "api_key": "tts-secret-abcdef",
            },
            "practice": {
                "mixed_skills": ["reading", "spelling"],
                "item_scope": "cet4_6_only",
                "progressive_enabled": True,
                "spelling_reading_min": 65,
                "listening_speaking_min": 55,
            },
        },
    ).json()

    assert updated["agent"]["api_key"] == {"configured": True, "preview": "...123456"}
    assert updated["agent"]["api_keys"] == [{"configured": True, "preview": "...123456"}]
    assert {
        "sensenova-6.8-flash-lite",
        "deepseek-v4-pro",
        "deepseek-v4-flash",
    }.issubset(updated["agent"]["model_options"])
    assert updated["tts"]["api_key"] == {"configured": True, "preview": "...abcdef"}
    assert updated["tts"]["enabled"] is False
    assert updated["practice"]["mixed_skills"] == ["reading", "spelling"]
    assert updated["practice"]["item_scope"] == "cet4_6_only"
    assert updated["practice"]["progressive_enabled"] is True
    assert updated["practice"]["spelling_reading_min"] == 65
    assert updated["practice"]["listening_speaking_min"] == 55

    fetched = client.get("/api/settings").json()
    assert fetched["agent"]["api_key"]["preview"] == "...123456"
    assert "agent-secret-123456" not in str(fetched)


def test_settings_update_elevenlabs_tts(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)

    updated = client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": True,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.7-flash-lite",
            },
            "tts": {
                "provider": "elevenlabs",
                "enabled": True,
                "base_url": "https://api.elevenlabs.io/v1",
                "model": "eleven_multilingual_v2",
                "voice": "JBFqnCBsd6RMkjVDRZzb",
                "api_key": "el-secret-987654",
            },
            "practice": {
                "mixed_skills": ["reading", "listening"],
            },
        },
    ).json()

    assert updated["tts"]["provider"] == "elevenlabs"
    assert updated["tts"]["enabled"] is True
    assert updated["tts"]["model"] == "eleven_multilingual_v2"
    assert updated["tts"]["voice"] == "JBFqnCBsd6RMkjVDRZzb"
    assert updated["tts"]["api_key"] == {"configured": True, "preview": "...987654"}

    fetched = client.get("/api/settings").json()
    assert fetched["tts"]["provider"] == "elevenlabs"
    assert fetched["tts"]["api_key"]["configured"] is True
    assert "el-secret-987654" not in str(fetched)


def test_settings_update_persists_agent_key_pool(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)

    response = client.put(
        "/api/settings",
        json={
            "agent": {
                "enabled": True,
                "api_url": "https://token.sensenova.cn/v1/chat/completions",
                "model": "sensenova-6.8-flash-lite",
                "api_keys": ["key-one-123456", "key-two-abcdef"],
            },
            "tts": {"enabled": False, "base_url": "https://api.xiaomimimo.com/v1", "model": "mimo-v2.5-tts", "voice": "Chloe"},
        },
    )

    assert response.status_code == 200
    data = response.json()
    assert data["agent"]["model"] == "sensenova-6.8-flash-lite"
    assert data["agent"]["api_keys"] == [
        {"configured": True, "preview": "...123456"},
        {"configured": True, "preview": "...abcdef"},
    ]
    settings_file = tmp_path / "settings.env"
    assert "SENSENOVA_API_KEYS=key-one-123456,key-two-abcdef" in settings_file.read_text(encoding="utf-8")


def test_progressive_settings_cache_refreshes_after_env_update(tmp_path, monkeypatch):
    settings_file = tmp_path / "settings.env"
    settings_file.write_text("PROGRESSIVE_SPELLING_READING_MIN=55\n", encoding="utf-8")
    monkeypatch.delenv("PROGRESSIVE_SPELLING_READING_MIN", raising=False)

    def settings_path():
        return settings_file

    @config.cache_env_file_reads
    def read_and_update_settings():
        before = config.progressive_practice_settings(settings_path)
        config.write_env_values({"PROGRESSIVE_SPELLING_READING_MIN": "65"}, settings_path)
        after = config.progressive_practice_settings(settings_path)
        return before, after

    before, after = read_and_update_settings()

    assert before["spelling_reading_min"] == 55
    assert after["spelling_reading_min"] == 65
    assert config.progressive_practice_settings(settings_path)["spelling_reading_min"] == 65
