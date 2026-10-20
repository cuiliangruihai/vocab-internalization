"""Download human pronunciation recordings from Wikimedia Commons for terms
that have no cached audio yet.

The learning items contain many derived forms and proper nouns that the public
word books never covered, so the local pronunciation cache has gaps. This tool
searches Commons (Lingua Libre + Wiktionary recordings), resolves licenses,
downloads the audio and stores it in the same cache the app reads.

Resumable: terms are inserted as soon as their file is saved, so re-running
only searches what is still missing.

Usage::

    HTTPS_PROXY=http://127.0.0.1:7890 NO_PROXY=127.0.0.1,localhost \
        python -m tools.pronunciation_human_audio_complete --workers 4
"""

from __future__ import annotations

import argparse
import hashlib
import html
import re
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import uuid4
from urllib.parse import unquote, urlsplit

import httpx

from tools.learning_data import apply_profile_environment  # noqa: E402

apply_profile_environment()

from api import deps
from tools.pronunciation_cache_complete import candidate_terms, missing_terms

COMMONS_API = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
AUDIO_SUFFIXES = {".ogg", ".oga", ".wav", ".mp3", ".m4a", ".webm"}
METADATA_BATCH = 50
SEARCH_ATTEMPTS = 4
# Commons rate-limits bulk media downloads. Eight parallel download workers
# exhausted the retry budget on HTTP 429 and reported every term as
# `download_failed`, so the default stays low and retries back off further.
DEFAULT_WORKERS = 3
RETRY_BACKOFF_SECONDS = (5, 15, 40, 90, 180)

LOCK = threading.Lock()
STATS = {"searched": 0, "matched": 0, "downloaded": 0, "failed": 0}
START = time.monotonic()


def now_str() -> str:
    return datetime.now().strftime("%H:%M:%S")


def clean(value: str | None) -> str | None:
    if not value:
        return None
    value = re.sub(r"<[^>]+>", " ", value)
    value = re.sub(r"\s+", " ", html.unescape(value)).strip()
    return value or None


def media_suffix(url: str) -> str:
    suffix = Path(unquote(urlsplit(url).path)).suffix.lower()
    return ".ogg" if suffix in {".oga", ".opus"} else suffix


def english_title(title: str) -> bool:
    name = title.removeprefix("File:")
    return name.startswith("LL-Q1860 (eng)-") or bool(re.match(r"^En-[a-z]{2}-", name, re.IGNORECASE))


def search_titles(term: str) -> list[str]:
    """Return candidate Commons file titles for one English term."""
    escaped = re.escape(term).replace(r"\ ", " ")
    patterns = [
        rf"intitle:/LL-Q1860 \(eng\)-.*-{escaped}\.wav/i",
        rf"intitle:/LL-Q1860 \(eng\)-.*-{escaped} \([^)]*\)\.wav/i",
        rf"intitle:/En-[a-z][a-z]-{escaped}\.(ogg|oga|wav|mp3)/i",
    ]
    titles: list[str] = []
    for pattern in patterns:
        payload = api_get({
            "action": "query",
            "format": "json",
            "generator": "search",
            "gsrnamespace": 6,
            "gsrlimit": 5,
            "gsrsearch": pattern,
        })
        if payload is None:
            continue
        for page in (payload.get("query") or {}).get("pages", {}).values():
            title = page.get("title")
            if not isinstance(title, str):
                continue
            name = unquote(title)
            if not name.lower().endswith(tuple(AUDIO_SUFFIXES)):
                continue
            if not english_title(title):
                continue
            stem = re.sub(r"\.(ogg|oga|wav|mp3|m4a|webm)$", "", name, flags=re.IGNORECASE)
            if term.lower() not in stem.lower():
                continue
            titles.append(title)
    return sorted(set(titles))


