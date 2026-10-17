from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.parse import urlparse
from urllib.request import Request, urlopen


PROJECT_ROOT = Path(__file__).resolve().parents[1]
AUDIO_DIR = PROJECT_ROOT / "work" / "phonetic-audio" / "pindushu"
FRONTEND_MAP_PATH = PROJECT_ROOT / "src" / "pages" / "phonetic-symbols.ts"
API_ROOT = "https://www.pindushu.com/api/v1"
AUDIO_CATEGORIES = {"phonemes", "syllables", "words", "sentences"}
BROKEN_RELATIVE_AUDIO_URLS = {
    "/audio/syllables/_də.mp3": {
        "category": "syllables",
        "id": "syll__d_ee",
        "reason": "原站路径返回 HTML 页面，不是音频文件",
    },
    "/audio/syllables/_un.mp3": {
        "category": "syllables",
        "id": "syll__u_n",
        "reason": "原站路径返回 HTML 页面，不是音频文件",
    },
    "/audio/words/polish.mp3": {
        "category": "words",
        "id": "w_polish",
        "reason": "原站路径返回 HTML 页面，不是音频文件",
    },
    "/audio/words/relish.mp3": {
        "category": "words",
        "id": "w_relish",
        "reason": "原站路径返回 HTML 页面，不是音频文件",
    },
}
AUDIO_URL_RE = re.compile(
    r"^/phonics/audio/(phonemes|syllables|words|sentences)/([a-z0-9_]{1,96})\.mp3$"
)
FRONTEND_ID_RE = re.compile(r'^\s*"/[^"\n]+/": "(ph_[a-z0-9_]{1,32})",?$')


def fetch_json(path: str) -> object:
    request = Request(
        f"{API_ROOT}{path}",
        headers={"User-Agent": "learn-english-local-audio-cache/1.0", "Accept": "application/json"},
    )
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def iter_audio_urls(value: object):
    if isinstance(value, dict):
        audio_url = value.get("audio_url")
        if isinstance(audio_url, str) and audio_url:
            yield audio_url
        for child in value.values():
            yield from iter_audio_urls(child)
    elif isinstance(value, list):
        for child in value:
            yield from iter_audio_urls(child)


def read_course_endpoints() -> list[tuple[str, object]]:
    phonemes = fetch_json("/phonemes")
    syllables = fetch_json("/syllables")
    levels = fetch_json("/levels")
    if not isinstance(phonemes, list) or not isinstance(syllables, list) or not isinstance(levels, list):
        raise RuntimeError("Pindushu returned an invalid phonics audio catalogue.")

    paths = ["/phonemes", "/syllables"]
    for level in levels:
        if not isinstance(level, dict) or not isinstance(level.get("id"), int):
            raise RuntimeError("Pindushu returned an invalid phonics level.")
        level_id = level["id"]
        paths.extend([f"/levels/{level_id}", f"/levels/{level_id}/decoding-sets"])

    with ThreadPoolExecutor(max_workers=6) as executor:
        futures = {executor.submit(fetch_json, path): path for path in paths[2:]}
        data = [(path, fetch_json(path)) for path in paths[:2]]
        for future in as_completed(futures):
            data.append((futures[future], future.result()))
    return data


def read_asset_list() -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    records = read_course_endpoints()
    assets: dict[tuple[str, str], dict[str, str]] = {}
    observed_categories: set[str] = set()
    unavailable: dict[str, dict[str, str]] = {}

    for _, record in records:
        for audio_url in iter_audio_urls(record):
            parsed = urlparse(audio_url)
            match = AUDIO_URL_RE.fullmatch(parsed.path)
            if audio_url in BROKEN_RELATIVE_AUDIO_URLS:
                unavailable[audio_url] = {
                    **BROKEN_RELATIVE_AUDIO_URLS[audio_url],
                    "source_url": audio_url,
                }
                continue
            if parsed.scheme != "https" or parsed.hostname != "img.pindushu.com" or not match:
                raise RuntimeError(f"Unexpected Pindushu phonics audio URL: {audio_url!r}")
            category, asset_id = match.groups()
            observed_categories.add(category)
            key = (category, asset_id)
            existing = assets.get(key)
            if existing and existing["source_url"] != audio_url:
                raise RuntimeError(f"Conflicting Pindushu audio URLs for {category}/{asset_id}.")
            assets[key] = {
                "category": category,
                "id": asset_id,
                "source_url": audio_url,
            }

    unknown_categories = observed_categories - AUDIO_CATEGORIES
    missing_categories = AUDIO_CATEGORIES - observed_categories
    if unknown_categories or missing_categories:
        raise RuntimeError(
            "Pindushu audio categories changed "
            f"(unknown: {sorted(unknown_categories)}; missing: {sorted(missing_categories)})."
        )

    syllable_records = next((record for path, record in records if path == "/syllables"), [])
    if isinstance(syllable_records, list):
        for record in syllable_records:
            if not isinstance(record, dict):
                continue
            asset_id = record.get("id")
            audio_url = record.get("audio_url")
            if not audio_url and isinstance(asset_id, str):
                unavailable[f"syllables/{asset_id}"] = {
                    "category": "syllables",
                    "id": asset_id,
                    "reason": "原站 API 没有提供音频地址",
                }
            elif audio_url in BROKEN_RELATIVE_AUDIO_URLS and isinstance(asset_id, str):
                unavailable[audio_url]["id"] = asset_id

    frontend_ids = {
        match.group(1)
        for line in FRONTEND_MAP_PATH.read_text(encoding="utf-8").splitlines()
        if (match := FRONTEND_ID_RE.fullmatch(line))
    }
    source_phoneme_ids = {asset_id for category, asset_id in assets if category == "phonemes"}
    if len(frontend_ids) != 44 or not frontend_ids.issubset(source_phoneme_ids):
        missing = sorted(frontend_ids - source_phoneme_ids)
        raise RuntimeError(f"The local DJ chart map is not covered by Pindushu audio (missing: {missing}).")

    return (
        sorted(assets.values(), key=lambda asset: (asset["category"], asset["id"])),
        sorted(unavailable.values(), key=lambda asset: (asset.get("category", ""), asset.get("id", ""))),
    )


