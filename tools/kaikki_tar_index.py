"""Build a file-name -> (offset, size) index of the Kaikki Wiktionary audio tar.

The tar is ~20 GB and cannot be stored on disk, so we stream it once and record
each member's file name plus its byte offset and size.  Later passes can then
Range-download just the members they need from the tar URL (which is not rate
limited), avoiding repeated full scans.

Output: work/kaikki_tar_index.json  { "<member-name>": [offset, size] }
"""

from __future__ import annotations

import io
import json
import sys
import tarfile
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
TAR_URL = "https://kaikki.org/dictionary/wiktionary-audios.tar"
UA = "VocabLearningApp/1.0 (local English vocabulary tool; https://local.app)"
INDEX = ROOT / "work" / "kaikki_tar_index.json"


class StreamReader(io.RawIOBase):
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


def main() -> int:
    if INDEX.exists():
        print(f"[index] already exists ({INDEX.stat().st_size} bytes)", flush=True)
        return 0
    index: dict[str, list[int]] = {}
    started = time.monotonic()
    last_report = started
    n = 0
    with httpx.stream("GET", TAR_URL, headers={"User-Agent": UA}, timeout=120) as r:
        if r.status_code != 200:
            print(f"[index] bad status {r.status_code}", file=sys.stderr)
            return 1
        with tarfile.open(fileobj=StreamReader(r.iter_bytes()), mode="r|") as tar:
            for member in tar:
                if member.isfile():
                    name = member.name
                    offset = tar.offset  # byte position right after the member header
                    index[name] = [offset, member.size]
                    n += 1
                now = time.monotonic()
                if now - last_report >= 30:
                    last_report = now
                    print(f"[index] members={n} bytes_processed={tar.offset/1e9:.2f}GB "
                          f"{(now-started)/60:.1f}min", flush=True)
    INDEX.write_text(json.dumps(index), encoding="utf-8")
    el = time.monotonic() - started
    print(f"[index] DONE members={n} index_size={INDEX.stat().st_size/1e6:.1f}MB "
          f"elapsed={el/60:.1f}min", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
