from __future__ import annotations

import json
import random
import sqlite3
from typing import Any, Callable, Literal
from uuid import uuid4

from api import config, deps
from api.schemas import Skill
from api.services import items as items_service
from api.services.progression import is_skill_unlocked
from api.services.study_calendar import study_day_range
from api.utils import normalize_term, parse_item_phonetic_parts, row_to_dict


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


def start_item_practice(
    conn: sqlite3.Connection,
    item_id: str,
    user_id: str | None,
    skill: Skill | None = None,
) -> list[dict[str, Any]]:
    from api.services import daily_plan as daily_plan_service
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
                 AND learning_daily_plan_tasks.plan_date = date('now', '+4 hours')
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


def unpracticed_video_initial_forms(conn: sqlite3.Connection, item: dict[str, Any]) -> list[str]:
    """Return video listening/speaking forms that have not had a first practice yet."""
    if not item.get("id") or item.get("priority") == "skip" or item.get("status") == "archived":
        return []
    user_scope = f"user:{item.get('user_id')}" if item.get("user_id") else "anonymous"
    if not conn.execute(
        "SELECT 1 FROM video_contexts WHERE item_id = ? AND owner_scope = ? LIMIT 1",
        (item["id"], user_scope),
    ).fetchone():
        return []
    selected = items_service.selected_practice_skills(item)
    states = {
        row["skill"]: int(row["review_count"] or 0)
        for row in conn.execute(
            "SELECT skill, review_count FROM item_skill_states WHERE item_id = ?",
            (item["id"],),
        )
    }
    return [
        skill for skill in config.VIDEO_INITIAL_SKILLS
        if skill in selected and states.get(skill, 0) == 0
    ]


def forms_for_learning_unit(conn: sqlite3.Connection, item: dict[str, Any], kind: str) -> list[str]:
    """Choose the primary form for new learning and all due forms for review."""
    selected = items_service.selected_practice_skills(item)
    primary = item["primary_skill"]
    scores = item.get("skills") or items_service.get_skill_scores(conn, item["id"])
    enabled = set(deps.mixed_practice_skills())
    progressive = deps.progressive_practice_settings()
    is_video_item = bool(item.get("_plan_is_video_item", False))
    video_priority_forms: list[str] = []
    if "_plan_is_video_item" not in item and item.get("id"):
        user_scope = f"user:{item.get('user_id')}" if item.get("user_id") else "anonymous"
        is_video_item = bool(conn.execute(
            "SELECT 1 FROM video_contexts WHERE item_id = ? AND owner_scope = ? LIMIT 1",
            (item["id"], user_scope),
        ).fetchone())
    if is_video_item:
        if "_plan_video_priority_forms" in item:
            video_priority_forms = list(item["_plan_video_priority_forms"])
        else:
            video_priority_forms = unpracticed_video_initial_forms(conn, item)
    if is_video_item and (kind == "new" or not item.get("started_at")):
        candidate_forms = video_priority_forms
    elif kind == "new" or not item.get("started_at"):
        from api.services.learning_progress import READING_MASTERED_THRESHOLD

        if primary == "reading" and int(scores.get("reading", 0) or 0) >= READING_MASTERED_THRESHOLD:
            candidate_forms = [
                skill for skill in selected
                if skill != "reading"
                and skill in enabled
                and is_skill_unlocked(skill, scores, progressive)
            ][:1]
        else:
            candidate_forms = [primary]
    else:
        from api.services.learning_progress import current_time
        from api.utils import parse_iso

        due_at = item.get("due_skills")
        if due_at is None:
            now = current_time()
            states = {
                row["skill"]: row_to_dict(row)
                for row in conn.execute(
                    "SELECT skill, next_review_at, review_count, linked_review_count FROM item_skill_states WHERE item_id = ?",
                    (item["id"],),
                )
            }
            due_at = [
                skill for skill in selected
                if (int(states.get(skill, {}).get("review_count") or 0) > 0
                    or int(states.get(skill, {}).get("linked_review_count") or 0) > 0)
                and parse_iso(states.get(skill, {}).get("next_review_at")) is not None
                and parse_iso(states[skill]["next_review_at"]) <= now
            ]
        candidate_forms = list(due_at)

    if is_video_item:
        candidate_forms = list(dict.fromkeys([*video_priority_forms, *candidate_forms]))
    candidate_forms = [
        skill for skill in candidate_forms
        if skill in video_priority_forms
        or (skill in enabled and is_skill_unlocked(skill, scores, progressive))
    ]

    if item.get("id"):
        user_id = item.get("user_id")
        user_scope = f"user:{user_id}" if user_id else "anonymous"
        if "_plan_pending_forms" in item:
            pending_forms = set(item["_plan_pending_forms"])
        else:
            pending_forms = {
                row["skill"]
                for row in conn.execute(
                    """SELECT DISTINCT practice_tasks.skill
                       FROM practice_tasks
                       JOIN learning_daily_plan_tasks ON learning_daily_plan_tasks.task_id = practice_tasks.id
                       WHERE practice_tasks.item_id = ? AND practice_tasks.user_id IS ?
                         AND practice_tasks.status = 'pending'
                         AND learning_daily_plan_tasks.user_scope = ?
                         AND learning_daily_plan_tasks.plan_date = date('now', '+4 hours')""",
                    (item["id"], user_id, user_scope),
                )
            }
        if "_plan_practiced_forms" in item:
            already_practiced = set(item["_plan_practiced_forms"])
        else:
            already_practiced = {
                row["skill"]
                for row in conn.execute(
                    """SELECT DISTINCT skill FROM practice_results
                       WHERE item_id = ? AND julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?)""",
                    (item["id"], *study_day_range()),
                )
            }
        if pending_forms:
            candidate_forms = [
                skill for skill in selected
                if skill in pending_forms
                or (skill in candidate_forms and skill not in already_practiced)
            ]
        else:
            candidate_forms = [skill for skill in candidate_forms if skill not in already_practiced]
    if is_video_item:
        priority_set = set(video_priority_forms)
        candidate_forms = [
            *[skill for skill in config.VIDEO_INITIAL_SKILLS if skill in candidate_forms and skill in priority_set],
            *[skill for skill in candidate_forms if skill not in priority_set],
        ]
    return list(dict.fromkeys(candidate_forms))

