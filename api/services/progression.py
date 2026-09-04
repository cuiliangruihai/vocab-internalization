from __future__ import annotations

from typing import Any

from api import config


def unlock_rules_by_target(progressive: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """Return only valid unlock rules, grouped by the skill they unlock."""
    grouped: dict[str, list[dict[str, Any]]] = {}
    for rule in progressive.get("unlock_rules") or []:
        if not isinstance(rule, dict):
            continue
        source = rule.get("from_skill")
        target = rule.get("target_skill")
        if source not in config.SKILLS or target not in config.SKILLS or source == target:
            continue
        grouped.setdefault(str(target), []).append(rule)
    return grouped


def is_skill_unlocked(skill: str, scores: dict[str, int], progressive: dict[str, Any]) -> bool:
    """Check every prerequisite on the path to a skill.

    Multiple arrows into one skill are an AND relationship.  A source skill's
    own prerequisites are also retained, so reading -> spelling -> speaking
    means speaking cannot bypass the reading requirement.
    """
    if not progressive.get("progressive_enabled"):
        return True

    grouped = unlock_rules_by_target(progressive)

    def meets_requirements(current: str, visiting: set[str]) -> bool:
        rules = grouped.get(current, [])
        if not rules:
            return True
        if current in visiting:
            return False

        next_visiting = {*visiting, current}
        return all(
            scores.get(str(rule["from_skill"]), 0) >= max(0, min(100, int(rule.get("min_score", 60))))
            and meets_requirements(str(rule["from_skill"]), next_visiting)
            for rule in rules
        )

    return meets_requirements(skill, set())
