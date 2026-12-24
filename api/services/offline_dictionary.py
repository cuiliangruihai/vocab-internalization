"""Read bundled public definitions without network or learner-specific state."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from api import config
from api.utils import normalize_term


@lru_cache(maxsize=2)
def _entries(path: Path) -> dict[str, dict]:
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))["entries"]


def lookup(text: str) -> dict | None:
    term = normalize_term(text)
    entry = _entries(config.RESOURCE_ROOT / "data" / "offline-dictionary.json").get(term)
    reviewed = _entries(config.RESOURCE_ROOT / "data" / "learner-dictionary.json").get(term)
    return {"text": term, **(entry or {}), **(reviewed or {})} if entry or reviewed else None


def is_base_form(text: str) -> bool:
    entry = lookup(text)
    if not entry:
        return False
    changes = {}
    for field in entry.get("exchange", "").split("/"):
        kind, separator, form = field.partition(":")
        if separator:
            changes[kind] = form
    # ECDICT's 0 field points to another lemma. A word can also have its own
    # paradigm (bore/bored) while being an inflected homograph (bear/bore).
    return "0" not in changes and any(changes.get(kind) for kind in ("p", "d", "i", "3", "r", "t", "s"))


def _fill_definitions(conn, table: str) -> None:
    original = _entries(config.RESOURCE_ROOT / "data" / "offline-dictionary.json")
    reviewed = _entries(config.RESOURCE_ROOT / "data" / "learner-dictionary.json")
    placeholders = ",".join("?" for _ in reviewed) or "NULL"
    condition = f"text IN ({placeholders})"
    condition += " OR trim(COALESCE(meaning_zh, '')) IN ('', '待补充释义', '正在补全释义…', '释义暂时不可用') OR trim(COALESCE(phonetic, '')) = ''"
    updates = []
    for row in conn.execute(
        f"SELECT id, text, meaning_zh, phonetic, example_sentence, example_translation FROM {table} WHERE {condition}",
        tuple(reviewed),
    ).fetchall():
        entry = lookup(row["text"])
        if entry:
            meaning = row["meaning_zh"]
            old = original.get(normalize_term(row["text"]), {})
            bundled_meaning = meaning in {old.get("meaning_zh"), entry["meaning_zh"]}
            if (meaning or "").strip() in {"", "待补充释义", "正在补全释义…", "释义暂时不可用"} or bundled_meaning:
                meaning = entry["meaning_zh"]
            phonetic = row["phonetic"] if (row["phonetic"] or "").strip() else entry["phonetic"]
            if row["phonetic"] == old.get("phonetic"):
                phonetic = entry["phonetic"]
            sentence, translation = row["example_sentence"], row["example_translation"]
            if meaning == entry["meaning_zh"] and not sentence and not translation:
                sentence, translation = entry.get("example_sentence"), entry.get("example_translation")
            values = (meaning, phonetic, sentence, translation)
            if values != (row["meaning_zh"], row["phonetic"], row["example_sentence"], row["example_translation"]):
                updates.append((*values, row["id"]))
    conn.executemany(f"UPDATE {table} SET meaning_zh = ?, phonetic = ?, example_sentence = ?, example_translation = ? WHERE id = ?", updates)


def fill_wordbook_definitions(conn) -> None:
    _fill_definitions(conn, "word_book_entries")


def update_bundled_learning_materials(conn) -> None:
    """Upgrade recognizably bundled content while retaining learner-authored fields."""
    _fill_definitions(conn, "learning_items")