def looks_like_mp3(data: bytes) -> bool:
    if len(data) < 256:
        return False
    if data.startswith(b"ID3"):
        return True
    return any(data[index] == 0xFF and data[index + 1] & 0xE0 == 0xE0 for index in range(min(4095, len(data) - 1)))


def make_manifest_entry(asset: dict[str, str], data: bytes, *, cached: bool) -> dict[str, object]:
    return {
        **asset,
        "path": f"{asset['category']}/{asset['id']}.mp3",
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "cached": cached,
    }


def download_asset(asset: dict[str, str]) -> dict[str, object]:
    category = asset["category"]
    asset_id = asset["id"]
    destination_dir = AUDIO_DIR / category
    destination_dir.mkdir(parents=True, exist_ok=True)
    destination = destination_dir / f"{asset_id}.mp3"

    if destination.is_file():
        data = destination.read_bytes()
        if looks_like_mp3(data):
            return make_manifest_entry(asset, data, cached=True)

    # Move files from the first 44-file chart-only cache into the category layout.
    legacy_path = AUDIO_DIR / f"{asset_id}.mp3" if category == "phonemes" else None
    if legacy_path and legacy_path.is_file():
        data = legacy_path.read_bytes()
        if looks_like_mp3(data):
            os.replace(legacy_path, destination)
            return make_manifest_entry(asset, data, cached=True)

    request = Request(asset["source_url"], headers={"User-Agent": "learn-english-local-audio-cache/1.0"})
    with urlopen(request, timeout=30) as response:
        data = response.read()
        content_type = (response.headers.get("Content-Type") or "").lower()
    if not (content_type.startswith("audio/") or "octet-stream" in content_type) or not looks_like_mp3(data):
        raise RuntimeError(
            f"Downloaded response for {category}/{asset_id} is not a valid MP3 ({content_type}, {len(data)} bytes)."
        )

    temporary = destination.with_suffix(".mp3.part")
    temporary.write_bytes(data)
    os.replace(temporary, destination)
    return make_manifest_entry(asset, data, cached=False)


def main() -> None:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    assets, unavailable = read_asset_list()
    results: list[dict[str, object]] = []
    failures: list[str] = []

    with ThreadPoolExecutor(max_workers=12) as executor:
        futures = {executor.submit(download_asset, asset): asset for asset in assets}
        for future in as_completed(futures):
            asset = futures[future]
            try:
                results.append(future.result())
            except Exception as error:  # Report every failed URL after the batch completes.
                failures.append(f"{asset['category']}/{asset['id']}: {error}")

    if failures:
        raise RuntimeError("Some Pindushu audio files could not be downloaded:\n" + "\n".join(failures))

    results.sort(key=lambda item: (str(item["category"]), str(item["id"])))
    counts: dict[str, int] = {}
    for item in results:
        category = str(item["category"])
        counts[category] = counts.get(category, 0) + 1
    manifest = {
        "downloaded_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source_api_root": API_ROOT,
        "scope": "Pindushu phonics course audio: phonemes, syllables, example words, and decodable sentences",
        "count": len(results),
        "by_category": counts,
        "unavailable_assets": unavailable,
        "assets": results,
    }
    (AUDIO_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    downloaded = sum(not bool(item["cached"]) for item in results)
    total_bytes = sum(int(item["bytes"]) for item in results)
    print(
        f"Pindushu phonics audio ready: {len(results)} files ({downloaded} downloaded, "
        f"{len(results) - downloaded} already cached), {total_bytes:,} bytes; "
        f"by category: {counts}; directory: {AUDIO_DIR}"
    )


if __name__ == "__main__":
    main()
