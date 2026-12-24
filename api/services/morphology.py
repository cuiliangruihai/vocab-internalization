from __future__ import annotations

import json
import re
import sqlite3
from functools import lru_cache
from typing import Any

from api import config
from api.services import items as items_service


_DATA_DIR = config.RESOURCE_ROOT / "data"
_GROUP_LABELS = {
    "derivation": "派生",
    "inflection": "屈折",
    "compound": "复合",
}
_GROUP_ORDER = ("derivation", "inflection", "compound")
_PREFIX_GLOSSES = {
    "anti": "反对；对抗",
    "co": "共同",
    "dis": "不；相反",
    "il": "不；无",
    "im": "不；无",
    "in": "不；无；向内",
    "inter": "在……之间",
    "ir": "不；无",
    "mis": "错误地；不当",
    "non": "非；不",
    "over": "过度；在……上方",
    "post": "在……之后",
    "pre": "在……之前",
    "re": "再次；重新",
    "sub": "在……下面；次级",
    "trans": "跨越；转变",
    "un": "不；无；相反",
    "under": "不足；在……下面",
}
_SUFFIX_GLOSSES = {
    "able": "能够……的",
    "al": "与……有关的",
    "ance": "行为；状态",
    "ation": "行为；结果",
    "ed": "过去或完成形式",
    "ence": "行为；状态",
    "er": "做……的人或物；比较级",
    "ful": "有……的；充满……的",
    "ible": "能够……的",
    "ing": "进行或名词形式",
    "ion": "行为；结果",
    "ity": "性质；状态",
    "ive": "具有……性质的",
    "less": "没有……的",
    "ly": "以……方式；……的",
    "ment": "行为；结果",
    "ness": "性质；状态",
    "or": "做……的人或物",
    "s": "复数或第三人称形式",
    "tion": "行为；结果",
    "y": "具有……性质的；状态",
}


@lru_cache(maxsize=1)
def reviewed_lexicon() -> dict[str, dict[str, Any]]:
    entries: dict[str, dict[str, Any]] = {}
    for filename in ("morphology-reviewed.json", "morphology-reviewed-supplement.json"):
        path = _DATA_DIR / filename
        payload = json.loads(path.read_text(encoding="utf-8"))
        for record in payload.get("entries", []):
            word = str(record.get("word", "")).strip().casefold()
            analysis = str(record.get("analysis", "")).strip()
            if not word or not analysis:
                continue
            entries[word] = {**record, "word": word, "analysis": analysis}
    return entries


def _plain_components(record: dict[str, Any]) -> list[str]:
    analysis = record["analysis"]
    if "→" in analysis:
        base = analysis.split("→", 1)[0].strip().casefold()
        return [base] if base else []
    if record["category"] == "simple_or_opaque":
        return [record["word"]]
    return [part.strip().casefold() for part in analysis.split("+") if part.strip()]


def _family_cores(
    record: dict[str, Any],
    lexicon: dict[str, dict[str, Any]],
    visiting: frozenset[str] = frozenset(),
) -> list[str]:
    word = record["word"]
    if word in visiting:
        return []
    if record["category"] == "simple_or_opaque":
        return [word]
    roots: list[str] = []
    for part in _plain_components(record):
        if part.startswith("-") or part.endswith("-"):
            continue
        child = lexicon.get(part)
        if child and part != word:
            roots.extend(_family_cores(child, lexicon, visiting | {word}))
        elif re.fullmatch(r"[a-z]+(?:-[a-z]+)*", part):
            roots.append(part)
    return list(dict.fromkeys(roots))


def _group_for_related(current: dict[str, Any], related: dict[str, Any]) -> str:
    category = related["category"]
    if category in {"compound", "compound_plus_affix"}:
        return "compound"
    if category == "inflectional":
        return "inflection"
    if category == "simple_or_opaque":
        if current["category"] == "inflectional":
            return "inflection"
        if current["category"] in {"compound", "compound_plus_affix"}:
            return "compound"
        return "derivation"
    return "derivation"


def _analysis_parts(record: dict[str, Any], lexicon: dict[str, dict[str, Any]]) -> tuple[list[dict[str, str]], bool]:
    if record["category"] == "simple_or_opaque":
        return [], False

    analysis = record["analysis"]
    irregular = "→" in analysis
    raw_parts = _plain_components(record)
    parts: list[dict[str, str]] = []
    for raw in raw_parts:
        if raw.endswith("-") and not raw.startswith("-"):
            role = "prefix"
            text = raw[:-1]
            gloss = _PREFIX_GLOSSES.get(text, "")
        elif raw.startswith("-"):
            role = "suffix"
            text = raw[1:]
            gloss = _SUFFIX_GLOSSES.get(text, "")
        else:
            text = raw
            child = lexicon.get(text)
            role = "root" if child and child["category"] == "simple_or_opaque" else "base"
            gloss = ""
        if text:
            parts.append({"text": text, "role": role, "gloss": gloss})
    return parts, irregular


