from __future__ import annotations

import re
from typing import Literal

import anyio
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator

from api import deps
from api.request_diagnostics import collect_request_phases
from api.routers import auth
from api.services import browser_reading as browser_reading_service
from api.services import learning_progress as learning_progress_service
from api.services import items as items_service
from api.utils import normalize_term

router = APIRouter()
# Apple serializes translations. Waiting for it must not consume the shared
# workers used by local lookups and learning actions.
_translation_workers = anyio.CapacityLimiter(1)


class BrowserTermLookup(BaseModel):
    text: str = Field(min_length=1, max_length=200)

    @field_validator("text")
    @classmethod
    def validate_term(cls, value: str) -> str:
        term = normalize_term(value)
        if not re.fullmatch(r"[a-z]+(?:[ '-][a-z]+)*", term):
            raise ValueError("请输入英文单词或短语")
        return term


class BrowserLinkSpan(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9_-]{1,40}$")
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    text: str = Field(min_length=1, max_length=500)


class BrowserSentenceTranslation(BaseModel):
    text: str = Field(min_length=1, max_length=1800)
    source_language: Literal["auto", "en", "zh"] = "auto"
    links: list[BrowserLinkSpan] = Field(default_factory=list, max_length=20)

    @field_validator("text")
    @classmethod
    def trim_sentence(cls, value: str) -> str:
        if not value:
            raise ValueError("句子不能为空")
        if not value.strip():
            raise ValueError("句子不能为空")
        return value

    @model_validator(mode="after")
    def validate_link_spans(self):
        seen: set[str] = set()
        previous_end = 0
        text_utf16 = self.text.encode("utf-16-le")
        for link in self.links:
            start = link.start * 2
            end = link.end * 2
            try:
                matched_text = text_utf16[start:end].decode("utf-16-le")
            except UnicodeDecodeError:
                matched_text = ""
            if (
                link.id in seen
                or link.start < previous_end
                or end > len(text_utf16)
                or matched_text != link.text
            ):
                raise ValueError("链接文字范围与句子不匹配")
            seen.add(link.id)
            previous_end = link.end
        return self


@router.get("/api/browser-reading/profile")
def local_profile(user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        return browser_reading_service.local_profile(conn, user_id)


@router.post("/api/browser-reading/lookup")
def lookup_term(payload: BrowserTermLookup, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        return browser_reading_service.lookup_term(conn, payload.text, user_id)


@router.post("/api/browser-reading/translate")
async def translate_sentence(
    payload: BrowserSentenceTranslation,
    user_id: str | None = Depends(auth.optional_user),
):
    def translate():
        with deps.connect() as conn:
            return browser_reading_service.translate_sentence(
                conn,
                payload.text,
                user_id,
                payload.source_language,
                [link.model_dump() for link in payload.links],
            )
    try:
        with collect_request_phases("browser_reading_translate"):
            return await anyio.to_thread.run_sync(translate, limiter=_translation_workers)
    except browser_reading_service.TranslationUnavailable:
        raise HTTPException(status_code=503, detail="翻译服务暂不可用，请稍后重试")


@router.post("/api/browser-reading/items/{item_id}/recognize")
def recognize_item(item_id: str, user_id: str | None = Depends(auth.optional_user)):
    with deps.connect() as conn:
        result = learning_progress_service.record_wordbook_recognition(conn, item_id, user_id)
        if result is None:
            raise HTTPException(status_code=404, detail="学习项不存在")
        scores = items_service.get_skill_scores(conn, item_id)
    reading_score = scores.get("reading", 0)
    return {
        "item_id": item_id,
        "reading_score": reading_score,
        "state": browser_reading_service.reading_state(reading_score),
        "skills": scores,
    }
