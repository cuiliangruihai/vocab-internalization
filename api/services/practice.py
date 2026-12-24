from __future__ import annotations

import json
import random
import re
import sqlite3
from typing import Any, Callable, Literal
from uuid import uuid4

from api import deps
from api.schemas import Skill
from api.services import items as items_service
from api.services.progression import is_skill_unlocked
from api.services.learning_unit_selection import LearningUnitSelection
from api.services.study_calendar import study_operation
from api.utils import normalize_answer, normalize_term, parse_item_phonetic_parts, row_to_dict


FALLBACK_DISTRACTORS = [
    "拒绝", "保持", "影响", "明显的优势", "建立", "维持", "方法", "接近",
    "动力", "放弃", "发展", "提供", "发现", "表达", "处理", "减少",
    "环境", "结果", "资源", "改善", "保护", "创造", "分析", "解决",
]


PracticeStartReason = Literal[
    "item_not_found",
    "skill_not_selected",
    "skill_state_missing",
    "skill_locked",
    "primary_skill_not_practiced",
    "unit_completed_today",
    "daily_kind_limit_reached",
    "skill_not_due",
    "skill_practiced_today",
]


class PracticeStartError(ValueError):
    def __init__(self, reason: PracticeStartReason):
        self.reason = reason
        super().__init__(reason)


@study_operation()
def start_item_practice(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
    skill: Skill | None = None,
) -> list[dict[str, Any]]:
    from api.services import daily_plan as daily_plan_service
    from api.services.inflections import resolve_item_id

    item_id = resolve_item_id(conn, item_id, user_id)
    from api.services import wordbook as wordbook_service
    from api.services.study_calendar import study_day, study_day_range

    item = row_to_dict(
        conn.execute(
            "SELECT * FROM learning_items WHERE id = ? AND user_id IS ?",
            (item_id, user_id),
        ).fetchone()
    )
    if not item:
        raise PracticeStartError("item_not_found")
    if not has_practice_meaning(item):
        return []
    selected_skills = items_service.selected_practice_skills(item)
    if skill is not None and skill not in selected_skills:
        raise PracticeStartError("skill_not_selected")

    state = None
    if skill is not None:
        state = conn.execute(
            "SELECT score, review_count, linked_review_count FROM item_skill_states WHERE item_id = ? AND skill = ?",
            (item_id, skill),
        ).fetchone()
        if not state:
            raise PracticeStartError("skill_state_missing")
        if skill not in deps.mixed_practice_skills() or not is_skill_unlocked(
            skill,
            items_service.get_skill_scores(conn, item_id),
            deps.progressive_practice_settings(),
        ):
            raise PracticeStartError("skill_locked")
        if skill != item.get("primary_skill"):
            primary_state = conn.execute(
                "SELECT review_count FROM item_skill_states WHERE item_id = ? AND skill = ?",
                (item_id, item["primary_skill"]),
            ).fetchone()
            if not primary_state or int(primary_state["review_count"] or 0) == 0:
                raise PracticeStartError("primary_skill_not_practiced")

    study_date = study_day().isoformat() if skill is not None else None
    has_result_today = None
    has_pending_prompt_today = None
    if skill is not None:
        has_result_today = conn.execute(
            """SELECT 1 FROM practice_results
               WHERE item_id = ? AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)
               LIMIT 1""",
            (item_id, *study_day_range(study_date)),
        ).fetchone()
        has_pending_prompt_today = conn.execute(
            """SELECT 1 FROM practice_tasks
               JOIN learning_daily_plan_tasks ON learning_daily_plan_tasks.task_id = practice_tasks.id
               WHERE practice_tasks.item_id = ? AND practice_tasks.user_id IS ?
                 AND practice_tasks.status = 'pending'
                 AND learning_daily_plan_tasks.plan_date = study_day()
               LIMIT 1""",
            (item_id, user_id),
        ).fetchone()
        if has_result_today and not has_pending_prompt_today:
            raise PracticeStartError("unit_completed_today")

    unpracticed_skill_start = (
        skill is not None
        and int(state["review_count"] or 0) == 0
        and int(state["linked_review_count"] or 0) == 0
        and item.get("priority") != "skip"
        and item.get("status") != "archived"
    )
    scheduled = daily_plan_service.ensure_item_scheduled(conn, item_id, user_id, skill=skill)
    manual_fallback_skill = None
    if not scheduled and unpracticed_skill_start:
        scheduled = daily_plan_service.schedule_unpracticed_skill(conn, item_id, skill, user_id)
    elif not scheduled and skill is None:
        manual_fallback_skill = item["primary_skill"]
        scheduled = daily_plan_service.schedule_unpracticed_skill(
            conn,
            item_id,
            manual_fallback_skill,
            user_id,
        )
    if not scheduled:
        raise PracticeStartError("daily_kind_limit_reached")

    unit_kind = daily_plan_service.scheduled_kind_for_item(conn, item_id, user_id) or (
        "new" if item.get("started_at") is None else "review"
    )
    forms = forms_for_learning_unit(conn, item, unit_kind)
    planned_skills = set(daily_plan_service.scheduled_skills_for_item(conn, item_id, user_id, unit_kind))
    forms = [form for form in forms if form in planned_skills]
    if not forms and manual_fallback_skill in planned_skills:
        forms = [manual_fallback_skill]
    if skill is not None:
        if skill not in forms and (
            int(state["review_count"] or 0) > 0
            or int(state["linked_review_count"] or 0) > 0
        ):
            raise PracticeStartError("skill_not_due")
        practiced_today = conn.execute(
            """SELECT 1 FROM practice_results
               WHERE item_id = ? AND skill = ? AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)
               LIMIT 1""",
            (item_id, skill, *study_day_range(study_date)),
        ).fetchone()
        if practiced_today and skill not in forms:
            raise PracticeStartError("skill_practiced_today")
        if skill not in planned_skills:
            raise PracticeStartError("daily_kind_limit_reached")
        forms = list(dict.fromkeys([*forms, skill]))

    specs = [(item, form, None) for form in forms]
    matches = wordbook_service.word_book_matches(conn, [item["text"] for item, _skill, _context in specs]) if specs else {}
    tasks = create_tasks_batch(conn, specs, matches)
    if tasks and unit_kind == "new":
        daily_plan_service.start_learning_item(conn, item_id)
    daily_plan_service.bind_tasks_to_current_plan(conn, tasks, user_id)
    return tasks