def _build_family_index(
    lexicon: dict[str, dict[str, Any]],
) -> tuple[dict[str, tuple[str, ...]], dict[str, tuple[str, ...]]]:
    cores_by_word: dict[str, tuple[str, ...]] = {}
    words_by_core_sets: dict[str, list[str]] = {}
    for word, record in lexicon.items():
        cores = tuple(_family_cores(record, lexicon))
        if not cores:
            continue
        cores_by_word[word] = cores
        for core in cores:
            words_by_core_sets.setdefault(core, []).append(word)
    words_by_core = {core: tuple(words) for core, words in words_by_core_sets.items()}
    return cores_by_word, words_by_core


@lru_cache(maxsize=1)
def _cached_family_index() -> tuple[
    dict[str, dict[str, Any]],
    dict[str, tuple[str, ...]],
    dict[str, tuple[str, ...]],
]:
    lexicon = reviewed_lexicon()
    cores_by_word, words_by_core = _build_family_index(lexicon)
    return lexicon, cores_by_word, words_by_core


def get_morphology(conn: sqlite3.Connection, text: str, user_id: str | None) -> dict[str, Any]:
    word = text.strip().casefold()
    empty = {"word": word, "analysis": None, "groups": []}
    if not re.fullmatch(r"[a-z]+(?:-[a-z]+)*", word):
        return empty

    lexicon = reviewed_lexicon()
    current = lexicon.get(word)
    if not current:
        return empty

    cached_lexicon, cores_by_word, words_by_core = _cached_family_index()
    grouped: dict[str, dict[str, dict[str, Any]]] = {key: {} for key in _GROUP_ORDER}
    if cached_lexicon is lexicon:
        family_cores = cores_by_word.get(word, ())
        candidate_words: set[str] = set()
        for core in family_cores:
            candidate_words.update(words_by_core.get(core, ()))
        candidate_words.discard(word)
        for candidate_word in candidate_words:
            candidate = lexicon[candidate_word]
            group = _group_for_related(current, candidate)
            grouped[group][candidate_word] = candidate
    else:
        family_cores = set(_family_cores(current, lexicon))
        if family_cores:
            for candidate_word, candidate in lexicon.items():
                if candidate_word == word or not family_cores.intersection(_family_cores(candidate, lexicon)):
                    continue
                group = _group_for_related(current, candidate)
                grouped[group][candidate_word] = candidate

    related_words = sorted({term for group in grouped.values() for term in group})
    parts, irregular = _analysis_parts(current, lexicon)
    part_words = [part["text"].casefold() for part in parts if part["role"] in {"root", "base"}]
    term_words = list(dict.fromkeys([word, *related_words, *part_words]))

    saved_items: dict[str, dict[str, str]] = {}
    wordbook_meanings: dict[str, str] = {}
    for start in range(0, len(term_words), 400):
        batch = term_words[start : start + 400]
        if not batch:
            continue
        placeholders = ",".join("?" for _ in batch)
        for row in conn.execute(
            f"""SELECT lower(trim(text)) AS word, id, meaning_zh FROM learning_items
                WHERE user_id IS ? AND item_type = 'word' AND lower(trim(text)) IN ({placeholders})""",
            [user_id, *batch],
        ):
            saved_items[row["word"]] = {
                "item_id": str(row["id"]),
                "meaning": str(row["meaning_zh"] or "").strip(),
            }
        for row in conn.execute(
            f"""SELECT text AS word, meaning_zh
                FROM word_book_entries
                WHERE text IN ({placeholders})
                  AND trim(COALESCE(meaning_zh, '')) != ''
                ORDER BY CASE book_id
                    WHEN 'cet4' THEN 0
                    WHEN 'cet6' THEN 1
                    WHEN 'kaoyan-english' THEN 2
                    WHEN 'ielts-english' THEN 3
                    ELSE 4
                END, position""",
            batch,
        ):
            meaning = str(row["meaning_zh"] or "").strip()
            if row["word"] not in wordbook_meanings and not items_service.meaning_is_missing(meaning):
                wordbook_meanings[row["word"]] = meaning

    for part in parts:
        if part["role"] in {"root", "base"}:
            part_word = part["text"].casefold()
            part["gloss"] = (
                saved_items.get(part_word, {}).get("meaning")
                or lexicon.get(part_word, {}).get("meaning", "")
            )

    output_groups = []
    for key in _GROUP_ORDER:
        items = []
        for related_word in sorted(grouped[key]):
            record = grouped[key][related_word]
            saved = saved_items.get(related_word)
            saved_meaning = (saved or {}).get("meaning")
            reviewed_meaning = str(record.get("meaning") or "").strip()
            meaning = saved_meaning
            if items_service.meaning_is_missing(meaning):
                meaning = reviewed_meaning
            if items_service.meaning_is_missing(meaning):
                meaning = wordbook_meanings.get(related_word, "")
            items.append({
                "word": related_word,
                "meaning": meaning or "",
                "item_id": saved["item_id"] if saved else None,
                "irregular": "→" in record["analysis"],
            })
        if items:
            output_groups.append({"key": key, "label": _GROUP_LABELS[key], "items": items})

    return {
        "word": word,
        "analysis": {
            "root_only": current["category"] == "simple_or_opaque",
            "parts": parts,
            "irregular": irregular,
            "meaning": current.get("meaning", ""),
        },
        "groups": output_groups,
    }
