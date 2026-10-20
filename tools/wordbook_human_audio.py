"""Batch-replace TTS word-book audio with real human recordings from Wikimedia Commons.

Stage 1 (probe): for each regional variant, query Commons in batches of 50 file
titles at once (one API call per 50 words), recording the direct OGG URL for
every word that has a real recording.
Stage 2 (download): download each matched OGG, convert to WAV with ffmpeg, and
overwrite the existing local TTS file.  Fully resumable via JSON state.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import httpx

from tools.learning_data import apply_profile_environment  # noqa: E402

apply_profile_environment()

from api import config, deps

API = "https://commons.wikimedia.org/w/api.php"
UA = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
STATE = Path("work/human_audio_log.json")
OGG_TMP = Path("work/audio/_ogg_tmp")
VARIANTS = ("", "us", "uk", "ca", "au", "in", "nz", "ie", "za")
BATCH = 50


def load_state() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text(encoding="utf-8"))
    return {"replaced": [], "missing": [], "failed": {}, "urls": {}}


def save_state(state: dict) -> None:
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def api_get(client: httpx.Client, params: dict) -> dict | None:
    for attempt in range(5):
        try:
            resp = client.get(API, params=params, timeout=30)
        except httpx.HTTPError:
            time.sleep(2 ** (attempt + 1))
            continue
        if resp.status_code == 429:
            time.sleep(15 * (attempt + 1))
            continue
        try:
            return resp.json()
        except Exception:  # noqa: BLE001
            time.sleep(5 * (attempt + 1))
    return None


def probe_round(client: httpx.Client, words: list[str], variant: str, found: dict) -> list[str]:
    """Query one regional variant for all words; return the still-missing list."""
    prefix = f"En-{variant}-" if variant else "En-"
    still = []
    for i in range(0, len(words), BATCH):
        chunk = words[i:i + BATCH]
        titles = "|".join(f"File:{prefix}{w}.ogg" for w in chunk)
        data = api_get(client, {
            "action": "query", "format": "json", "prop": "imageinfo",
            "iiprop": "url|mime", "titles": titles,
        })
        if data is None:
            still.extend(chunk)
        else:
            pages = data.get("query", {}).get("pages", {})
            title_to_word = {f"File:{prefix}{w}.ogg": w for w in chunk}
            batch_hit = set()
            for page in pages.values():
                if "missing" in page:
                    continue
                title = page.get("title", "")
                info = page.get("imageinfo", [])
                if info:
                    mime = info[0].get("mime", "")
                    if "ogg" in mime or "audio" in mime or "wav" in mime:
                        word = title_to_word.get(title)
                        if word:
                            found[word] = info[0]["url"]
                            batch_hit.add(word)
            still.extend(w for w in chunk if w not in batch_hit)
        time.sleep(1.5)
    return still


def download_one(client: httpx.Client, word: str, url: str, dest: Path) -> tuple[str, str]:
    ogg_path = OGG_TMP / f"{word}.ogg"
    try:
        with client.stream("GET", url, timeout=60) as r:
            r.raise_for_status()
            with open(ogg_path, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
    except httpx.HTTPError as exc:
        ogg_path.unlink(missing_ok=True)
        return word, f"dl:{type(exc).__name__}"
    wav_tmp = OGG_TMP / f"{word}.wav"
    proc = subprocess.run(
        ["ffmpeg", "-y", "-i", str(ogg_path), "-ar", "16000", "-ac", "1", str(wav_tmp)],
        capture_output=True,
    )
    if proc.returncode != 0 or not wav_tmp.exists() or wav_tmp.stat().st_size < 1000:
        ogg_path.unlink(missing_ok=True)
        wav_tmp.unlink(missing_ok=True)
        return word, "convert_failed"
    wav_tmp.replace(dest)
    ogg_path.unlink(missing_ok=True)
    return word, "replaced"


def main() -> None:
    deps.load_env_file()
    audio_dir = deps.AUDIO_DIR
    OGG_TMP.mkdir(parents=True, exist_ok=True)
    state = load_state()
    found = dict(state.get("urls", {}))
    replaced = set(state["replaced"])
    missing = set(state["missing"])
    failed = dict(state["failed"])

    import sqlite3
    conn = sqlite3.connect(config.DEFAULT_DB_PATH)
    conn.row_factory = sqlite3.Row
    rows = conn.execute("""
        SELECT DISTINCT lower(trim(text)) AS term, file_path
        FROM word_book_audio_assets
        WHERE provider = 'mimo' AND format = 'wav'
    """).fetchall()
    target_map = {}
    for row in rows:
        dest = audio_dir / Path(row["file_path"]).name
        if dest.exists():
            target_map[row["term"]] = dest
    all_words = sorted(target_map)

    # ---- Stage 1: probe across variants ----
    todo = [w for w in all_words if w not in found and w not in replaced]
    if todo:
        client = httpx.Client(headers={"User-Agent": UA}, timeout=60)
        print(f"[probe] {len(todo)} words across {len(VARIANTS)} variants", flush=True)
        for vi, variant in enumerate(VARIANTS):
            if not todo:
                break
            before = len(todo)
            todo = probe_round(client, todo, variant, found)
            state["urls"] = found
            save_state(state)
            print(f"[probe] variant {variant or 'plain'}: {before} -> {len(todo)} missing, {len(found)} found", flush=True)
        client.close()

    # ---- Stage 2: download ----
    todo_dl = [w for w in all_words if w in found and w not in replaced]
    print(f"[download] {len(todo_dl)} matched words to fetch", flush=True)
    client = httpx.Client(headers={"User-Agent": UA}, timeout=60)
    done = 0
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(download_one, client, w, found[w], target_map[w]): w
                   for w in todo_dl}
        for fut in as_completed(futures):
            word = futures[fut]
            try:
                _, status = fut.result()
            except Exception as exc:  # noqa: BLE001
                status = f"err:{type(exc).__name__}"
            done += 1
            if status == "replaced":
                replaced.add(word)
            else:
                failed[word] = status
            if done % 25 == 0 or done == len(todo_dl):
                state["replaced"] = sorted(replaced)
                state["failed"] = failed
                save_state(state)
                print(f"[download] {done}/{len(todo_dl)} replaced={len(replaced)} failed={len(failed)}", flush=True)
    state["replaced"] = sorted(replaced)
    state["missing"] = sorted(set(all_words) - replaced - failed.keys())
    state["failed"] = failed
    save_state(state)
    print(f"DONE replaced={len(replaced)} failed={len(failed)} missing={len(state['missing'])}", flush=True)


if __name__ == "__main__":
    main()
