from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from typing import Any, Callable, Literal

import httpx

from api.config import SENSENOVA_API_URL, SENSENOVA_MODEL
from api.services.agent_tools import ADD_LEARNING_ITEMS_TOOL, items_from_tool_calls, normalize_tool_calls
from api.utils import normalize_term


logger = logging.getLogger(__name__)

_AGENT_KEY_LOCK = threading.Condition()
_AGENT_KEY_CURSOR = 0
_AGENT_KEY_STATES: dict[str, dict[str, float | int]] = {}
_AGENT_MAX_IN_FLIGHT_PER_KEY = 1
_AGENT_KEY_ACQUIRE_TIMEOUT_SECONDS = 90.0
_AGENT_KEY_COOLDOWN_SECONDS = 15.0
_AGENT_AUTH_FAILURE_COOLDOWN_SECONDS = 300.0
_AGENT_RATE_LIMIT_COOLDOWN_SECONDS = 90.0
# A form judgment only sharpens an optional merge hint. Waiting longer than this
# is worse than leaving the word pending, because it blocks the card that just
# opened.
INFLECTION_TIMEOUT_SECONDS = 5.0


def _configured_sensenova_api_keys() -> list[str]:
    raw_pool = os.environ.get("SENSENOVA_API_KEYS", "")
    keys = [part.strip() for part in raw_pool.replace("\n", ",").split(",") if part.strip()]
    if not keys:
        legacy_key = os.environ.get("SENSENOVA_API_KEY", "").strip()
        if legacy_key:
            keys = [legacy_key]
    return list(dict.fromkeys(keys))


def _sync_sensenova_key_states(keys: list[str]) -> None:
    current = set(keys)
    for key in list(_AGENT_KEY_STATES):
        if key not in current and _AGENT_KEY_STATES[key].get("in_flight", 0) == 0:
            del _AGENT_KEY_STATES[key]
    for key in keys:
        _AGENT_KEY_STATES.setdefault(key, {"in_flight": 0, "cooldown_until": 0.0, "failures": 0})


def _acquire_sensenova_api_key(
    excluded: set[str] | None = None,
    *,
    deadline: float | None = None,
) -> tuple[str, int] | None:
    """Reserve one key, keeping at most one request in flight per key.

    The key pool is shared by lookup, context enrichment, chat, and bulk
    enrichment. A plain round-robin cursor is not enough because those paths
    can run concurrently and would otherwise pile requests onto a provider
    key's parallel/TPM limit.
    """
    global _AGENT_KEY_CURSOR
    keys = _configured_sensenova_api_keys()
    if not keys:
        return None
    excluded = excluded or set()
    now = time.monotonic()
    cap_deadline = now + _AGENT_KEY_ACQUIRE_TIMEOUT_SECONDS
    effective_deadline = cap_deadline if deadline is None else min(deadline, cap_deadline)
    with _AGENT_KEY_LOCK:
        _sync_sensenova_key_states(keys)
        while True:
            now = time.monotonic()
            for offset in range(len(keys)):
                index = (_AGENT_KEY_CURSOR + offset) % len(keys)
                key = keys[index]
                if key in excluded:
                    continue
                state = _AGENT_KEY_STATES[key]
                if state["in_flight"] >= _AGENT_MAX_IN_FLIGHT_PER_KEY or state["cooldown_until"] > now:
                    continue
                state["in_flight"] += 1
                _AGENT_KEY_CURSOR = (index + 1) % len(keys)
                return key, index

            remaining_keys = [key for key in keys if key not in excluded]
            if not remaining_keys:
                return None
            if all(
                _AGENT_KEY_STATES[key]["in_flight"] == 0
                and _AGENT_KEY_STATES[key]["cooldown_until"] > effective_deadline
                for key in remaining_keys
            ):
                return None
            remaining = effective_deadline - now
            if remaining <= 0:
                return None
            _AGENT_KEY_LOCK.wait(timeout=min(remaining, 0.25))


