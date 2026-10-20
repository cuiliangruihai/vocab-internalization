"""Run the real API with fictional fixtures and isolated runtime paths."""
from __future__ import annotations

import argparse
from contextlib import asynccontextmanager, closing, contextmanager
from datetime import timedelta
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading

import httpx
from fastapi import FastAPI
from pydantic import BaseModel
from starlette.routing import Mount


@contextmanager
def isolated_runtime(root: Path):
    from api import deps

    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    paths = {
        "DB_PATH": root / "vocab.sqlite",
        "AUDIO_DIR": root / "audio",
        "VIDEO_LIBRARY_DIR": root / "videos",
        "PRONUNCIATION_AUDIO_DIR": root / "pronunciation",
        "KAIKKI_AUDIO_STATE_PATH": root / "pronunciation-state.json",
        "EXAM_DIR": root / "exams",
        "EXAM_AUDIO_DIR": root / "exam-audio",
    }
    if paths["DB_PATH"].exists():
        raise RuntimeError("QA requires a fresh directory; existing databases are never reset")
    word_list = root / "words.txt"
    word_list.write_text("kerning\ncontrast\nrhythm\n", encoding="utf-8")
    settings = root / "settings.env"
    values = {
        "SENSENOVA_AGENT_ENABLED": "false",
        "MIMO_TTS_ENABLED": "false",
        "MIMO_ASR_ENABLED": "false",
        "PROGRESSIVE_PRACTICE_ENABLED": "false",
        "MIXED_PRACTICE_SKILLS": "reading,listening" if os.environ.get("UI_QA_PWA_MODE") == "true" else "reading",
        "PRACTICE_ITEM_SCOPE": "all",
        **{key: str(word_list) for key in (
            "CET_WORD_LIST_PATH", "CET4_WORD_LIST_PATH", "CET6_WORD_LIST_PATH",
            "KAOYAN_WORD_LIST_PATH", "IELTS_WORD_LIST_PATH",
        )},
    }
    settings.write_text("\n".join(f"{key}={value}" for key, value in values.items()), encoding="utf-8")
    previous_env = {key: os.environ.get(key) for key in values}
    previous_paths = {key: getattr(deps, key) for key in paths}
    previous_env_path = deps.env_path
    try:
        os.environ.update(values)
        for key, value in paths.items():
            setattr(deps, key, value)
        deps.env_path = lambda: settings
        yield {**{key: str(value) for key, value in paths.items()}, "settings": str(settings)}
    finally:
        for key, value in previous_paths.items():
            setattr(deps, key, value)
        deps.env_path = previous_env_path
        for key, value in previous_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def seed_fixtures() -> None:
    from api import deps
    from api.routers.items import create_item
    from api.schemas import ItemCreate
    from api.services.study_calendar import study_day, study_day_start

    due = study_day_start(study_day()).isoformat()
    entries = [
        ("kerning", "字距调整", 0, "Adjust the kerning between letters."),
        ("contrast", "对比度", 72, "Good contrast makes text readable."),
        ("rhythm", "节奏", 84, "The rhythm changes with each step."),
    ]
    entries += [(f"sample word {chr(97 + i // 26)}{chr(97 + i % 26)}", f"样例词义 {i + 1}", 0,
                 "A fictional sentence for layout testing.") for i in range(40)]
    for index, (text, meaning, score, sentence) in enumerate(entries):
        item = create_item(ItemCreate(text=text, item_type="word", meaning_zh=meaning, example_sentence=sentence,
                                      example_translation="用于界面核验的虚构例句。", priority="recognize",
                                      practice_skills=["reading"]), user_id=None)
        created = (study_day_start(study_day()) - timedelta(minutes=index)).isoformat()
        with deps.connect() as conn:
            conn.execute("UPDATE learning_items SET created_at = ?, started_at = ?, status = ? WHERE id = ?",
                         (created, due if score else None, "reading_mastered" if score >= 80 else "learning" if score else "new", item["id"]))
            conn.execute("UPDATE item_skill_states SET score = ?, review_count = ?, next_review_at = ? WHERE item_id = ? AND skill = 'reading'",
                         (score, 1 if score else 0, due, item["id"]))