def api_get(params: dict[str, Any]) -> dict[str, Any] | None:
    for attempt in range(SEARCH_ATTEMPTS):
        try:
            response = httpx.get(COMMONS_API, params=params, headers={"User-Agent": USER_AGENT}, timeout=30)
            if response.status_code in {429, 500, 502, 503, 504}:
                time.sleep(min(20, 2 ** (attempt + 1)))
                continue
            response.raise_for_status()
            return response.json()
        except (httpx.HTTPError, ValueError):
            time.sleep(min(20, 2 ** (attempt + 1)))
    return None


def resolve_metadata(titles: list[str]) -> dict[str, dict[str, Any]]:
    """Resolve file titles to download URLs plus license metadata."""
    resolved: dict[str, dict[str, Any]] = {}
    for start in range(0, len(titles), METADATA_BATCH):
        chunk = titles[start : start + METADATA_BATCH]
        payload = api_get({
            "action": "query",
            "format": "json",
            "prop": "imageinfo",
            "iiprop": "url|extmetadata|mime",
            "titles": "|".join(chunk),
        })
        if payload is None:
            continue
        for page in (payload.get("query") or {}).get("pages", {}).values():
            title = page.get("title")
            info = (page.get("imageinfo") or [None])[0]
            if not isinstance(title, str) or not isinstance(info, dict):
                continue
            url = info.get("url")
            if not isinstance(url, str) or media_suffix(url) not in AUDIO_SUFFIXES:
                continue
            ext = info.get("extmetadata") or {}
            filename = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
            variant = re.match(r"^En-([a-z]{2})-", filename, re.IGNORECASE)
            resolved[title] = {
                "url": url,
                "page_url": info.get("descriptionurl") or f"https://commons.wikimedia.org/wiki/{title.replace(' ', '_')}",
                "artist": clean((ext.get("Artist") or {}).get("value")),
                "license_name": clean((ext.get("LicenseShortName") or {}).get("value")),
                "license_url": clean((ext.get("LicenseUrl") or {}).get("value")),
                "accent": f"en-{variant.group(1).lower()}" if variant else "en",
            }
        time.sleep(0.5)
    return resolved


def download_one(term: str, info: dict[str, Any]) -> tuple[str, str, str | None]:
    url = info["url"]
    suffix = media_suffix(url)
    source_url = info["page_url"]
    audio_key = hashlib.sha256(f"{term}|wikimedia_commons|{source_url}".encode()).hexdigest()[:16]
    filename = f"{audio_key}{suffix}"
    dest = deps.PRONUNCIATION_AUDIO_DIR / filename
    if dest.exists() and dest.stat().st_size > 1000:
        return term, "cached", filename
    deps.PRONUNCIATION_AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    for attempt in range(len(RETRY_BACKOFF_SECONDS)):
        try:
            response = httpx.get(url, headers={"User-Agent": USER_AGENT}, follow_redirects=True, timeout=30)
            if response.status_code in {429, 500, 502, 503, 504}:
                time.sleep(RETRY_BACKOFF_SECONDS[attempt])
                continue
            if response.is_error:
                return term, f"http_{response.status_code}", None
            if len(response.content) < 1000:
                return term, "file_too_small", None
            temporary = dest.with_suffix(dest.suffix + ".tmp")
            temporary.write_bytes(response.content)
            temporary.replace(dest)
            return term, "downloaded", filename
        except httpx.HTTPError:
            time.sleep(RETRY_BACKOFF_SECONDS[attempt])
    return term, "download_failed", None