def _release_sensenova_api_key(key: str, *, failed: bool = False, status_code: int | None = None) -> None:
    with _AGENT_KEY_LOCK:
        state = _AGENT_KEY_STATES.get(key)
        if not state:
            return
        state["in_flight"] = max(0, state["in_flight"] - 1)
        if failed:
            state["failures"] += 1
            if status_code in {401, 403}:
                cooldown = _AGENT_AUTH_FAILURE_COOLDOWN_SECONDS
            elif status_code == 429:
                cooldown = _AGENT_RATE_LIMIT_COOLDOWN_SECONDS
            else:
                cooldown = _AGENT_KEY_COOLDOWN_SECONDS
            state["cooldown_until"] = max(state["cooldown_until"], time.monotonic() + cooldown)
        else:
            state["failures"] = 0
            state["cooldown_until"] = 0.0
        _AGENT_KEY_LOCK.notify_all()


def _sensenova_post(
    payload: dict[str, Any],
    load_env: Callable[[], None],
    *,
    timeout: float,
    parse_response: Callable[[dict[str, Any]], Any],
) -> tuple[Any | None, str]:
    """Call the provider with per-key serialization and failover.

    A failed key is not immediately reused. The next configured key is tried
    in the same request, while the cooldown prevents a bad/rate-limited key
    from repeatedly slowing every subsequent lookup.
    """
    load_env()
    if os.environ.get("SENSENOVA_AGENT_ENABLED", "true").lower() == "false":
        return None, "disabled"
    keys = _configured_sensenova_api_keys()
    if not keys:
        return None, "not_configured"

    api_url = os.environ.get("SENSENOVA_API_URL", SENSENOVA_API_URL)
    attempted: set[str] = set()
    failures: list[str] = []
    overall_deadline = time.monotonic() + max(0.0, float(timeout))
    for _attempt in range(len(keys)):
        if overall_deadline - time.monotonic() <= 0.05:
            break
        reserved = _acquire_sensenova_api_key(attempted, deadline=overall_deadline)
        if not reserved:
            break
        api_key, key_index = reserved
        request_timeout = overall_deadline - time.monotonic()
        if request_timeout <= 0.05:
            _release_sensenova_api_key(api_key)
            break
        attempted.add(api_key)
        status_code: int | None = None
        try:
            response = httpx.post(
                api_url,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=payload,
                timeout=request_timeout,
            )
            status_code = getattr(response, "status_code", None)
            response.raise_for_status()
            parsed = parse_response(response.json())
            if parsed is None:
                raise ValueError("provider returned an empty or invalid response")
            _release_sensenova_api_key(api_key)
            return parsed, "sensenova"
        except Exception as exc:
            _release_sensenova_api_key(api_key, failed=True, status_code=status_code)
            error_name = type(exc).__name__
            failures.append(error_name)
            logger.warning(
                "Sensenova request failed on key slot %d/%d (%s, status=%s); trying another key",
                key_index + 1,
                len(keys),
                error_name,
                status_code or "unknown",
            )

    if failures:
        logger.error("Sensenova request exhausted %d key(s): %s", len(failures), ", ".join(failures))
        return None, "error"
    logger.warning("Sensenova request could not acquire an available key")
    return None, "busy"


def sensenova_api_key_count() -> int:
    return len(_configured_sensenova_api_keys())

COMMON_MEANINGS = {
    "apple": "苹果",
    "banana": "香蕉",
    "orange": "橙子；橙色",
    "grape": "葡萄",
    "approach": "方法；接近",
    "maintain": "维持；保持",
    "motivation": "动力；积极性",
    "give up": "放弃",
    "useful": "有用的；有益的",
    "become": "变成；成为",
}

AGENT_STOPWORDS = {
    "a",
    "an",
    "and",
    "add",
    "for",
    "i",
    "learn",
    "me",
    "please",
    "study",
    "the",
    "to",
    "vocabulary",
    "want",
    "word",
    "words",
}

AGENT_TERM_BLOCKLIST = {
    "a",
    "n",
    "v",
    "vi",
    "vt",
    "adj",
    "adv",
    "sb",
    "sth",
    "etc",
}

AGENT_PHRASE_BLOCKWORDS = {
    "because",
    "connected",
    "especially",
    "from",
    "having",
    "involved",
    "relating",
    "that",
    "the",
    "they",
    "think",
    "with",
}