def task_type_for_skill(skill: Skill) -> str:
    return {
        "reading": "reading_choice",
        "listening": "listening_choice",
        "spelling": "spelling_input",
        "speaking": "speaking_self_check",
        "usage": "usage_self_check",
    }[skill]


def forms_for_learning_unit(conn: sqlite3.Connection, item: dict[str, Any], kind: str) -> list[str]:
    """Choose abilities through the same selection module as today's summary."""
    return LearningUnitSelection(conn, [item]).forms_for(item, kind)


def has_practice_meaning(item: dict[str, Any] | None) -> bool:
    if not item:
        return False
    return not items_service.meaning_is_missing(item.get("meaning_zh"))


def meaning_options(conn: sqlite3.Connection, item: dict[str, Any]) -> list[str]:
    return meaning_options_from_candidates(item, meaning_option_candidates(conn, item.get("user_id"), {item["id"]}))


def _meaning_senses(meaning: str) -> set[str]:
    without_notes = re.sub(r"\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】", "", meaning)
    senses = set()
    for part in re.split(r"[;；,，、/\n]+", without_notes):
        part = re.sub(r"^(?:(?:n|v|vt|vi|adj|adv|a|prep|pron|conj|art|aux|int|num|det)\.\s*)+", "", part.strip(), flags=re.IGNORECASE)
        sense = normalize_answer(part.strip("。.!?！？ "))
        if sense:
            senses.add(sense)
    return senses


