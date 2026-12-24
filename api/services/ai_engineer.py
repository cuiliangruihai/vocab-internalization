"""Import public AI Engineer talk captions into the local video library."""
from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid5

import httpx

from api import deps
from api.utils import now_iso

MAX_PAGE_BYTES = 2 * 1024 * 1024
_HOSTS = {"ai.engineer", "www.ai.engineer", "github-main-preview.ai.engineer"}
_TALK_PATH = re.compile(r"/talks/([A-Za-z0-9_-]{11})-[a-z0-9][a-z0-9-]*/?")
_VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_SLUG = re.compile(r"[a-z0-9][a-z0-9-]*")


@dataclass(frozen=True)
class Talk:
    video_id: str
    slug: str
    title: str
    duration_ms: float
    source_url: str


class _NextDataParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.parts: list[str] = []
        self.active = False
        self.matches = 0

    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("id") == "__NEXT_DATA__":
            self.active = True
            self.matches += 1

    def handle_endtag(self, tag):
        if tag == "script":
            self.active = False

    def handle_data(self, data):
        if self.active:
            self.parts.append(data)


def parse_talk_url(url: str) -> tuple[str, str]:
    try:
        parsed = urlsplit(url)
        valid_authority = (
            parsed.scheme == "https" and parsed.hostname in _HOSTS
            and parsed.port in {None, 443} and parsed.username is None and parsed.password is None
        )
    except ValueError as error:
        raise ValueError("请使用 AI Engineer 演讲页面的 HTTPS 地址") from error
    match = _TALK_PATH.fullmatch(parsed.path)
    if not valid_authority or match is None:
        raise ValueError("请使用 AI Engineer 演讲页面的 HTTPS 地址")
    return parsed.hostname, match[1]


def _milliseconds(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def parse_talk_page(page_html: str, url: str) -> Talk:
    host, expected_video_id = parse_talk_url(url)
    if len(page_html.encode("utf-8")) > MAX_PAGE_BYTES:
        raise ValueError("演讲页面不能超过 2 MB")
    parser = _NextDataParser()
    parser.feed(page_html)
    try:
        payload = json.loads("".join(parser.parts))
        talk = payload["props"]["pageProps"]["model"]["talk"]
    except (ValueError, KeyError, TypeError) as error:
        raise ValueError("没有读到 AI Engineer 演讲资料，请检查页面地址") from error
    if parser.matches != 1 or not isinstance(talk, dict):
        raise ValueError("没有读到 AI Engineer 演讲资料，请检查页面地址")
    video_id, slug, title = talk.get("videoId"), talk.get("slug"), talk.get("title")
    if (
        not isinstance(video_id, str) or not _VIDEO_ID.fullmatch(video_id) or video_id != expected_video_id
        or not isinstance(slug, str) or not _SLUG.fullmatch(slug)
        or not isinstance(title, str) or not title.strip() or len(title.strip()) > 200
    ):
        raise ValueError("演讲编号或标题与页面地址不匹配")
    duration_ms = talk.get("durationMs")
    if not _milliseconds(duration_ms) or duration_ms <= 0:
        raise ValueError("演讲缺少有效时长，暂时无法定位最后一条字幕")
    return Talk(video_id, slug, title.strip(), float(duration_ms), f"https://{host}/talks/{video_id}-{slug}")


def parse_transcript(payload: Any, duration_ms: float) -> list[dict[str, Any]]:
    if not isinstance(payload, list) or not payload:
        raise ValueError("这场演讲暂时没有可导入的公开字幕")
    sentences = []
    for index, entry in enumerate(payload):
        if not isinstance(entry, dict):
            raise ValueError("演讲字幕格式无效，请稍后重试")
        start, text = entry.get("startMs"), entry.get("text")
        next_entry = payload[index + 1] if index + 1 < len(payload) else None
        end = next_entry.get("startMs") if isinstance(next_entry, dict) else duration_ms
        if (
            not _milliseconds(start) or not _milliseconds(end) or start < 0 or end <= start or end > duration_ms
            or not isinstance(text, str) or not text.strip()
        ):
            raise ValueError("演讲字幕的文字或时间码无效，请稍后重试")
        sentences.append({"id": f"ai-engineer-{index + 1}", "text": text.strip(), "start": start / 1000, "end": end / 1000})
    return sentences


async def _fetch(client: httpx.AsyncClient, url: str, *, params=None) -> httpx.Response:
    try:
        response = await client.get(url, params=params, follow_redirects=False)
        response.raise_for_status()
    except httpx.HTTPError as error:
        raise ValueError("暂时无法读取 AI Engineer 演讲资料，请检查网络后重试") from error
    if len(response.content) > MAX_PAGE_BYTES:
        raise ValueError("演讲资料不能超过 2 MB")
    return response


def _existing_talk(owner_scope: str, video_id: str) -> dict[str, Any] | None:
    with deps.connect() as conn:
        row = conn.execute(
            """SELECT * FROM video_library_files
               WHERE owner_scope=? AND source_type='ai-engineer' AND external_video_id=?""",
            (owner_scope, video_id),
        ).fetchone()
    return dict(row) if row else None


async def import_talk(url: str, user_id: str | None, page_html: str | None = None) -> tuple[dict[str, Any], bool]:
    host, video_id = parse_talk_url(url)
    owner_scope = user_id or "anonymous"
    existing = _existing_talk(owner_scope, video_id)
    if existing:
        return existing, True
    async with httpx.AsyncClient(timeout=20, follow_redirects=False) as client:
        if page_html is None:
            page = await _fetch(client, url.split("#", 1)[0])
            page_html = page.text
        talk = parse_talk_page(page_html, url)
        response = await _fetch(client, f"https://{host}/api/data/transcript", params={"slug": talk.slug, "format": "json"})
        try:
            payload = response.json()
        except ValueError as error:
            raise ValueError("演讲字幕格式无效，请稍后重试") from error
        sentences = parse_transcript(payload, talk.duration_ms)
    clip_id = str(uuid5(NAMESPACE_URL, f"learn-english-ai-engineer:{owner_scope}:{video_id}"))
    now = now_iso()
    with deps.connect() as conn:
        result = conn.execute(
            """INSERT INTO video_library_files
                 (id,owner_scope,title,file_name,mime_type,size,sentences_json,transcription_status,
                  source_type,source_url,external_video_id,duration_seconds,created_at,updated_at)
               VALUES (?,?,?,'','',0,?,'completed','ai-engineer',?,?,?,?,?)
               ON CONFLICT(owner_scope,id) DO NOTHING""",
            (clip_id, owner_scope, talk.title, json.dumps(sentences, ensure_ascii=False), talk.source_url,
             talk.video_id, talk.duration_ms / 1000, now, now),
        )
        row = conn.execute("SELECT * FROM video_library_files WHERE owner_scope=? AND id=?", (owner_scope, clip_id)).fetchone()
        if row["source_type"] != "ai-engineer" or row["external_video_id"] != video_id:
            raise ValueError("演讲资料编号已被使用，请重新导入")
        return dict(row), result.rowcount == 0