DICTIONARY_ENTRY_RE = re.compile(
    r"(?P<term>[A-Za-z][A-Za-z-]*)\s*/[^/\n]{1,60}/\s*(?:vt|vi|adj|adv|n|v|a)\.?\s*",
    re.I,
)


def extract_learning_terms(message: str) -> list[str]:
    if len(message) > 500:
        return []
    cleaned = message.replace("，", ",").replace("、", ",").replace("；", ",").replace(";", ",")
    candidates = re.findall(r"[A-Za-z]+(?:[ -][A-Za-z]+)*", cleaned)
    terms: list[str] = []
    for candidate in candidates:
        normalized = " ".join(candidate.lower().split())
        parts = normalized.split()
        if not is_valid_agent_term(normalized) or all(part in AGENT_STOPWORDS for part in parts):
            continue
        if normalized not in terms:
            terms.append(normalized)
    return terms


def infer_item_type(term: str) -> Literal["word", "phrase", "collocation", "sentence_pattern"]:
    return "phrase" if " " in term else "word"


def infer_meaning(term: str) -> str:
    return COMMON_MEANINGS.get(term.lower(), "待补充释义")


def extract_chinese_meaning(text: str) -> str:
    before_english_definition = text.split("•", 1)[0]
    matches = re.findall(r"[\u4e00-\u9fff][\u4e00-\u9fff，；、（）() ]*", before_english_definition)
    if not matches:
        matches = re.findall(r"[\u4e00-\u9fff][\u4e00-\u9fff，；、（）() ]*", text)
    if not matches:
        return ""
    meaning = "；".join(match.strip(" ，；、") for match in matches if match.strip(" ，；、"))
    return meaning[:80]


def dictionary_agent_items(message: str) -> list[dict[str, Any]]:
    matches = list(DICTIONARY_ENTRY_RE.finditer(message))
    if not matches:
        return []
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, match in enumerate(matches):
        term = normalize_term(match.group("term").replace("-", " "))
        if not is_valid_agent_term(term) or term in seen:
            continue
        next_start = matches[index + 1].start() if index + 1 < len(matches) else len(message)
        meaning = extract_chinese_meaning(message[match.end() : next_start])
        if not meaning:
            continue
        seen.add(term)
        items.append(
            {
                "text": term,
                "item_type": infer_item_type(term),
                "meaning_zh": meaning,
                "priority": "core",
                "note": "由内置学习助手从词典文本添加",
            }
        )
    return items[:50]


def extract_json_object(text: str) -> dict[str, Any] | None:
    stripped = text.strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```(?:json)?", "", stripped).strip()
        stripped = re.sub(r"```$", "", stripped).strip()
    try:
        parsed = json.loads(stripped)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        pass
    match = re.search(r"\{.*\}", stripped, re.S)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def is_valid_agent_term(text: str) -> bool:
    normalized = " ".join(text.strip().lower().split())
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", normalized):
        return False
    if normalized in AGENT_TERM_BLOCKLIST:
        return False
    if len(normalized) < 3 and " " not in normalized:
        return False
    parts = normalized.split()
    if len(parts) > 4:
        return False
    if any(part in AGENT_TERM_BLOCKLIST for part in parts):
        return False
    if len(parts) > 1 and any(part in AGENT_PHRASE_BLOCKWORDS for part in parts):
        return False
    return True


def normalize_agent_items(items: Any) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    if not isinstance(items, list):
        return normalized
    for item in items:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text", "")).strip().lower()
        if not is_valid_agent_term(text):
            continue
        item_type = item.get("item_type") if item.get("item_type") in {"word", "phrase", "collocation", "sentence_pattern"} else infer_item_type(text)
        meaning = str(item.get("meaning_zh") or infer_meaning(text)).strip()
        priority = item.get("priority") if item.get("priority") in {"core", "recognize"} else "core"
        phonetic = str(item.get("phonetic") or "").strip() or None
        raw_parts = item.get("phonetic_parts")
        phonetic_parts = None
        if isinstance(raw_parts, list) and raw_parts:
            validated = []
            for part in raw_parts:
                if isinstance(part, dict) and "syllable" in part and "phonetic" in part:
                    validated.append({"syllable": str(part["syllable"]), "phonetic": str(part["phonetic"])})
            if validated:
                phonetic_parts = validated
        normalized.append(
            {
                "text": text,
                "item_type": item_type,
                "meaning_zh": meaning or "待补充释义",
                "phonetic": phonetic,
                "phonetic_parts": phonetic_parts,
                "priority": priority,
                "example_sentence": str(item.get("example_sentence") or "").strip() or None,
                "example_translation": str(item.get("example_translation") or "").strip() or None,
                "note": str(item.get("note") or "由内置学习助手添加").strip(),
            }
        )
    return normalized