def save_assets(records: list[tuple[str, dict[str, Any], str]]) -> int:
    if not records:
        return 0
    conn = sqlite3.connect(deps.DB_PATH, timeout=30)
    inserted = 0
    try:
        for term, info, filename in records:
            source_url = info["page_url"]
            audio_key = hashlib.sha256(f"{term}|wikimedia_commons|{source_url}".encode()).hexdigest()[:16]
            cursor = conn.execute(
                """INSERT OR IGNORE INTO pronunciation_audio_assets
                   (id, normalized_text, text, provider, accent, speaker, phonetic,
                    license_name, license_url, source_url, audio_key, format, file_path)
                   VALUES (?, ?, ?, 'wikimedia_commons', ?, ?, NULL, ?, ?, ?, ?, ?, ?)""",
                (
                    str(uuid4()), term, term, info.get("accent") or "en", info.get("artist"),
                    info.get("license_name"), info.get("license_url"), source_url,
                    audio_key, Path(filename).suffix.lstrip("."), filename,
                ),
            )
            inserted += cursor.rowcount
        conn.commit()
    finally:
        conn.close()
    return inserted


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--workers",
        type=int,
        default=DEFAULT_WORKERS,
        help="Concurrent Commons requests. Downloads get HTTP 429 above ~4 workers.",
    )
    parser.add_argument("--limit", type=int, default=0, help="Maximum terms this run (0 = all missing).")
    parser.add_argument("--dry-run", action="store_true", help="Only search and report coverage; download nothing.")
    args = parser.parse_args()

    deps.load_env_file()
    audio_dir = deps.PRONUNCIATION_AUDIO_DIR
    with deps.connect() as conn:
        terms, _skipped = candidate_terms(conn, ("items",))
        missing = missing_terms(conn, terms, audio_dir)
    if args.limit > 0:
        missing = missing[: args.limit]

    total = len(missing)
    print(f"[{now_str()}] missing={total} workers={args.workers} dry_run={args.dry_run}", flush=True)
    if not total:
        return 0

    matched: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=args.workers, thread_name_prefix="commons-search") as pool:
        futures = {pool.submit(search_titles, term): term for term in missing}
        for future in as_completed(futures):
            term = futures[future]
            try:
                titles = future.result()
            except Exception as exc:  # noqa: BLE001 - per-term boundary
                titles = []
                print(f"[{now_str()}] search failed term={term!r} error={type(exc).__name__}: {exc}", flush=True)
            with LOCK:
                STATS["searched"] += 1
                if titles:
                    STATS["matched"] += 1
                    matched[term] = {"titles": titles}
                if STATS["searched"] % 100 == 0:
                    print(f"[{now_str()}] searched={STATS['searched']}/{total} matched={STATS['matched']}", flush=True)

    print(f"[{now_str()}] search done matched={len(matched)}/{total}", flush=True)
    if args.dry_run or not matched:
        return 0

    unique_titles = sorted({title for entry in matched.values() for title in entry["titles"]})
    metadata = resolve_metadata(unique_titles)
    plan: list[tuple[str, dict[str, Any]]] = []
    for term, entry in matched.items():
        info = next((metadata[t] for t in entry["titles"] if t in metadata), None)
        if info is not None:
            plan.append((term, info))
    print(f"[{now_str()}] resolved={len(plan)}/{len(matched)} terms, downloading…", flush=True)

    pending: list[tuple[str, dict[str, Any], str]] = []
    with ThreadPoolExecutor(max_workers=args.workers, thread_name_prefix="commons-audio") as pool:
        futures = {pool.submit(download_one, term, info): (term, info) for term, info in plan}
        for future in as_completed(futures):
            term, info = futures[future]
            try:
                _, status, filename = future.result()
            except Exception as exc:  # noqa: BLE001 - per-term boundary
                status, filename = type(exc).__name__, None
            with LOCK:
                STATS["downloaded"] += 1
                if status in {"downloaded", "cached"} and filename:
                    pending.append((term, info, filename))
                else:
                    STATS["failed"] += 1
                    print(f"[{now_str()}] download failed term={term!r} status={status}", flush=True)
            if len(pending) >= 100:
                save_assets(pending)
                pending.clear()
    save_assets(pending)

    elapsed = max(time.monotonic() - START, 0.001)
    print(
        f"[{now_str()}] done: matched={STATS['matched']} saved={STATS['downloaded'] - STATS['failed']} "
        f"failed={STATS['failed']} elapsed={elapsed / 60:.1f}min",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
