from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import time
from functools import lru_cache
from html import unescape
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote, unquote, urlsplit, urlunsplit
from uuid import uuid4

import httpx
from fastapi import HTTPException

from api.config import FREE_DICTIONARY_API_URL, WIKIMEDIA_COMMONS_API_URL
from api.utils import normalize_term, row_to_dict

PRONUNCIATION_LOOKUP_TIMEOUT_SECONDS = 8.0
PRONUNCIATION_DOWNLOAD_TIMEOUT_SECONDS = 10.0
PRONUNCIATION_DOWNLOAD_BUDGET_SECONDS = 12.0
MAX_SAVED_PRONUNCIATIONS = 2
MAX_UPLOADED_PRONUNCIATION_BYTES = 10 * 1024 * 1024
SUPPORTED_PRONUNCIATION_FORMATS = {"wav", "mp3", "ogg", "m4a", "webm"}
TTSGenerator = Callable[[str], tuple[bytes, str, str] | tuple[bytes, str, str, str]]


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
            timeout=PRONUNCIATION_LOOKUP_TIMEOUT_SECONDS,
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
            timeout=PRONUNCIATION_LOOKUP_TIMEOUT_SECONDS,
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


def _audio_format(audio_url: str, content_type: str | None = None) -> str:
    """Infer the audio container format from the URL suffix or content type."""
    suffix = urlsplit(audio_url).path.lower()
    for fmt in (".wav", ".mp3", ".ogg", ".m4a", ".webm"):
        if suffix.endswith(fmt):
            return fmt[1:]
    if content_type:
        main = content_type.split(";")[0].strip().lower()
        mapping = {
            "audio/wav": "wav",
            "audio/x-wav": "wav",
            "audio/mpeg": "mp3",
            "audio/mp3": "mp3",
            "audio/ogg": "ogg",
            "application/ogg": "ogg",
            "audio/mp4": "m4a",
            "audio/x-m4a": "m4a",
            "audio/webm": "webm",
        }
        if main in mapping:
            return mapping[main]
    return "mp3"


def download_audio_file(
    audio_url: str,
    timeout: float = PRONUNCIATION_DOWNLOAD_TIMEOUT_SECONDS,
) -> tuple[bytes, str]:
    """Download one human recording; return its bytes and inferred format."""
    response = httpx.get(
        audio_url,
        headers={"User-Agent": "VocabularyInternalization/1.0"},
        follow_redirects=True,
        timeout=timeout,
    )
    response.raise_for_status()
    if not response.content:
        raise HTTPException(status_code=502, detail="真人音频下载内容为空")
    return response.content, _audio_format(audio_url, response.headers.get("content-type"))


def _download_with_retry(
    audio_url: str,
    timeout: float = PRONUNCIATION_DOWNLOAD_TIMEOUT_SECONDS,
) -> tuple[bytes, str]:
    """Download with bounded backoff for Wikimedia rate limiting (429)."""
    deadline = time.monotonic() + timeout
    last_error: Exception | None = None
    for attempt in range(3):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            return download_audio_file(audio_url, timeout=remaining)
        except httpx.HTTPStatusError as exc:
            last_error = exc
            if exc.response.status_code == 429 and attempt < 2:
                time.sleep(min(3 * (attempt + 1), max(0, deadline - time.monotonic())))
                continue
            raise
        except httpx.RequestError as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(min(2 * (attempt + 1), max(0, deadline - time.monotonic())))
                continue
            raise
    if last_error is not None:
        raise last_error
    raise httpx.TimeoutException("真人音频下载超时")


def local_audio_url(file_name: str) -> str:
    return f"/api/pronunciation-audio/{file_name}"


@lru_cache(maxsize=4)
def _load_kaikki_audio_state(path: str, modified_ns: int) -> tuple[frozenset[str], dict[str, str]]:
    del modified_ns
    try:
        state = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return frozenset(), {}
    if not isinstance(state, dict):
        return frozenset(), {}
    replaced = state.get("replaced", [])
    urls = state.get("map", {})
    if not isinstance(replaced, list) or not isinstance(urls, dict):
        return frozenset(), {}
    return (
        frozenset(word for word in replaced if isinstance(word, str)),
        {word: url for word, url in urls.items() if isinstance(word, str) and isinstance(url, str)},
    )