def local_agent_items(message: str) -> list[dict[str, Any]]:
    return [
        {
            "text": term,
            "item_type": infer_item_type(term),
            "meaning_zh": infer_meaning(term),
            "priority": "core",
            "note": "由内置学习助手添加",
        }
        for term in extract_learning_terms(message)
    ]


def extract_agent_items_from_response(data: Any) -> list[dict[str, Any]]:
    """Read learning items from a function call, with JSON response compatibility."""
    if not isinstance(data, dict):
        return []
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return []
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return []

    tool_calls = message.get("tool_calls")
    if not tool_calls and isinstance(message.get("function_call"), dict):
        tool_calls = [{"id": "legacy_function_call", "type": "function", "function": message["function_call"]}]
    normalized_tool_calls = normalize_tool_calls(tool_calls)
    if normalized_tool_calls:
        return normalize_agent_items(items_from_tool_calls(normalized_tool_calls))

    content = message.get("content")
    parsed = extract_json_object(content if isinstance(content, str) else "")
    return normalize_agent_items(parsed.get("items")) if parsed else []


def sensenova_agent_items(message: str, load_env: Callable[[], None]) -> tuple[list[dict[str, Any]], str]:
    load_env()
    model = os.environ.get("SENSENOVA_MODEL", SENSENOVA_MODEL)
    system_prompt = """
你是英语词汇学习系统中的学习项提取 Agent。
从用户消息中提取用户明确想学习的英文单词、短语、搭配或句型。
如果用户明确要求学习词项，必须调用 add_learning_items 工具，不要在 content 中直接返回 JSON；没有明确学习项时返回空 JSON，不要返回 Markdown。
JSON 格式：
{
  "items": [
    {
      "text": "approach",
      "item_type": "word",
      "meaning_zh": "方法；接近",
      "phonetic": "/əˈproʊtʃ/",
      "phonetic_parts": [
        {"syllable": "ap", "phonetic": "/ə/"},
        {"syllable": "proach", "phonetic": "/ˈproʊtʃ/"}
      ],
      "priority": "core"
    }
  ]
}
规则：
1. text 使用小写英文。
2. item_type 只能是 word、phrase、collocation、sentence_pattern。
3. meaning_zh 用简洁中文释义。
4. priority 只能是 core 或 recognize，默认 core。
5. phonetic 给出整词 IPA 音标。
6. phonetic_parts 按音节拆分单词，每个音节给出对应 IPA 音标。短语、搭配、句型不需要拆分，留空数组。
7. 只提取用户明确要求学习的词项；不要提取词性缩写、英文释义句子、例句、解释文本中的普通单词。
8. 如果用户粘贴的是词典条目，可以提取词条头和对应中文释义，但不要提取英文解释句中的普通单词。
9. 如果只是普通长文本、例句或解释，没有明确学习项，也不是词典条目，返回 {"items": []}。
"""
    items, provider = _sensenova_post(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": message},
            ],
            "tools": [ADD_LEARNING_ITEMS_TOOL],
            "tool_choice": "auto",
            "temperature": 0.1,
            "max_tokens": 2000,
        },
        load_env,
        timeout=30,
        parse_response=extract_agent_items_from_response,
    )
    return (items or []), provider if provider != "sensenova" or items else "invalid_json"


