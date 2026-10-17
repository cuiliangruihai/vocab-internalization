"""Run the real API with fictional fixtures and isolated runtime paths."""
from __future__ import annotations

import argparse
from contextlib import asynccontextmanager, contextmanager
from datetime import timedelta
import os
from pathlib import Path
import tempfile

from fastapi import FastAPI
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
        "MIXED_PRACTICE_SKILLS": "reading",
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


def create_qa_app(root: Path, scenario: str = "populated") -> FastAPI:
    if scenario not in {"populated", "empty"}:
        raise ValueError("Unknown QA scenario")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        with isolated_runtime(root) as paths:
            from api.init_db import init_db
            init_db()
            if scenario == "populated":
                seed_fixtures()
            app.state.qa_manifest = {"scenario": scenario, "paths": paths}
            yield

    # Load the real routes while their import-time environment reads are isolated.
    # Lifespan owns initialization; exam recovery and external background jobs stay off.
    with isolated_runtime(root):
        from api.main import app as production
    app = FastAPI(lifespan=lifespan)
    app.router.routes.extend(route for route in production.routes if not isinstance(route, Mount))

    @app.get("/__qa__/manifest")
    def manifest():
        return app.state.qa_manifest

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
