from __future__ import annotations

import json
import threading
from uuid import uuid4

from api import deps
from api.services import agent as agent_service
from api.utils import now_iso


BATCH_SIZE = 8
_active_jobs: set[str] = set()
_active_lock = threading.Lock()


def _decode(raw: str | None) -> dict:
    try:
        value = json.loads(raw or "{}")
        return value if isinstance(value, dict) else {}
    except json.JSONDecodeError:
        return {}


def _to_dict(row) -> dict:
    value = dict(row)
    value["include_examples"] = bool(value.get("include_examples"))
    return value


def _locations(analysis: dict) -> dict[str, tuple[dict, dict]]:
    locations: dict[str, tuple[dict, dict]] = {}
    for paragraph_index, paragraph in enumerate(analysis.get("paragraphs", [])):
        for sentence_index, sentence in enumerate(paragraph.get("sentences", [])):
            for segment_index, segment in enumerate(sentence.get("segments", [])):
                locations[f"{paragraph_index}:{sentence_index}:{segment_index}"] = (sentence, segment)
    return locations


def _pending_entries(analysis: dict) -> list[dict[str, str]]:
    entries: list[dict[str, str]] = []
    for key, (sentence, segment) in _locations(analysis).items():
        if not segment.get("lemma") or segment.get("_enrichment_attempted"):
            continue
        if segment.get("context_meaning_zh") and sentence.get("translation"):
            continue
        entries.append(
            {
                "key": key,
                "word": str(segment["lemma"]),
                "sentence": str(sentence.get("text") or ""),
            }
        )
    return entries


def _clear_attempts(analysis: dict) -> None:
    for _, segment in _locations(analysis).values():
        segment.pop("_enrichment_attempted", None)


def _save_examples(conn, analysis: dict, article_id: str) -> int:
    saved = 0
    seen: set[tuple[str, str]] = set()
    for _, (sentence, segment) in _locations(analysis).items():
        item_id = segment.get("item_id")
        text = str(sentence.get("text") or "").strip()
        marker = (str(item_id), text)
        if not item_id or not text or marker in seen:
            continue
        seen.add(marker)
        cursor = conn.execute(
            """INSERT OR IGNORE INTO item_examples
               (id,item_id,sentence,translation,source_type,source_id,source_article_id)
               VALUES (?,?,?,?,?,?,?)""",
            (str(uuid4()), item_id, text, sentence.get("translation"), "article", article_id, article_id),
        )
        saved += max(cursor.rowcount, 0)
    return saved


def _fetch_job(conn, article_id: str):
    return conn.execute(
        "SELECT * FROM reading_enrichment_jobs WHERE article_id=?", (article_id,)
    ).fetchone()


def _launch(article_id: str) -> None:
    with _active_lock:
        if article_id in _active_jobs:
            return
        _active_jobs.add(article_id)
    threading.Thread(
        target=_run,
        args=(article_id,),
        daemon=True,
        name=f"reading-enrich-{article_id[:8]}",
    ).start()


def start(article_id: str, include_examples: bool) -> dict:
    should_launch = False
    with deps.connect() as conn:
        article = conn.execute(
            "SELECT analysis_json FROM reading_articles WHERE id=?", (article_id,)
        ).fetchone()
        if not article:
            raise LookupError(article_id)

        existing = _fetch_job(conn, article_id)
        if existing and existing["status"] == "running":
            job = _to_dict(existing)
            should_launch = True
        else:
            analysis = _decode(article["analysis_json"])
            _clear_attempts(analysis)
            pending = _pending_entries(analysis)
            conn.execute(
                "UPDATE reading_articles SET analysis_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                (json.dumps(analysis, ensure_ascii=False), article_id),
            )
            now = now_iso()
            if pending:
                conn.execute(
                    """
                    INSERT INTO reading_enrichment_jobs (
                      article_id,status,include_examples,total,completed,updated_words,translated_sentences,
                      saved_examples,failed_count,current_word,provider,last_error,started_at,finished_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(article_id) DO UPDATE SET
                      status=excluded.status,include_examples=excluded.include_examples,total=excluded.total,
                      completed=0,updated_words=0,translated_sentences=0,saved_examples=0,failed_count=0,
                      current_word=NULL,provider=NULL,last_error=NULL,started_at=excluded.started_at,
                      finished_at=NULL,updated_at=CURRENT_TIMESTAMP
                    """,
                    (
                        article_id,
                        "running",
                        int(include_examples),
                        len(pending),
                        0,
                        0,
                        0,
                        0,
                        0,
                        None,
                        None,
                        None,
                        now,
                        None,
                    ),
                )
                should_launch = True
            else:
                saved = _save_examples(conn, analysis, article_id) if include_examples else 0
                conn.execute(
                    """
                    INSERT INTO reading_enrichment_jobs (
                      article_id,status,include_examples,total,completed,updated_words,translated_sentences,
                      saved_examples,failed_count,current_word,provider,last_error,started_at,finished_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(article_id) DO UPDATE SET
                      status=excluded.status,include_examples=excluded.include_examples,total=excluded.total,
                      completed=excluded.completed,updated_words=excluded.updated_words,
                      translated_sentences=excluded.translated_sentences,saved_examples=excluded.saved_examples,
                      failed_count=excluded.failed_count,current_word=NULL,provider=excluded.provider,
                      last_error=NULL,started_at=excluded.started_at,finished_at=excluded.finished_at,
                      updated_at=CURRENT_TIMESTAMP
                    """,
                    (
                        article_id,
                        "completed",
                        int(include_examples),
                        0,
                        0,
                        0,
                        0,
                        saved,
                        0,
                        None,
                        "cached",
                        None,
                        now,
                        now,
                    ),
                )
            job = _to_dict(_fetch_job(conn, article_id))

    if should_launch:
        _launch(article_id)
    return job