def has_practice_meaning(item: dict[str, Any] | None) -> bool:
    if not item:
        return False
    return not items_service.meaning_is_missing(item.get("meaning_zh"))


def meaning_options(conn: sqlite3.Connection, item: dict[str, Any]) -> list[str]:
    same_type = [
        row["meaning_zh"]
        for row in conn.execute(
            """
            SELECT meaning_zh FROM learning_items
            WHERE id != ? AND item_type = ? AND user_id IS ? AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
            ORDER BY RANDOM()
            LIMIT 3
            """,
            (item["id"], item.get("item_type", "word"), item.get("user_id")),
        )
    ]
    other_type = []
    if len(same_type) < 3:
        other_type = [
            row["meaning_zh"]
            for row in conn.execute(
                """
                SELECT meaning_zh FROM learning_items
                WHERE id != ? AND item_type != ? AND user_id IS ? AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
                ORDER BY RANDOM()
                LIMIT ?
                """,
                (item["id"], item.get("item_type", "word"), item.get("user_id"), 3 - len(same_type)),
            )
        ]
    distractors = same_type + other_type
    pool = list(dict.fromkeys(d for d in distractors if d and d != item.get("meaning_zh")))
    if len(pool) < 3:
        fallback = random.sample(FALLBACK_DISTRACTORS, min(len(FALLBACK_DISTRACTORS), 6))
        for fb in fallback:
            if fb not in pool and fb != item.get("meaning_zh"):
                pool.append(fb)
    options = [item["meaning_zh"], *pool[:3]]
    deduped = list(dict.fromkeys(o for o in options if o))[:4]
    random.shuffle(deduped)
    return deduped


def meaning_option_candidates(conn: sqlite3.Connection, user_id: str | None) -> list[tuple[str, str | None, str | None]]:
    """Load the distractor pool once for a request-level practice batch."""
    return [
        (row["id"], row["item_type"], row["meaning_zh"])
        for row in conn.execute(
            """
            SELECT id, item_type, meaning_zh
            FROM learning_items
            WHERE user_id IS ? AND meaning_zh NOT IN ('待补充释义', '正在补全释义…', '释义暂时不可用')
            """,
            (user_id,),
        )
    ]