class MeaningOptionPool:
    """One learner's candidate index for one batch. No cross-request cache."""

    def __init__(self, conn: sqlite3.Connection, user_id: str | None, target_ids: set[str] | None = None):
        cur = conn.cursor()
        cur.row_factory = None
        books_by_term: dict[str, set[str]] = {}
        for text, book_id in cur.execute("SELECT text, book_id FROM word_book_entries"):
            books_by_term.setdefault(normalize_term(text), set()).add(book_id)

        self._targets: dict[str, tuple[frozenset[str], str]] = {}
        self._groups: dict[str | None, dict[str, set[str]]] = {}
        self._tiers: dict[tuple[frozenset[str], str], tuple[list[str], list[str]]] = {}
        self._senses: dict[str, set[str]] = {}
        self._fallback = FALLBACK_DISTRACTORS.copy()
        for item_id, text, item_type, meaning_zh in cur.execute(
            """SELECT id, text, item_type, meaning_zh FROM learning_items
               WHERE user_id IS ? AND trim(COALESCE(meaning_zh, '')) NOT IN
                   ('', '待补充释义', '正在补全释义…', '释义暂时不可用')""",
            (user_id,),
        ):
            books = books_by_term.get(normalize_term(text), ())
            if target_ids is None or item_id in target_ids:
                self._targets[item_id] = frozenset(books), meaning_zh
            # None is the unrestricted personal pool. Public targets only use
            # the union of their books; repeated displayed meanings get one slot.
            for group in (None, *books):
                self._groups.setdefault(group, {}).setdefault(item_type, set()).add(meaning_zh)
        cur.close()

    def _candidate_tiers(self, books: frozenset[str], item_type: str) -> tuple[list[str], list[str]]:
        key = (books, item_type)
        if key not in self._tiers:
            same: set[str] = set()
            other: set[str] = set()
            for group in books or (None,):
                for kind, meanings in self._groups.get(group, {}).items():
                    (same if kind == item_type else other).update(meanings)
            self._tiers[key] = list(same), list(other - same)
        return self._tiers[key]

    def _senses_for(self, meaning: str) -> set[str]:
        if meaning not in self._senses:
            self._senses[meaning] = _meaning_senses(meaning)
        return self._senses[meaning]

    def options_for(self, item: dict[str, Any]) -> list[str]:
        correct = item["meaning_zh"]
        options = [correct]
        used = self._senses_for(correct).copy()
        books, current_meaning = self._targets.get(item["id"], (frozenset(), correct))
        if current_meaning != correct:
            # Never present the same item's updated gloss as a wrong answer.
            used.update(self._senses_for(current_meaning))
        for pool in (*self._candidate_tiers(books, item.get("item_type", "word")), self._fallback):
            # Partial Fisher–Yates: each draw is uniform over the remaining
            # choices. Any resulting permutation is valid for the next question.
            for remaining in range(len(pool), 0, -1):
                index = random.randrange(remaining)
                meaning = pool[index]
                pool[index], pool[remaining - 1] = pool[remaining - 1], meaning
                if meaning in options:
                    continue
                senses = self._senses_for(meaning)
                if not senses or not used.isdisjoint(senses):
                    continue
                options.append(meaning)
                used.update(senses)
                if len(options) == 4:
                    break
            if len(options) == 4:
                break
        random.shuffle(options)
        return options


def meaning_option_candidates(
    conn: sqlite3.Connection, user_id: str | None, target_ids: set[str] | None = None,
) -> MeaningOptionPool:
    return MeaningOptionPool(conn, user_id, target_ids)


def meaning_options_from_candidates(item: dict[str, Any], candidates: MeaningOptionPool) -> list[str]:
    return candidates.options_for(item)


def pending_tasks_by_key(conn: sqlite3.Connection, item_ids: list[str]) -> dict[tuple[str, str], dict[str, Any]]:
    """Fetch the newest pending task for every item/skill pair in batches."""
    pending: dict[tuple[str, str], dict[str, Any]] = {}
    for start in range(0, len(item_ids), 500):
        batch_ids = item_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch_ids)
        rows = conn.execute(
            f"""
            SELECT * FROM practice_tasks
            WHERE status = 'pending' AND item_id IN ({placeholders})
            ORDER BY created_at DESC
            """,
            batch_ids,
        ).fetchall()
        for row in rows:
            key = (row["item_id"], row["skill"])
            pending.setdefault(key, row_to_dict(row) or {})
    return pending


