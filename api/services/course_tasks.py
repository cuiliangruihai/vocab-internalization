from __future__ import annotations

import json
import random
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

from api import config
from api.services import learning_sync as learning_sync_service
from api.services.study_calendar import study_day


def catalog() -> list[dict[str, Any]]:
    return json.loads((config.RESOURCE_ROOT / "data/course-catalog.json").read_text(encoding="utf-8"))


def _lesson(course_id: str, lesson_id: str) -> tuple[dict, dict]:
    for course in catalog():
        if course["id"] == course_id:
            for lesson in course["lessons"]:
                if lesson["id"] == lesson_id:
                    return course, lesson
    raise LookupError("教程不存在")


def today_tasks(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    scope, day = user_id or "anonymous", study_day().isoformat()
    courses = catalog()
    valid_ids = [card["id"] for course in courses for lesson in course["lessons"] for card in lesson["cards"]]
    rows = conn.execute(
        """SELECT t.id, t.course_id, t.lesson_id, t.course_title, t.title, t.study_date,
                  COUNT(c.id) AS card_count, COUNT(c.completed_at) AS completed_card_count,
                  CASE WHEN COUNT(c.id) = COUNT(c.completed_at) THEN MAX(c.completed_at) END AS completed_at
           FROM course_daily_tasks t JOIN course_card_tasks c ON c.lesson_task_id = t.id
           WHERE t.user_scope = ? AND t.study_date = ? AND c.card_id IN (SELECT value FROM json_each(?))
           GROUP BY t.id ORDER BY t.created_at, t.rowid""",
        (scope, day, json.dumps(valid_ids)),
    ).fetchall()
    tasks = [dict(row) for row in rows]
    due_count = len(_unscheduled_due(conn, scope, day))
    completed_cards = sum(task["completed_card_count"] for task in tasks)
    total_cards = sum(task["card_count"] for task in tasks) + due_count
    return {
        "tasks": tasks, "study_date": day,
        "completed": sum(bool(task["completed_at"]) for task in tasks), "total": len(tasks),
        "completed_card_count": completed_cards, "total_card_count": total_cards,
        "pending_card_count": total_cards - completed_cards,
        "lesson_card_counts": {course["id"]: {lesson["id"]: len(lesson["cards"]) for lesson in course["lessons"]} for course in courses},
    }


def _unscheduled_due(conn, scope: str, day: str) -> list[str]:
    rows = conn.execute(
        """SELECT p.card_id FROM course_card_progress p WHERE p.user_scope = ? AND p.review_date <= ?
           AND NOT EXISTS (SELECT 1 FROM course_card_tasks c JOIN course_daily_tasks t ON t.id = c.lesson_task_id
                           WHERE t.user_scope = p.user_scope AND t.study_date = ? AND c.card_id = p.card_id)
           ORDER BY p.review_date, p.card_id""", (scope, day, day),
    ).fetchall()
    valid = {card["id"] for course in catalog() for lesson in course["lessons"] for card in lesson["cards"]}
    return [row["card_id"] for row in rows if row["card_id"] in valid]


def add_task(conn: sqlite3.Connection, user_id: str | None, course_id: str, lesson_id: str, *, card_ids: set[str] | None = None) -> dict[str, Any]:
    course, lesson = _lesson(course_id, lesson_id)
    if not lesson["cards"]:
        raise ValueError("本篇为参考教程，不安排知识卡练习")
    scope, day = user_id or "anonymous", study_day().isoformat()
    conn.execute(
        """INSERT INTO course_daily_tasks (id, user_scope, study_date, course_id, lesson_id, course_title, title)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_scope, study_date, course_id, lesson_id) DO NOTHING""",
        (str(uuid4()), scope, day, course_id, lesson_id, course["title"], lesson["title"]),
    )
    task = conn.execute(
        "SELECT id FROM course_daily_tasks WHERE user_scope = ? AND study_date = ? AND course_id = ? AND lesson_id = ?",
        (scope, day, course_id, lesson_id),
    ).fetchone()
    conn.executemany(
        "INSERT OR IGNORE INTO course_card_tasks (id, lesson_task_id, card_id) VALUES (?, ?, ?)",
        [(str(uuid4()), task["id"], card["id"]) for card in lesson["cards"] if card_ids is None or card["id"] in card_ids],
    )
    return next(item for item in today_tasks(conn, user_id)["tasks"] if item["id"] == task["id"])


def remove_task(conn: sqlite3.Connection, user_id: str | None, task_id: str) -> None:
    task = next((task for task in today_tasks(conn, user_id)["tasks"] if task["id"] == task_id), None)
    if task is None:
        raise LookupError("今日课程任务不存在")
    if task["completed_card_count"]:
        raise ValueError("已有作答进度的课程不能移除")
    conn.execute("DELETE FROM course_daily_tasks WHERE id = ?", (task_id,))


def start_practice(
    conn: sqlite3.Connection,
    user_id: str | None,
    course_id: str | None = None,
    *,
    include_offline_materials: bool = False,
) -> dict[str, Any]:
    scope, day = user_id or "anonymous", study_day().isoformat()
    courses = catalog()
    if course_id is not None and not any(course["id"] == course_id for course in courses):
        raise LookupError("课程不存在")
    learned = {row["card_id"] for row in conn.execute("SELECT card_id FROM course_card_progress WHERE user_scope = ?", (scope,))}
    due = set(_unscheduled_due(conn, scope, day))
    for course in courses:
        if course_id is not None and course["id"] != course_id:
            continue
        for lesson in course["lessons"]:
            selected = {card["id"] for card in lesson["cards"]} & due
            if selected:
                add_task(conn, user_id, course["id"], lesson["id"], card_ids=selected)
    pending = _pending_cards(conn, scope, day, course_id)
    if course_id is not None and not pending:
        course = next(course for course in courses if course["id"] == course_id)
        for lesson in course["lessons"]:
            new = {card["id"] for card in lesson["cards"]} - learned
            if new:
                add_task(conn, user_id, course_id, lesson["id"], card_ids=new)
                break
        pending = _pending_cards(conn, scope, day, course_id)
    by_id = {card["id"]: (course, lesson, card) for course in courses for lesson in course["lessons"] for card in lesson["cards"]}
    tasks = []
    for row in pending:
        if row["card_id"] not in by_id:
            continue
        course, lesson, card = by_id[row["card_id"]]
        options = list(card["options"])
        random.Random(row["id"]).shuffle(options)
        task = {"id": row["id"], "card_id": card["id"], "course_id": course["id"], "course_title": course["title"],
                "lesson_id": lesson["id"], "prompt": card["prompt"], "options": options,
                "title": card["title"], "study_hint": card["study_hint"], "is_new": card["id"] not in learned}
        if include_offline_materials:
            task.update({
                "correct_answer": card["answer"],
                "explanation": card["explanation"],
                "examples": card["examples"],
            })
        tasks.append(task)
    return {"tasks": tasks, "progress": today_tasks(conn, user_id), "courses": [
        {"id": course["id"], "title": course["title"], "card_count": sum(len(lesson["cards"]) for lesson in course["lessons"])} for course in courses
    ]}


def _pending_cards(conn, scope: str, day: str, course_id: str | None):
    rows = conn.execute(
        """SELECT c.id, c.card_id FROM course_card_tasks c JOIN course_daily_tasks t ON t.id = c.lesson_task_id
           WHERE t.user_scope = ? AND t.study_date = ? AND c.completed_at IS NULL
           AND (? IS NULL OR t.course_id = ?) ORDER BY t.created_at, t.rowid, c.rowid""",
        (scope, day, course_id, course_id),
    ).fetchall()
    valid = {card["id"] for course in catalog() for lesson in course["lessons"] for card in lesson["cards"]}
    return [row for row in rows if row["card_id"] in valid]


def submit_answer(conn: sqlite3.Connection, user_id: str | None, task_id: str, answer: str) -> dict[str, Any]:
    conn.execute("BEGIN IMMEDIATE")
    operation_time = datetime.now(timezone.utc)
    operation_time_text = operation_time.isoformat()
    row = conn.execute(
        """SELECT c.* FROM course_card_tasks c JOIN course_daily_tasks t ON t.id = c.lesson_task_id
           WHERE c.id = ? AND t.user_scope = ? AND t.study_date = ?""",
        (task_id, user_id or "anonymous", study_day().isoformat()),
    ).fetchone()
    if row is None:
        raise LookupError("今日课程知识卡不存在")
    if row["completed_at"]:
        raise ValueError("这张知识卡今天已经完成")
    card = next((card for course in catalog() for lesson in course["lessons"] for card in lesson["cards"] if card["id"] == row["card_id"]), None)
    if card is None:
        raise LookupError("课程知识卡已更新，请重新选择课程")
    if answer not in card["options"] and answer != "__unknown__":
        raise ValueError("请选择题目中的选项")
    correct = answer == card["answer"]
    conn.execute(
        """UPDATE course_card_tasks SET attempt_count = attempt_count + 1, last_answer = ?,
           completed_at = CASE WHEN ? THEN ? ELSE NULL END WHERE id = ?""", (answer, correct, operation_time_text, task_id),
    )
    if correct:
        previous = conn.execute("SELECT correct_count FROM course_card_progress WHERE user_scope = ? AND card_id = ?", (user_id or "anonymous", card["id"])).fetchone()
        count = (previous["correct_count"] if previous else 0) + 1
        interval = (1, 3, 7, 14, 30)[min(count - 1, 4)]
        conn.execute(
            """INSERT INTO course_card_progress (user_scope, card_id, correct_count, review_date) VALUES (?, ?, ?, ?)
               ON CONFLICT(user_scope, card_id) DO UPDATE SET correct_count = excluded.correct_count, review_date = excluded.review_date""",
            (user_id or "anonymous", card["id"], count, (study_day() + timedelta(days=interval)).isoformat()),
        )
        learning_sync_service.record_course_result(conn, task_id, card["id"], operation_time_text)
    return {"correct": correct, "correct_answer": card["answer"], "title": card["title"], "explanation": card["explanation"],
            "examples": card["examples"], "progress": today_tasks(conn, user_id)}
