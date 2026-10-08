from __future__ import annotations

import json
import mimetypes
import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from api import deps
from api.routers import auth
from api.schemas import ItemCreate, ReadingArticleCreate, ReadingContextLookupRequest, ReadingEnrichRequest, ReadingEventCreate, ReadingExplainRequest, ReadingUrlImport
from api.services import reading_enrichment as enrichment_service
from api.services import audio_transcription as transcription_service
from api.services import agent as agent_service
from api.services import items as items_service
from api.services import learning_sets as learning_sets_service
from api.services.learning_item_intake import SQLiteIntakePersistence, intake_learning_item
from api.services import practice as practice_service
from api.services import pdf_import as pdf_service
from api.services import reading as reading_service
from api.services.progression import is_skill_unlocked
from api.services import wordbook as wordbook_service
from api.utils import now_iso, row_to_dict

router = APIRouter()


def _article_detail(conn, article_id: str, user_id: str | None = None):
    article = row_to_dict(conn.execute("SELECT * FROM reading_articles WHERE id = ? AND user_id IS ?", (article_id, user_id)).fetchone())
    if not article:
        raise HTTPException(status_code=404, detail="文章不存在")
    article["analysis"] = json.loads(article.pop("analysis_json") or "{}")
    article["events"] = [dict(row) for row in conn.execute(
        "SELECT * FROM reading_events WHERE article_id = ? ORDER BY created_at DESC LIMIT 100", (article_id,)
    )]
    job = conn.execute(
        "SELECT * FROM reading_transcription_jobs WHERE article_id = ?", (article_id,)
    ).fetchone()
    article["transcription"] = dict(job) if job else None
    if article.get("audio_path"):
        article["audio_url"] = f"/api/reading/articles/{article_id}/audio"
    article.pop("audio_path", None)
    return article


def _save_article(conn, title: str, content: str, source_type: str, source_url=None, source_name=None, user_id: str | None = None):
    analysis = reading_service.analyze_article(conn, content, user_id)
    metrics = analysis["metrics"]
    article_id = str(uuid4())
    conn.execute(
        """INSERT INTO reading_articles
           (id,user_id,title,content,source_type,source_url,source_name,analysis_json,word_count,unique_word_count,known_percent,difficulty,topic,status)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'reading')""",
        (article_id, user_id, title or "未命名文章", content, source_type, source_url, source_name, json.dumps(analysis, ensure_ascii=False),
         metrics["word_count"], metrics["unique_word_count"], metrics["known_percent"], metrics["difficulty"], title or source_name),
    )
    return _article_detail(conn, article_id, user_id)


