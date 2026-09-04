"""Download and verify the real CET4/CET6 listening audio for local papers.

The source site exposes one HLS recording per paper. The source metadata also
contains the precise Section A/B/C piece boundaries, which are persisted for
the player and mock-mode replay rules.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import deps
from api.init_db import init_db
from api.services import exam_audio


def _papers(paper_id: str | None) -> list[Any]:
    with deps.connect() as conn:
        if paper_id:
            rows = conn.execute("SELECT * FROM exam_papers WHERE id=? AND user_id IS NULL", (paper_id,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM exam_papers WHERE user_id IS NULL AND exam_category IN ('cet4','cet6') ORDER BY exam_category,exam_year,original_name").fetchall()
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="同步 CET4/CET6 真题听力音频")
    parser.add_argument("--paper-id", help="只同步指定试卷")
    parser.add_argument("--dry-run", action="store_true", help="只探测音频和分节信息，不下载文件")
    parser.add_argument("--refresh", action="store_true", help="忽略本地缓存，重新下载并校验")
    parser.add_argument("--workers", type=int, default=3, help="并行下载数，默认 3")
    args = parser.parse_args()

    init_db()
    papers = _papers(args.paper_id)
    if not papers:
        print(json.dumps({"ok": False, "message": "没有找到匹配的 CET4/CET6 试卷"}, ensure_ascii=False))
        return 1

    def sync_one(paper: Any) -> tuple[dict[str, Any], bool]:
        label = f"{paper['title']} [{paper['id']}]"
        try:
            if args.dry_run:
                metadata = exam_audio.fetch_source_metadata(paper)
                result = {
                    "paper_id": paper["id"],
                    "source_url": metadata["source_url"],
                    "pieces": len(metadata["pieces"]),
                    "transcript_pieces": len(metadata["transcript"]),
                }
                return result, False
            else:
                result = exam_audio.sync_paper_audio(paper["id"], paper["user_id"], refresh=args.refresh)
                return {"paper_id": paper["id"], "status": result["status"], "assets": len(result["assets"])}, False
        except Exception as exc:
            return {"paper_id": paper["id"], "title": label, "status": "failed", "error": str(exc)}, True

    failures = 0
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        futures = [executor.submit(sync_one, paper) for paper in papers]
        for future in as_completed(futures):
            result, failed = future.result()
            failures += int(failed)
            print(json.dumps(result, ensure_ascii=False), flush=True)

    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
