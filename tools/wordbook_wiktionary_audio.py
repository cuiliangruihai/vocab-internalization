"""Replace TTS word-book recordings with real human pronunciations from
Kaikki (machine-readable Wiktionary) audio data.

Stages (each resumable via work/kaikki_wiktionary_audio_state.json):

  download : fetch raw-wiktextract-data.jsonl.gz (2.6 GB) with resume support.
  scan     : stream-decompress the JSONL (never materialising the 22 GB text),
             pick an ogg/mp3 URL for each of the 9419 unique word-book terms
             (preference: US > UK > any English recording).
  fetch    : download matched audio (3 concurrent), transcode to 24 kHz mono
             WAV, then atomically overwrite the existing TTS file under
             work/audio.  Terms without a Wiktionary recording keep TTS.

Usage:
  PYTHONPATH=. .venv/bin/python tools/wordbook_wiktionary_audio.py [stage]
  stage: download | scan | fetch | all (default)
"""

from __future__ import annotations

import gzip
import json
import sqlite3
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))

from learning_data import cache_dir, learning_database, materials_dir  # noqa: E402

DB_PATH = learning_database()
AUDIO_DIR = materials_dir("audio")
GZ_PATH = cache_dir("kaikki_wiktextract.jsonl.gz")
STATE = cache_dir("kaikki_wiktionary_audio_state.json")
OGG_TMP = AUDIO_DIR / "_ogg_tmp"

GZ_URL = "https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz"
GZ_SIZE = 2_826_623_319
UA = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
FETCH_WORKERS = 3
AUDIO_RATE = 24000


def load_state() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text(encoding="utf-8"))
    return {"map": {}, "replaced": [], "missing": [], "failed": {}}


def save_state(state: dict) -> None:
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")


def load_terms() -> dict[str, Path]:
    """normalized term -> existing TTS wav path (from asset table)."""
    conn = sqlite3.connect(DB_PATH)
    rows = conn.execute(
        """SELECT normalized_text, file_path FROM word_book_audio_assets
           WHERE provider = 'mimo' AND format = 'wav'"""
    ).fetchall()
    conn.close()
    out: dict[str, Path] = {}
    for normalized, file_path in rows:
        dest = AUDIO_DIR / Path(file_path).name
        if dest.exists():
            out[normalized] = dest
    return out


def stage_download(state: dict) -> None:
    if GZ_PATH.exists() and GZ_PATH.stat().st_size == GZ_SIZE:
        print(f"[download] already complete ({GZ_SIZE} bytes)")
        return
    GZ_PATH.parent.mkdir(parents=True, exist_ok=True)
    attempt = 0
    while True:
        size = GZ_PATH.stat().st_size if GZ_PATH.exists() else 0
        if size == GZ_SIZE:
            print(f"[download] complete: {GZ_SIZE} bytes", flush=True)
            return
        if size > GZ_SIZE:
            GZ_PATH.unlink()
            size = 0
        attempt += 1
        headers = {"User-Agent": UA}
        mode = "ab" if size > 0 else "wb"
        if size > 0:
            headers["Range"] = f"bytes={size}-"
            print(f"[download] attempt {attempt}: resume {size}/{GZ_SIZE}", flush=True)
        else:
            print(f"[download] attempt {attempt}: start {GZ_URL}", flush=True)
        started = time.monotonic()
        last = size
        ok = False
        try:
            with open(GZ_PATH, mode) as fh:
                with httpx.stream("GET", GZ_URL, headers=headers, timeout=120) as r:
                    if r.status_code == 206:
                        pass
                    elif r.status_code == 200:
                        fh.seek(0)
                        fh.truncate()
                        size = 0
                        last = 0
                    else:
                        raise RuntimeError(f"unexpected status {r.status_code}")
                    for chunk in r.iter_bytes():
                        fh.write(chunk)
                        last += len(chunk)
                        if time.monotonic() - started >= 30:
                            elapsed = time.monotonic() - started
                            print(
                                f"[download] {last}/{GZ_SIZE} "
                                f"({last/1024/1024:.0f} MiB, "
                                f"{last/elapsed/1024/1024:.2f} MiB/s)",
                                flush=True,
                            )
                            started = time.monotonic()
            ok = GZ_PATH.stat().st_size == GZ_SIZE
        except (httpx.HTTPError, OSError) as exc:
            print(f"[download] interrupted: {type(exc).__name__}: {exc}", flush=True)
        if not ok:
            print(f"[download] waiting 5s before retry...", flush=True)
            time.sleep(5)
    print(f"[download] WARNING size mismatch: {GZ_PATH.stat().st_size} != {GZ_SIZE}",
          file=sys.stderr)


def pick_url(sounds: list) -> str | None:
    """US > UK > any English recording, first with an ogg/mp3 URL.

    US/UK are detected from both the sound tags and the file name
    (e.g. 'En-us-dictionary.ogg' may be tagged 'California').
    """
    if not sounds:
        return None

    def score(s: dict) -> int:
        tags = " ".join(s.get("tags", []))
        fn = " ".join(
            [str(s.get("audio") or ""), s.get("ogg_url") or "", s.get("mp3_url") or ""]
        )
        if (
            "US" in tags or "General-American" in tags
            or "En-us-" in fn or "En-US-" in fn
        ):
            return 0
        if (
            "UK" in tags or "Received" in tags or "RP" in tags
            or "En-uk-" in fn or "En-UK-" in fn
        ):
            return 1
        return 2

    best: str | None = None
    best_score = 99
    for s in sounds:
        url = s.get("ogg_url") or s.get("mp3_url")
        if not url:
            continue
        sc = score(s)
        if sc < best_score:
            best_score = sc
            best = url
            if sc == 0:
                break
    return best


