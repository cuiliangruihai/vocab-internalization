from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from api import deps
from api.routers import auth
from api.schemas import SKILLS
from api.services import learning_sets as learning_sets_service
from api.services import wordbook as wordbook_service
from api.utils import now_iso

router = APIRouter()
SKILL_MASTERY_SCORE_THRESHOLD = 80


def practice_scope_clause(scope: str) -> str:
    if scope != "cet4_6_only":
        return ""
    return """
      AND EXISTS (
        SELECT 1 FROM word_book_entries
        WHERE word_book_entries.book_id = 'cet4-6'
          AND word_book_entries.text = lower(trim(learning_items.text))
      )
    """


def activity_overview(
    conn,
    tenant_clause: str,
    result_skill_clause: str,
    scope_clause: str,
    days: int = 183,
) -> tuple[list[dict[str, Any]], int]:
    now = datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=days)).isoformat()
    heatmap_rows = conn.execute(
        f"""
        SELECT DATE(practice_results.created_at) AS date, COUNT(*) AS count,
               SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct
        FROM practice_results
        JOIN learning_items ON learning_items.id = practice_results.item_id
        WHERE practice_results.created_at >= ?
        {tenant_clause}
        {result_skill_clause}
        {scope_clause}
        GROUP BY DATE(practice_results.created_at)
        """,
        (cutoff,),
    ).fetchall()
    heatmap_map = {row["date"]: {"count": row["count"], "correct": row["correct"] or 0} for row in heatmap_rows}
    heatmap = []
    for index in range(days):
        day = (now - timedelta(days=days - 1 - index)).strftime("%Y-%m-%d")
        entry = heatmap_map.get(day, {"count": 0, "correct": 0})
        heatmap.append({"date": day, "count": entry["count"], "correct": entry["correct"]})

    practice_dates = set(heatmap_map)
    streak = 0
    today_str = now.strftime("%Y-%m-%d")
    check = now.date()
    if today_str in practice_dates:
        while check.isoformat() in practice_dates:
            streak += 1
            check -= timedelta(days=1)
    return heatmap, streak


