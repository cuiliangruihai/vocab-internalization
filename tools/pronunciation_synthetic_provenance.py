"""Record provenance metadata for locally generated pronunciation audio.

The AI voices are synthesized locally, so there is no upstream file page to
link to. Their origin is still fully determined: the provider, the model and
the voice that produced them. This tool stores that description on every
cached asset, plus a link to the source notes that explain the tiering and
the terms of each provider.

Usage::

    python -m tools.pronunciation_synthetic_provenance
"""

from __future__ import annotations

import argparse

from api import deps
from api.services.pronunciation_cache import backfill_source_metadata

SOURCE_NOTES = "docs/product/pronunciation-sources.md"



def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Only report what would change.")
    args = parser.parse_args()

    deps.load_env_file()
    with deps.connect() as conn:
        counts = backfill_source_metadata(conn, dry_run=args.dry_run)
    for provider, count in counts.items():
        print(f"{provider}: {count}", flush=True)
    print(f"done updated={sum(counts.values())} notes={SOURCE_NOTES}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