def _item_card_snapshots(
    conn: sqlite3.Connection,
    items: dict[str, dict[str, Any]],
    word_books: dict[str, dict[str, Any] | None],
) -> dict[str, dict[str, Any]]:
    if not items:
        return {}

    item_ids = list(items)
    skills_by_item: dict[str, dict[str, int]] = {item_id: {} for item_id in item_ids}
    senses_by_item: dict[str, list[dict[str, Any]]] = {item_id: [] for item_id in item_ids}
    examples_by_item: dict[str, list[dict[str, Any]]] = {item_id: [] for item_id in item_ids}
    for start in range(0, len(item_ids), 500):
        batch = item_ids[start:start + 500]
        placeholders = ", ".join("?" for _ in batch)
        for row in conn.execute(
            f"SELECT item_id, skill, score FROM item_skill_states WHERE item_id IN ({placeholders})",
            batch,
        ):
            skills_by_item[row["item_id"]][row["skill"]] = int(row["score"] or 0)

        for row in conn.execute(
            f"""SELECT id, item_id, meaning_zh, part_of_speech, source_article_id,
                       source_sentence, is_primary, created_at
                FROM item_senses WHERE item_id IN ({placeholders})
                ORDER BY is_primary DESC, created_at ASC, id ASC""",
            batch,
        ):
            senses_by_item[row["item_id"]].append(dict(row))

        for row in conn.execute(
            f"""SELECT id, item_id, sentence, translation, source_type, source_id,
                       source_article_id, source_url, created_at
                FROM item_examples WHERE item_id IN ({placeholders})
                ORDER BY created_at ASC, id ASC""",
            batch,
        ):
            examples_by_item[row["item_id"]].append(dict(row))

    snapshots = {}
    for item_id, item in items.items():
        snapshot = parse_item_phonetic_parts(dict(item))
        items_service.selected_practice_skills(snapshot)
        snapshot["skills"] = skills_by_item[item_id]
        snapshot["word_book"] = word_books.get(item_id)
        snapshot["senses"] = senses_by_item[item_id]
        snapshot["examples"] = examples_by_item[item_id]
        snapshots[item_id] = snapshot
    snapshot_list = list(snapshots.values())
    from api.services import inflections, learning_sets

    inflections.decorate_items(conn, snapshot_list)
    by_user: dict[str | None, list[dict[str, Any]]] = {}
    for snapshot in snapshot_list:
        by_user.setdefault(snapshot.get("user_id"), []).append(snapshot)
    for owner_id, owner_snapshots in by_user.items():
        learning_sets.decorate_items_video_contexts(conn, owner_snapshots, owner_id)
    return snapshots


def _build_task(
    item: dict[str, Any],
    skill: Skill,
    options: list[str] | None,
    word_book: dict[str, Any] | None,
    task_id: str,
    source_context: dict[str, Any] | None = None,
    word_card_item: dict[str, Any] | None = None,
) -> dict[str, Any]:
    task_type = task_type_for_skill(skill)
    task = {
        "id": task_id,
        "item_id": item["id"],
        "item_text": item["text"],
        "skill": skill,
        "task_type": task_type,
        "prompt": f"请用 {item['text']} 写一个句子。" if skill == "usage" else item["text"] if skill in ("reading", "listening") else item["meaning_zh"],
        "correct_answer": item["meaning_zh"] if skill in ("reading", "listening") else item["text"],
        "item_meaning_zh": item["meaning_zh"],
        "example_sentence": item.get("example_sentence"),
        "example_translation": item.get("example_translation"),
        "word_card_item": word_card_item,
        "options": options,
        "word_book": word_book,
    }
    if source_context:
        task.update(source_context)
    return task


