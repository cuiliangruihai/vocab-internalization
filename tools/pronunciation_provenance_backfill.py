"""Backfill provenance metadata for cached pronunciation recordings.

The bulk importers store what the source reported at download time. Some
Commons files carry a "Public domain" license without a license URL, and the
legacy Kaikki import never recorded a license or a speaker at all. This tool
re-reads the metadata from the source and fills the missing fields so every
cached recording can be traced back to its origin.

Usage::

    python -m tools.pronunciation_provenance_backfill
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import unquote

import httpx

from api import deps

COMMONS_API = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
PUBLIC_DOMAIN_LINKS = {
    "pd": "https://creativecommons.org/publicdomain/mark/1.0/",
    "public domain": "https://creativecommons.org/publicdomain/mark/1.0/",
    "pd-self": "https://creativecommons.org/publicdomain/mark/1.0/",
    "cc0": "https://creativecommons.org/publicdomain/zero/1.0/",
}
METADATA_BATCH = 50
# Commons marks some files as "Files with no machine-readable author". The
# attribution does not exist upstream, so record that fact instead of leaving
# the field blank.
UNATTRIBUTED_SPEAKER = "未署名（源站无作者信息）"


def clean(value: str | None) -> str | None:
    if not value:
        return None
    import html
    import re

    text = re.sub(r"<[^>]+>", " ", value)
    text = re.sub(r"\s+", " ", html.unescape(text)).strip()
    return text or None


def license_link(ext: dict) -> str | None:
    """Return a license URL, falling back to the public-domain mark."""
    url = clean((ext.get("LicenseUrl") or {}).get("value"))
    if url:
        return url
    short_name = (clean((ext.get("LicenseShortName") or {}).get("value")) or "").lower()
    code = (clean((ext.get("License") or {}).get("value")) or "").lower()
    for key in (short_name, code):
        if key in PUBLIC_DOMAIN_LINKS:
            return PUBLIC_DOMAIN_LINKS[key]
    return None


def fetch_metadata(titles: list[str]) -> dict[str, dict]:
    """Resolve Commons file titles to artist and license metadata."""
    resolved: dict[str, dict] = {}
    for start in range(0, len(titles), METADATA_BATCH):
        chunk = titles[start : start + METADATA_BATCH]
        for attempt in range(4):
            try:
                response = httpx.get(
                    COMMONS_API,
                    params={
                        "action": "query",
                        "format": "json",
                        "prop": "imageinfo",
                        "iiprop": "url|extmetadata",
                        "titles": "|".join(chunk),
                    },
                    headers={"User-Agent": USER_AGENT},
                    timeout=30,
                )
                if response.status_code in {429, 500, 502, 503, 504}:
                    time.sleep(min(20, 2 ** (attempt + 1)))
                    continue
                response.raise_for_status()
                payload = response.json()
                break
            except httpx.HTTPError:
                time.sleep(min(20, 2 ** (attempt + 1)))
        else:
            continue
        pages = (payload.get("query") or {}).get("pages", {})
        for page in pages.values():
            title = page.get("title")
            info = (page.get("imageinfo") or [None])[0]
            if not isinstance(title, str) or not isinstance(info, dict):
                continue
            ext = info.get("extmetadata") or {}
            resolved[unquote(title).replace("_", " ")] = {
                "artist": clean((ext.get("Artist") or {}).get("value")),
                "license_name": clean((ext.get("LicenseShortName") or {}).get("value")),
                "license_url": license_link(ext),
            }
        time.sleep(0.5)
    return resolved


def source_title(source_url: str) -> str | None:
    """Return the Commons file title recorded in a source URL.

    MediaWiki URLs write spaces as underscores and percent-encode non-ASCII
    characters, but the API answers with real spaces and decoded text, so both
    sides are normalized the same way for matching.
    """
    if "/wiki/" not in source_url:
        return None
    title = unquote(source_url.split("/wiki/", 1)[1])
    return title.replace("_", " ") if title else None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Only report what would change.")
    args = parser.parse_args()

    deps.load_env_file()
    conn = sqlite3.connect(deps.DB_PATH, timeout=30)
    try:
        rows = conn.execute(
            """
            SELECT id, source_url FROM pronunciation_audio_assets
            WHERE provider IN ('wikimedia_commons', 'kaikki_wiktionary')
              AND source_url IS NOT NULL AND source_url <> ''
              AND (
                license_url IS NULL OR license_url = ''
                OR license_name IS NULL OR license_name = ''
                OR speaker IS NULL OR speaker = ''
              )
            """
        ).fetchall()
        print(f"rows needing metadata: {len(rows)}", flush=True)
        if not rows:
            return 0

        titles = []
        for _id, source_url in rows:
            title = source_title(source_url)
            if title:
                titles.append(title)
        titles = sorted(set(titles))
        print(f"distinct source titles: {len(titles)}", flush=True)
        if args.dry_run:
            return 0

        metadata = fetch_metadata(titles)
        print(f"resolved titles: {len(metadata)}", flush=True)

        updated = 0
        for asset_id, source_url in rows:
            title = source_title(source_url)
            if not title:
                continue
            info = metadata.get(title)
            if not info:
                continue
            current = conn.execute(
                "SELECT license_name, license_url, speaker FROM pronunciation_audio_assets WHERE id = ?",
                (asset_id,),
            ).fetchone()
            license_name = current[0] or info.get("license_name")
            license_url = current[1] or info.get("license_url")
            speaker = current[2] or info.get("artist") or UNATTRIBUTED_SPEAKER
            if (license_name, license_url, speaker) == tuple(current):
                continue
            conn.execute(
                """
                UPDATE pronunciation_audio_assets
                SET license_name = ?, license_url = ?, speaker = ?
                WHERE id = ?
                """,
                (license_name, license_url, speaker, asset_id),
            )
            updated += 1
            if updated % 100 == 0:
                conn.commit()
                print(f"updated: {updated}", flush=True)
        conn.commit()
        print(f"done updated={updated}", flush=True)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
