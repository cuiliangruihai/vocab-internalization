from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Callable, Literal
from uuid import uuid4

from api import config, deps
from api.db import ensure_columns
from api.services import agent, offline_dictionary
from api.services.morphology import reviewed_lexicon
from api.utils import normalize_term

_WORD = re.compile(r"[a-z]+(?:-[a-z]+)*")
ResolvedStatus = Literal["reviewed", "model", "confirmed", "independent", "pending"]
JudgmentAdapter = Callable[[str, str, str, list[str]], dict[str, Any] | None]
_AMBIGUOUS = {
    "saw": ("see",), "axes": ("axe", "axis"), "found": ("find",),
    "left": ("leave",), "lay": ("lie",), "better": ("good", "well"),
    "best": ("good", "well"), "worse": ("bad", "ill"), "worst": ("bad", "ill"),
    "felt": ("feel",), "thought": ("think",), "does": ("do", "doe"),
    "spoke": ("speak",), "people": ("person",),
}


@dataclass(frozen=True)
class FormResolution:
    base: str
    status: ResolvedStatus
    candidates: tuple[str, ...] = ()
    reason: str = ""

    @property
    def resolved(self) -> bool:
        return self.status in {"reviewed", "model", "confirmed"}


def user_scope(user_id: str | None) -> str:
    return f"user:{user_id}" if user_id else "anonymous"