@router.get("/api/stats")
def stats(
    book_id: str | None = None,
    learning_set_id: str | None = None,
    activity_only: bool = False,
    user_id: str | None = Depends(auth.optional_user),
) -> dict[str, Any]:
    current = now_iso()
    tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    week_later = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
    scope_clause = practice_scope_clause(deps.practice_item_scope())
    enabled_skills = deps.mixed_practice_skills()
    enabled_skill_list = ", ".join(f"'{skill}'" for skill in enabled_skills)
    state_skill_clause = f"AND item_skill_states.skill IN ({enabled_skill_list})"
    result_skill_clause = f"AND practice_results.skill IN ({enabled_skill_list})"
    task_skill_clause = f"AND practice_tasks.skill IN ({enabled_skill_list})"
    mistake_skill_clause = f"AND mistakes.skill IN ({enabled_skill_list})"
    tenant_clause = "AND learning_items.user_id IS current_user_id()"
    with deps.connect() as conn:
        selected_book_id = book_id or wordbook_service.CET_WORD_BOOK_ID
        if not conn.execute("SELECT 1 FROM word_books WHERE id = ?", (selected_book_id,)).fetchone():
            raise HTTPException(status_code=404, detail="词书不存在")
        conn.create_function("current_user_id", 0, lambda: user_id)
        if activity_only:
            learning_set = None
            if learning_set_id is not None:
                learning_set = learning_sets_service.learning_set_progress(
                    conn, learning_set_id, user_id
                )
                if learning_set is None:
                    raise HTTPException(status_code=404, detail="学习集不存在")
            heatmap, streak = activity_overview(conn, tenant_clause, result_skill_clause, scope_clause)
            skill_count_columns = ",\n                ".join(
                f"COUNT(DISTINCT CASE WHEN item_skill_states.skill = '{skill}' AND item_skill_states.score >= {SKILL_MASTERY_SCORE_THRESHOLD} THEN learning_items.id END) AS {skill}_count"
                for skill in SKILLS
            )
            mastery_row = conn.execute(
                f"""
                SELECT COUNT(DISTINCT learning_items.id) AS total_items,
                       {skill_count_columns}
                FROM learning_items
                LEFT JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
                WHERE learning_items.status != 'archived'
                  AND learning_items.priority != 'skip'
                {tenant_clause}
                """
            ).fetchone()
            response = {
                "word_book": wordbook_service.word_book_overview(conn, user_id, selected_book_id),
                "skill_mastery": {
                    "counts": {skill: mastery_row[f"{skill}_count"] or 0 for skill in SKILLS},
                    "total_items": mastery_row["total_items"] or 0,
                    "threshold": SKILL_MASTERY_SCORE_THRESHOLD,
                },
                "heatmap": heatmap,
                "streak": streak,
            }
            if learning_set is not None:
                response["learning_set"] = learning_set
            return response
        summary_row = conn.execute(
            f"""
            SELECT
              COUNT(*) AS total_items,
              SUM(CASE WHEN priority = 'core' THEN 1 ELSE 0 END) AS core_items,
              SUM(CASE WHEN priority = 'recognize' THEN 1 ELSE 0 END) AS recognize_items,
              SUM(CASE WHEN status = 'learning' THEN 1 ELSE 0 END) AS learning_items,
              0 AS recognized_items,
              SUM(CASE WHEN status = 'learning' THEN 1 ELSE 0 END) AS active_items,
              SUM(CASE WHEN status = 'reading_mastered' THEN 1 ELSE 0 END) AS internalized_items
            FROM learning_items
            WHERE 1 = 1
            {tenant_clause}
            {scope_clause}
            """
        ).fetchone()
        result_row = conn.execute(
            f"""
            SELECT
              COUNT(*) AS total_results,
              SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct_results
            FROM practice_results
            JOIN learning_items ON learning_items.id = practice_results.item_id
            WHERE 1 = 1
            {tenant_clause}
            {result_skill_clause}
            {scope_clause}
            """
        ).fetchone()
        due_today = conn.execute(
            f"""
            SELECT COUNT(*) AS count
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE next_review_at <= ? AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0) AND learning_items.status != 'archived'
            {tenant_clause}
            {state_skill_clause}
            {scope_clause}
            """,
            (current,),
        ).fetchone()["count"]
        due_tomorrow = conn.execute(
            f"""
            SELECT COUNT(*) AS count
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE next_review_at > ? AND next_review_at <= ? AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0) AND learning_items.status != 'archived'
            {tenant_clause}
            {state_skill_clause}
            {scope_clause}
            """,
            (current, tomorrow),
        ).fetchone()["count"]
        due_week = conn.execute(
            f"""
            SELECT COUNT(*) AS count
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE next_review_at > ? AND next_review_at <= ? AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0) AND learning_items.status != 'archived'
            {tenant_clause}
            {state_skill_clause}
            {scope_clause}
            """,
            (tomorrow, week_later),
        ).fetchone()["count"]
        future_reviews = conn.execute(
            f"""
            SELECT COUNT(*) AS count
            FROM item_skill_states
            JOIN learning_items ON learning_items.id = item_skill_states.item_id
            WHERE next_review_at > ? AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0) AND learning_items.status != 'archived'
            {tenant_clause}
            {state_skill_clause}
            {scope_clause}
            """,
            (week_later,),
        ).fetchone()["count"]
        pending_tasks = conn.execute(
            f"""
            SELECT COUNT(*) AS count FROM practice_tasks
            JOIN learning_items ON learning_items.id = practice_tasks.item_id
            WHERE practice_tasks.status = 'pending'
            {tenant_clause}
            {task_skill_clause}
            {scope_clause}
            """
        ).fetchone()["count"]
        mistakes_total = conn.execute(
            f"""
            SELECT COUNT(*) AS count FROM mistakes
            JOIN learning_items ON learning_items.id = mistakes.item_id
            WHERE 1 = 1
            {tenant_clause}
            {mistake_skill_clause}
            {scope_clause}
            """
        ).fetchone()["count"]

        status_distribution = [
            {"status": row["status"], "count": row["count"]}
            for row in conn.execute(f"SELECT status, COUNT(*) AS count FROM learning_items WHERE 1 = 1 {tenant_clause} {scope_clause} GROUP BY status ORDER BY count DESC")
        ]
        priority_distribution = [
            {"priority": row["priority"], "count": row["count"]}
            for row in conn.execute(f"SELECT priority, COUNT(*) AS count FROM learning_items WHERE 1 = 1 {tenant_clause} {scope_clause} GROUP BY priority ORDER BY count DESC")
        ]
        skill_stats = [
            {
                "skill": row["skill"],
                "average_score": round(row["average_score"] or 0, 1),
                "average_stability": round(row["average_stability"] or 0, 1),
                "review_count": row["review_count"] or 0,
                "retrieval_count": row["retrieval_count"] or 0,
                "mistake_count": row["mistake_count"] or 0,
                "lapse_count": row["lapse_count"] or 0,
                "due_count": row["due_count"] or 0,
            }
            for row in conn.execute(
                f"""
                SELECT
                  item_skill_states.skill,
                  AVG(score) AS average_score,
                  AVG(stability_level) AS average_stability,
                  SUM(review_count) AS review_count,
                  SUM(retrieval_count) AS retrieval_count,
                  SUM(mistake_count) AS mistake_count,
                  SUM(lapse_count) AS lapse_count,
                  SUM(CASE WHEN next_review_at <= ? AND (item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0) THEN 1 ELSE 0 END) AS due_count
                FROM item_skill_states
                JOIN learning_items ON learning_items.id = item_skill_states.item_id
                WHERE 1 = 1
                {tenant_clause}
                {state_skill_clause}
                {scope_clause}
                GROUP BY item_skill_states.skill
                ORDER BY average_stability ASC, average_score ASC
                """,
                (current,),
            )
        ]
        mistake_by_skill = [
            {"skill": row["skill"], "count": row["count"]}
            for row in conn.execute(
                f"""
                SELECT mistakes.skill, COUNT(*) AS count FROM mistakes
                JOIN learning_items ON learning_items.id = mistakes.item_id
                WHERE 1 = 1
                {tenant_clause}
                {mistake_skill_clause}
                {scope_clause}
                GROUP BY mistakes.skill ORDER BY count DESC
                """
            )
        ]
        mistake_by_type = [
            {"mistake_type": row["mistake_type"], "count": row["count"]}
            for row in conn.execute(
                f"""
                SELECT mistakes.mistake_type, COUNT(*) AS count FROM mistakes
                JOIN learning_items ON learning_items.id = mistakes.item_id
                WHERE 1 = 1
                {tenant_clause}
                {mistake_skill_clause}
                {scope_clause}
                GROUP BY mistakes.mistake_type ORDER BY count DESC
                """
            )
        ]
        weak_items = [
            dict(row)
            for row in conn.execute(
                f"""
                SELECT
                  learning_items.id,
                  learning_items.text,
                  learning_items.meaning_zh,
                  learning_items.status,
                  learning_items.priority,
                  ROUND(AVG(item_skill_states.score), 1) AS average_score,
                  ROUND(AVG(item_skill_states.stability_level), 1) AS average_stability,
                  SUM(item_skill_states.mistake_count) AS mistake_count,
                  SUM(item_skill_states.lapse_count) AS lapse_count,
                  MIN(CASE WHEN item_skill_states.review_count > 0 OR item_skill_states.linked_review_count > 0
                           THEN item_skill_states.next_review_at END) AS next_review_at,
                  (SELECT iss.skill FROM item_skill_states iss
                   WHERE iss.item_id = learning_items.id
                     AND iss.skill IN (SELECT value FROM json_each(learning_items.practice_skills))
                     AND iss.skill IN ({enabled_skill_list})
                   ORDER BY iss.score ASC, iss.stability_level ASC LIMIT 1) AS weakest_skill
                FROM learning_items
                JOIN item_skill_states ON item_skill_states.item_id = learning_items.id
                  AND item_skill_states.skill IN (SELECT value FROM json_each(learning_items.practice_skills))
                WHERE learning_items.status != 'archived'
                {tenant_clause}
                {state_skill_clause}
                {scope_clause}
                GROUP BY learning_items.id
                ORDER BY average_stability ASC, average_score ASC, mistake_count DESC
                LIMIT 10
                """
            )
        ]
        recent_results = [
            dict(row)
            for row in conn.execute(
                f"""
                SELECT
                  practice_results.skill,
                  practice_results.task_type,
                  practice_results.is_correct,
                  practice_results.score_change,
                  practice_results.stability_change,
                  practice_results.interval_qualified,
                  practice_results.created_at,
                  learning_items.text
                FROM practice_results
                JOIN learning_items ON learning_items.id = practice_results.item_id
                WHERE 1 = 1
                {tenant_clause}
                {result_skill_clause}
                {scope_clause}
                ORDER BY practice_results.created_at DESC
                LIMIT 20
                """
            )
        ]
        total_results = result_row["total_results"] or 0
        correct_results = result_row["correct_results"] or 0

        # --- Learning heatmap (last 365 days) ---
        heatmap_rows = conn.execute(
            f"""
            SELECT DATE(practice_results.created_at) AS date, COUNT(*) AS count,
                   SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct
            FROM practice_results
            JOIN learning_items ON learning_items.id = practice_results.item_id
            WHERE practice_results.created_at >= ?
            {tenant_clause}
            {result_skill_clause}
            {scope_clause}
            GROUP BY DATE(practice_results.created_at)
            """,
            ((datetime.now(timezone.utc) - timedelta(days=365)).isoformat(),),
        ).fetchall()
        heatmap_map = {row["date"]: {"count": row["count"], "correct": row["correct"] or 0} for row in heatmap_rows}
        heatmap = []
        for i in range(365):
            day = (datetime.now(timezone.utc) - timedelta(days=364 - i)).strftime("%Y-%m-%d")
            entry = heatmap_map.get(day, {"count": 0, "correct": 0})
            heatmap.append({"date": day, "count": entry["count"], "correct": entry["correct"]})

        # --- Streak (consecutive practice days ending today) ---
        date_rows = conn.execute(
            f"""SELECT DISTINCT DATE(practice_results.created_at) AS d FROM practice_results
               JOIN learning_items ON learning_items.id = practice_results.item_id
               WHERE DATE(practice_results.created_at) >= ?
               {tenant_clause}
               {result_skill_clause}
               {scope_clause}
               ORDER BY d DESC""",
            ((datetime.now(timezone.utc) - timedelta(days=365)).isoformat(),),
        ).fetchall()
        practice_dates = {row["d"] for row in date_rows}
        streak = 0
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        check = datetime.now(timezone.utc).date()
        if today_str in practice_dates:
            while check.isoformat() in practice_dates:
                streak += 1
                check -= timedelta(days=1)

        # --- Accuracy trend (14-day daily) ---
        trend_rows = conn.execute(
            f"""
            SELECT DATE(practice_results.created_at) AS date, COUNT(*) AS total,
                   SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct
            FROM practice_results
            JOIN learning_items ON learning_items.id = practice_results.item_id
            WHERE practice_results.created_at >= ?
            {tenant_clause}
            {result_skill_clause}
            {scope_clause}
            GROUP BY DATE(practice_results.created_at)
            ORDER BY date
            """,
            ((datetime.now(timezone.utc) - timedelta(days=14)).isoformat(),),
        ).fetchall()
        accuracy_trend = []
        for row in trend_rows:
            accuracy_trend.append({
                "date": row["date"],
                "accuracy": round((row["correct"] or 0) * 100 / row["total"], 1) if row["total"] else 0,
                "total": row["total"],
            })

        # --- Skill accuracy with baselines ---
        skill_acc_rows = conn.execute(
            f"""
            SELECT practice_results.skill,
                   SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct,
                   COUNT(*) AS total
            FROM practice_results
            JOIN learning_items ON learning_items.id = practice_results.item_id
            WHERE 1 = 1
            {tenant_clause}
            {result_skill_clause}
            {scope_clause}
            GROUP BY practice_results.skill
            """
        ).fetchall()
        baselines = {"reading": 25, "listening": 25, "spelling": 0, "speaking": 0, "usage": 0}
        skill_accuracy = []
        for row in skill_acc_rows:
            skill_accuracy.append({
                "skill": row["skill"],
                "accuracy": round(row["correct"] * 100 / row["total"], 1) if row["total"] else 0,
                "baseline": baselines.get(row["skill"], 0),
                "total": row["total"],
            })

        # --- Review load by skill ---
        review_load_by_skill = [
            {"skill": s["skill"], "due_count": s["due_count"]}
            for s in skill_stats
        ]

        return {
            "summary": {
                "total_items": summary_row["total_items"] or 0,
                "core_items": summary_row["core_items"] or 0,
                "recognize_items": summary_row["recognize_items"] or 0,
                "learning_items": summary_row["learning_items"] or 0,
                "recognized_items": summary_row["recognized_items"] or 0,
                "active_items": summary_row["active_items"] or 0,
                "internalized_items": summary_row["internalized_items"] or 0,
                "due_today": due_today,
                "pending_tasks": pending_tasks,
                "mistakes_total": mistakes_total,
                "total_results": total_results,
                "accuracy_rate": round(correct_results * 100 / total_results, 1) if total_results else 0,
            },
            "status_distribution": status_distribution,
            "priority_distribution": priority_distribution,
            "skill_stats": skill_stats,
            "review_load": {
                "due_today": due_today,
                "due_tomorrow": due_tomorrow,
                "due_week": due_week,
                "future": future_reviews,
            },
            "mistakes": {
                "by_skill": mistake_by_skill,
                "by_type": mistake_by_type,
            },
            "weak_items": weak_items,
            "recent_results": recent_results,
            "word_book": wordbook_service.word_book_overview(conn, user_id, selected_book_id),
            "heatmap": heatmap,
            "streak": streak,
            "accuracy_trend": accuracy_trend,
            "skill_accuracy": skill_accuracy,
            "review_load_by_skill": review_load_by_skill,
        }