def stage_scan(state: dict) -> None:
    terms = load_terms()
    pending = {t for t in terms if t not in state["map"]}
    if not pending:
        print("[scan] nothing to scan (all mapped)")
        return
    if not GZ_PATH.exists() or GZ_PATH.stat().st_size != GZ_SIZE:
        print("[scan] GZ file missing/incomplete; run download first", file=sys.stderr)
        sys.exit(1)

    print(f"[scan] scanning for {len(pending)} terms (US>UK>any)...", flush=True)
    started = time.monotonic()
    scanned = 0
    with gzip.open(GZ_PATH, "rt", encoding="utf-8") as f:
        for line in f:
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            scanned += 1
            if obj.get("lang_code") != "en":
                continue
            w = obj.get("word")
            if not w:
                continue
            key = w.lower().strip()
            if key in pending:
                url = pick_url(obj.get("sounds") or [])
                if url:
                    state["map"][key] = url
                    pending.discard(key)
            if scanned % 200_000 == 0:
                el = time.monotonic() - started
                print(
                    f"[scan] rows={scanned} remaining={len(pending)} "
                    f"rate={scanned/el:.0f} rows/s ({el/60:.1f} min)",
                    flush=True,
                )
                save_state(state)
            if not pending:
                print(f"[scan] all terms found at row {scanned}, early exit", flush=True)
                break
    save_state(state)
    el = time.monotonic() - started
    print(f"[scan] done rows={scanned} mapped={len(state['map'])} "
          f"missing={len(pending)} in {el/60:.1f} min", flush=True)


def fetch_one(word: str, url: str, dest: Path) -> str:
    """Download one audio and overwrite dest. Returns status string."""
    OGG_TMP.mkdir(parents=True, exist_ok=True)
    ogg_path = OGG_TMP / f"{word}.ogg"
    wav_tmp = OGG_TMP / f"{word}.wav"
    last_exc: Exception | None = None
    for attempt in range(4):
        try:
            with httpx.stream("GET", url, headers={"User-Agent": UA}, timeout=90) as r:
                r.raise_for_status()
                with open(ogg_path, "wb") as fh:
                    for chunk in r.iter_bytes():
                        fh.write(chunk)
            if ogg_path.stat().st_size < 1000:
                return "too_small"
            proc = subprocess.run(
                ["ffmpeg", "-y", "-i", str(ogg_path), "-ar", str(AUDIO_RATE), "-ac", "1",
                 str(wav_tmp)],
                capture_output=True,
            )
            if proc.returncode != 0 or not wav_tmp.exists() or wav_tmp.stat().st_size < 1000:
                return "convert_failed"
            wav_tmp.replace(dest)  # atomic overwrite of the TTS file
            return "replaced"
        except httpx.HTTPError as exc:
            last_exc = exc
            time.sleep(2 ** attempt)
    ogg_path.unlink(missing_ok=True)
    wav_tmp.unlink(missing_ok=True)
    return f"dl:{type(last_exc).__name__}" if last_exc else "dl:unknown"


def stage_fetch(state: dict) -> None:
    terms = load_terms()
    todo = [(w, url) for w, url in state["map"].items()
            if w not in set(state["replaced"]) and w not in state["failed"]]
    # keep only words that actually have a TTS target file
    todo = [(w, u) for w, u in todo if w in terms]
    print(f"[fetch] {len(todo)} recordings to fetch (workers={FETCH_WORKERS})", flush=True)
    if not todo:
        print("[fetch] nothing to do")
        return

    replaced = set(state["replaced"])
    failed = dict(state["failed"])
    done = 0
    with ThreadPoolExecutor(max_workers=FETCH_WORKERS) as pool:
        futures = {pool.submit(fetch_one, w, u, terms[w]): w for w, u in todo}
        for fut in as_completed(futures):
            word = futures[fut]
            try:
                status = fut.result()
            except Exception as exc:  # noqa: BLE001
                status = f"err:{type(exc).__name__}"
            done += 1
            if status == "replaced":
                replaced.add(word)
            else:
                failed[word] = status
            if done % 50 == 0 or done == len(todo):
                state["replaced"] = sorted(replaced)
                state["failed"] = failed
                save_state(state)
                print(f"[fetch] {done}/{len(todo)} replaced={len(replaced)} "
                      f"failed={len(failed)}", flush=True)
    state["replaced"] = sorted(replaced)
    state["failed"] = failed
    state["missing"] = sorted(t for t in terms if t not in replaced and t not in failed)
    save_state(state)
    print(f"[fetch] DONE replaced={len(replaced)} failed={len(failed)} "
          f"missing={len(state['missing'])}", flush=True)


def main() -> int:
    stage = sys.argv[1] if len(sys.argv) > 1 else "all"
    if stage not in ("download", "scan", "fetch", "all"):
        print(f"unknown stage: {stage}", file=sys.stderr)
        return 2
    state = load_state()
    if stage in ("all", "download"):
        stage_download(state)
    if stage in ("all", "scan"):
        stage_scan(state)
    if stage in ("all", "fetch"):
        stage_fetch(state)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