class QaSyncCloud:
    """Deterministic Supabase Auth/RPC boundary used only by the PWA QA server."""

    def __init__(self):
        self.events_by_account: dict[str, list[dict]] = {}
        self.by_id_by_account: dict[str, dict[str, dict]] = {}
        self.lock = threading.Lock()

    @staticmethod
    def account_for_token(token: str) -> str | None:
        if token.startswith("qa-access-token-"):
            return f"qa-sync-account-{token.removeprefix('qa-access-token-')}"
        return {
            "qa-access-token": "qa-sync-account-a",
            "qa-other-access-token": "qa-sync-account-b",
        }.get(token)

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/auth/v1/user":
            token = request.headers.get("authorization", "").removeprefix("Bearer ")
            account_id = self.account_for_token(token)
            if not account_id:
                return httpx.Response(401, json={"message": "invalid token"}, request=request)
            return httpx.Response(200, json={"id": account_id, "email": f"{account_id}@example.test"}, request=request)
        if not path.startswith("/rest/v1/rpc/"):
            return httpx.Response(404, json={"message": "unknown QA cloud route"}, request=request)
        method = path.rsplit("/", 1)[-1]
        payload = json.loads(request.content or b"{}")
        if method == "learning_sync_protocol":
            return httpx.Response(200, json={"protocol": 1}, request=request)
        account_id = self.account_for_token(request.headers.get("authorization", "").removeprefix("Bearer "))
        if not account_id:
            return httpx.Response(401, json={"message": "invalid token"}, request=request)
        if method == "learning_sync_push":
            accepted = []
            with self.lock:
                events = self.events_by_account.setdefault(account_id, [])
                by_id = self.by_id_by_account.setdefault(account_id, {})
                for event in payload.get("events", []):
                    event_id = str(event.get("event_id") or "")
                    if not event_id:
                        continue
                    if event_id not in by_id:
                        record = {**event, "sequence": str(len(events) + 1)}
                        by_id[event_id] = record
                        events.append(record)
                    accepted.append({"event_id": event_id})
            return httpx.Response(200, json={"acknowledged": accepted}, request=request)
        if method == "learning_sync_pull":
            cursor = int(payload.get("after_sequence") or 0)
            limit = int(payload.get("page_size") or 100)
            with self.lock:
                events = self.events_by_account.get(account_id, [])
                page = [event for event in events if int(event["sequence"]) > cursor][:limit]
                next_cursor = page[-1]["sequence"] if page else str(cursor)
                has_more = bool(page and int(events[-1]["sequence"]) > int(next_cursor))
            return httpx.Response(200, json={"events": page, "cursor": next_cursor, "has_more": has_more}, request=request)
        return httpx.Response(404, json={"message": "unknown QA cloud RPC"}, request=request)

    def snapshot(self, account_id: str | None = None) -> dict:
        with self.lock:
            events = self.events_by_account.get(account_id, []) if account_id else [
                event for account_events in self.events_by_account.values() for event in account_events
            ]
            by_id = self.by_id_by_account.get(account_id, {}) if account_id else {
                event_id: event for account_records in self.by_id_by_account.values() for event_id, event in account_records.items()
            }
            return {
                "event_count": len(events),
                "event_types": [event["event_type"] for event in events],
                "acknowledged_ids": list(by_id),
            }

    def reset(self) -> None:
        with self.lock:
            self.events_by_account.clear()
            self.by_id_by_account.clear()


class ReplicaRunInput(BaseModel):
    term: str = "kerning"
    account_id: str = "qa-sync-account-a"
    access_token: str = "qa-access-token"


class AudioFixtureInput(BaseModel):
    item_id: str


