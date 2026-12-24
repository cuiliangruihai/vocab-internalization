from __future__ import annotations

from contextlib import contextmanager
import json
import threading

from api import deps
from api.schemas import InflectionChoice, ItemCreate
from api.services import inflections, items
from api.services.learning_item_intake import LearningSetTarget, VideoIntakeContext, intake_learning_item
from api.utils import normalize_term

_ITEM_LOCKS_GUARD = threading.Lock()
_ITEM_LOCKS: dict[tuple[str, str], tuple[threading.Lock, int]] = {}


@contextmanager
def _item_review_lock(scope_key: tuple[str, str]):
    """Serialize concurrent form-resolution checks for the same item."""
    with _ITEM_LOCKS_GUARD:
        lock, refs = _ITEM_LOCKS.get(scope_key, (threading.Lock(), 0))
        _ITEM_LOCKS[scope_key] = (lock, refs + 1)
    lock.acquire()
    try:
        yield
    finally:
        lock.release()
        with _ITEM_LOCKS_GUARD:
            current = _ITEM_LOCKS.get(scope_key)
            if current is not None and current[0] is lock:
                if current[1] <= 1:
                    _ITEM_LOCKS.pop(scope_key, None)
                else:
                    _ITEM_LOCKS[scope_key] = (lock, current[1] - 1)


def review_item(item_id: str, user_id: str | None, choice: InflectionChoice) -> str:
    with _item_review_lock((inflections.user_scope(user_id), item_id)):
        return _review_item_locked(item_id, user_id, choice)


def _review_item_locked(item_id: str, user_id: str | None, choice: InflectionChoice) -> str:
    resolution = None
    saved_intake = None
    with deps.connect() as conn:
        item_id = inflections.resolve_item_id(conn, item_id, user_id)
        row = conn.execute("SELECT * FROM learning_items WHERE id = ? AND user_id IS ?", (item_id, user_id)).fetchone()
        if row is None:
            raise LookupError("学习项不存在")
        item = dict(row)
        if not (choice.base_text or choice.keep_separate or choice.retry):
            inflections.decorate_item(conn, item)
            if item["inflection_checked"]:
                return item_id
        sentence = item.get("example_sentence") or ""
        meaning = item["meaning_zh"]
        if choice.base_text or choice.keep_separate or (choice.retry and choice.decision_id):
            pending = conn.execute(
                """SELECT * FROM item_form_decisions WHERE id = ? AND item_id = ?
                   AND user_scope = ? AND status = 'pending' AND form = ?""",
                (choice.decision_id, item_id, inflections.user_scope(user_id), normalize_term(item["text"])),
            ).fetchone()
            if pending is None:
                raise ValueError("词形候选已改变，请重新读取学习项")
            candidates = json.loads(pending["candidates"])
            base = normalize_term(choice.base_text or item["text"])
            if choice.base_text and base not in candidates:
                raise ValueError("请选择展示的基础形式")
            if not choice.retry:
                resolution = inflections.FormResolution(
                    base, "independent" if choice.keep_separate else "confirmed",
                    () if choice.keep_separate else (base,), "学习者确认",
                )
            sentence, meaning = pending["sentence"], pending["meaning_zh"]
            saved_intake = json.loads(pending["intake_json"]) if pending["intake_json"] else None
    target = (saved_intake or {}).get("learning_set")
    if target:
        target = dict(target)
        if target.get("video_context"):
            target["video_context"] = VideoIntakeContext(**target["video_context"])
        target = LearningSetTarget(**target)
    intake_payload = ItemCreate(**saved_intake["payload"]) if saved_intake else ItemCreate(
        text=item["text"], item_type=item["item_type"], meaning_zh=meaning,
        phonetic=item.get("phonetic"), example_sentence=sentence,
        example_translation=item.get("example_translation"),
        example_source_type=item.get("example_source_type") or "ai",
        example_source_id=item.get("example_source_id"), priority=item["priority"],
        primary_skill=item["primary_skill"], practice_skills=items.selected_practice_skills(item), note=item.get("note"),
    )
    result = intake_learning_item(
        intake_payload, user_id=user_id,
        source_type=(saved_intake or {}).get("source_type") or item.get("source_type") or "manual",
        learning_set=target,
        explicit_priority=(saved_intake or {}).get("explicit_priority", False),
        explicit_import=(saved_intake or {}).get("explicit_import", False),
        allow_new_sense=(saved_intake or {}).get("allow_new_sense", False),
        append_distinct_example=(saved_intake or {}).get("append_distinct_example", True),
        form_resolution=resolution, retry_form_resolution=choice.retry, reviewed_item_id=item_id,
    )
    return result["item"]["id"]