def _wiktionary_source_page(audio_url: str) -> str:
    parts = urlsplit(audio_url)
    path_parts = [part for part in unquote(parts.path).split("/") if part]
    if "transcoded" in path_parts:
        original_index = path_parts.index("transcoded") + 3
        file_name = (
            path_parts[original_index]
            if original_index < len(path_parts)
            else path_parts[-1]
        )
    else:
        file_name = path_parts[-1] if path_parts else ""
    if parts.hostname and parts.hostname.endswith("wikimedia.org") and file_name:
        title = quote(file_name.replace(" ", "_"), safe="()'._-")
        return f"https://commons.wikimedia.org/wiki/File:{title}"
    return audio_url


def _import_legacy_wiktionary_audio(
    conn: sqlite3.Connection,
    term: str,
    legacy_audio_dir: Path,
    pronunciation_audio_dir: Path,
    state_path: Path,
) -> bool:
    existing = conn.execute(
        "SELECT 1 FROM pronunciation_audio_assets WHERE normalized_text = ? LIMIT 1",
        (term,),
    ).fetchone()
    if existing:
        return False
    try:
        modified_ns = state_path.stat().st_mtime_ns
    except OSError:
        return False
    replaced, urls = _load_kaikki_audio_state(str(state_path), modified_ns)
    audio_url = urls.get(term)
    if term not in replaced:
        return False

    legacy_asset = conn.execute(
        """SELECT file_path FROM word_book_audio_assets
           WHERE normalized_text = ? AND provider = 'mimo' AND format = 'wav'
           ORDER BY created_at ASC LIMIT 1""",
        (term,),
    ).fetchone()
    if not legacy_asset:
        return False

    source_file = legacy_audio_dir / Path(legacy_asset["file_path"]).name
    if not source_file.is_file() or source_file.stat().st_size == 0:
        return False

    provider = "kaikki_wiktionary"
    source_url = _wiktionary_source_page(audio_url) if audio_url else None
    source_identity = source_url or "legacy-local-cache"
    audio_key = hashlib.sha256(f"{term}|{provider}|{source_identity}".encode("utf-8")).hexdigest()[:16]
    file_name = f"{audio_key}.wav"
    pronunciation_audio_dir.mkdir(parents=True, exist_ok=True)
    destination = pronunciation_audio_dir / file_name
    if not destination.is_file() or destination.stat().st_size == 0:
        temporary = destination.with_name(f".{file_name}.{uuid4().hex}.tmp")
        try:
            shutil.copyfile(source_file, temporary)
            temporary.replace(destination)
        except OSError:
            temporary.unlink(missing_ok=True)
            return False

    conn.execute(
        """INSERT OR IGNORE INTO pronunciation_audio_assets
           (id, normalized_text, text, provider, accent, speaker, phonetic,
            license_name, license_url, source_url, audio_key, format, file_path)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, 'wav', ?)""",
        (str(uuid4()), term, term, provider, "真人录音", source_url, audio_key, file_name),
    )
    return True