def normalize_lookup_result(term: str, data: dict[str, Any]) -> dict[str, Any]:
    text = str(data.get("text") or term).strip().lower()
    if not re.fullmatch(r"[a-z]+(?:[ -][a-z]+)*", text):
        text = term
    item_type = data.get("item_type") if data.get("item_type") in {"word", "phrase", "collocation", "sentence_pattern"} else infer_item_type(text)
    meaning = str(data.get("meaning_zh") or infer_meaning(text)).strip() or "待补充释义"
    example_sentence = str(data.get("example_sentence") or "").strip() or None
    example_translation = str(data.get("example_translation") or "").strip() or None
    phonetic = str(data.get("phonetic") or "").strip() or None
    part_of_speech = str(data.get("part_of_speech") or "").strip() or None
    raw_parts = data.get("phonetic_parts")
    phonetic_parts = None
    if isinstance(raw_parts, list) and raw_parts:
        validated = []
        for part in raw_parts:
            if isinstance(part, dict) and "syllable" in part and "phonetic" in part:
                validated.append({"syllable": str(part["syllable"]), "phonetic": str(part["phonetic"])})
        if validated:
            phonetic_parts = validated
    return {
        "text": text,
        "item_type": item_type,
        "meaning_zh": meaning,
        "phonetic": phonetic,
        "phonetic_parts": phonetic_parts,
        "part_of_speech": part_of_speech,
        "example_sentence": example_sentence,
        "example_translation": example_translation,
        "priority": "core",
    }


def sensenova_lookup(term: str, load_env: Callable[[], None]) -> tuple[dict[str, Any] | None, str]:
    load_env()
    model = os.environ.get("SENSENOVA_MODEL", SENSENOVA_MODEL)
    system_prompt = """
你是英语学习系统中的查词助手。
请为用户输入的英文单词或短语返回简洁、适合学习卡片的 JSON。
只返回 JSON，不要 Markdown。
格式：
{
  "text": "approach",
  "item_type": "word",
  "meaning_zh": "方法；接近",
  "phonetic": "/əˈproʊtʃ/",
  "phonetic_parts": [
    {"syllable": "ap", "phonetic": "/ə/"},
    {"syllable": "proach", "phonetic": "/ˈproʊtʃ/"}
  ],
  "part_of_speech": "n./v.",
  "example_sentence": "We need a different approach.",
  "example_translation": "我们需要一种不同的方法。"
}
规则：
1. text 用小写英文。
2. item_type 只能是 word、phrase、collocation、sentence_pattern。
3. meaning_zh 保持简洁，不要长篇解释。
4. 不确定的字段可以为空字符串。
5. phonetic_parts 按音节拆分单词，每个音节给出对应 IPA 音标。短语、搭配、句型不需要拆分，留空数组。
"""

    def parse_response(data: dict[str, Any]) -> dict[str, Any] | None:
        content = data["choices"][0]["message"]["content"]
        parsed = extract_json_object(content)
        if not parsed:
            return None
        result = normalize_lookup_result(term, parsed)
        return result if result["meaning_zh"] != "待补充释义" else None

    result, provider = _sensenova_post(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": term},
            ],
            "temperature": 0.1,
            "max_tokens": 2000,
        },
        load_env,
        timeout=30,
        parse_response=parse_response,
    )
    return result, provider if provider != "sensenova" or result else "invalid_json"


def sensenova_inflection(
    text: str, sentence: str, meaning: str, candidates: list[str], load_env: Callable[[], None],
) -> dict[str, Any] | None:
    """Judge a surface form using its actual context, without persisting it."""
    load_env()
    prompt = """判断英语词在给定语境中是否为同一词的屈折形式。只返回 JSON：
{"status":"inflection|independent|uncertain","certain":true,"base":"基础形式","candidates":[],"reason":"简短中文依据"}。
屈折包括数、时态、分词、比较级等；派生词、复合词及有独立词义的词不能因词尾相似就归并。
候选只是提示，可能错误。请依据真实单词、释义和原句判断；saw、axes、found、building 等须注意歧义和词义。
只有确定为同一词且基础形式唯一时，返回 status=inflection、certain=true、base 和唯一候选。
确定本身是基础形式或独立词时返回 independent。没有足够语境或多个可能形式时返回 uncertain、certain=false，列出可能基础形式。
不要猜测，不要把无法识别的词强行拆分；base 和 candidates 仅使用小写英文单词。"""

    def parse_response(data: dict[str, Any]) -> dict[str, Any] | None:
        return extract_json_object(data["choices"][0]["message"]["content"])

    result, _provider = _sensenova_post({
        "model": os.environ.get("SENSENOVA_MODEL", SENSENOVA_MODEL),
        "messages": [{"role": "system", "content": prompt}, {"role": "user", "content": json.dumps({
            "text": text, "sentence": sentence, "meaning_zh": meaning, "candidates": candidates,
        }, ensure_ascii=False)}],
        "temperature": 0, "max_tokens": 600, "reasoning_effort": "none",
    }, load_env, timeout=INFLECTION_TIMEOUT_SECONDS, parse_response=parse_response)
    return result