def create_qa_app(root: Path, scenario: str = "populated") -> FastAPI:
    if scenario not in {"populated", "empty"}:
        raise ValueError("Unknown QA scenario")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        with isolated_runtime(root) as paths:
            from api.init_db import init_db
            from api import db, deps
            from api.routers import sync as sync_router
            from api.services.sync_cloud import SyncCloudConfig

            init_db()
            if scenario == "populated":
                seed_fixtures()
            app.state.qa_manifest = {"scenario": scenario, "paths": paths}
            original_client = sync_router._client
            original_config = sync_router.load_cloud_config
            cloud = QaSyncCloud()
            settings = SyncCloudConfig.from_values({
                "SUPABASE_URL": "http://127.0.0.1:9",
                "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_ui_qa",
            })
            pwa_qa = os.environ.get("UI_QA_PWA_MODE") == "true"
            if pwa_qa:
                sync_router.load_cloud_config = lambda: settings
                sync_router._client = lambda: (settings, httpx.Client(transport=httpx.MockTransport(cloud.handler)))

            replica_path = Path(paths["DB_PATH"]).with_name("replica.sqlite")
            if pwa_qa:
                baseline_path = Path(paths["DB_PATH"]).with_name("baseline.sqlite")
                replica_seed_path = Path(paths["DB_PATH"]).with_name("replica-seed.sqlite")
                with closing(sqlite3.connect(paths["DB_PATH"])) as source:
                    with closing(sqlite3.connect(baseline_path)) as baseline:
                        source.backup(baseline)
                    with closing(sqlite3.connect(replica_seed_path)) as replica_seed:
                        source.backup(replica_seed)
                with db.connect(replica_seed_path) as conn:
                    conn.execute("DELETE FROM learning_sync_outbox")
                    conn.execute("DELETE FROM learning_sync_inbox")
                    conn.execute("DELETE FROM learning_sync_local_state")
                with closing(sqlite3.connect(replica_seed_path)) as replica_seed, closing(sqlite3.connect(replica_path)) as replica:
                    replica_seed.backup(replica)
                app.state.qa_baseline_path = baseline_path
                app.state.qa_replica_seed_path = replica_seed_path
                app.state.qa_db_path = Path(paths["DB_PATH"])
            app.state.qa_sync_cloud = cloud
            app.state.qa_replica_path = replica_path
            try:
                yield
            finally:
                sync_router._client = original_client
                sync_router.load_cloud_config = original_config

    # Load the real routes while their import-time environment reads are isolated.
    # Lifespan owns initialization; exam recovery and external background jobs stay off.
    with isolated_runtime(root):
        from api.main import app as production
    app = FastAPI(lifespan=lifespan)
    app.router.routes.extend(route for route in production.routes if not isinstance(route, Mount))

    @app.get("/__qa__/manifest")
    def manifest():
        return app.state.qa_manifest

    if os.environ.get("UI_QA_PWA_MODE") == "true":
        @app.post("/__qa__/sync/reset")
        def reset_sync_qa_data():
            with closing(sqlite3.connect(app.state.qa_baseline_path)) as baseline, closing(sqlite3.connect(app.state.qa_db_path)) as current:
                baseline.backup(current)
            with closing(sqlite3.connect(app.state.qa_replica_seed_path)) as replica_seed, closing(sqlite3.connect(app.state.qa_replica_path)) as replica:
                replica_seed.backup(replica)
            app.state.qa_sync_cloud.reset()
            return {"reset": True}

        @app.post("/__qa__/pronunciation/fixture")
        def create_pronunciation_fixture(payload: AudioFixtureInput):
            from io import BytesIO
            import wave
            from uuid import uuid4
            from api import deps

            audio_buffer = BytesIO()
            with wave.open(audio_buffer, "wb") as wav_file:
                wav_file.setnchannels(1)
                wav_file.setsampwidth(2)
                wav_file.setframerate(8_000)
                wav_file.writeframes(b"\x00\x00" * 24_000)
            audio_bytes = audio_buffer.getvalue()
            pronunciation_name = f"{uuid4().hex[:16]}.wav"
            pronunciation_dir = deps.PRONUNCIATION_AUDIO_DIR
            pronunciation_dir.mkdir(parents=True, exist_ok=True)
            (pronunciation_dir / pronunciation_name).write_bytes(audio_bytes)
            audio_key = pronunciation_name.removesuffix(".wav")
            with deps.connect() as conn:
                item = conn.execute(
                    "SELECT text, normalized_text FROM learning_items WHERE id = ? AND user_id IS NULL",
                    (payload.item_id,),
                ).fetchone()
                if not item:
                    raise ValueError("Pronunciation fixture item does not exist")
                conn.execute(
                    """INSERT INTO pronunciation_audio_assets
                       (id,normalized_text,text,provider,accent,speaker,phonetic,license_name,license_url,
                        source_url,audio_key,format,file_path)
                       VALUES (?,?,?,'qa_fixture','真人录音','QA',NULL,'测试夹具',NULL,NULL,?,'wav',?)""",
                    (str(uuid4()), item["normalized_text"], item["text"], audio_key, pronunciation_name),
                )
            return {
                "pronunciation_url": f"/api/pronunciation-audio/{pronunciation_name}",
                "audio_size": len(audio_bytes),
            }

        @app.get("/__qa__/sync/cloud")
        def sync_cloud_snapshot(account_id: str | None = None):
            return app.state.qa_sync_cloud.snapshot(account_id)

        @app.post("/__qa__/sync/replica/run")
        def run_replica_sync(payload: ReplicaRunInput):
            from api import db
            from api.services import learning_sync
            from api.services.sync_cloud import SyncCloudClient, SyncCloudConfig
            import httpx

            settings = SyncCloudConfig.from_values({
                "SUPABASE_URL": "http://127.0.0.1:9",
                "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_ui_qa",
            })
            transport = httpx.Client(transport=httpx.MockTransport(app.state.qa_sync_cloud.handler))
            with transport:
                cloud = SyncCloudClient(settings, transport)
                with db.connect(app.state.qa_replica_path) as conn:
                    item = conn.execute(
                        "SELECT id FROM learning_items WHERE user_id IS NULL AND lower(normalized_text) = lower(?) LIMIT 1",
                        (payload.term,),
                    ).fetchone()
                    if item is None:
                        from api.schemas import ItemCreate
                        from api.services import items as items_service

                        items_service.create_learning_item(
                            conn,
                            ItemCreate(
                                text=payload.term,
                                item_type="word",
                                meaning_zh="QA 同步副本",
                                priority="recognize",
                                practice_skills=["reading"],
                            ),
                        )
                    sync_result = learning_sync.run_sync(conn, cloud, payload.access_token, payload.account_id)
                    item = conn.execute(
                        """SELECT i.id, s.score, s.review_count FROM learning_items i
                           JOIN item_skill_states s ON s.item_id = i.id AND s.skill = 'reading'
                           WHERE i.user_id IS NULL AND lower(i.normalized_text) = lower(?)
                           ORDER BY i.id LIMIT 1""",
                        (payload.term,),
                    ).fetchone()
                    course_count = conn.execute(
                        "SELECT COUNT(*) FROM course_card_progress WHERE user_scope = 'anonymous' AND correct_count > 0"
                    ).fetchone()[0]
                    practice_count = conn.execute(
                        "SELECT COUNT(*) FROM practice_results WHERE item_id = ? AND user_id IS NULL",
                        (item["id"] if item else "",),
                    ).fetchone()[0]
                    return {
                        "sync": sync_result,
                        "practice_progress": dict(item) if item else None,
                        "practice_result_count": practice_count,
                        "completed_course_cards": course_count,
                    }

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--data-dir", type=Path, default=None)
    parser.add_argument("--scenario", choices=("populated", "empty"), default="populated")
    args = parser.parse_args()
    parent = Path(__file__).resolve().parent.parent / "work" / "ui-qa"
    port = args.port if args.port is not None else int(os.environ.get("UI_QA_API_PORT", "5514"))
    data_dir = args.data_dir
    if data_dir is None and os.environ.get("UI_QA_DATA_DIR"):
        data_dir = Path(os.environ["UI_QA_DATA_DIR"])
    if data_dir is None:
        parent.mkdir(parents=True, exist_ok=True)
        root = Path(tempfile.mkdtemp(prefix="run-", dir=parent))
    else:
        root = data_dir.resolve()
        root.mkdir(parents=True, exist_ok=False)
    print(f"UI QA API listening on http://127.0.0.1:{port}; data directory: {root}", flush=True)
    import uvicorn
    uvicorn.run(create_qa_app(root, args.scenario), host="127.0.0.1", port=port)
