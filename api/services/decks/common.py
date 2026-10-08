from __future__ import annotations

import json
import sqlite3
from typing import Any

from api.services import agent as agent_service
from api.utils import normalize_term

def _selected_terms_cte(deck_ids: list[str], mode: str) -> tuple[str, list[Any]]:
    placeholders = ",".join("?" for _ in deck_ids)
    if mode == "intersection":
        return (
            f"""
            SELECT normalized_text FROM deck_entries
            WHERE deck_id IN ({placeholders})
            GROUP BY normalized_text
            HAVING COUNT(DISTINCT deck_id) = ?
            """,
            [*deck_ids, len(deck_ids)],
        )
    return f"SELECT DISTINCT normalized_text FROM deck_entries WHERE deck_id IN ({placeholders})", list(deck_ids)


def _path_terms_cte(deck_ids: list[str], operators: list[str]) -> tuple[str, list[Any]]:
    sql = "SELECT normalized_text FROM deck_entries WHERE deck_id = ?"
    params: list[Any] = [deck_ids[0]]
    for deck_id, operator in zip(deck_ids[1:], operators):
        joiner = "UNION" if operator == "union" else "INTERSECT"
        sql = f"SELECT normalized_text FROM ({sql}) {joiner} SELECT normalized_text FROM deck_entries WHERE deck_id = ?"
        params.append(deck_id)
    return sql, params


def _tree_terms_cte(tree: dict[str, Any]) -> tuple[str, list[Any], list[str]]:
    if tree.get("kind") == "deck":
        deck_id = str(tree.get("deck_id") or "")
        if not deck_id:
            raise ValueError("卡组节点缺少 deck_id")
        return "SELECT normalized_text FROM deck_entries WHERE deck_id = ?", [deck_id], [deck_id]

    children = tree.get("children") or []
    operator = tree.get("operator")
    if tree.get("kind") != "group" or operator not in {"union", "intersection"} or len(children) < 2:
        raise ValueError("组合节点需要至少两个子卡组")

    child_queries = [_tree_terms_cte(child) for child in children]
    sql, params, deck_ids = child_queries[0]
    joiner = "UNION" if operator == "union" else "INTERSECT"
    for child_sql, child_params, child_ids in child_queries[1:]:
        sql = f"SELECT normalized_text FROM ({sql}) {joiner} SELECT normalized_text FROM ({child_sql})"
        params.extend(child_params)
        deck_ids.extend(child_ids)
    if len(deck_ids) != len(set(deck_ids)):
        raise ValueError("同一卡组不能在一个组合中重复出现")
    return sql, params, deck_ids


def _lookup_tree_source(conn: sqlite3.Connection, text: str) -> dict[str, Any] | None:
    source = conn.execute(
        """
        SELECT meaning_zh, phonetic, phonetic_parts, example_sentence, example_translation
        FROM word_book_entries
        WHERE lower(trim(text)) = ?
          AND trim(COALESCE(meaning_zh, '')) != ''
          AND meaning_zh != '待补充释义'
        ORDER BY CASE WHEN enrichment_status = 'completed' THEN 0 ELSE 1 END, position ASC
        LIMIT 1
        """,
        (normalize_term(text),),
    ).fetchone()
    if source:
        data = dict(source)
        if isinstance(data.get("phonetic_parts"), str):
            try:
                data["phonetic_parts"] = json.loads(data["phonetic_parts"])
            except json.JSONDecodeError:
                data["phonetic_parts"] = None
        return agent_service.normalize_lookup_result(text, data)

    return None


def _lookup_tree_term(conn: sqlite3.Connection, text: str, load_env=None) -> dict[str, Any]:
    source = _lookup_tree_source(conn, text)
    if source:
        return source

    lookup = None
    if load_env:
        lookup, _provider = agent_service.sensenova_lookup(text, load_env)
    return lookup or agent_service.normalize_lookup_result(text, {"text": text})