def meaning_options_from_candidates(
    item: dict[str, Any], candidates: list[tuple[str, str | None, str | None]]
) -> list[str]:
    """Build one choice set from a request-level distractor pool."""
    same_type = [
        meaning
        for candidate_id, item_type, meaning in candidates
        if candidate_id != item["id"] and item_type == item.get("item_type", "word")
    ]
    random.shuffle(same_type)
    same_type = same_type[:3]
    other_type: list[str | None] = []
    if len(same_type) < 3:
        other_type = [
            meaning
            for candidate_id, item_type, meaning in candidates
            if candidate_id != item["id"] and item_type != item.get("item_type", "word")
        ]
        random.shuffle(other_type)
        other_type = other_type[: 3 - len(same_type)]
    distractors = same_type + other_type
    pool = list(dict.fromkeys(d for d in distractors if d and d != item.get("meaning_zh")))
    if len(pool) < 3:
        fallback = random.sample(FALLBACK_DISTRACTORS, min(len(FALLBACK_DISTRACTORS), 6))
        for fb in fallback:
            if fb not in pool and fb != item.get("meaning_zh"):
                pool.append(fb)
    options = [item["meaning_zh"], *pool[:3]]
    deduped = list(dict.fromkeys(o for o in options if o))[:4]
    random.shuffle(deduped)
    return deduped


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
    placeholders = ", ".join("?" for _ in item_ids)
    skills_by_item: dict[str, dict[str, int]] = {item_id: {} for item_id in item_ids}
    for row in conn.execute(
        f"SELECT item_id, skill, score FROM item_skill_states WHERE item_id IN ({placeholders})",
        item_ids,
    ):
        skills_by_item[row["item_id"]][row["skill"]] = int(row["score"] or 0)

    senses_by_item: dict[str, list[dict[str, Any]]] = {item_id: [] for item_id in item_ids}
    for row in conn.execute(
        f"""SELECT id, item_id, meaning_zh, part_of_speech, source_article_id,
                   source_sentence, is_primary, created_at
            FROM item_senses WHERE item_id IN ({placeholders})
            ORDER BY is_primary DESC, created_at ASC, id ASC""",
        item_ids,
    ):
        senses_by_item[row["item_id"]].append(dict(row))

    examples_by_item: dict[str, list[dict[str, Any]]] = {item_id: [] for item_id in item_ids}
    for row in conn.execute(
        f"""SELECT id, item_id, sentence, translation, source_type, source_id,
                   source_article_id, source_url, created_at
            FROM item_examples WHERE item_id IN ({placeholders})
            ORDER BY created_at ASC, id ASC""",
        item_ids,
    ):
        examples_by_item[row["item_id"]].append(dict(row))

    snapshots = {}
    for item_id, item in items.items():
        snapshot = parse_item_phonetic_parts(dict(item))
        snapshot["skills"] = skills_by_item[item_id]
        snapshot["word_book"] = word_books.get(item_id)
        snapshot["senses"] = senses_by_item[item_id]
        snapshot["examples"] = examples_by_item[item_id]
        snapshots[item_id] = snapshot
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


def create_tasks_batch(
    conn: sqlite3.Connection,
    specs: list[tuple[dict[str, Any], Skill, dict[str, Any] | None]],
    word_book_matches: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Create or refresh a practice batch without per-task database lookups."""
    if not specs:
        return []
    item_ids = list(dict.fromkeys(item["id"] for item, _skill, _context in specs))
    has_choice_tasks = any(skill in ("reading", "listening") for _item, skill, _context in specs)
    candidates = meaning_option_candidates(conn, specs[0][0].get("user_id")) if has_choice_tasks else []
    pending = pending_tasks_by_key(conn, item_ids)
    matches = word_book_matches or {}
    items_by_id: dict[str, dict[str, Any]] = {}
    for item, _skill, _context in specs:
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

    for item, skill, source_context in specs:
        existing = pending.get((item["id"], skill))
        options = meaning_options_from_candidates(item, candidates) if has_choice_tasks and skill in ("reading", "listening") else None
        task = _build_task(
            item,
            skill,
            options,
            matches.get(normalize_term(item["text"])),
            existing["id"] if existing else str(uuid4()),
            source_context,
            card_items[item["id"]],
        )
        tasks.append(task)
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
