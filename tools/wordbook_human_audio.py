"""Replace TTS word-book audio with real human recordings from Wikimedia Commons / Lingua Libre.

For each word-book term, try the standard Commons pronunciation file names
(En-<word>.ogg, En-us-<word>.ogg, En-uk-<word>.ogg), download the OGG, convert
to WAV, and overwrite the existing local TTS recording.  Resumable: progress
is tracked in a JSON file so re-runs skip already-replaced terms.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import httpx

from api import config, deps
from api.utils import normalize_term

API = "https://commons.wikimedia.org/w/api.php"
UA = "VocabLearningApp/1.0 (local English vocabulary tool; contact: local-user)"
STATE = Path("work/human_audio_log.json")
OGG_TMP = Path("work/audio/_ogg_tmp")
CANDIDATES = ("En-{w}.ogg", "En-us-{w}.ogg", "En-uk-{w}.ogg")


def load_state() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text(encoding="utf-8"))
    return {"replaced": [], "missing": [], "failed": {}}


def save_state(state: dict) -> None:
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def find_human_url(client: httpx.Client, word: str) -> str | None:
    """Return the direct Commons URL of a real pronunciation for `word`."""
    for pattern in CANDIDATES:
        title = "File:" + pattern.format(w=word)
        for attempt in range(4):
            try:
                resp = client.get(API, params={
                    "action": "query", "format": "json", "prop": "imageinfo",
                    "iiprop": "url|mime", "titles": title,
                }, timeout=20)
            except httpx.HTTPError:
                time.sleep(2 ** (attempt + 1))
                continue
            if resp.status_code == 429:
                time.sleep(10 * (attempt + 1))
                continue
            try:
                data = resp.json()
            except Exception:  # noqa: BLE001
                time.sleep(5 * (attempt + 1))
                continue
            pages = data.get("query", {}).get("pages", {})
            for page in pages.values():
                if "missing" in page:
                    break
                info = page.get("imageinfo", [])
                if not info:
                    break
                mime = info[0].get("mime", "")
                if "audio" not in mime:
                    break
                return info[0]["url"]
            break
    return None


def replace_term(client: httpx.Client, audio_dir: Path, term: str, dest: Path) -> tuple[str, str]:
    """Download real audio for `term` and overwrite `dest`. Returns (term, status)."""
    url = find_human_url(client, term)
    if not url:
        return term, "missing"
    ogg_path = OGG_TMP / f"{term}.ogg"
    try:
        with client.stream("GET", url, timeout=60) as r:
            r.raise_for_status()
            with open(ogg_path, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
    except httpx.HTTPError as exc:
        ogg_path.unlink(missing_ok=True)
        return term, f"download_failed:{type(exc).__name__}"
    wav_tmp = OGG_TMP / f"{term}.wav"
    proc = subprocess.run(
        ["ffmpeg", "-y", "-i", str(ogg_path), "-ar", "16000", "-ac", "1", str(wav_tmp)],
        capture_output=True,
    )
    if proc.returncode != 0 or not wav_tmp.exists() or wav_tmp.stat().st_size < 1000:
        ogg_path.unlink(missing_ok=True)
        wav_tmp.unlink(missing_ok=True)
        return term, "convert_failed"
    wav_tmp.replace(dest)
    ogg_path.unlink(missing_ok=True)
    return term, "replaced"


def main() -> None:
    deps.load_env_file()
    audio_dir = deps.AUDIO_DIR
    OGG_TMP.mkdir(parents=True, exist_ok=True)
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    parallelism = int(sys.argv[2]) if len(sys.argv) > 2 else 3

    state = load_state()
    done = set(state["replaced"]) | set(state["missing"])

    import sqlite3
    conn = sqlite3.connect(config.DEFAULT_DB_PATH)
    conn.row_factory = sqlite3.Row
    rows = conn.execute("""
        SELECT DISTINCT lower(trim(text)) AS term, file_path
        FROM word_book_audio_assets
        WHERE provider = 'mimo' AND format = 'wav'
    """).fetchall()
    # resolve each term to its on-disk wav
    targets = []
    for row in rows:
        dest = audio_dir / Path(row["file_path"]).name
        if not dest.exists():
            continue
        targets.append((row["term"], dest))
    if limit:
        targets = targets[:limit]
    todo = [(t, d) for t, d in targets if t not in done]
    total = len(todo)
    print(f"terms={len(targets)} already_done={len(done)} todo={total}", flush=True)
    if not total:
        return

    replaced = set(state["replaced"])
    missing = set(state["missing"])
    failed = {}  # previous failures were rate-limit noise; retry fresh
    client = httpx.Client(headers={"User-Agent": UA}, timeout=60)
    processed = 0
    # Wikimedia API rate limit: keep one request in flight with a small gap.
    for term, dest in todo:
        try:
            _, status = replace_term(client, audio_dir, term, dest)
        except Exception as exc:  # noqa: BLE001
            status = f"error:{type(exc).__name__}"
        processed += 1
        if status == "replaced":
            replaced.add(term)
        elif status == "missing":
            missing.add(term)
        else:
            failed[term] = status
        time.sleep(1.2)
        if processed % 25 == 0 or processed == total:
            state["replaced"] = sorted(replaced)
            state["missing"] = sorted(missing)
            state["failed"] = failed
            save_state(state)
            print(f"[{processed}/{total}] replaced={len(replaced)} missing={len(missing)} failed={len(failed)}", flush=True)
    state["replaced"] = sorted(replaced)
    state["missing"] = sorted(missing)
    state["failed"] = failed
    save_state(state)
    print(f"DONE replaced={len(replaced)} missing={len(missing)} failed={len(failed)}", flush=True)


if __name__ == "__main__":
    main()