def save_uploaded_pronunciation(
    conn: sqlite3.Connection,
    *,
    text: str,
    provider: str,
    audio_bytes: bytes,
    file_name: str,
    content_type: str | None,
    accent: str,
    speaker: str | None,
    phonetic: str | None,
    license_name: str | None,
    license_url: str | None,
    source_url: str | None,
    audio_dir: Path,
) -> dict[str, Any]:
    """Persist a recording fetched by the browser from an approved source.

    Browser playback can work even when a server-side download is rate-limited.
    This path lets the browser hand the already-fetched bytes back to the local
    app so the recording can still be cached and reused later.
    """
    term = normalize_term(text)
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", term):
        raise HTTPException(status_code=400, detail="请输入英文单词或短语")
    if provider not in {"lingua_libre", "free_dictionary"}:
        raise HTTPException(status_code=400, detail="不支持的真人发音来源")
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="上传的真人音频为空")
    if len(audio_bytes) > MAX_UPLOADED_PRONUNCIATION_BYTES:
        raise HTTPException(status_code=413, detail="真人音频文件过大")

    fmt = _audio_format(file_name, content_type)
    if fmt not in SUPPORTED_PRONUNCIATION_FORMATS:
        raise HTTPException(status_code=400, detail="不支持的音频格式")

    source_key = source_url or file_name or "browser-upload"
    audio_key = hashlib.sha256(
        f"{term}|{provider}|{source_key}|{hashlib.sha256(audio_bytes).hexdigest()}".encode("utf-8")
    ).hexdigest()[:16]
    saved_name = f"{audio_key}.{fmt}"
    audio_dir.mkdir(parents=True, exist_ok=True)
    (audio_dir / saved_name).write_bytes(audio_bytes)
    conn.execute(
        """
        INSERT OR IGNORE INTO pronunciation_audio_assets
          (id, normalized_text, text, provider, accent, speaker, phonetic,
           license_name, license_url, source_url, audio_key, format, file_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            str(uuid4()),
            term,
            term,
            provider,
            accent or "真人录音",
            speaker,
            phonetic,
            license_name,
            license_url,
            source_url,
            audio_key,
            fmt,
            saved_name,
        ),
    )
    saved = saved_pronunciations(conn, term, audio_dir)
    if not saved["phonetics"]:
        raise HTTPException(status_code=500, detail="真人音频缓存失败")
    return saved


def saved_pronunciations(
    conn: sqlite3.Connection,
    text: str,
    audio_dir: Path,
    *,
    legacy_audio_dir: Path | None = None,
    legacy_state_path: Path | None = None,
) -> dict[str, Any]:
    """Return locally saved pronunciations for one term, or an empty result.

    This is the persistent store the frontend reads on every card open. A
    matching Wiktionary recording in the old word-book cache is imported once
    before returning, so later playback does not need another lookup.
    """
    term = normalize_term(text)
    if legacy_audio_dir is not None and legacy_state_path is not None:
        _import_legacy_wiktionary_audio(
            conn, term, legacy_audio_dir, audio_dir, legacy_state_path
        )
    rows = conn.execute(
        """
        SELECT * FROM pronunciation_audio_assets
        WHERE normalized_text = ?
        ORDER BY created_at ASC, id ASC
        """,
        (term,),
    ).fetchall()
    phonetics: list[dict[str, Any]] = []
    provider = ""
    source_urls: list[str] = []
    for row in rows:
        asset = row_to_dict(row)
        if not asset:
            continue
        file_path = audio_dir / Path(asset["file_path"]).name
        if not file_path.exists():
            continue
        phonetics.append({
            "audio_url": local_audio_url(file_path.name),
            "phonetic": asset["phonetic"],
            "accent": asset["accent"],
            "source_url": asset["source_url"],
            "license_name": asset["license_name"],
            "license_url": asset["license_url"],
            "speaker": asset["speaker"],
            "saved": True,
        })
        provider = provider or asset["provider"]
        if asset["source_url"] and asset["source_url"] not in source_urls:
            source_urls.append(asset["source_url"])
    return {
        "provider": provider,
        "word": term,
        "phonetics": phonetics,
        "source_urls": source_urls,
        "saved": True,
    }


def _save_gemini_tts_pronunciation(
    conn: sqlite3.Connection,
    text: str,
    audio_dir: Path,
    tts_generator: TTSGenerator,
    provider_name: str = "gemini_tts",
) -> dict[str, Any]:
    term = normalize_term(text)
    gen_result = tts_generator(term)
    if len(gen_result) == 4:
        audio_bytes, model, voice, fmt = gen_result  # type: ignore[misc]
    else:
        audio_bytes, model, voice = gen_result  # type: ignore[misc]
        fmt = "wav"

    if fmt == "wav":
        if not audio_bytes.startswith(b"RIFF") or audio_bytes[8:12] != b"WAVE":
            raise HTTPException(status_code=502, detail="TTS 返回的内容不是 WAV 音频")
    elif fmt == "mp3":
        if not audio_bytes:
            raise HTTPException(status_code=502, detail="TTS 返回了空音频数据")

    content_hash = hashlib.sha256(audio_bytes).hexdigest()
    audio_key = hashlib.sha256(
        f"{term}|{provider_name}|{model}|{voice}|{content_hash}".encode("utf-8")
    ).hexdigest()[:16]
    file_name = f"{audio_key}.{fmt}"
    audio_dir.mkdir(parents=True, exist_ok=True)
    destination = audio_dir / file_name
    if not destination.is_file() or destination.stat().st_size == 0:
        temporary = destination.with_name(f".{file_name}.{uuid4().hex}.tmp")
        try:
            temporary.write_bytes(audio_bytes)
            temporary.replace(destination)
        except OSError:
            temporary.unlink(missing_ok=True)
            raise

    label_provider = f"ElevenLabs TTS · {model}" if provider_name == "elevenlabs_tts" else f"Gemini 3.8 Flash TTS · {model}"
    conn.execute(
        """
        INSERT OR IGNORE INTO pronunciation_audio_assets
          (id, normalized_text, text, provider, accent, speaker, phonetic,
           license_name, license_url, source_url, audio_key, format, file_path)
        VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)
        """,
        (
            str(uuid4()),
            term,
            term,
            label_provider,
            voice,
            audio_key,
            fmt,
            file_name,
        ),
    )
    return saved_pronunciations(conn, term, audio_dir)


def ensure_pronunciation(
    conn: sqlite3.Connection,
    text: str,
    audio_dir: Path,
    *,
    legacy_audio_dir: Path | None = None,
    legacy_state_path: Path | None = None,
    tts_generator: TTSGenerator | None = None,
    provider_name: str = "gemini_tts",
) -> dict[str, Any]:
    """Return saved audio, generating TTS for enabled cache misses.

    Local recordings are preferred. When TTS is enabled, missing terms are
    generated and cached directly; without TTS, external human sources remain
    the fallback.
    """
    existing = saved_pronunciations(
        conn,
        text,
        audio_dir,
        legacy_audio_dir=legacy_audio_dir,
        legacy_state_path=legacy_state_path,
    )
    if existing["phonetics"]:
        return existing
    if tts_generator:
        return _save_gemini_tts_pronunciation(conn, text, audio_dir, tts_generator, provider_name=provider_name)

    result = lookup_pronunciation(text)
    if not result["phonetics"]:
        return result

    term = normalize_term(text)
    saved_entries: list[dict[str, Any]] = []
    download_deadline = time.monotonic() + PRONUNCIATION_DOWNLOAD_BUDGET_SECONDS
    for index, entry in enumerate(result["phonetics"][:MAX_SAVED_PRONUNCIATIONS]):
        remaining = download_deadline - time.monotonic()
        if remaining <= 0:
            break
        if index > 0:
            time.sleep(min(0.6, remaining))
        try:
            audio_bytes, fmt = _download_with_retry(entry["audio_url"], timeout=remaining)
        except (httpx.RequestError, httpx.HTTPStatusError, HTTPException):
            continue
        audio_dir.mkdir(parents=True, exist_ok=True)
        key_source = entry.get("source_url") or entry["audio_url"]
        audio_key = hashlib.sha256(f"{term}|{result['provider']}|{key_source}".encode("utf-8")).hexdigest()[:16]
        file_name = f"{audio_key}.{fmt}"
        (audio_dir / file_name).write_bytes(audio_bytes)
        asset_id = str(uuid4())
        conn.execute(
            """
            INSERT OR IGNORE INTO pronunciation_audio_assets
              (id, normalized_text, text, provider, accent, speaker, phonetic,
               license_name, license_url, source_url, audio_key, format, file_path)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                asset_id,
                term,
                result["word"],
                result["provider"],
                entry.get("accent"),
                entry.get("speaker"),
                entry.get("phonetic"),
                entry.get("license_name"),
                entry.get("license_url"),
                entry.get("source_url"),
                audio_key,
                fmt,
                file_name,
            ),
        )
        saved_entries.append({
            "audio_url": local_audio_url(file_name),
            "phonetic": entry.get("phonetic"),
            "accent": entry.get("accent"),
            "source_url": entry.get("source_url"),
            "license_name": entry.get("license_name"),
            "license_url": entry.get("license_url"),
            "speaker": entry.get("speaker"),
            "saved": True,
        })

    if not saved_entries:
        # Preserve the remote URLs when Gemini TTS is disabled.
        return result

    return {
        "provider": result["provider"],
        "word": result["word"],
        "phonetics": saved_entries,
        "source_urls": result["source_urls"],
        "saved": True,
    }
