"""Run the browser-reading API against fresh fictional data and a fixed translator."""
from __future__ import annotations

import argparse
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
import re
import socket
import sys
import tempfile
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse


if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

DEFAULT_PORT = 55274
PRODUCTION_PORTS = {5173, 5174}
TRANSLATED_SENTENCES = {
    "我喜欢这个设计。": "I like this design.",
    "这个按钮可以打开页面。": "This button can open the page.",
}
TRANSLATED_TERMS = {
    "button": "按钮",
    "looks": "看起来",
    "open": "打开",
    "page": "页面",
    "useful": "有用",
}

FIXTURE_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>混合阅读扩展 QA fixture</title>
  <style>
    :root { color-scheme: light dark; font: 18px/1.8 system-ui, sans-serif; }
    body { max-width: 760px; margin: 48px auto; padding: 0 24px; color: CanvasText; background: Canvas; }
    [data-qa-not-content] { padding: 16px; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); border-radius: 10px; }
    main { margin-top: 32px; }
    p { margin: 26px 0; }
    code { font-size: .85em; }
  </style>
</head>
<body>
  <header data-qa-not-content data-mixed-reading-popup>
    <h1>Zen 混合阅读扩展验收页</h1>
    <p>此页只使用虚构学习记录和固定翻译映射，不会读取或修改主应用数据。</p>
    <p>先在扩展面板把 API 地址保存为 <code>{{QA_API_BASE}}</code>，连接 QA 学习数据，再开启此网站。</p>
    <p>预期：like 已掌握，显示英文；design 学习中，显示中文；button 未收录，可点开并加入学习。</p>
  </header>
  <main>
    <p id="fixture-mastered">我喜欢这个设计。</p>
    <p id="fixture-untracked">这个按钮可以打开页面。</p>
    <p id="fixture-english">This design looks like a button.</p>
  </main>
</body>
</html>"""


def _fixed_sentence_translation(text: str, source_language: Literal["en", "zh"]) -> str:
    sentence = text.strip()
    if source_language == "zh" and sentence in TRANSLATED_SENTENCES:
        return TRANSLATED_SENTENCES[sentence]
    if re.search(r"[\u3400-\u9fff]", sentence):
        raise ValueError(f"QA 固定译文中没有此中文句子：{sentence}")
    return sentence


def _fixed_term_translations(texts: list[str], _source_language: Literal["en", "zh"]) -> list[str]:
    return [TRANSLATED_TERMS.get(text.casefold(), f"词义：{text}") for text in texts]


def _seed_extension_fixtures() -> None:
    from api import deps
    from api.routers.items import create_item
    from api.schemas import ItemCreate
    from api.services.study_calendar import study_day, study_day_start

    due = study_day_start(study_day()).isoformat()
    entries = [
        ("like", "喜欢；像", 84),
        ("design", "设计；构思", 36),
    ]
    for index, (text, meaning, reading_score) in enumerate(entries):
        item = create_item(
            ItemCreate(
                text=text,
                item_type="word",
                meaning_zh=meaning,
                example_sentence="The design looks useful.",
                example_translation="这个设计看起来很有用。",
                priority="recognize",
                practice_skills=["reading"],
            ),
            user_id=None,
        )
        created = (study_day_start(study_day()) - timedelta(minutes=index)).isoformat()
        with deps.connect() as conn:
            conn.execute(
                "UPDATE learning_items SET created_at = ?, started_at = ?, status = ? WHERE id = ?",
                (created, due if reading_score else None,
                 "reading_mastered" if reading_score >= 80 else "learning", item["id"]),
            )
            conn.execute(
                "UPDATE item_skill_states SET score = ?, review_count = ?, next_review_at = ? "
                "WHERE item_id = ? AND skill = 'reading'",
                (reading_score, 1, due, item["id"]),
            )


def create_qa_app(root: Path) -> FastAPI:
    """Reuse production routes and ui_qa's fresh-database lifecycle."""
    app = create_qa_app_from_ui_qa(root)
    original_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        from api.services import browser_reading as browser_reading_service

        original_sentence_translator = browser_reading_service._translate_apple_sentence
        original_term_translator = browser_reading_service._translate_apple_terms
        browser_reading_service._translate_apple_sentence = _fixed_sentence_translation
        browser_reading_service._translate_apple_terms = _fixed_term_translations
        try:
            async with original_lifespan(application):
                _seed_extension_fixtures()
                application.state.qa_manifest.update(
                    {
                        "purpose": "browser-extension",
                        "translation": "deterministic-local-stub",
                        "fixture_path": "/__qa__/extension-fixture",
                        "seeded_terms": {"like": "mastered", "design": "learning", "button": "untracked"},
                    }
                )
                yield
        finally:
            browser_reading_service._translate_apple_sentence = original_sentence_translator
            browser_reading_service._translate_apple_terms = original_term_translator

    app.router.lifespan_context = lifespan

    @app.get("/__qa__/extension-fixture", response_class=HTMLResponse)
    def extension_fixture(request: Request) -> HTMLResponse:
        api_base = str(request.base_url).rstrip("/")
        return HTMLResponse(FIXTURE_HTML.replace("{{QA_API_BASE}}", api_base))

    return app


def create_qa_app_from_ui_qa(root: Path) -> FastAPI:
    """Build an empty production-route QA app; this process seeds extension data."""
    from scripts.ui_qa import create_qa_app as create_ui_qa_app

    return create_ui_qa_app(root, scenario="empty")


def _check_port(port: int) -> None:
    if not 1 <= port <= 65535:
        raise ValueError("端口必须在 1 到 65535 之间")
    if port in PRODUCTION_PORTS:
        raise ValueError("扩展 QA 必须使用独立端口，不能使用 5173 或 5174")
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError as error:
            raise ValueError(f"127.0.0.1:{port} 已被占用，请使用其他 QA 端口") from error


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args()
    try:
        _check_port(args.port)
    except ValueError as error:
        parser.error(str(error))

    repo_root = Path(__file__).resolve().parent.parent
    runs = repo_root / "work" / "browser-extension-qa" / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    runtime = Path(tempfile.mkdtemp(prefix="run-", dir=runs))
    app = create_qa_app(runtime)

    # Set the port in the manifest once lifespan has initialized its fresh DB.
    original_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def port_lifespan(application: FastAPI):
        async with original_lifespan(application):
            application.state.qa_manifest["port"] = args.port
            application.state.qa_manifest["api_base"] = f"http://127.0.0.1:{args.port}"
            application.state.qa_manifest["fixture_url"] = (
                f"http://127.0.0.1:{args.port}/__qa__/extension-fixture"
            )
            yield

    app.router.lifespan_context = port_lifespan

    print(f"Browser extension QA API: http://127.0.0.1:{args.port}", flush=True)
    print(f"Fixture page: http://127.0.0.1:{args.port}/__qa__/extension-fixture", flush=True)
    print(f"Fresh isolated runtime: {runtime}", flush=True)
    print("Stop with Ctrl+C. Runtime is retained under work/ for inspection.", flush=True)

    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="info")


if __name__ == "__main__":
    main()
