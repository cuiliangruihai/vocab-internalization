"""Keep the local word-book material and audio queues running to completion.

This worker talks to the same stdio MCP server that Codex uses.  It is useful
for long-running local enrichment because a single MCP call only starts a
bounded, resumable batch; this process keeps the session alive and starts the
next batch automatically.
"""

from __future__ import annotations

import asyncio
import json
import os
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


PROJECT_ROOT = os.environ.get("VOCAB_PROJECT_DIR", "/Users/reha/项目/learn_English")
SERVER_ENV = {
    "PYTHONPATH": PROJECT_ROOT,
    "VOCAB_PROJECT_DIR": PROJECT_ROOT,
}


def decode(result: Any) -> dict[str, Any]:
    return json.loads(result.content[0].text)


def compact_job(job: dict[str, Any]) -> str:
    values = {
        key: job.get(key)
        for key in (
            "job_id",
            "kind",
            "status",
            "processed",
            "total",
            "completed",
            "failed",
            "skipped",
            "last_term",
            "last_error",
            "model",
            "voice",
        )
    }
    return json.dumps(values, ensure_ascii=False)


async def get_status(session: ClientSession) -> dict[str, Any]:
    result = await session.call_tool(
        "vocab_get_wordbook_enrichment_status",
        {"params": {"response_format": "json"}},
    )
    return decode(result)


async def wait_for_job(session: ClientSession, job_id: str) -> dict[str, Any]:
    while True:
        await asyncio.sleep(30)
        result = await session.call_tool(
            "vocab_get_wordbook_job_status",
            {"params": {"job_id": job_id, "response_format": "json"}},
        )
        job = decode(result)
        print("JOB", compact_job(job), flush=True)
        if job.get("status") in {"completed", "failed"}:
            return job


async def run() -> None:
    params = StdioServerParameters(
        command="/opt/anaconda3/bin/python",
        args=["-m", "mcp_server.server"],
        cwd="/tmp",
        env=SERVER_ENV,
    )
    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            repair = await session.call_tool(
                "vocab_repair_legacy_cet46_entries",
                {"params": {"response_format": "json"}},
            )
            print("REPAIR", repair.content[0].text, flush=True)
            backfill = await session.call_tool(
                "vocab_backfill_wordbook_materials",
                {"params": {"response_format": "json"}},
            )
            print("BACKFILL", backfill.content[0].text, flush=True)

            material_round = 0
            while True:
                status = await get_status(session)
                union = status.get("union", {})
                print(
                    "MATERIAL_STATUS",
                    json.dumps(
                        {
                            "round": material_round,
                            "complete_terms": union.get("complete_terms"),
                            "unique_terms": union.get("unique_terms"),
                            "incomplete_terms": union.get("incomplete_terms"),
                        },
                        ensure_ascii=False,
                    ),
                    flush=True,
                )
                if not union.get("incomplete_terms"):
                    break
                started = await session.call_tool(
                    "vocab_start_wordbook_enrichment",
                    {
                        "params": {
                            "max_items": 5000,
                            "parallelism": 1,
                            "batch_size": 20,
                            "model": "deepseek-v4-pro",
                            "response_format": "json",
                        }
                    },
                )
                job = decode(started)
                print("START_MATERIAL", compact_job(job), flush=True)
                await wait_for_job(session, job["job_id"])
                material_round += 1

            audio_round = 0
            while True:
                status = await get_status(session)
                audio = status.get("audio", {})
                print(
                    "AUDIO_STATUS",
                    json.dumps(
                        {
                            "round": audio_round,
                            "ready": audio.get("complete_union_terms_with_audio"),
                            "missing": audio.get("missing_for_complete_union"),
                            "cached_files": audio.get("cached_files"),
                        },
                        ensure_ascii=False,
                    ),
                    flush=True,
                )
                if not audio.get("missing_for_complete_union"):
                    break
                started = await session.call_tool(
                    "vocab_start_wordbook_audio",
                    {
                        "params": {
                            "max_items": 5000,
                            "parallelism": 2,
                            "force": False,
                            "response_format": "json",
                        }
                    },
                )
                job = decode(started)
                print("START_AUDIO", compact_job(job), flush=True)
                await wait_for_job(session, job["job_id"])
                audio_round += 1


if __name__ == "__main__":
    asyncio.run(run())