def sensenova_lookup_batch(terms: list[str], load_env: Callable[[], None]) -> tuple[dict[str, dict[str, Any]], str]:
    """Look up several word-book terms in one model request."""
    normalized_terms = list(dict.fromkeys(normalize_term(term) for term in terms if normalize_term(term)))
    if not normalized_terms:
        return {}, "empty"
    load_env()
    model = os.environ.get("SENSENOVA_MODEL", SENSENOVA_MODEL)
    system_prompt = """你是英语词汇资料补全助手。为输入的每个英文词或短语返回资料。只返回 JSON：{"items":[{"text":"approach","meaning_zh":"方法；接近","phonetic":"/əˈproʊtʃ/","example_sentence":"We need a different approach.","example_translation":"我们需要一种不同的方法。"}]}。必须覆盖每个输入词；text 必须与输入完全一致（只允许大小写和空白差异）；meaning_zh、phonetic、example_sentence、example_translation 均不得为空或写“待补充释义”；phonetic 使用 IPA；例句自然简短并给出对应中文翻译；异常拼写或组合词也按原 text 返回，不要省略；不要返回 phonetic_parts 或其他字段。"""

    def parse_response(data: dict[str, Any]) -> dict[str, dict[str, Any]] | None:
        content = data["choices"][0]["message"]["content"]
        parsed = extract_json_object(content)
        if not parsed or not isinstance(parsed.get("items"), list):
            return None
        expected = set(normalized_terms)
        result: dict[str, dict[str, Any]] = {}
        for raw in parsed["items"]:
            if not isinstance(raw, dict):
                continue
            raw_text = normalize_term(str(raw.get("text") or ""))
            if raw_text not in expected:
                continue
            result[raw_text] = normalize_lookup_result(raw_text, raw)
        return result or None

    result, provider = _sensenova_post(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(normalized_terms, ensure_ascii=False)},
            ],
            "temperature": 0.1,
            # The four required fields are deliberately compact.  Keeping the
            # response small avoids provider-side connection resets on larger
            # word-book batches while still leaving enough room for every row.
            "max_tokens": max(2400, len(normalized_terms) * 420),
        },
        load_env,
        timeout=90,
        parse_response=parse_response,
    )
    return result or {}, provider if provider != "sensenova" or result else "invalid_json"


def sensenova_article_contexts(entries: list[dict[str, str]], load_env: Callable[[], None]) -> tuple[list[dict[str, str]], str]:
    load_env()
    prompt = """你是英语语境词义助手。为每个条目给出该单词在句子中的简洁中文词义，并翻译完整句子。只返回 JSON：{\"entries\":[{\"key\":\"原 key\",\"context_meaning_zh\":\"语境词义\",\"sentence_translation\":\"句子翻译\"}]}。不得遗漏或修改 key。"""

    def parse_response(data: dict[str, Any]) -> list[dict[str, str]] | None:
        parsed = extract_json_object(data["choices"][0]["message"]["content"])
        if not parsed or not isinstance(parsed.get("entries"), list):
            return None
        values = [value for value in parsed["entries"] if isinstance(value, dict) and value.get("key")]
        return values or None

    values, provider = _sensenova_post(
        {
            "model": os.environ.get("SENSENOVA_MODEL", SENSENOVA_MODEL),
            "messages": [
                {"role": "system", "content": prompt},
                {"role": "user", "content": json.dumps({"entries": entries}, ensure_ascii=False)},
            ],
            "temperature": 0.1,
            "max_tokens": 4000,
        },
        load_env,
        timeout=40,
        parse_response=parse_response,
    )
    return (values or []), provider