def status(article_id: str) -> dict:
    should_launch = False
    with deps.connect() as conn:
        article = conn.execute("SELECT id FROM reading_articles WHERE id=?", (article_id,)).fetchone()
        if not article:
            raise LookupError(article_id)
        job = _fetch_job(conn, article_id)
        if not job:
            return {
                "article_id": article_id,
                "status": "idle",
                "include_examples": False,
                "total": 0,
                "completed": 0,
                "updated_words": 0,
                "translated_sentences": 0,
                "saved_examples": 0,
                "failed_count": 0,
                "current_word": None,
                "provider": None,
                "last_error": None,
                "started_at": None,
                "finished_at": None,
            }
        payload = _to_dict(job)
        should_launch = payload["status"] == "running"
    if should_launch:
        _launch(article_id)
    return payload


def _run(article_id: str) -> None:
    try:
        while True:
            with deps.connect() as conn:
                job = _fetch_job(conn, article_id)
                if not job or job["status"] != "running":
                    return
                article = conn.execute(
                    "SELECT analysis_json FROM reading_articles WHERE id=?", (article_id,)
                ).fetchone()
                if not article:
                    return
                analysis = _decode(article["analysis_json"])
                pending = _pending_entries(analysis)
                if not pending:
                    _clear_attempts(analysis)
                    saved = _save_examples(conn, analysis, article_id) if job["include_examples"] else 0
                    conn.execute(
                        "UPDATE reading_articles SET analysis_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                        (json.dumps(analysis, ensure_ascii=False), article_id),
                    )
                    conn.execute(
                        """
                        UPDATE reading_enrichment_jobs
                        SET status='completed',completed=total,saved_examples=saved_examples+?,current_word=NULL,
                            finished_at=?,updated_at=CURRENT_TIMESTAMP
                        WHERE article_id=?
                        """,
                        (saved, now_iso(), article_id),
                    )
                    return
                batch = pending[:BATCH_SIZE]
                conn.execute(
                    "UPDATE reading_enrichment_jobs SET current_word=?,last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE article_id=?",
                    (batch[0]["word"], article_id),
                )

            values, provider = agent_service.sensenova_article_contexts(batch, deps.load_env_file)
            if provider != "sensenova":
                if provider in {"disabled", "not_configured"}:
                    raise RuntimeError("请先在设置中启用并配置大模型")
                raise RuntimeError("AI 语境补全失败，请稍后重试")

            value_map = {
                str(value.get("key")): value
                for value in values
                if isinstance(value, dict) and value.get("key")
            }

            with deps.connect() as conn:
                article = conn.execute(
                    "SELECT analysis_json FROM reading_articles WHERE id=?", (article_id,)
                ).fetchone()
                if not article:
                    return
                analysis = _decode(article["analysis_json"])
                locations = _locations(analysis)
                processed = updated = translated = failed = 0
                for entry in batch:
                    location = locations.get(entry["key"])
                    if not location:
                        continue
                    sentence, segment = location
                    segment["_enrichment_attempted"] = True
                    processed += 1
                    value = value_map.get(entry["key"], {})
                    changed = False
                    meaning = str(value.get("context_meaning_zh") or "").strip()
                    sentence_translation = str(value.get("sentence_translation") or "").strip()
                    if meaning:
                        if not segment.get("context_meaning_zh"):
                            updated += 1
                        segment["context_meaning_zh"] = meaning
                        changed = True
                    if sentence_translation:
                        if not sentence.get("translation"):
                            translated += 1
                        sentence["translation"] = sentence_translation
                        changed = True
                    if not changed:
                        failed += 1
                conn.execute(
                    "UPDATE reading_articles SET analysis_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                    (json.dumps(analysis, ensure_ascii=False), article_id),
                )
                conn.execute(
                    """
                    UPDATE reading_enrichment_jobs
                    SET completed=MIN(total,completed+?),updated_words=updated_words+?,
                        translated_sentences=translated_sentences+?,failed_count=failed_count+?,provider=?,
                        current_word=NULL,updated_at=CURRENT_TIMESTAMP
                    WHERE article_id=?
                    """,
                    (processed, updated, translated, failed, provider, article_id),
                )
    except Exception as exc:
        with deps.connect() as conn:
            conn.execute(
                """
                UPDATE reading_enrichment_jobs
                SET status='failed',current_word=NULL,last_error=?,finished_at=?,updated_at=CURRENT_TIMESTAMP
                WHERE article_id=?
                """,
                (str(exc)[:500], now_iso(), article_id),
            )
    finally:
        with _active_lock:
            _active_jobs.discard(article_id)
