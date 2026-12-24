from __future__ import annotations

import pytest

from api import deps
from api.tests.helpers import fresh_app


CAPTIONS = [{"id": "native-1", "text": "An apple.", "start": 0, "end": 1.5}]


def video(client):
    response = client.post("/api/learning/video-library", files={"file": ("speech.mp4", b"0123456789", "video/mp4")})
    assert response.status_code == 201
    return f"/api/learning/video-library/{response.json()['id']}"


def test_native_captions_preserve_words_and_reject_stale_results(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "VIDEO_LIBRARY_DIR", tmp_path / "videos")
    url = video(client)
    assert client.put(url, json={"sentences": [], "learned_words": ["apple"]}).status_code == 200
    result = {"expected_sentences": [], "sentences": CAPTIONS}
    assert client.put(url + "/transcription/local-result", json=result).status_code == 200
    saved = client.get(url).json()
    assert saved["sentences"] == CAPTIONS
    assert saved["learnedWords"] == ["apple"]
    assert saved["transcriptionStatus"] == "completed"
    assert saved["transcriptionModel"] == "whisper.cpp-base.en"
    assert client.put(url + "/transcription/local-result", json=result).status_code == 409
    assert client.get(url).json() == saved


def test_native_result_cannot_restore_deleted_video_or_write_another_owners_video(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "VIDEO_LIBRARY_DIR", tmp_path / "videos")
    url = video(client)
    session = client.post("/api/auth/register", json={"email": "native@example.test", "password": "password123"}).json()
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    result = {"expected_sentences": [], "sentences": CAPTIONS}
    assert client.put(url + "/transcription/local-result", headers=headers, json=result).status_code == 404
    assert client.get(url).json()["sentences"] == []
    assert client.delete(url).status_code == 204
    assert client.put(url + "/transcription/local-result", json=result).status_code == 404


@pytest.mark.parametrize("sentences", [[], [{**CAPTIONS[0], "end": -1}], [{**CAPTIONS[0], "start": 2}], [{**CAPTIONS[0], "text": " "}]])
def test_invalid_native_captions_leave_existing_data_intact(tmp_path, monkeypatch, sentences):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "VIDEO_LIBRARY_DIR", tmp_path / "videos")
    url = video(client)
    before = client.get(url).json()
    assert client.put(url + "/transcription/local-result", json={"expected_sentences": [], "sentences": sentences}).status_code == 422
    assert client.get(url).json() == before


def test_native_video_staging_reads_bounded_ranges(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "VIDEO_LIBRARY_DIR", tmp_path / "videos")
    url = video(client)
    response = client.get(url + "/file", headers={"Range": "bytes=3-6"})
    assert response.status_code == 206
    assert response.content == b"3456"
    assert response.headers["content-range"] == "bytes 3-6/10"