@router.get("/api/reading/articles")
def list_articles(user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        return {"articles": [dict(row) for row in conn.execute(
            """
            SELECT a.id,a.title,a.source_type,a.source_url,a.source_name,a.word_count,a.unique_word_count,
                   a.known_percent,a.difficulty,a.status,a.last_read_at,a.created_at,
                   t.status AS transcription_status
            FROM reading_articles a
            LEFT JOIN reading_transcription_jobs t ON t.article_id = a.id
            WHERE a.user_id IS ? ORDER BY a.created_at DESC
            """,
            (user_id,),
        )]}


@router.post("/api/reading/articles", status_code=201)
def create_article(payload: ReadingArticleCreate, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        return _save_article(conn, payload.title or payload.source_name or "阅读材料", payload.content, payload.source_type, source_name=payload.source_name, user_id=user_id)


MAX_PDF_BYTES = 50 * 1024 * 1024


@router.post("/api/reading/pdf-import", status_code=201)
async def import_pdf(
    file: UploadFile = File(...),
    title: str = Form(""),
    user_id: str | None = Depends(auth.optional_user),
):
    original_name = Path(file.filename or "reading-material.pdf").name
    suffix = Path(original_name).suffix.lower()
    mime_type = (file.content_type or mimetypes.guess_type(original_name)[0] or "").lower()
    if mime_type != "application/pdf" and suffix != ".pdf":
        raise HTTPException(status_code=400, detail="暂只支持 PDF 文件")
    payload = await file.read()
    if not payload:
        raise HTTPException(status_code=400, detail="PDF 文件为空")
    if len(payload) > MAX_PDF_BYTES:
        raise HTTPException(status_code=413, detail="PDF 文件不能超过 50 MB")

    try:
        with tempfile.NamedTemporaryFile(prefix="reading-pdf-", suffix=".pdf") as temp_file:
            temp_file.write(payload)
            temp_file.flush()
            _, content = await run_in_threadpool(pdf_service.convert_pdf, Path(temp_file.name))
    except subprocess.CalledProcessError as exc:
        raise HTTPException(status_code=502, detail="PDF 转换失败，请检查 MinerU/OCR 依赖") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"PDF 导入失败：{exc}") from exc

    article_title = title.strip() or Path(original_name).stem or "PDF 阅读材料"
    with deps.connect() as conn:
        return _save_article(conn, article_title, content, "pdf", source_name=original_name, user_id=user_id)


ALLOWED_AUDIO_TYPES = {
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/ogg": ".ogg",
    "audio/webm": ".webm",
    "audio/aac": ".aac",
}
MAX_AUDIO_BYTES = transcription_service.MAX_AUDIO_BYTES


@router.post("/api/reading/audio-import", status_code=201)
async def import_audio(
    file: UploadFile = File(...),
    title: str = Form(""),
    user_id: str | None = Depends(auth.optional_user),
):
    original_name = Path(file.filename or "podcast-audio").name
    suffix = Path(original_name).suffix.lower()
    mime_type = (file.content_type or mimetypes.guess_type(original_name)[0] or "").lower()
    if mime_type not in ALLOWED_AUDIO_TYPES and suffix not in set(ALLOWED_AUDIO_TYPES.values()):
        raise HTTPException(status_code=400, detail="暂只支持 MP3、M4A、WAV、OGG、WEBM 或 AAC 音频")
    if mime_type not in ALLOWED_AUDIO_TYPES:
        mime_type = next((mime for mime, ext in ALLOWED_AUDIO_TYPES.items() if ext == suffix), "audio/mpeg")
    if suffix not in set(ALLOWED_AUDIO_TYPES.values()):
        suffix = ALLOWED_AUDIO_TYPES[mime_type]
    payload = await file.read()
    if not payload:
        raise HTTPException(status_code=400, detail="音频文件为空")
    if len(payload) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="音频文件不能超过 80 MB")

    source_dir = deps.AUDIO_DIR / "sources"
    source_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid4().hex}{suffix}"
    stored_path = source_dir / stored_name
    stored_path.write_bytes(payload)
    article_id = str(uuid4())
    article_title = title.strip() or Path(original_name).stem or "播客音频"
    try:
        with deps.connect() as conn:
            conn.execute(
                """
                INSERT INTO reading_articles
                  (id,user_id,title,content,source_type,source_name,analysis_json,word_count,unique_word_count,known_percent,difficulty,topic,status,audio_path,audio_mime,audio_name,audio_size)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    article_id,
                    user_id,
                    article_title,
                    "",
                    "audio",
                    original_name,
                    json.dumps({}, ensure_ascii=False),
                    0,
                    0,
                    0,
                    "待转录",
                    article_title,
                    "transcribing",
                    stored_name,
                    mime_type,
                    original_name,
                    len(payload),
                ),
            )
        transcription_service.start(article_id)
    except Exception:
        stored_path.unlink(missing_ok=True)
        raise
    with deps.connect() as conn:
        return _article_detail(conn, article_id, user_id)


@router.get("/api/reading/articles/{article_id}/audio")
def article_audio(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        article = conn.execute(
            "SELECT audio_path,audio_mime,audio_name FROM reading_articles WHERE id=? AND user_id IS ?",
            (article_id, user_id),
        ).fetchone()
    if not article or not article["audio_path"]:
        raise HTTPException(status_code=404, detail="音频不存在")
    source_dir = (deps.AUDIO_DIR / "sources").resolve()
    file_path = (source_dir / Path(article["audio_path"]).name).resolve()
    if file_path.parent != source_dir or not file_path.exists():
        raise HTTPException(status_code=404, detail="音频不存在")
    return FileResponse(file_path, media_type=article["audio_mime"] or "audio/mpeg", filename=article["audio_name"] or file_path.name)


@router.post("/api/reading/import-url", status_code=201)
def import_url(payload: ReadingUrlImport, user_id: str | None = Depends(auth.optional_user)):
    try:
        result = reading_service.fetch_article(payload.url)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"文章导入失败：{exc}") from exc
    with deps.connect() as conn:
        return _save_article(conn, result["title"], result["content"], "url", payload.url, result["source_name"], user_id)


@router.get("/api/reading/articles/{article_id}")
def get_article(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        conn.execute("UPDATE reading_articles SET last_read_at = ? WHERE id = ? AND user_id IS ?", (now_iso(), article_id, user_id))
        return _article_detail(conn, article_id, user_id)


@router.post("/api/reading/articles/{article_id}/listening-practice")
def create_article_listening_practice(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        article = conn.execute(
            "SELECT id,source_type,audio_path,analysis_json FROM reading_articles WHERE id=? AND user_id IS ?",
            (article_id, user_id),
        ).fetchone()
        if not article:
            raise HTTPException(status_code=404, detail="文章不存在")
        if article["source_type"] != "audio" or not article["audio_path"]:
            raise HTTPException(status_code=400, detail="只有播客音频文章可以创建本篇听力练习")
        analysis = json.loads(article["analysis_json"] or "{}")
        sentences = [
            sentence
            for paragraph in analysis.get("paragraphs", [])
            for sentence in paragraph.get("sentences", [])
        ]
        total_weight = sum(max(int(sentence.get("word_count") or 0), 1) for sentence in sentences) or 1
        sentence_contexts: dict[str, dict] = {}
        offset = 0
        for sentence in sentences:
            weight = max(int(sentence.get("word_count") or 0), 1)
            sentence_contexts[sentence.get("id")] = {
                "source_article_id": article_id,
                "source_audio_url": f"/api/reading/articles/{article_id}/audio",
                "source_sentence": sentence.get("text"),
                "source_translation": sentence.get("translation"),
                "source_start_ratio": offset / total_weight,
                "source_end_ratio": (offset + weight) / total_weight,
            }
            offset += weight

        segment_contexts: dict[str, dict] = {}
        for sentence in sentences:
            context = sentence_contexts.get(sentence.get("id"), {})
            for segment in sentence.get("segments", []):
                item_id = segment.get("item_id")
                if item_id and item_id not in segment_contexts:
                    segment_contexts[item_id] = context

        tasks = []
        progressive = deps.progressive_practice_settings()
        for item_id, source_context in segment_contexts.items():
            item = row_to_dict(conn.execute(
                "SELECT * FROM learning_items WHERE id=? AND user_id IS ?", (item_id, user_id)
            ).fetchone())
            if not item or not practice_service.has_practice_meaning(item):
                continue
            scores = {
                row["skill"]: row["score"]
                for row in conn.execute("SELECT skill,score FROM item_skill_states WHERE item_id=?", (item_id,))
            }
            if not is_skill_unlocked("listening", scores, progressive):
                continue
            state = conn.execute(
                "SELECT * FROM item_skill_states WHERE item_id=? AND skill='listening'", (item_id,)
            ).fetchone()
            if state:
                tasks.append(practice_service.create_task(
                    conn, item, "listening", wordbook_service.word_book_match, source_context
                ))
        return {"tasks": tasks}


@router.delete("/api/reading/articles/{article_id}", status_code=204)
def delete_article(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        conn.execute("DELETE FROM reading_articles WHERE id = ? AND user_id IS ?", (article_id, user_id))


@router.post("/api/reading/articles/{article_id}/reanalyze")
def reanalyze(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        row = conn.execute("SELECT content,analysis_json FROM reading_articles WHERE id = ? AND user_id IS ?", (article_id, user_id)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="文章不存在")
        analysis = reading_service.merge_analysis_context(json.loads(row["analysis_json"] or "{}"), reading_service.analyze_article(conn, row["content"], user_id))
        metrics = analysis["metrics"]
        conn.execute("""UPDATE reading_articles SET analysis_json=?,word_count=?,unique_word_count=?,known_percent=?,difficulty=?,updated_at=CURRENT_TIMESTAMP WHERE id=?""",
                     (json.dumps(analysis, ensure_ascii=False), metrics["word_count"], metrics["unique_word_count"], metrics["known_percent"], metrics["difficulty"], article_id))
        return _article_detail(conn, article_id, user_id)


@router.get("/api/reading/articles/{article_id}/enrich/status")
def enrichment_status(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _article_detail(conn, article_id, user_id)
    try:
        return enrichment_service.status(article_id)
    except LookupError:
        raise HTTPException(status_code=404, detail="文章不存在")


@router.get("/api/reading/articles/{article_id}/transcription")
def transcription_status(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _article_detail(conn, article_id, user_id)
    try:
        return transcription_service.status(article_id)
    except LookupError:
        raise HTTPException(status_code=404, detail="文章不存在")


@router.post("/api/reading/articles/{article_id}/transcription/retry")
def retry_transcription(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        article = _article_detail(conn, article_id, user_id)
    if not article.get("audio_name"):
        raise HTTPException(status_code=400, detail="这不是音频文章")
    try:
        return transcription_service.start(article_id)
    except LookupError:
        raise HTTPException(status_code=404, detail="文章不存在")


@router.post("/api/reading/articles/{article_id}/enrich")
def enrich_article(article_id: str, payload: ReadingEnrichRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        _article_detail(conn, article_id, user_id)
    try:
        return enrichment_service.start(article_id, payload.include_examples)
    except LookupError:
        raise HTTPException(status_code=404, detail="文章不存在")


@router.post("/api/reading/articles/{article_id}/events")
def create_event(article_id: str, payload: ReadingEventCreate, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        if not conn.execute("SELECT 1 FROM reading_articles WHERE id=? AND user_id IS ?", (article_id, user_id)).fetchone():
            raise HTTPException(status_code=404, detail="文章不存在")
        persistence = SQLiteIntakePersistence()
        if payload.event_type == "unknown_word":
            intake = intake_learning_item(
                ItemCreate(
                    text=payload.lemma,
                    item_type="phrase" if " " in payload.lemma else "word",
                    meaning_zh=payload.meaning_zh or "待补充释义",
                    example_sentence=payload.sentence,
                    example_translation=payload.translation,
                    example_source_type="article",
                    example_source_id=article_id,
                    priority="core",
                    note="由语境阅读添加",
                ),
                user_id=user_id,
                source_type="reading",
                persistence=persistence,
                explicit_priority=False,
                explicit_import=True,
                allow_new_sense=False,
                append_distinct_example=True,
            )
            item = intake["item"]
            if intake["outcome"] != "skipped":
                personal_set_id = learning_sets_service.ensure_personal_set(conn, user_id)
                learning_sets_service.add_item_to_set(
                    conn,
                    set_id=personal_set_id,
                    user_id=user_id,
                    item=item,
                )
        else:
            item = persistence.find(payload.lemma, user_id)
        item_id = item["id"] if item else None
        conn.execute("INSERT INTO reading_events (id,user_id,article_id,item_id,token,lemma,sentence,event_type,metadata_json) VALUES (?,?,?,?,?,?,?,?,?)",
                     (str(uuid4()), user_id, article_id, item_id, payload.token, payload.lemma, payload.sentence, payload.event_type,
                      json.dumps({"meaning_zh": payload.meaning_zh, "translation": payload.translation}, ensure_ascii=False)))
        if item_id and payload.event_type in {"save_sense", "unknown_word"} and payload.meaning_zh:
            conn.execute("INSERT OR IGNORE INTO item_senses (id,item_id,meaning_zh,source_article_id,source_sentence) VALUES (?,?,?,?,?)",
                         (str(uuid4()), item_id, payload.meaning_zh, article_id, payload.sentence))
        if item_id and payload.event_type == "save_example" and payload.sentence:
            conn.execute(
                """INSERT OR IGNORE INTO item_examples
                   (id,item_id,sentence,translation,source_type,source_id,source_article_id)
                   VALUES (?,?,?,?,?,?,?)""",
                (str(uuid4()), item_id, payload.sentence, payload.translation, "article", article_id, article_id),
            )
        return {"item_id": item_id, "saved": True}


@router.post("/api/reading/articles/{article_id}/context-lookup")
def lookup_context(article_id: str, payload: ReadingContextLookupRequest, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        article = conn.execute("SELECT analysis_json FROM reading_articles WHERE id=? AND user_id IS ?", (article_id, user_id)).fetchone()
        if not article:
            raise HTTPException(status_code=404, detail="文章不存在")

    values, provider = agent_service.sensenova_article_contexts(
        [{"key": "current", "word": payload.token, "sentence": payload.sentence}],
        deps.load_env_file,
    )
    value = next((entry for entry in values if str(entry.get("key")) == "current"), None)
    meaning = str((value or {}).get("context_meaning_zh") or "").strip()
    if provider != "sensenova" or not meaning:
        raise HTTPException(status_code=503, detail="当前语境义项暂时不可用")

    with deps.connect() as conn:
        article = conn.execute("SELECT analysis_json FROM reading_articles WHERE id=? AND user_id IS ?", (article_id, user_id)).fetchone()
        analysis = json.loads(article["analysis_json"] or "{}")
        updated = False
        for paragraph in analysis.get("paragraphs", []):
            for sentence in paragraph.get("sentences", []):
                if sentence.get("text") != payload.sentence:
                    continue
                for segment in sentence.get("segments", []):
                    if segment.get("lemma") == payload.lemma and segment.get("text") == payload.token:
                        segment["context_meaning_zh"] = meaning
                        if value and value.get("sentence_translation"):
                            sentence["translation"] = str(value["sentence_translation"]).strip()
                        updated = True
                        break
                if updated:
                    break
            if updated:
                break
        if not updated:
            raise HTTPException(status_code=404, detail="文章中的词语位置不存在")
        conn.execute("UPDATE reading_articles SET analysis_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", (json.dumps(analysis, ensure_ascii=False), article_id))
        item = conn.execute("SELECT id FROM learning_items WHERE lower(text)=lower(?) AND user_id IS ? LIMIT 1", (payload.lemma, user_id)).fetchone()
        if item:
            conn.execute("INSERT OR IGNORE INTO item_senses (id,item_id,meaning_zh,source_article_id,source_sentence) VALUES (?,?,?,?,?)",
                         (str(uuid4()), item["id"], meaning, article_id, payload.sentence))
    return {"context_meaning_zh": meaning, "sentence_translation": (value or {}).get("sentence_translation"), "analysis": analysis}


@router.post("/api/reading/articles/{article_id}/complete")
def complete_article(article_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        if not conn.execute("SELECT 1 FROM reading_articles WHERE id=? AND user_id IS ?", (article_id, user_id)).fetchone():
            raise HTTPException(status_code=404, detail="文章不存在")
        conn.execute("UPDATE reading_articles SET status='completed', completed_at=? WHERE id=? AND user_id IS ?", (now_iso(), article_id, user_id))
        events = conn.execute("SELECT event_type,COUNT(*) count FROM reading_events WHERE article_id=? AND user_id IS ? GROUP BY event_type", (article_id, user_id)).fetchall()
        return {"summary": {row["event_type"]: row["count"] for row in events}}


@router.get("/api/reading/items/{item_id}/contexts")
def item_contexts(item_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        if not conn.execute("SELECT 1 FROM learning_items WHERE id=? AND user_id IS ?", (item_id, user_id)).fetchone():
            raise HTTPException(status_code=404, detail="学习项不存在")
        return {
            "senses": [dict(row) for row in conn.execute("SELECT * FROM item_senses WHERE item_id=? ORDER BY created_at DESC", (item_id,))],
            "examples": [dict(row) for row in conn.execute("SELECT * FROM item_examples WHERE item_id=? ORDER BY created_at DESC", (item_id,))],
        }


@router.post("/api/reading/explain")
def explain(payload: ReadingExplainRequest):
    return reading_service.explain_sentence(payload.sentence)


@router.get("/api/reading/recommendations")
def recommendations(user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        rows = conn.execute("SELECT id,title,known_percent,difficulty,word_count FROM reading_articles WHERE status!='completed' AND user_id IS ? ORDER BY known_percent DESC,last_read_at DESC LIMIT 5", (user_id,)).fetchall()
        return {"articles": [dict(row) for row in rows]}