def _bulk_update_tasks(conn: sqlite3.Connection, updates: list[tuple[str, str, str, str, str | None]]) -> None:
    if not updates:
        return
    fields = ("task_type", "prompt", "correct_answer", "options")
    for start in range(0, len(updates), 100):
        batch = updates[start:start + 100]
        set_clauses = []
        params: list[Any] = []
        for field_index, field in enumerate(fields, 1):
            set_clauses.append(
                f"{field} = CASE id "
                + " ".join("WHEN ? THEN ?" for _ in batch)
                + f" ELSE {field} END"
            )
            params.extend(value for update in batch for value in (update[0], update[field_index]))
        ids = [update[0] for update in batch]
        placeholders = ",".join("?" for _ in ids)
        conn.execute(
            f"UPDATE practice_tasks SET {', '.join(set_clauses)} WHERE id IN ({placeholders})",
            [*params, *ids],
        )


def _bulk_insert_tasks(conn: sqlite3.Connection, inserts: list[tuple[Any, ...]]) -> None:
    if not inserts:
        return
    for start in range(0, len(inserts), 100):
        batch = inserts[start:start + 100]
        values = ",".join("(?,?,?,?,?,?,?,?)" for _ in batch)
        params = [value for row in batch for value in row]
        conn.execute(
            f"""
            INSERT INTO practice_tasks
              (id, user_id, item_id, skill, task_type, prompt, correct_answer, options)
            VALUES {values}
            """,
            params,
        )


def _expected_prompt_and_answer(item: dict[str, Any], skill: Skill) -> tuple[str, str, str]:
    task_type = task_type_for_skill(skill)
    prompt = f"请用 {item['text']} 写一个句子。" if skill == "usage" else item["text"] if skill in ("reading", "listening") else item["meaning_zh"]
    correct_answer = item["meaning_zh"] if skill in ("reading", "listening") else item["text"]
    return task_type, prompt, correct_answer


def _reusable_pending_options(
    existing: dict[str, Any] | None,
    skill: Skill,
    expected_task_type: str,
    expected_prompt: str,
    expected_correct_answer: str,
) -> tuple[bool, list[str] | None]:
    if not existing:
        return False, None
    if (
        existing.get("task_type") != expected_task_type
        or existing.get("prompt") != expected_prompt
        or existing.get("correct_answer") != expected_correct_answer
    ):
        return False, None
    if skill not in ("reading", "listening"):
        return existing.get("options") is None, None
    raw_options = existing.get("options")
    if not isinstance(raw_options, str) or not raw_options:
        return False, None
    try:
        parsed = json.loads(raw_options)
    except json.JSONDecodeError:
        return False, None
    if (
        isinstance(parsed, list)
        and len(parsed) == 4
        and all(isinstance(opt, str) and bool(opt) for opt in parsed)
        and len(set(parsed)) == 4
        and expected_correct_answer in parsed
    ):
        return True, parsed
    return False, None


