"""Extract real-human pronunciation audio for word-book terms from the Kaikki
Wiktionary audio tar, matching ANY recorded variant that exists in the tar.

Why this exists:
  The first extract pass (stage: extract, v1) picked one URL per word with a
  US>UK preference.  Kaikki's wiktionary-audios.tar, however, does NOT contain
  every recorded variant (e.g. 'LL-Q1860_(eng)-Yangolin-accent.wav.ogg' is
  absent while '...-Vealhurl-accent.wav.ogg' is present).  ~1962 words lost.

  So this script first collects ALL candidate file names per word from the
  Kaikki JSONL, then streams the tar once and matches whatever variant is
  actually present.

Stages:
  build   : stream JSONL.gz, collect filename -> [words] for unresolved words
            into work/kaikki_audio_candidates.json
  extract : stream the ~20 GB tar, extract any member whose base name matches
            a candidate, transcode to 24 kHz mono WAV, atomically overwrite
            the existing TTS file.  Stops when all candidates are found.
"""

from __future__ import annotations

import gzip
import io
import json
import sqlite3
import subprocess
import sys
import tarfile
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))

from learning_data import cache_dir, learning_database, materials_dir  # noqa: E402

DB_PATH = learning_database()
AUDIO_DIR = materials_dir("audio")
GZ_PATH = cache_dir("kaikki_wiktextract.jsonl.gz")
STATE = cache_dir("kaikki_wiktionary_audio_state.json")
CAND = cache_dir("kaikki_audio_candidates.json")
OGG_TMP = AUDIO_DIR / "_ogg_tmp"

TAR_URL = "https://kaikki.org/dictionary/wiktionary-audios.tar"
UA = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
AUDIO_RATE = 24000


class StreamReader(io.RawIOBase):
    """Adapt httpx.iter_bytes() to the read(size) interface tarfile needs."""

    def __init__(self, iterable):
        self._it = iter(iterable)
        self._buf = b""
        self._done = False

    def readable(self) -> bool:
        return True

    def read(self, size: int = -1) -> bytes:
        if size is None or size < 0:
            while not self._done:
                try:
                    self._buf += next(self._it)
                except StopIteration:
                    self._done = True
                    break
            out, self._buf = self._buf, b""
            return out
        while not self._done and len(self._buf) < size:
            try:
                self._buf += next(self._it)
            except StopIteration:
                self._done = True
                break
        out, self._buf = self._buf[:size], self._buf[size:]
        return out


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


def transcode(ogg_bytes: bytes, word: str, dest: Path) -> bool:
    ogg = OGG_TMP / f"{word}.ogg"
    wav = OGG_TMP / f"{word}.wav"
    ogg.write_bytes(ogg_bytes)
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


def stage_build(state: dict) -> None:
    """Collect every candidate file name (from ogg_url/mp3_url) per unresolved word."""
    terms = load_terms()
    replaced = set(state["replaced"])
    # words we still need audio for and that have a TTS target file
    need = {w for w in terms if w not in replaced}
    print(f"[build] collecting candidates for {len(need)} unresolved words", flush=True)
    if not need:
        print("[build] nothing to do")
        return
    if not GZ_PATH.exists():
        print("[build] JSONL missing", file=sys.stderr)
        sys.exit(1)

    cand: dict[str, set] = {}
    started = time.monotonic()
    rows = 0
    with gzip.open(GZ_PATH, "rt", encoding="utf-8") as f:
        for line in f:
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            rows += 1
            if obj.get("lang_code") != "en":
                continue
            key = (obj.get("word") or "").lower().strip()
            if key not in need:
                continue
            for s in obj.get("sounds") or []:
                for fld in ("ogg_url", "mp3_url"):
                    u = s.get(fld)
                    if not u:
                        continue
                    fn = u.split("/")[-1].split("?")[0]
                    if fn:
                        cand.setdefault(fn, set()).add(key)
            if rows % 500_000 == 0:
                el = time.monotonic() - started
                print(f"[build] rows={rows} cand_files={len(cand)} "
                      f"({rows/el:.0f} rows/s, {el/60:.1f} min)", flush=True)
    CAND.write_text(
        json.dumps({k: sorted(v) for k, v in cand.items()}, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"[build] DONE rows={rows} candidate_files={len(cand)}", flush=True)


def stage_extract(state: dict) -> None:
    terms = load_terms()
    replaced = set(state["replaced"])
    if not CAND.exists():
        print("[extract] candidates missing; run build first", file=sys.stderr)
        sys.exit(1)
    cand: dict[str, list[str]] = json.loads(CAND.read_text(encoding="utf-8"))

    # file name -> (word, dest), preferring words not yet replaced
    targets: dict[str, tuple[str, Path]] = {}
    for fn, words in cand.items():
        for w in words:
            if w not in replaced and w in terms:
                targets[fn] = (w, terms[w])
                break
    print(f"[extract] {len(targets)} candidate files to find "
          f"({len(set(w for w, _ in targets.values()))} words)", flush=True)
    if not targets:
        print("[extract] nothing to do")
        return

    OGG_TMP.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    last_report = started
    found = 0
    total_words = len({w for w, _ in targets.values()})
    with httpx.stream("GET", TAR_URL, headers={"User-Agent": UA}, timeout=120) as r:
        if r.status_code != 200:
            print(f"[extract] bad status {r.status_code}", file=sys.stderr)
            sys.exit(1)
        with tarfile.open(fileobj=StreamReader(r.iter_bytes()), mode="r|") as tar:
            for member in tar:
                if not member.isfile():
                    continue
                base = member.name.rsplit("/", 1)[-1] if "/" in member.name else member.name
                if base in targets:
                    word, dest = targets[base]
                    src = tar.extractfile(member)
                    if src is not None:
                        ok = transcode(src.read(), word, dest)
                        if ok:
                            found += 1
                            replaced.add(word)
                            print(f"  [{found}] {word} <- {base}", flush=True)
                        else:
                            print(f"  [x] convert failed: {word} <- {base}", flush=True)
                    targets.pop(base, None)
                    if not targets:
                        print("[extract] all candidates found, stopping", flush=True)
                        break
                now = time.monotonic()
                if now - last_report >= 60:
                    last_report = now
                    print(f"  ...progress: {found}/{total_words} words, "
                          f"{(now-started)/60:.1f} min", flush=True)

    state["replaced"] = sorted(replaced)
    # words still unresolved = terms not replaced
    unresolved = sorted(w for w in terms if w not in replaced)
    state["missing"] = unresolved
    save_state(state)
    el = time.monotonic() - started
    print(f"[extract] DONE found={found}/{total_words} "
          f"unresolved={len(unresolved)} elapsed={el/60:.1f}min", flush=True)
    if unresolved:
        print(f"[extract] unresolved sample: {unresolved[:30]}", flush=True)


def main() -> int:
    stage = sys.argv[1] if len(sys.argv) > 1 else "all"
    if stage not in ("build", "extract", "all"):
        print(f"unknown stage: {stage}", file=sys.stderr)
        return 2
    state = load_state()
    if stage in ("all", "build"):
        stage_build(state)
    if stage in ("all", "extract"):
        stage_extract(state)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