def install_schema(conn: sqlite3.Connection) -> None:
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS item_form_decisions (
          id TEXT PRIMARY KEY,
          user_scope TEXT NOT NULL,
          form TEXT NOT NULL,
          context_key TEXT NOT NULL,
          sentence TEXT NOT NULL DEFAULT '',
          meaning_zh TEXT NOT NULL DEFAULT '',
          item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
          base_text TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('reviewed', 'model', 'confirmed', 'independent', 'pending')),
          candidates TEXT NOT NULL DEFAULT '[]',
          reason TEXT NOT NULL DEFAULT '',
          intake_json TEXT,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(user_scope, form, context_key)
        );
        CREATE INDEX IF NOT EXISTS idx_item_forms_item ON item_form_decisions(item_id);
        CREATE TABLE IF NOT EXISTS item_form_judgments (
          user_scope TEXT NOT NULL,
          form TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('independent', 'pending')),
          candidates TEXT NOT NULL DEFAULT '[]',
          reason TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (user_scope, form)
        );
        CREATE TABLE IF NOT EXISTS item_redirects (
          old_id TEXT PRIMARY KEY,
          user_scope TEXT NOT NULL,
          item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE
        );
        CREATE VIEW IF NOT EXISTS learning_item_terms AS
          SELECT user_id, normalized_text, id AS item_id FROM learning_items
          UNION
          SELECT items.user_id, forms.form AS normalized_text, MIN(items.id) AS item_id
          FROM item_form_decisions AS forms
          JOIN learning_items AS items ON items.id = forms.item_id AND items.normalized_text = forms.base_text
          WHERE forms.status IN ('reviewed', 'model', 'confirmed')
            AND (forms.status = 'reviewed' OR forms.sentence = '')
            AND NOT EXISTS (
              SELECT 1 FROM learning_items AS direct
              WHERE direct.user_id IS items.user_id AND direct.normalized_text = forms.form
            )
          GROUP BY items.user_id, forms.form HAVING COUNT(DISTINCT items.id) = 1;
    """)
    ensure_columns(conn, "item_form_decisions", {"intake_json": "TEXT"})


@lru_cache(maxsize=1)
def reviewed_forms() -> dict[str, str]:
    payload = json.loads((config.RESOURCE_ROOT / "data/inflections-reviewed.json").read_text(encoding="utf-8"))
    return {form: base for base, forms in payload["forms"].items() for form in forms}


@lru_cache(maxsize=1)
def reviewed_bases() -> frozenset[str]:
    return frozenset(reviewed_forms().values())


def candidates_for(text: str) -> list[str]:
    lexicon = reviewed_lexicon()
    candidates = list(_AMBIGUOUS.get(text, ()))
    record = lexicon.get(text)
    if record and record["category"] == "inflectional":
        base = re.split(r"\s*(?:\+|→)\s*", record["analysis"])[0]
        if _WORD.fullmatch(base) and base != text:
            candidates.append(base)
    guesses: list[str] = []
    for suffix in ("ing", "ed", "es", "s", "er", "est"):
        if text.endswith(suffix) and len(text) > len(suffix) + 1:
            stem = text[:-len(suffix)]
            guesses.extend((stem, stem + "e"))
            if stem.endswith("i"):
                guesses.append(stem[:-1] + "y")
            if len(stem) > 2 and stem[-1] == stem[-2]:
                guesses.append(stem[:-1])
    candidates.extend(stem for stem in guesses if stem in lexicon)
    return list(dict.fromkeys(candidate for candidate in candidates if candidate != text))[:5]


def resolve_form(
    text: str,
    item_type: str,
    sentence: str = "",
    meaning: str = "",
    *,
    judgment_adapter: JudgmentAdapter | None = None,
    load_env: Callable[[], None] | None = None,
) -> FormResolution:
    text = normalize_term(text)
    if item_type != "word" or not _WORD.fullmatch(text):
        return FormResolution(text, "independent")
    base = reviewed_forms().get(text)
    if base:
        return FormResolution(base, "reviewed", (base,), "已审核的屈折形式")
    if text in reviewed_bases() and text not in _AMBIGUOUS:
        return FormResolution(text, "independent")
    candidates = candidates_for(text)
    try:
        judgment = (
            judgment_adapter(text, sentence, meaning, candidates)
            if judgment_adapter else agent.sensenova_inflection(text, sentence, meaning, candidates, load_env or deps.load_env_file)
        )
    except Exception:
        judgment = None
    if judgment is None and text not in _AMBIGUOUS and offline_dictionary.is_base_form(text):
        return FormResolution(text, "independent", reason="内置词典记录的基础形式")
    if isinstance(judgment, dict):
        proposed = judgment.get("candidates", [])
        if not isinstance(proposed, list):
            proposed = []
        valid = [normalize_term(value) for value in proposed if isinstance(value, str) and _WORD.fullmatch(normalize_term(value))]
        raw_base = judgment.get("base")
        base = normalize_term(raw_base) if isinstance(raw_base, str) else ""
        if _WORD.fullmatch(base) and base != text:
            valid.insert(0, base)
        valid = list(dict.fromkeys(value for value in valid if value != text))[:5]
        reason = str(judgment.get("reason") or "")[:500]
        if judgment.get("status") == "inflection" and judgment.get("certain") is True and base and valid == [base]:
            return FormResolution(base, "model", (base,), reason)
        if judgment.get("status") == "independent" and judgment.get("certain") is True:
            return FormResolution(text, "independent", reason=reason)
        candidates = list(dict.fromkeys([*valid, *candidates]))[:5]
    return FormResolution(text, "pending", tuple(candidates), "词形关系尚不确定，请选择基础形式后再归并进度。")


def cached_judgment(conn: sqlite3.Connection, form: str, user_id: str | None) -> FormResolution | None:
    """Return a word's cached judgment, ignoring the example sentence.

    Whether a surface form is an inflection of another word is a property of
    the word, so a refreshed example sentence must not trigger a new provider
    judgment. Only settled answers are reused; unresolved candidates are kept
    pending on the item itself.
    """
    row = conn.execute(
        """SELECT form, status, candidates, reason FROM item_form_judgments
           WHERE user_scope = ? AND form = ?""",
        (user_scope(user_id), normalize_term(form)),
    ).fetchone()
    if row is None:
        return None
    return FormResolution(row["form"], row["status"], tuple(json.loads(row["candidates"])), row["reason"])


def save_judgment(
    conn: sqlite3.Connection, form: str, user_id: str | None, resolution: FormResolution,
) -> None:
    """Remember the settled independent-word judgment for every later sentence.

    Only a certain "independent" answer is stored, and only for words without
    a known homograph. Ambiguous forms such as "saw" (a tool or the past of
    "see") depend on the sentence, so they must be judged afresh in context.
    Pending candidates stay attached to the item so the learner still makes
    that choice.
    """
    if resolution.status != "independent" or normalize_term(form) in _AMBIGUOUS:
        return
    conn.execute(
        """INSERT INTO item_form_judgments (user_scope, form, status, candidates, reason)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_scope, form) DO UPDATE SET
             status = excluded.status, candidates = excluded.candidates,
             reason = excluded.reason, updated_at = CURRENT_TIMESTAMP""",
        (user_scope(user_id), normalize_term(form), resolution.status,
         json.dumps(list(resolution.candidates), ensure_ascii=False), resolution.reason),
    )


def context_key(sentence: str, meaning: str, intake_context: dict[str, Any] | None = None) -> str:
    source = intake_context or {}
    payload = source.get("payload") or {}
    identity = [sentence.strip(), meaning.strip(), source.get("source_type"), source.get("learning_set"),
                payload.get("example_source_type"), payload.get("example_source_id")]
    return hashlib.sha256(json.dumps(identity, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def cached_resolution(conn: sqlite3.Connection, form: str, sentence: str, meaning: str, user_id: str | None, intake_context: dict[str, Any] | None = None) -> FormResolution | None:
    row = conn.execute(
        """SELECT decisions.* FROM item_form_decisions AS decisions
           JOIN learning_items AS items ON items.id = decisions.item_id AND items.normalized_text = decisions.base_text
           WHERE decisions.user_scope = ? AND decisions.form = ? AND decisions.context_key = ?""",
        (user_scope(user_id), form, context_key(sentence, meaning, intake_context)),
    ).fetchone()
    if row is None:
        return None
    return FormResolution(row["base_text"], row["status"], tuple(json.loads(row["candidates"])), row["reason"])


def save_resolution(
    conn: sqlite3.Connection, *, form: str, sentence: str, meaning: str,
    item_id: str, user_id: str | None, resolution: FormResolution,
    intake: dict[str, Any] | None = None,
) -> None:
    conn.execute(
        """INSERT INTO item_form_decisions
             (id, user_scope, form, context_key, sentence, meaning_zh, item_id, base_text, status, candidates, reason, intake_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_scope, form, context_key) DO UPDATE SET
             item_id = excluded.item_id, base_text = excluded.base_text, status = excluded.status,
             candidates = excluded.candidates, reason = excluded.reason, intake_json = excluded.intake_json, updated_at = CURRENT_TIMESTAMP
           WHERE item_form_decisions.item_id IS NOT excluded.item_id
              OR item_form_decisions.base_text IS NOT excluded.base_text
              OR item_form_decisions.status IS NOT excluded.status
              OR item_form_decisions.candidates IS NOT excluded.candidates
              OR item_form_decisions.reason IS NOT excluded.reason
              OR item_form_decisions.intake_json IS NOT excluded.intake_json""",
        (str(uuid4()), user_scope(user_id), form, context_key(sentence, meaning, intake), sentence, meaning,
         item_id, resolution.base, resolution.status, json.dumps(resolution.candidates), resolution.reason,
         json.dumps(intake, ensure_ascii=False) if intake else None),
    )


def resolve_item_id(conn: sqlite3.Connection, item_id: str, user_id: str | None) -> str:
    row = conn.execute("SELECT item_id FROM item_redirects WHERE old_id = ? AND user_scope = ?", (item_id, user_scope(user_id))).fetchone()
    return row["item_id"] if row else item_id


def decorate_items(conn: sqlite3.Connection, items: list[dict[str, Any]]) -> None:
    if not items:
        return
    ids = list(dict.fromkeys(str(item["id"]) for item in items if item.get("id")))
    rows_by_key: dict[tuple[str, str], list[sqlite3.Row]] = {}
    for start in range(0, len(ids), 500):
        batch = ids[start : start + 500]
        placeholders = ",".join("?" for _ in batch)
        for row in conn.execute(
            f"""SELECT item_id, base_text, id, form, sentence, meaning_zh, status, candidates, reason
                FROM item_form_decisions
                WHERE item_id IN ({placeholders})
                ORDER BY updated_at DESC, rowid DESC""",
            batch,
        ):
            rows_by_key.setdefault((str(row["item_id"]), str(row["base_text"])), []).append(row)
    for item in items:
        normalized = normalize_term(item["text"])
        rows = rows_by_key.get((str(item["id"]), normalized), [])
        item["inflection_checked"] = bool(rows)
        item["inflection_forms"] = [
            {"text": row["form"], "sentence": row["sentence"], "meaning_zh": row["meaning_zh"]}
            for row in rows if row["status"] in {"reviewed", "model", "confirmed"} and row["form"] != normalized
        ]
        pending = next((row for row in rows if row["status"] == "pending" and row["form"] == normalized), None)
        item["inflection_review"] = ({
            "id": pending["id"], "form": pending["form"], "sentence": pending["sentence"],
            "candidates": json.loads(pending["candidates"]), "reason": pending["reason"],
        } if pending else None)


def decorate_item(conn: sqlite3.Connection, item: dict[str, Any]) -> None:
    decorate_items(conn, [item])
