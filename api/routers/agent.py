from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from api import deps
from api.routers import auth
from api.schemas import AgentChatRequest, ItemCreate
from api.services import agent as agent_service
from api.services import learning_sets as learning_sets_service
from api.services.learning_item_intake import intake_learning_item

router = APIRouter()


@router.post("/api/agent/chat")
def agent_chat(payload: AgentChatRequest, user_id: str | None = Depends(auth.optional_user)) -> dict[str, Any]:
    agent_items, provider = agent_service.sensenova_agent_items(payload.message, deps.load_env_file)
    if not agent_items:
        agent_items = agent_service.dictionary_agent_items(payload.message)
        if agent_items:
            provider = "dictionary_parser"
    if not agent_items:
        if len(payload.message) <= 500:
            agent_items = agent_service.local_agent_items(payload.message)
            provider = "local_fallback" if provider in {"error", "invalid_json", "not_configured", "disabled"} else "local"
    if not agent_items:
        return {
            "reply": "我没有识别到明确要添加的英文单词或短语。你可以直接说：学习 apple，banana；也可以粘贴带有音标和中文释义的词典条目。",
            "created_items": [],
            "existing_items": [],
            "provider": provider,
        }

    created_items = []
    existing_items = []
    for agent_item in agent_items:
        term = agent_item["text"]
        result = intake_learning_item(
            ItemCreate(
                text=term,
                item_type=agent_item["item_type"],
                meaning_zh=agent_item["meaning_zh"],
                phonetic=agent_item.get("phonetic"),
                phonetic_parts=agent_item.get("phonetic_parts"),
                priority=agent_item["priority"],
                note=agent_item["note"],
            ),
            user_id=user_id,
            source_type="manual",
            explicit_priority=False,
            explicit_import=True,
            allow_new_sense=True,
        )
        if result["outcome"] != "skipped":
            with deps.connect() as conn:
                personal_set_id = learning_sets_service.ensure_personal_set(conn, user_id)
                learning_sets_service.add_item_to_set(
                    conn,
                    set_id=personal_set_id,
                    user_id=user_id,
                    item=result["item"],
                )
        if result["outcome"] == "created":
            created_items.append(result["item"])
        else:
            existing_items.append(result["item"])

    created_names = "、".join(item["text"] for item in created_items)
    existing_names = "、".join(item["text"] for item in existing_items)
    parts = []
    if created_items:
        parts.append(f"已添加 {len(created_items)} 个学习项：{created_names}")
    if existing_items:
        parts.append(f"{len(existing_items)} 个已存在：{existing_names}")
    return {
        "reply": "；".join(parts) + "。你可以在学习项列表查看，或直接开始练习。",
        "created_items": created_items,
        "existing_items": existing_items,
        "provider": provider,
    }
