from __future__ import annotations

import json
from typing import Any


TOOL_NAME = "add_learning_items"

ADD_LEARNING_ITEMS_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": TOOL_NAME,
        "description": "将用户明确要求学习的英文单词、短语或句型添加为学习项。一次调用可以添加多个学习项。",
        "parameters": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "items": {
                    "type": "array",
                    "description": "需要添加的学习项列表",
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "text": {"type": "string", "description": "英文单词、短语或句型"},
                            "meaning_zh": {"type": "string", "description": "简洁准确的中文释义"},
                            "item_type": {
                                "type": "string",
                                "enum": ["word", "phrase", "collocation", "sentence_pattern"],
                            },
                            "phonetic": {"type": ["string", "null"]},
                            "phonetic_parts": {
                                "type": ["array", "null"],
                                "items": {
                                    "type": "object",
                                    "additionalProperties": False,
                                    "properties": {
                                        "syllable": {"type": "string"},
                                        "phonetic": {"type": "string"},
                                    },
                                    "required": ["syllable", "phonetic"],
                                },
                            },
                            "example_sentence": {"type": ["string", "null"]},
                            "example_translation": {"type": ["string", "null"]},
                            "priority": {"type": "string", "enum": ["core", "recognize"]},
                            "note": {"type": ["string", "null"]},
                        },
                        "required": ["text"],
                    },
                }
            },
            "required": ["items"],
        },
    },
}


def tool_arguments(tool_call: dict[str, Any]) -> dict[str, Any] | None:
    """Decode the JSON arguments from an OpenAI-compatible tool call."""
    function = tool_call.get("function")
    if not isinstance(function, dict):
        return None
    arguments = function.get("arguments")
    if isinstance(arguments, dict):
        return arguments
    if not isinstance(arguments, str):
        return None
    try:
        decoded = json.loads(arguments)
    except (TypeError, ValueError):
        return None
    return decoded if isinstance(decoded, dict) else None


def normalize_tool_calls(tool_calls: Any) -> list[dict[str, Any]]:
    """Keep only valid add-learning-items calls and normalize their shape."""
    normalized: list[dict[str, Any]] = []
    if not isinstance(tool_calls, list):
        return normalized

    for index, call in enumerate(tool_calls):
        if not isinstance(call, dict):
            continue
        function = call.get("function")
        if not isinstance(function, dict) or function.get("name") != TOOL_NAME:
            continue
        arguments = tool_arguments(call)
        if not arguments or not isinstance(arguments.get("items"), list):
            continue
        normalized.append(
            {
                "id": str(call.get("id") or f"call_{TOOL_NAME}_{index + 1}"),
                "type": "function",
                "function": {
                    "name": TOOL_NAME,
                    "arguments": json.dumps(arguments, ensure_ascii=False),
                },
            }
        )
    return normalized


def items_from_tool_calls(tool_calls: Any) -> list[dict[str, Any]]:
    """Flatten item arguments from all add-learning-items calls."""
    items: list[dict[str, Any]] = []
    for call in normalize_tool_calls(tool_calls):
        arguments = tool_arguments(call)
        if arguments and isinstance(arguments.get("items"), list):
            items.extend(item for item in arguments["items"] if isinstance(item, dict))
    return items
