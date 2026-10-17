from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
import time

from api import deps
from api.services import video_transcription
from api.tests.helpers import fresh_app


def test_transcription_queues_distinct_videos_and_deduplicates_active_requests(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, 'VIDEO_LIBRARY_DIR', tmp_path / 'videos')
    entered = Event()
    release = Event()
    calls = []

    class Model:
        def transcribe(self, path, **_options):
            calls.append(path)
            entered.set()
            assert release.wait(5)
            return iter([SimpleNamespace(text='A transcript.', start=0, end=1)]), None

    monkeypatch.setattr(video_transcription, '_load_model', lambda: (Model(), 'fixture'))
    executor = ThreadPoolExecutor(max_workers=1)
    monkeypatch.setattr(video_transcription, '_executor', executor)
    clips = [client.post('/api/learning/video-library', files={'file': (f'video-{index}.mp4', b'fixture', 'video/mp4')}).json() for index in range(2)]
    try:
        first_url = f"/api/learning/video-library/{clips[0]['id']}/transcription"
        second_url = f"/api/learning/video-library/{clips[1]['id']}/transcription"
        assert client.post(first_url).status_code == 202
        assert entered.wait(3)
        assert client.post(second_url).json()['status'] == 'queued'
        assert client.post(first_url).json()['status'] == 'running'
        assert len(calls) == 1
        release.set()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if all(client.get(url).json()['status'] == 'completed' for url in (first_url, second_url)):
                break
            time.sleep(0.01)
        assert [client.get(url).json()['status'] for url in (first_url, second_url)] == ['completed', 'completed']
        assert len(calls) == 2
    finally:
        release.set()
        executor.shutdown(wait=True)


def test_recovery_requeues_interrupted_jobs_and_missing_files_fail(tmp_path, monkeypatch):
    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, 'VIDEO_LIBRARY_DIR', tmp_path / 'videos')
    clips = [client.post('/api/learning/video-library', files={'file': (f'recover-{i}.mp4', b'fixture', 'video/mp4')}).json() for i in range(2)]
    with deps.connect() as conn:
        conn.execute("UPDATE video_library_files SET transcription_status='running' WHERE id=?", (clips[0]['id'],))
        conn.execute("UPDATE video_library_files SET transcription_status='queued' WHERE id=?", (clips[1]['id'],))
    launched = []
    monkeypatch.setattr(video_transcription, '_launch', lambda video_id, scope: launched.append((video_id, scope)))
    video_transcription.resume_jobs()
    assert {video_id for video_id, _ in launched} == {clip['id'] for clip in clips}
    assert all(client.get(f"/api/learning/video-library/{clip['id']}/transcription").json()['status'] == 'queued' for clip in clips)
    path = deps.VIDEO_LIBRARY_DIR / 'anonymous' / f"{clips[0]['id']}.mp4"
    path.unlink()
    video_transcription._run(clips[0]['id'], 'anonymous', deps.DB_PATH, deps.VIDEO_LIBRARY_DIR)
    failed = client.get(f"/api/learning/video-library/{clips[0]['id']}/transcription").json()
    assert failed['status'] == 'failed'
    assert '视频文件不存在' in failed['error']