def create_tasks_batch(
    conn: sqlite3.Connection,
    specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]],
    word_book_matches: dict[str, dict[str, Any]] | None = None,
    *,
    snapshot_item_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Create or refresh a practice batch without per-task database lookups."""
    if not specs:
        return []
    item_ids = list(dict.fromkeys(item["id"] for item, _skill, _context in specs))
    pending = pending_tasks_by_key(conn, item_ids)
    prepared: list[tuple[dict[str, Any], Skill, dict[str, Any] | None, dict[str, Any] | None, bool, list[str] | None]] = []
    choice_target_ids: set[str] = set()
    for item, skill, source_context in specs:
        existing = pending.get((item["id"], skill))
        expected_task_type, expected_prompt, expected_correct_answer = _expected_prompt_and_answer(item, skill)
        reusable, cached_options = _reusable_pending_options(
            existing, skill, expected_task_type, expected_prompt, expected_correct_answer
        )
        if not reusable and skill in ("reading", "listening"):
            choice_target_ids.add(item["id"])
        prepared.append((item, skill, source_context, existing, reusable, cached_options))

    candidates = meaning_option_candidates(conn, specs[0][0].get("user_id"), choice_target_ids) if choice_target_ids else None
    matches = word_book_matches or {}
    items_by_id: dict[str, dict[str, Any]] = {}
    for item, _skill, _context in specs:
        if snapshot_item_ids is None or item["id"] in snapshot_item_ids:
            items_by_id.setdefault(item["id"], item)
    card_items = _item_card_snapshots(
        conn,
        items_by_id,
        {
            item_id: matches.get(normalize_term(item["text"]))
            for item_id, item in items_by_id.items()
        },
    )
    tasks: list[dict[str, Any]] = []
    updates: list[tuple[str, str, str, str, str | None]] = []
    inserts: list[tuple[Any, ...]] = []

    for item, skill, source_context, existing, reusable, cached_options in prepared:
        if reusable:
            options = cached_options
        else:
            options = meaning_options_from_candidates(item, candidates) if candidates is not None and skill in ("reading", "listening") else None
        task = _build_task(
            item,
            skill,
            options,
            matches.get(normalize_term(item["text"])),
            existing["id"] if existing else str(uuid4()),
            source_context,
            card_items.get(item["id"]),
        )
        tasks.append(task)
        if reusable:
            continue
        option_json = json.dumps(options, ensure_ascii=False) if options else None
        if existing:
            updates.append((task["id"], task["task_type"], task["prompt"], task["correct_answer"], option_json))
        else:
            inserts.append(
                (
                    task["id"],
                    item.get("user_id"),
                    task["item_id"],
                    task["skill"],
                    task["task_type"],
                    task["prompt"],
                    task["correct_answer"],
                    option_json,
                )
            )

    _bulk_update_tasks(conn, updates)
    _bulk_insert_tasks(conn, inserts)
    return tasks


def create_task(
    conn: sqlite3.Connection,
    item: dict[str, Any],
    skill: Skill,
    word_book_matcher: Callable[[sqlite3.Connection, str | None], dict[str, Any] | None],
    source_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    options = meaning_options(conn, item) if skill in ("reading", "listening") else None
    existing = row_to_dict(
        conn.execute(
            """
            SELECT * FROM practice_tasks
            WHERE item_id = ? AND skill = ? AND status = 'pending'
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (item["id"], skill),
        ).fetchone()
    )
    word_book = word_book_matcher(conn, item["text"])
    word_card_item = _item_card_snapshots(conn, {item["id"]: item}, {item["id"]: word_book})[item["id"]]
    task = _build_task(
        item,
        skill,
        options,
        word_book,
        existing["id"] if existing else str(uuid4()),
        source_context,
        word_card_item=word_card_item,
    )
    option_json = json.dumps(options, ensure_ascii=False) if options else None
    if existing:
        conn.execute(
            """
            UPDATE practice_tasks
            SET task_type = ?, prompt = ?, correct_answer = ?, options = ?
            WHERE id = ?
            """,
            (task["task_type"], task["prompt"], task["correct_answer"], option_json, task["id"]),
        )
        return task

    conn.execute(
        """
        INSERT INTO practice_tasks
          (id, user_id, item_id, skill, task_type, prompt, correct_answer, options)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            task["id"],
            item.get("user_id"),
            task["item_id"],
            task["skill"],
            task["task_type"],
            task["prompt"],
            task["correct_answer"],
            option_json,
        ),
    )
    return task


def attach_listening_audio_context(
    conn: sqlite3.Connection,
    tasks: list[dict[str, Any]],
    user_id: str | None = None,
) -> None:
    listening_item_ids = {task["item_id"] for task in tasks if task.get("skill") == "listening"}
    if not listening_item_ids:
        return
    rows = conn.execute(
        "SELECT id, analysis_json FROM reading_articles WHERE source_type = 'audio' AND audio_path IS NOT NULL AND user_id IS ? ORDER BY created_at DESC",
        (user_id,),
    ).fetchall()
    contexts: dict[str, dict[str, Any]] = {}
    for row in rows:
        try:
            analysis = json.loads(row["analysis_json"] or "{}")
        except (TypeError, json.JSONDecodeError):
            continue
        from api.services import reading as reading_service

        for item_id, context in reading_service.listening_audio_contexts(row["id"], analysis).items():
            if item_id in listening_item_ids:
                contexts.setdefault(item_id, context)
    for task in tasks:
        context = contexts.get(task.get("item_id")) if task.get("skill") == "listening" else None
        if context:
            task.update(context)
