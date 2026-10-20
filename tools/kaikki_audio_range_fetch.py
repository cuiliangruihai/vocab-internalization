"""Range-download matched audio members from the Kaikki audio tar using the
offset index built by kaikki_tar_index.py, transcode to 24 kHz mono WAV and
atomically overwrite the existing TTS file.

No full-tar scan needed: each member is fetched with a single HTTP Range
request from the (non-rate-limited) kaikki.org tar URL.

Flow:
  index   = work/kaikki_tar_index.json           filename -> [offset, size]
  cand    = work/kaikki_audio_candidates.json    filename -> [words]
  for every unresolved word, for each candidate file name present in the index,
  download that byte range and overwrite the word's TTS wav.
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))

from learning_data import cache_dir, learning_database, materials_dir  # noqa: E402

DB_PATH = learning_database()
AUDIO_DIR = materials_dir("audio")
STATE = cache_dir("kaikki_wiktionary_audio_state.json")
INDEX = cache_dir("kaikki_tar_index.json")
CAND = cache_dir("kaikki_audio_candidates.json")
OGG_TMP = AUDIO_DIR / "_ogg_tmp"

TAR_URL = "https://kaikki.org/dictionary/wiktionary-audios.tar"
UA = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
AUDIO_RATE = 24000


def load_state() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text(encoding="utf-8"))
    return {"map": {}, "replaced": [], "missing": [], "failed": {}}


def save_state(state: dict) -> None:
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")


def load_terms() -> dict[str, Path]:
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


def transcode(data: bytes, word: str, dest: Path) -> bool:
    ogg = OGG_TMP / f"{word}.ogg"
    wav = OGG_TMP / f"{word}.wav"
    ogg.write_bytes(data)
    proc = subprocess.run(
        ["ffmpeg", "-y", "-i", str(ogg), "-ar", str(AUDIO_RATE), "-ac", "1", str(wav)],
        capture_output=True,
    )
    ok = proc.returncode == 0 and wav.exists() and wav.stat().st_size > 1000
    if ok:
        wav.replace(dest)
    ogg.unlink(missing_ok=True)
    wav.unlink(missing_ok=True)
    return ok


def main() -> int:
    state = load_state()
    terms = load_terms()
    replaced = set(state["replaced"])

    if not INDEX.exists():
        print("[fetch] index missing; run kaikki_tar_index.py first", file=sys.stderr)
        return 1
    if not CAND.exists():
        print("[fetch] candidates missing; run build first", file=sys.stderr)
        return 1

    index: dict[str, list[int]] = json.loads(INDEX.read_text(encoding="utf-8"))
    cand: dict[str, list[str]] = json.loads(CAND.read_text(encoding="utf-8"))

    # words still needing audio
    need = {w for w in terms if w not in replaced}
    print(f"[fetch] unresolved words={len(need)}", flush=True)

    # candidate file names that exist in the tar index
    found_in_tar: dict[str, list[str]] = {}
    for fn, words in cand.items():
        present = [w for w in words if w in need]
        if present and fn in index:
            found_in_tar[fn] = present
    print(f"[fetch] candidate files present in tar: {len(found_in_tar)} "
          f"(covering {len({w for ws in found_in_tar.values() for w in ws})} words)",
          flush=True)
    if not found_in_tar:
        print("[fetch] nothing to fetch")
        return 0

    OGG_TMP.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    found = 0
    errors = 0
    with httpx.Client(headers={"User-Agent": UA}, timeout=90) as client:
        for fn, words in found_in_tar.items():
            offset, size = index[fn]
            try:
                r = client.get(
                    TAR_URL,
                    headers={"Range": f"bytes={offset}-{offset + size - 1}"},
                )
                if r.status_code != 206:
                    print(f"  [!] {fn}: HTTP {r.status_code}", flush=True)
                    errors += 1
                    continue
                data = r.content
            except httpx.HTTPError as exc:
                print(f"  [!] {fn}: {type(exc).__name__}", flush=True)
                errors += 1
                continue
            for word in words:
                if word in replaced or word not in terms:
                    continue
                if transcode(data, word, terms[word]):
                    found += 1
                    replaced.add(word)
                    print(f"  [{found}] {word} <- {fn}", flush=True)
                else:
                    print(f"  [x] convert failed: {word} <- {fn}", flush=True)
            if found % 100 == 0:
                state["replaced"] = sorted(replaced)
                save_state(state)

    state["replaced"] = sorted(replaced)
    unresolved = sorted(w for w in terms if w not in replaced)
    state["missing"] = unresolved
    save_state(state)
    el = time.monotonic() - started
    print(f"[fetch] DONE found={found} errors={errors} "
          f"unresolved={len(unresolved)} elapsed={el/60:.1f}min", flush=True)
    if unresolved:
        print(f"[fetch] unresolved sample: {unresolved[:30]}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
