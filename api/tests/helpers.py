from __future__ import annotations

from fastapi.testclient import TestClient


def fresh_app(tmp_path, monkeypatch):
    monkeypatch.setenv("SENSENOVA_AGENT_ENABLED", "false")
    monkeypatch.setenv("MIXED_PRACTICE_SKILLS", "reading,listening,spelling,speaking,usage")
    monkeypatch.setenv("PRACTICE_ITEM_SCOPE", "all")
    monkeypatch.setenv("PROGRESSIVE_PRACTICE_ENABLED", "false")
    monkeypatch.delenv("PROGRESSIVE_UNLOCK_RULES", raising=False)
    # Tests must not inherit the local profile's TTS provider or API keys, or a
    # real configured provider answers lookups that the test expects to be
    # served by the human-recording sources.
    monkeypatch.setenv("TTS_PROVIDER", "none")
    monkeypatch.setenv("ELEVENLABS_TTS_ENABLED", "false")
    monkeypatch.setenv("GEMINI_TTS_ENABLED", "false")
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    word_list = tmp_path / "word-list.txt"
    word_list.write_text("apple\nbanana\naccording to\nache achieve\n", encoding="utf-8")
    monkeypatch.setenv("CET_WORD_LIST_PATH", str(word_list))
    cet4_list = tmp_path / "cet4.txt"
    cet4_list.write_text("access\nproject\n", encoding="utf-8")
    monkeypatch.setenv("CET4_WORD_LIST_PATH", str(cet4_list))
    cet6_list = tmp_path / "cet6.txt"
    cet6_list.write_text("consistent\nbattery\n", encoding="utf-8")
    monkeypatch.setenv("CET6_WORD_LIST_PATH", str(cet6_list))
    from api import deps
    import api.main as main

    monkeypatch.setattr(deps, "DB_PATH", tmp_path / "test.sqlite")
    monkeypatch.setattr(deps, "env_path", lambda: tmp_path / "settings.env")
    main.init_db()
    return TestClient(main.app)
