from __future__ import annotations

import re
from html import unescape
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

import httpx
from fastapi import HTTPException

from api.config import FREE_DICTIONARY_API_URL, WIKIMEDIA_COMMONS_API_URL
from api.utils import normalize_term


def _accent_for(audio_url: str) -> str:
    value = audio_url.lower()
    if re.search(r"(?:-|_)us(?:[_./-]|$)", value):
        return "美式"
    if re.search(r"(?:-|_)(?:uk|gb)(?:[_./-]|$)", value):
        return "英式"
    if re.search(r"(?:-|_)au(?:[_./-]|$)", value):
        return "澳式"
    return "其他"


def _license_info(value: Any) -> tuple[str | None, str | None]:
    if not isinstance(value, dict):
        return None, None
    name = value.get("name") if isinstance(value.get("name"), str) else None
    url = value.get("url") if isinstance(value.get("url"), str) else None
    return name, url


def _metadata_text(metadata: Any, key: str) -> str | None:
    if not isinstance(metadata, dict):
        return None
    value = metadata.get(key)
    if isinstance(value, dict):
        value = value.get("value")
    if not isinstance(value, str) or not value.strip():
        return None
    text = re.sub(r"<[^>]+>", " ", unescape(value))
    text = re.sub(r"\s+", " ", text).strip()
    return text or None


def _speaker_from_metadata(metadata: Any) -> str | None:
    artist = _metadata_text(metadata, "Artist")
    if not artist:
        return None
    match = re.search(r"Speaker:\s*(.+?)(?:\s+Recorder:|$)", artist, re.IGNORECASE)
    return (match.group(1).strip() if match else artist) or None


def lookup_lingua_libre(text: str) -> dict[str, Any]:
    """Find an English Lingua Libre recording mirrored on Wikimedia Commons."""
    term = normalize_term(text)
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", term):
        raise HTTPException(status_code=400, detail="请输入英文单词或短语")

    try:
        response = httpx.get(
            WIKIMEDIA_COMMONS_API_URL,
            params={
                "action": "query",
                "format": "json",
                "generator": "search",
                "gsrnamespace": 6,
                "gsrlimit": 8,
                "gsrsearch": f"intitle:/LL-Q1860 \\(eng\\)-.*-{re.escape(term)}\\.wav/",
                "prop": "imageinfo",
                "iiprop": "url|extmetadata",
            },
            headers={"User-Agent": "VocabularyInternalization/1.0"},
            follow_redirects=True,
            timeout=5,
        )
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail="Wikimedia 真人发音服务暂时不可用") from exc
    try:
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPStatusError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="Wikimedia 真人发音服务返回异常") from exc

    phonetics: list[dict[str, str | None]] = []
    pages = payload.get("query", {}).get("pages", {}) if isinstance(payload, dict) else {}
    if isinstance(pages, dict):
        for page in pages.values():
            if not isinstance(page, dict):
                continue
            imageinfo = page.get("imageinfo")
            if not isinstance(imageinfo, list) or not imageinfo or not isinstance(imageinfo[0], dict):
                continue
            info = imageinfo[0]
            audio_url = info.get("url")
            if not isinstance(audio_url, str):
                continue
            audio_parts = urlsplit(audio_url)
            if not audio_parts.path.lower().endswith((".wav", ".mp3", ".ogg")):
                continue
            audio_url = urlunsplit((audio_parts.scheme, audio_parts.netloc, audio_parts.path, "", ""))
            metadata = info.get("extmetadata")
            phonetics.append({
                "audio_url": audio_url,
                "phonetic": None,
                "accent": "真人录音",
                "source_url": info.get("descriptionurl") if isinstance(info.get("descriptionurl"), str) else None,
                "license_name": _metadata_text(metadata, "LicenseShortName") or _metadata_text(metadata, "License"),
                "license_url": _metadata_text(metadata, "LicenseUrl"),
                "speaker": _speaker_from_metadata(metadata),
            })

    return {
        "provider": "lingua_libre",
        "word": term,
        "phonetics": phonetics,
        "source_urls": [entry["source_url"] for entry in phonetics if entry["source_url"]],
    }


def lookup_free_dictionary(text: str) -> dict[str, Any]:
    term = normalize_term(text)
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", term):
        raise HTTPException(status_code=400, detail="请输入英文单词或短语")

    url = f"{FREE_DICTIONARY_API_URL.rstrip('/')}/{quote(term, safe='')}"
    try:
        response = httpx.get(
            url,
            headers={"User-Agent": "VocabularyInternalization/1.0"},
            follow_redirects=True,
            timeout=5,
        )
    except httpx.RequestError as exc:
        raise HTTPException(status_code=502, detail="真人发音服务暂时不可用，请稍后重试") from exc

    if response.status_code == 404:
        return {"provider": "free_dictionary", "word": term, "phonetics": [], "source_urls": []}
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=502, detail="真人发音服务返回异常") from exc
    try:
        entries = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=502, detail="真人发音服务返回格式异常") from exc
    if not isinstance(entries, list):
        raise HTTPException(status_code=502, detail="真人发音服务返回格式异常")

    phonetics: list[dict[str, str | None]] = []
    seen_audio: set[str] = set()
    source_urls: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        entry_license_name, entry_license_url = _license_info(entry.get("license"))
        for source_url in entry.get("sourceUrls") or []:
            if isinstance(source_url, str) and source_url and source_url not in source_urls:
                source_urls.append(source_url)
        for raw_phonetic in entry.get("phonetics") or []:
            if not isinstance(raw_phonetic, dict):
                continue
            audio_url = raw_phonetic.get("audio")
            if not isinstance(audio_url, str) or not audio_url or audio_url in seen_audio:
                continue
            if audio_url.startswith("//"):
                audio_url = f"https:{audio_url}"
            license_name, license_url = _license_info(raw_phonetic.get("license"))
            phonetics.append({
                "audio_url": audio_url,
                "phonetic": raw_phonetic.get("text") if isinstance(raw_phonetic.get("text"), str) else None,
                "accent": _accent_for(audio_url),
                "source_url": raw_phonetic.get("sourceUrl") if isinstance(raw_phonetic.get("sourceUrl"), str) else None,
                "license_name": license_name or entry_license_name,
                "license_url": license_url or entry_license_url,
            })
            seen_audio.add(audio_url)

    return {
        "provider": "free_dictionary",
        "word": term,
        "phonetics": phonetics,
        "source_urls": source_urls,
    }


def lookup_pronunciation(text: str) -> dict[str, Any]:
    """Use open human recordings first, then fall back to the dictionary API."""
    empty_result: dict[str, Any] | None = None
    failures = 0
    for lookup in (lookup_lingua_libre, lookup_free_dictionary):
        try:
            result = lookup(text)
            if result["phonetics"]:
                return result
            empty_result = result
        except HTTPException as exc:
            if exc.status_code == 400:
                raise
            failures += 1
    if empty_result is not None and failures == 0:
        return empty_result
    if failures:
        raise HTTPException(status_code=502, detail="真人发音源均不可用，请检查网络后重试")
    raise HTTPException(status_code=502, detail="真人发音查询失败，请重试")
