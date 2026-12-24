"""Build the distributable dictionary subset from a pinned ECDICT export.

python -m scripts.build_offline_dictionary --source work/mobile-library/ecdict.csv
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from pathlib import Path

from api.init_db import parse_word_list
from api.services.agent import COMMON_MEANINGS

REVISION = "bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b"
SOURCE_SHA256 = "1a6947e04785db63613a92e14903cdae7954f7e84860b10e68e5c7cbb3f9c3cf"
ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    args = parser.parse_args()
    if hashlib.sha256(args.source.read_bytes()).hexdigest() != SOURCE_SHA256:
        raise SystemExit("ECDICT source checksum differs from the reviewed revision")
    books = {path.name: parse_word_list(path) for path in sorted((ROOT / "data").glob("*word-list.txt"))}
    book_terms = set().union(*books.values())
    required = book_terms | COMMON_MEANINGS.keys()
    entries = {}
    with args.source.open(encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source):
            term = row["word"].strip().lower()
            frequency = min(int(row.get(key) or 0) or 1_000_000 for key in ("frq", "bnc"))
            if term not in required and (frequency > 10_000 or not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", term)):
                continue
            meaning = row["translation"].replace("\\r", "").replace("\\n", "\n").strip()
            if not meaning:
                continue
            # Preserve the transcription, standardizing only legacy glyphs.
            phonetic = row["phonetic"].strip().strip("/[]")
            phonetic = phonetic.translate(str.maketrans({"ә": "ə", "'": "ˈ", ",": "ˌ", ":": "ː"}))
            entries[term] = {"meaning_zh": meaning, "phonetic": f"/{phonetic}/" if phonetic else None}
            if row["exchange"].strip():
                entries[term]["exchange"] = row["exchange"].strip()
    missing = sorted(required - entries.keys())
    if missing:
        raise SystemExit(f"Public word books have unresolved terms: {missing}")
    for term, meaning in COMMON_MEANINGS.items():
        entries[term]["meaning_zh"] = meaning
    payload = {
        "source": {"name": "ECDICT", "license": "MIT", "revision": REVISION,
                   "url": f"https://github.com/skywind3000/ECDICT/tree/{REVISION}", "sha256": SOURCE_SHA256,
                   "curated_meanings": "api/services/agent.py:COMMON_MEANINGS"},
        "coverage": {name: {"total": len(terms), "defined": sum(term in entries for term in terms)} for name, terms in books.items()},
        "entries": dict(sorted(entries.items())),
    }
    target = ROOT / "data" / "offline-dictionary.json"
    target.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Built {len(entries)} offline definitions; all {len(book_terms)} public word-book terms covered: {target}")


if __name__ == "__main__":
    main()
