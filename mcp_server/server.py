from __future__ import annotations

import asyncio
import json
import logging
import os
from enum import Enum
from pathlib import Path
from typing import Any, Literal

import httpx
from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, ConfigDict, Field

# FastMCP launches stdio servers from the client's working directory.  Set the
# project root before importing api.config so its SQLite/audio defaults remain
# tied to this project when Codex starts the server from another directory.
PROJECT_ROOT = Path(os.environ.get("VOCAB_PROJECT_DIR", Path(__file__).resolve().parent.parent)).resolve()
os.chdir(PROJECT_ROOT)

from mcp_server import wordbook_jobs

API_BASE_URL = os.environ.get("VOCAB_API_BASE_URL", "http://127.0.0.1:5174/api").rstrip("/")
logging.getLogger("httpx").setLevel(logging.WARNING)

mcp = FastMCP("vocab_mcp")

Skill = Literal["reading", "listening", "spelling", "speaking", "usage"]


class ResponseFormat(str, Enum):
    JSON = "json"
    MARKDOWN = "markdown"


class VocabModel(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True, extra="forbid")


class EmptyInput(VocabModel):
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or a compact 'markdown' summary.")


class ListItemsInput(VocabModel):
    status: Literal["learning", "recognized", "active", "internalized", "archived"] | None = Field(default=None, description="Filter by learning item status.")
    priority: Literal["core", "recognize"] | None = Field(default=None, description="Filter by learning priority.")
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] | None = Field(default=None, description="Filter by learning item type.")
    filter: Literal["mistakes"] | None = Field(default=None, description="Use 'mistakes' to return only items with mistake records.")
    sort: Literal["recent", "next_review", "lowest_score", "mistakes"] = Field(default="recent", description="Sort order.")
    limit: int = Field(default=20, ge=1, le=100, description="Maximum number of items to return.")
    offset: int = Field(default=0, ge=0, description="Number of items to skip.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class ItemIdInput(VocabModel):
    item_id: str = Field(..., min_length=1, description="Learning item ID.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class CreateItemInput(VocabModel):
    text: str = Field(..., min_length=1, max_length=255, description="English word, phrase, collocation, or sentence pattern, e.g. 'approach'.")
    meaning_zh: str = Field(..., min_length=1, description="Chinese meaning, e.g. '方法；接近'.")
    item_type: Literal["word", "phrase", "collocation", "sentence_pattern"] = Field(default="word", description="Learning item type.")
    priority: Literal["core", "recognize"] = Field(default="core", description="core creates five skill dimensions; recognize creates reading/listening only.")
    phonetic: str | None = Field(default=None, description="Optional phonetic notation.")
    example_sentence: str | None = Field(default=None, description="Optional example sentence.")
    example_translation: str | None = Field(default=None, description="Optional Chinese translation for the example.")
    note: str | None = Field(default=None, description="Optional note.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class AgentAddItemsInput(VocabModel):
    message: str = Field(..., min_length=1, description="Natural-language request, e.g. '帮我学习 apple, banana'.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class TodayPracticeInput(VocabModel):
    skill: Skill | Literal["mixed"] = Field(default="mixed", description="Practice mode: one skill or 'mixed'.")
    limit: int = Field(default=50, ge=1, le=50, description="Maximum tasks to return after filtering.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookSettingsInput(VocabModel):
    daily_new_goal: int = Field(..., ge=1, le=200, description="Daily new vocabulary target.")
    start: bool = Field(default=False, description="When true, mark the CET4/6 word book as active.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class GeneratePracticeInput(VocabModel):
    item_id: str = Field(..., min_length=1, description="Learning item ID.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookEnrichmentInput(VocabModel):
    book_ids: list[Literal["cet4-6", "cet4", "cet6", "kaoyan-english", "ielts-english"]] | None = Field(
        default=None,
        description="Built-in word books to process. Omit to process all five books.",
        max_length=5,
    )
    max_items: int = Field(default=100, ge=1, le=5000, description="Maximum unique terms for this resumable run.")
    parallelism: int = Field(default=1, ge=1, le=2, description="Concurrent model requests. Use 1 when the provider rate-limits.")
    batch_size: int = Field(default=5, ge=1, le=20, description="Terms per model request. Use 20 with deepseek-v4-pro or 5 with the default model.")
    model: Literal["sensenova-6.7-flash-lite", "sensenova-6.8-flash-lite", "deepseek-v4-pro", "deepseek-v4-flash"] | None = Field(
        default=None,
        description="Optional model override for this job only; the saved application default is unchanged.",
    )
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookAudioInput(VocabModel):
    book_ids: list[Literal["cet4-6", "cet4", "cet6", "kaoyan-english", "ielts-english"]] | None = Field(
        default=None,
        description="Built-in word books to process. Omit to process all five books.",
        max_length=5,
    )
    max_items: int = Field(default=100, ge=1, le=5000, description="Maximum complete unique terms for this resumable run.")
    parallelism: int = Field(default=2, ge=1, le=4, description="Concurrent TTS requests. Start with 2 and increase only if the provider permits it.")
    force: bool = Field(default=False, description="Regenerate existing local recordings. Normally leave false.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookJobStatusInput(VocabModel):
    job_id: str | None = Field(default=None, description="Job ID returned by a start tool. Omit to list recent jobs.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookFailuresInput(VocabModel):
    book_ids: list[Literal["cet4-6", "cet4", "cet6", "kaoyan-english", "ielts-english"]] | None = Field(
        default=None,
        description="Built-in word books to inspect. Omit to inspect all five books.",
        max_length=5,
    )
    limit: int = Field(default=50, ge=1, le=100, description="Maximum entries to return.")
    offset: int = Field(default=0, ge=0, description="Number of entries to skip.")
    failed_only: bool = Field(default=False, description="When true, return only entries marked failed; otherwise include all incomplete entries.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookTermsInput(VocabModel):
    book_ids: list[Literal["cet4-6", "cet4", "cet6", "kaoyan-english", "ielts-english"]] | None = Field(
        default=None,
        description="Built-in word books to inspect. Omit to inspect all five books.",
        max_length=5,
    )
    limit: int = Field(default=10, ge=1, le=100, description="Maximum distinct incomplete terms to return.")
    offset: int = Field(default=0, ge=0, description="Number of distinct terms to skip.")
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class WordBookLegacyRepairInput(VocabModel):
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


class ExternalWordBookMaterial(VocabModel):
    text: str = Field(..., min_length=1, max_length=255, description="Exact English term from the word book.")
    meaning_zh: str = Field(..., min_length=1, description="Concise Chinese meaning.")
    phonetic: str = Field(..., min_length=1, description="IPA pronunciation, e.g. /əˈproʊtʃ/.")
    example_sentence: str = Field(..., min_length=1, description="Short natural English example sentence.")
    example_translation: str = Field(..., min_length=1, description="Chinese translation of the example sentence.")
    phonetic_parts: list[dict[str, str]] | None = Field(default=None, description="Optional syllable and IPA parts.")


class ApplyExternalMaterialsInput(VocabModel):
    items: list[ExternalWordBookMaterial] = Field(..., min_length=1, max_length=100, description="Complete materials generated by Doubao or another external generator.")
    book_ids: list[Literal["cet4-6", "cet4", "cet6", "kaoyan-english", "ielts-english"]] | None = Field(
        default=None,
        description="Built-in word books to update. Omit to update matching entries in all five books.",
        max_length=5,
    )
    response_format: ResponseFormat = Field(default=ResponseFormat.JSON, description="Return 'json' or 'markdown'.")


def _json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _format_error(error: Exception) -> str:
    if isinstance(error, httpx.ConnectError):
        return f"Error: Cannot connect to the vocabulary API at {API_BASE_URL}. Start the app with `npm run dev` or set VOCAB_API_BASE_URL."
    if isinstance(error, httpx.TimeoutException):
        return "Error: Vocabulary API request timed out. Try again or check whether the local server is busy."
    if isinstance(error, httpx.HTTPStatusError):
        detail = ""
        try:
            payload = error.response.json()
            detail = payload.get("detail") or payload.get("error") or ""
        except Exception:
            detail = error.response.text[:300]
        return f"Error: Vocabulary API returned HTTP {error.response.status_code}. {detail}".strip()
    return f"Error: Unexpected failure: {type(error).__name__}"


async def _request(method: str, path: str, **kwargs: Any) -> dict[str, Any]:
    try:
        async with httpx.AsyncClient(base_url=API_BASE_URL, timeout=30.0) as client:
            response = await client.request(method, path, **kwargs)
            response.raise_for_status()
            if response.status_code == 204:
                return {}
            return response.json()
    except Exception as error:
        raise RuntimeError(_format_error(error)) from error


def _maybe_markdown(data: Any, response_format: ResponseFormat, summary: str) -> str:
    if response_format == ResponseFormat.MARKDOWN:
        return summary
    return _json(data)


def _job_markdown(data: dict[str, Any]) -> str:
    return "\n".join(
        [
            f"# Vocabulary Job · {data.get('kind', 'unknown')}",
            f"- ID: {data.get('job_id', '-')}",
            f"- Status: {data.get('status', '-')}",
            f"- Processed: {data.get('processed', 0)} / {data.get('total', '?')}",
            f"- Completed: {data.get('completed', 0)} · Failed: {data.get('failed', 0)} · Skipped: {data.get('skipped', 0)}",
            f"- Remaining: {data.get('remaining', '?')}",
            f"- Last term: {data.get('last_term', '-')}",
        ]
    )


def _status_markdown(data: dict[str, Any]) -> str:
    union = data.get("union", {})
    audio = data.get("audio", {})
    lines = [
        "# Word Book Material Status",
        f"- Union: {union.get('complete_terms', 0)} / {union.get('unique_terms', 0)} complete",
        f"- Audio: {audio.get('complete_union_terms_with_audio', 0)} ready; {audio.get('missing_for_complete_union', 0)} missing",
    ]
    for book in data.get("books", []):
        lines.append(f"- {book.get('name', book.get('book_id'))}: {book.get('complete_entries', 0)} / {book.get('total_entries', 0)} complete; failed {book.get('failed_entries', 0)}")
    return "\n".join(lines)


def _stats_markdown(data: dict[str, Any]) -> str:
    summary = data.get("summary", {})
    word_book = data.get("word_book", {})
    weak = data.get("weak_items", [])[:5]
    lines = [
        "# Vocabulary Stats",
        f"- Learning items: {summary.get('total_items', 0)}",
        f"- Due skill reviews today: {summary.get('due_today', 0)}",
        f"- Accuracy: {summary.get('accuracy_rate', 0)}%",
        f"- Mistakes: {summary.get('mistakes_total', 0)}",
        "",
        "## Word Book",
        f"- {word_book.get('name', 'Word book')}: {word_book.get('matched_items', 0)} / {word_book.get('total_words', 0)} ({word_book.get('coverage_percent', 0)}%)",
        f"- Daily new goal: {word_book.get('daily_new_goal', 0)}",
    ]
    if weak:
        lines.extend(["", "## Weak Items"])
        lines.extend(f"- {item.get('text')} ({item.get('meaning_zh')}): avg {item.get('average_score')}" for item in weak)
    return "\n".join(lines)


def _items_markdown(data: dict[str, Any]) -> str:
    items = data.get("items", [])
    lines = [f"# Learning Items ({data.get('count', len(items))}/{data.get('total', len(items))})"]
    lines.extend(f"- {item.get('text')} ({item.get('meaning_zh')}) · {item.get('status')} · {item.get('priority')}" for item in items)
    return "\n".join(lines)


def _item_markdown(item: dict[str, Any]) -> str:
    skills = item.get("skills", {})
    lines = [
        f"# {item.get('text')}",
        f"- Meaning: {item.get('meaning_zh')}",
        f"- Type: {item.get('item_type')}",
        f"- Status: {item.get('status')}",
        f"- Priority: {item.get('priority')}",
        "",
        "## Skills",
    ]
    lines.extend(f"- {skill}: {score}" for skill, score in skills.items())
    mistakes = item.get("mistakes", [])
    if mistakes:
        lines.extend(["", "## Recent Mistakes"])
        lines.extend(f"- {mistake.get('skill')}: {mistake.get('user_answer')} -> {mistake.get('correct_answer')}" for mistake in mistakes[:5])
    return "\n".join(lines)


def _practice_markdown(data: dict[str, Any]) -> str:
    tasks = data.get("tasks", [])
    lines = [f"# Practice Tasks ({len(tasks)})"]
    lines.extend(f"- {task.get('skill')} · {task.get('task_type')} · {task.get('prompt')}" for task in tasks)
    return "\n".join(lines)


def _wordbook_markdown(data: dict[str, Any]) -> str:
    book = data.get("word_book", data)
    return "\n".join(
        [
            f"# {book.get('name', 'Word Book')}",
            f"- Active: {book.get('is_active')}",
            f"- Progress: {book.get('matched_items', 0)} / {book.get('total_words', 0)} ({book.get('coverage_percent', 0)}%)",
            f"- Daily new goal: {book.get('daily_new_goal', 0)}",
            f"- Today new items: {book.get('today_new_items', 0)}",
            f"- Remaining: {book.get('remaining_words', 0)}",
            f"- Estimated days: {book.get('estimated_days', 0)}",
        ]
    )


@mcp.tool(
    name="vocab_get_stats",
    annotations={"title": "Get Vocabulary Stats", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_get_stats(params: EmptyInput = EmptyInput()) -> str:
    """Get global learning stats, weak items, review pressure, and CET4/6 word book progress."""
    data = await _request("GET", "/stats")
    return _maybe_markdown(data, params.response_format, _stats_markdown(data))


@mcp.tool(
    name="vocab_list_items",
    annotations={"title": "List Vocabulary Items", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_list_items(params: ListItemsInput) -> str:
    """List learning items with filters, sorting, and pagination."""
    query: dict[str, str] = {"sort": params.sort}
    for key in ("status", "priority", "item_type", "filter"):
        value = getattr(params, key)
        if value:
            query[key] = value
    data = await _request("GET", "/items", params=query)
    all_items = data.get("items", [])
    items = all_items[params.offset : params.offset + params.limit]
    result = {
        "total": len(all_items),
        "count": len(items),
        "offset": params.offset,
        "limit": params.limit,
        "has_more": params.offset + len(items) < len(all_items),
        "next_offset": params.offset + len(items) if params.offset + len(items) < len(all_items) else None,
        "items": items,
    }
    return _maybe_markdown(result, params.response_format, _items_markdown(result))


@mcp.tool(
    name="vocab_get_item",
    annotations={"title": "Get Vocabulary Item", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_get_item(params: ItemIdInput) -> str:
    """Get one learning item with skill states, review schedule, word book match, and recent mistakes."""
    data = await _request("GET", f"/items/{params.item_id}")
    return _maybe_markdown(data, params.response_format, _item_markdown(data))


@mcp.tool(
    name="vocab_create_item",
    annotations={"title": "Create Vocabulary Item", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": False, "openWorldHint": False},
)
async def vocab_create_item(params: CreateItemInput) -> str:
    """Create a learning item and automatically initialize its skill states."""
    payload = params.model_dump(exclude={"response_format"}, exclude_none=True)
    data = await _request("POST", "/items", json=payload)
    return _maybe_markdown(data, params.response_format, _item_markdown(data))


@mcp.tool(
    name="vocab_agent_add_items",
    annotations={"title": "Add Items With Learning Agent", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": False, "openWorldHint": True},
)
async def vocab_agent_add_items(params: AgentAddItemsInput) -> str:
    """Ask the built-in learning agent to extract requested English terms and add them as learning items."""
    data = await _request("POST", "/agent/chat", json={"message": params.message})
    if params.response_format == ResponseFormat.MARKDOWN:
        created = ", ".join(item.get("text", "") for item in data.get("created_items", [])) or "none"
        existing = ", ".join(item.get("text", "") for item in data.get("existing_items", [])) or "none"
        return f"# Agent Add Items\n- Reply: {data.get('reply')}\n- Provider: {data.get('provider')}\n- Created: {created}\n- Existing: {existing}"
    return _json(data)


@mcp.tool(
    name="vocab_get_today_practice",
    annotations={"title": "Get Today Practice", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_get_today_practice(params: TodayPracticeInput = TodayPracticeInput()) -> str:
    """Get due practice tasks for today, optionally filtered by one skill or mixed mode."""
    query = {} if params.skill == "mixed" else {"skill": params.skill}
    data = await _request("GET", "/practice/today", params=query)
    data["tasks"] = data.get("tasks", [])[: params.limit]
    return _maybe_markdown(data, params.response_format, _practice_markdown(data))


@mcp.tool(
    name="vocab_generate_practice",
    annotations={"title": "Generate Item Practice", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_generate_practice(params: GeneratePracticeInput) -> str:
    """Generate or reuse pending practice tasks for a single learning item."""
    data = await _request("POST", f"/items/{params.item_id}/practice")
    return _maybe_markdown(data, params.response_format, _practice_markdown(data))


@mcp.tool(
    name="vocab_get_wordbook",
    annotations={"title": "Get Word Book", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_get_wordbook(params: EmptyInput = EmptyInput()) -> str:
    """Get CET4/6 word book progress and daily new-word target."""
    data = await _request("GET", "/wordbook")
    return _maybe_markdown(data, params.response_format, _wordbook_markdown(data))


@mcp.tool(
    name="vocab_update_wordbook_settings",
    annotations={"title": "Update Word Book Settings", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_update_wordbook_settings(params: WordBookSettingsInput) -> str:
    """Set the daily new-word target and optionally start the CET4/6 word book."""
    path = "/wordbook/start" if params.start else "/wordbook/settings"
    method = "POST" if params.start else "PUT"
    data = await _request(method, path, json={"daily_new_goal": params.daily_new_goal})
    return _maybe_markdown(data, params.response_format, _wordbook_markdown(data))


@mcp.tool(
    name="vocab_get_wordbook_enrichment_status",
    annotations={"title": "Get All Word Book Material Status", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_get_wordbook_enrichment_status(params: EmptyInput = EmptyInput()) -> str:
    """Read durable material and local-audio progress for CET4/6, CET4, CET6, postgraduate, and IELTS word books."""
    data = await asyncio.to_thread(wordbook_jobs.enrichment_status)
    return _maybe_markdown(data, params.response_format, _status_markdown(data))


@mcp.tool(
    name="vocab_repair_legacy_cet46_entries",
    annotations={"title": "Repair Legacy CET4/6 Entries", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_repair_legacy_cet46_entries(params: WordBookLegacyRepairInput = WordBookLegacyRepairInput()) -> str:
    """Back up and remove malformed combined CET4/6 import rows, restoring their clean word entries."""
    try:
        data = await asyncio.to_thread(wordbook_jobs.repair_legacy_cet46_entries)
    except Exception as error:
        return f"Error: {error}"
    if params.response_format == ResponseFormat.MARKDOWN:
        return "\n".join(
            [
                "# Repair Legacy CET4/6 Entries",
                f"- Deleted entries: {data.get('deleted_entries', 0)}",
                f"- Inserted clean terms: {data.get('inserted_terms', 0)}",
                f"- New total: {data.get('new_total_entries', 0)}",
                f"- Backup: {data.get('backup_table', 'none')} / {data.get('backup_id') or 'none'}",
            ]
        )
    return _json(data)


@mcp.tool(
    name="vocab_backfill_wordbook_materials",
    annotations={"title": "Backfill Duplicate Word Book Materials", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_backfill_wordbook_materials(params: WordBookTermsInput = WordBookTermsInput()) -> str:
    """Reuse complete local materials for duplicate terms before spending model quota."""
    try:
        data = await asyncio.to_thread(
            wordbook_jobs.backfill_wordbook_materials,
            list(params.book_ids) if params.book_ids else None,
        )
    except Exception as error:
        return f"Error: {error}"
    if params.response_format == ResponseFormat.MARKDOWN:
        return "\n".join(
            [
                "# Backfill Word Book Materials",
                f"- Source terms: {data['source_terms']}",
                f"- Backfilled terms: {data['backfilled_terms']}",
                f"- Updated entries: {data['updated_entries']}",
            ]
        )
    return _json(data)


@mcp.tool(
    name="vocab_start_wordbook_enrichment",
    annotations={"title": "Start Word Book Material Enrichment", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": True},
)
async def vocab_start_wordbook_enrichment(params: WordBookEnrichmentInput) -> str:
    """Start a resumable background job that fills meaning, IPA, example sentence, and Chinese example translation for every selected word-book term.

    The job updates all matching entries in the selected built-in books and can be called again after completion to continue remaining failures.
    Use vocab_get_wordbook_job_status with the returned job_id to monitor it.
    """
    try:
        data = await asyncio.to_thread(
            wordbook_jobs.start_material_job,
            list(params.book_ids) if params.book_ids else None,
            params.max_items,
            params.parallelism,
            params.batch_size,
            params.model,
        )
    except Exception as error:
        return f"Error: {error}"
    return _maybe_markdown(data, params.response_format, _job_markdown(data))


@mcp.tool(
    name="vocab_start_wordbook_audio",
    annotations={"title": "Prepare Word Book Audio", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": True},
)
async def vocab_start_wordbook_audio(params: WordBookAudioInput) -> str:
    """Start a resumable background job that creates local WAV recordings for all selected terms whose learning materials are complete."""
    try:
        data = await asyncio.to_thread(
            wordbook_jobs.start_audio_job,
            list(params.book_ids) if params.book_ids else None,
            params.max_items,
            params.parallelism,
            params.force,
        )
    except Exception as error:
        return f"Error: {error}"
    return _maybe_markdown(data, params.response_format, _job_markdown(data))


@mcp.tool(
    name="vocab_get_wordbook_job_status",
    annotations={"title": "Get Word Book Job Status", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_get_wordbook_job_status(params: WordBookJobStatusInput = WordBookJobStatusInput()) -> str:
    """Read one background word-book job or list recent material/audio jobs."""
    try:
        data = await asyncio.to_thread(wordbook_jobs.job_status, params.job_id)
    except Exception as error:
        return f"Error: {error}"
    if "jobs" in data:
        summary = "\n".join(
            f"- {job.get('job_id')}: {job.get('kind')} · {job.get('status')} · {job.get('processed', 0)}/{job.get('total', '?')}"
            for job in data["jobs"]
        ) or "- no jobs"
        return _maybe_markdown(data, params.response_format, "# Word Book Jobs\n" + summary)
    return _maybe_markdown(data, params.response_format, _job_markdown(data))


@mcp.tool(
    name="vocab_list_wordbook_failures",
    annotations={"title": "List Word Book Material Failures", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_list_wordbook_failures(params: WordBookFailuresInput = WordBookFailuresInput()) -> str:
    """List failed or incomplete word-book entries with their last enrichment error, so a later run can target the problematic terms."""
    try:
        data = await asyncio.to_thread(
            wordbook_jobs.list_failures,
            list(params.book_ids) if params.book_ids else None,
            params.limit,
            params.offset,
            not params.failed_only,
        )
    except Exception as error:
        return f"Error: {error}"
    if params.response_format == ResponseFormat.MARKDOWN:
        lines = [f"# Word Book Failures ({data['offset'] + 1}-{data['offset'] + data['count']} / {data['total']})"]
        lines.extend(f"- {item.get('book_id')} · {item.get('text')} · {item.get('enrichment_error') or '资料不完整'}" for item in data["items"])
        return "\n".join(lines)
    return _json(data)


@mcp.tool(
    name="vocab_list_wordbook_incomplete_terms",
    annotations={"title": "List Incomplete Word Book Terms", "readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_list_wordbook_incomplete_terms(params: WordBookTermsInput = WordBookTermsInput()) -> str:
    """Return a paginated list of distinct incomplete terms for an external generator such as Doubao."""
    try:
        data = await asyncio.to_thread(
            wordbook_jobs.list_incomplete_terms,
            list(params.book_ids) if params.book_ids else None,
            params.limit,
            params.offset,
        )
    except Exception as error:
        return f"Error: {error}"
    if params.response_format == ResponseFormat.MARKDOWN:
        return f"# Incomplete Terms ({data['offset'] + 1}-{data['offset'] + data['count']} / {data['total']})\n" + "\n".join(f"- {term}" for term in data["terms"])
    return _json(data)


@mcp.tool(
    name="vocab_apply_wordbook_materials",
    annotations={"title": "Apply External Word Book Materials", "readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
)
async def vocab_apply_wordbook_materials(params: ApplyExternalMaterialsInput) -> str:
    """Write complete externally generated meaning, IPA, example, and translation fields into matching word-book entries.

    Use this after asking Doubao to generate JSON for terms returned by vocab_list_wordbook_incomplete_terms.
    Incomplete or unknown terms are reported and are not marked complete.
    """
    try:
        data = await asyncio.to_thread(
            wordbook_jobs.apply_external_materials,
            [item.model_dump() for item in params.items],
            list(params.book_ids) if params.book_ids else None,
        )
    except Exception as error:
        return f"Error: {error}"
    if params.response_format == ResponseFormat.MARKDOWN:
        return "\n".join(
            [
                "# Apply Word Book Materials",
                f"- Applied terms: {data['applied_terms']}",
                f"- Updated entries: {data['updated_entries']}",
                f"- Not found: {', '.join(data['not_found']) or 'none'}",
                f"- Invalid: {', '.join(data['invalid']) or 'none'}",
            ]
        )
    return _json(data)


@mcp.resource("vocab://stats")
async def vocab_stats_resource() -> str:
    """Current vocabulary learning dashboard data."""
    return await vocab_get_stats(EmptyInput(response_format=ResponseFormat.JSON))


@mcp.resource("vocab://wordbook/cet4-6")
async def vocab_wordbook_resource() -> str:
    """Current CET4/6 word book progress."""
    return await vocab_get_wordbook(EmptyInput(response_format=ResponseFormat.JSON))


@mcp.resource("vocab://items/{item_id}")
async def vocab_item_resource(item_id: str) -> str:
    """Learning item details by ID."""
    return await vocab_get_item(ItemIdInput(item_id=item_id, response_format=ResponseFormat.JSON))


if __name__ == "__main__":
    mcp.run()