def sensenova_mixed_sentence(
    sentence: str,
    source_language: Literal["en", "zh"],
    candidates: list[dict[str, str]],
    load_env: Callable[[], None],
    links: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, Any] | None, str]:
    """Return one sentence as English-grammar and vocabulary segments."""
    prompt = """你为中文母语者把一条网页句子整理成英语句法框架。输入只有一个纯文本句子，不是网页 HTML。只返回 JSON：{"segments":[{"kind":"grammar","text":"..."},{"kind":"vocabulary","source":"原句词项","text":"显示词项","term_key":null,"term":"English term"}]}。

source_language=en：grammar 段必须逐字保留原句的英语语法词、介词、连词、标点和词序；内容词放入 vocabulary 段。未匹配词项的 text 是简洁中文释义，source 是原句中的精确词项，term 是英文词项。匹配到候选表时，term_key 填候选 key，source 仍须精确复制原文词项。

source_language=zh：把整句译成自然的英语语法框架；grammar 段写英语语法结构。内容词放入 vocabulary 段，source 必须是原句中的精确中文词项，text 暂时写对应英文词项。匹配候选表时填 term_key。未匹配候选时仍保留 source 中文词项，并把 term 填为简洁英文对应词。

候选表只用于精确词项匹配；优先完整短语，不把不同屈折形式当成同一词项。links 是句子中链接文字的位置元数据，不包含 URL 或 HTML。若 links 非空，必须让每个链接的所有目标文字作为连续段输出，并给这些段附上对应 link_id；可翻译链接文字，但保留其语义。所有段按阅读顺序排列，不得漏掉词句或返回 HTML。"""

    def parse_response(data: dict[str, Any]) -> dict[str, Any] | None:
        content = data["choices"][0]["message"]["content"]
        parsed = extract_json_object(str(content or ""))
        raw_segments = parsed.get("segments") if parsed else None
        if not isinstance(raw_segments, list) or not raw_segments:
            return None
        allowed_link_ids = {str(link["id"]) for link in links or []}
        seen_link_ids: set[str] = set()
        closed_link_ids: set[str] = set()
        active_link_id: str | None = None
        segments: list[dict[str, str]] = []
        for raw in raw_segments[:100]:
            if not isinstance(raw, dict) or raw.get("kind") not in {"grammar", "vocabulary"}:
                return None
            text = str(raw.get("text") or "")
            if len(text) > 1000 or (raw["kind"] == "vocabulary" and not text.strip()):
                return None
            if raw["kind"] == "grammar" and not text:
                continue
            segment = {"kind": raw["kind"], "text": text}
            raw_link_id = str(raw.get("link_id") or "").strip()
            if active_link_id and raw_link_id != active_link_id:
                closed_link_ids.add(active_link_id)
                active_link_id = None
            if raw_link_id:
                if raw_link_id in closed_link_ids:
                    return None
                active_link_id = raw_link_id
            for field in ("source", "term_key", "term", "link_id"):
                value = str(raw.get(field) or "").strip()
                if value:
                    if field == "link_id":
                        if value not in allowed_link_ids:
                            return None
                        seen_link_ids.add(value)
                    segment[field] = value[:255]
            segments.append(segment)
        if seen_link_ids != allowed_link_ids:
            return None
        return {"segments": segments}

    result, provider = _sensenova_post(
        {
            "model": os.environ.get("SENSENOVA_MODEL", SENSENOVA_MODEL),
            "messages": [
                {"role": "system", "content": prompt},
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "source_language": source_language,
                            "sentence": sentence,
                            "candidates": candidates,
                            "links": links or [],
                        },
                        ensure_ascii=False,
                    ),
                },
            ],
            "temperature": 0.1,
            "max_tokens": 1800,
        },
        load_env,
        timeout=45,
        parse_response=parse_response,
    )
    return result, provider
