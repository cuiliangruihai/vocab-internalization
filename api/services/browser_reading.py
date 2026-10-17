from __future__ import annotations

import re
import sqlite3
from typing import Any, Literal

from api.request_diagnostics import measure_request_phase
from api.services import apple_translation
from api.services.learning_progress import READING_MASTERED_THRESHOLD
from api.utils import normalize_term

_CJK = re.compile(r"[\u3400-\u9fff]")
_ENGLISH_TERM = re.compile(r"^[a-z]+(?:[ '-][a-z]+)*$", re.IGNORECASE)
_ENGLISH_TOKEN = re.compile(r"[A-Za-z]+(?:[’'-][A-Za-z]+)*")
# These non-ASCII letters also match ASCII letters under Python's IGNORECASE.
_ENGLISH_CASE_EQUIVALENTS = str.maketrans("İıſK", "iisk")
_MEANING_SPLIT = re.compile(r"[；;，,、/|]+")
_PLACEHOLDER = re.compile(r"zxqterm\d{4}qxz", re.IGNORECASE)
_ENGLISH_GRAMMAR_WORDS = frozenset(
    """
    a an the this that these those each every either neither both all any some no
    i me my mine we us our ours you your yours he him his she her hers it its
    they them their theirs who whom whose which what whatever whichever whoever
    where when why how here there then than as so such not never ever also too
    very only just even still already yet again once twice rather quite almost
    of off on in at by to for from with without within into onto upon about above
    below under over through across after before between behind beside beyond
    during except against among around near since until toward towards via per
    and but or nor yet if unless whether while whereas because although though
    after before once until when whenever where wherever as than that so
    be am is are was were been being do does did done have has had having can
    could may might must shall should will would ought not no
    don't doesnt doesn't didnt didn't cant can't couldnt couldn't wont won't
    wouldnt wouldn't shouldn't shan't isn't aren't wasn't weren't hasn't haven't
    hadn't it's that's there's here's who's what's where's let's
    """.split()
)


class TranslationUnavailable(Exception):
    pass


def _translate_apple_sentence(text: str, source_language: Literal["en", "zh"]) -> str:
    try:
        with measure_request_phase("apple_translation"):
            return apple_translation.translate_sentence(text, source_language)
    except apple_translation.AppleTranslationUnavailable as error:
        raise TranslationUnavailable(str(error)) from error


def _translate_apple_terms(texts: list[str], source_language: Literal["en", "zh"]) -> list[str]:
    try:
        with measure_request_phase("apple_translation"):
            return apple_translation.translate_terms(texts, source_language)
    except apple_translation.AppleTranslationUnavailable as error:
        raise TranslationUnavailable(str(error)) from error


def local_profile(conn: sqlite3.Connection, user_id: str | None) -> dict[str, Any]:
    row = conn.execute(
        "SELECT COUNT(*) AS item_count FROM learning_items WHERE user_id IS ?",
        (user_id,),
    ).fetchone()
    scope = "anonymous_local_instance" if user_id is None else "authenticated_user"
    return {"item_count": int(row["item_count"] or 0), "scope": scope}


def reading_state(score: int) -> Literal["mastered", "learning"]:
    return "mastered" if int(score or 0) >= READING_MASTERED_THRESHOLD else "learning"


def lookup_term(conn: sqlite3.Connection, term: str, user_id: str | None) -> dict[str, Any]:
    """Check local learning state without starting a dictionary or AI request."""
    row = conn.execute(
        """SELECT li.id, li.text, li.meaning_zh,
                  COALESCE(reading.score, 0) AS reading_score
           FROM learning_items AS li
           LEFT JOIN item_skill_states AS reading
             ON reading.item_id = li.id AND reading.user_id IS li.user_id
            AND reading.skill = 'reading'
           WHERE lower(li.text) = ? AND li.user_id IS ? LIMIT 1""",
        (normalize_term(term), user_id),
    ).fetchone()
    if row is None:
        return {"source": "local", "item": None, "lookup": {}}
    item = dict(row)
    item["state"] = reading_state(item["reading_score"])
    return {"source": "local", "item": item, "lookup": {"meaning_zh": item["meaning_zh"] or ""}}


def detect_source_language(text: str) -> Literal["en", "zh"]:
    cjk_count = len(_CJK.findall(text))
    latin_count = len(re.findall(r"[A-Za-z]", text))
    return "zh" if cjk_count and cjk_count >= latin_count * 0.2 else "en"


def _english_matches(text: str, term: str) -> list[re.Match[str]]:
    if not term:
        return []
    pattern = re.compile(rf"(?<![A-Za-z]){re.escape(term)}(?![A-Za-z])", re.IGNORECASE)
    return list(pattern.finditer(text))


def _meaning_variants(meaning: str) -> list[str]:
    values = []
    for part in _MEANING_SPLIT.split(meaning):
        value = part.strip(" \t\r\n。；，、（）()[]{}:：")
        if len(value) <= 20 and len(_CJK.findall(value)) >= 2:
            values.append(value)
    return values


def _load_candidates(
    conn: sqlite3.Connection,
    sentence: str,
    user_id: str | None,
    language: str,
) -> list[dict[str, Any]]:
    with measure_request_phase("candidate_scan"):
        return _find_candidates(conn, sentence, user_id, language)


def _find_candidates(
    conn: sqlite3.Connection,
    sentence: str,
    user_id: str | None,
    language: str,
) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT li.id, li.text, li.meaning_zh, li.priority,
                  COALESCE(reading.score, 0) AS reading_score
           FROM learning_items AS li
           LEFT JOIN item_skill_states AS reading
             ON reading.item_id = li.id AND reading.user_id IS li.user_id
            AND reading.skill = 'reading'
           WHERE li.user_id IS ?""",
        (user_id,),
    ).fetchall()
    items = [dict(row) for row in rows]
    matches: list[tuple[int, int, dict[str, Any], str]] = []
    if language == "en":
        folded_sentence = sentence.translate(_ENGLISH_CASE_EQUIVALENTS).lower()
        for item in items:
            term = str(item["text"])
            # Reject absent ASCII terms before compiling an expensive pattern.
            # The regex still decides exact boundaries, phrases and Unicode terms.
            if term.isascii() and term.lower() not in folded_sentence:
                continue
            for match in _english_matches(sentence, term):
                matches.append((match.start(), match.end(), item, match.group(0)))
    else:
        for item in items:
            for variant in _meaning_variants(str(item.get("meaning_zh") or "")):
                search_from = 0
                while (start := sentence.find(variant, search_from)) >= 0:
                    end = start + len(variant)
                    matches.append((start, end, item, variant))
                    search_from = end

    matches.sort(key=lambda entry: (-(entry[1] - entry[0]), entry[0], normalize_term(entry[2]["text"])))
    selected: list[tuple[int, int, dict[str, Any], str]] = []
    occupied: list[tuple[int, int]] = []
    seen: set[tuple[str, int, int]] = set()
    for start, end, item, matched_source in matches:
        identity = (str(item["id"]), start, end)
        if identity in seen or any(start < old_end and end > old_start for old_start, old_end in occupied):
            continue
        seen.add(identity)
        occupied.append((start, end))
        selected.append((start, end, item, matched_source))

    result = []
    for index, (start, end, item, matched_source) in enumerate(sorted(selected, key=lambda entry: entry[0])):
        result.append(
            {
                "key": f"term-{index}",
                "id": item["id"],
                "text": item["text"],
                "meaning_zh": item["meaning_zh"],
                "score": int(item["reading_score"] or 0),
                "meaning_variants": _meaning_variants(str(item.get("meaning_zh") or "")),
                "source_start": start,
                "source_end": end,
                "matched_source": matched_source,
            }
        )
    return result


def _utf16_index(text: str, offset: int) -> int:
    units = 0
    for index, char in enumerate(text):
        if units == offset:
            return index
        units += len(char.encode("utf-16-le")) // 2
        if units > offset:
            raise ValueError("链接文字范围不能从字符中间开始")
    if units == offset:
        return len(text)
    raise ValueError("链接文字范围超出句子")


def _link_ranges(text: str, raw_text: str, links: list[dict[str, Any]]) -> list[dict[str, Any]]:
    leading = len(raw_text) - len(raw_text.lstrip())
    ranges = []
    for link in links:
        start = _utf16_index(raw_text, int(link["start"])) - leading
        end = _utf16_index(raw_text, int(link["end"])) - leading
        if start < 0 or end > len(text) or start >= end or text[start:end] != str(link["text"]):
            raise ValueError("链接文字范围与句子不匹配")
        ranges.append({"id": str(link["id"]), "start": start, "end": end, "text": str(link["text"])})
    return ranges


def _append_grammar(segments: list[dict[str, Any]], text: str, start: int, end: int, links: list[dict[str, Any]]) -> None:
    boundaries = {start, end}
    for link in links:
        if start < link["start"] < end:
            boundaries.add(link["start"])
        if start < link["end"] < end:
            boundaries.add(link["end"])
    ordered = sorted(boundaries)
    for left, right in zip(ordered, ordered[1:]):
        value = text[left:right]
        if not value:
            continue
        segment: dict[str, Any] = {"kind": "grammar", "text": value, "state": "grammar"}
        active = next((link for link in links if link["start"] <= left and right <= link["end"]), None)
        if active:
            segment["link_id"] = active["id"]
        segments.append(segment)


def _vocabulary_span(
    source: str,
    start: int,
    end: int,
    term: str,
    item_id: str | None,
    state: str,
    meaning_zh: str,
    links: list[dict[str, Any]],
    *,
    text: str | None = None,
    source_text: str | None = None,
) -> dict[str, Any]:
    segment: dict[str, Any] = {
        "kind": "vocabulary",
        "text": text if text is not None else source[start:end],
        "source": source[start:end] if source_text is None else source_text,
        "term": term,
        "item_id": item_id,
        "state": state,
        "meaning_zh": meaning_zh,
    }
    overlapping = [link for link in links if start < link["end"] and end > link["start"]]
    if overlapping:
        if len(overlapping) != 1 or start < overlapping[0]["start"] or end > overlapping[0]["end"]:
            raise TranslationUnavailable("链接词项范围无法安全保留")
        segment["link_id"] = overlapping[0]["id"]
    return segment


def _segments_from_translated_english(
    sentence: str,
    candidates: list[dict[str, Any]],
    link_replacements: list[dict[str, Any]],
    english_candidates: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    spans: list[dict[str, Any]] = []
    candidate_occurrences: dict[str, int] = {}
    occupied: list[tuple[int, int]] = []

    # Preserve source-aligned Chinese first, then resolve remaining English
    # words against the wordbook even when their Chinese synonyms differ.
    ordered = [(True, item) for item in sorted(candidates, key=lambda item: item["source_start"])]
    ordered.extend((False, item) for item in english_candidates)
    for source_aligned, candidate in ordered:
        if normalize_term(str(candidate["text"])) in _ENGLISH_GRAMMAR_WORDS:
            continue
        item_id = str(candidate["id"])
        matches = _english_matches(sentence, str(candidate["text"]))
        if source_aligned:
            occurrence = candidate_occurrences.get(item_id, 0)
            candidate_occurrences[item_id] = occurrence + 1
            match = matches[occurrence] if occurrence < len(matches) else None
        else:
            match = next((match for match in matches if match.start() == candidate["source_start"]), None)
        if match is None:
            continue
        if any(match.start() < end and match.end() > start for start, end in occupied):
            continue
        state = reading_state(candidate["score"])
        spans.append(
            {
                "start": match.start(),
                "end": match.end(),
                "kind": "vocabulary",
                "term": str(candidate["text"]),
                "item_id": item_id,
                "state": state,
                "meaning_zh": str(candidate.get("meaning_zh") or ""),
                "source_text": str(candidate["matched_source"]),
                "text": match.group(0) if state == "mastered" else str(
                    candidate["matched_source"] if source_aligned else candidate.get("meaning_zh") or match.group(0)
                ),
            }
        )
        occupied.append((match.start(), match.end()))

    for replacement in link_replacements:
        matching = [
            match
            for match in _PLACEHOLDER.finditer(sentence)
            if match.group(0).casefold() == replacement["marker"].casefold()
        ]
        if len(matching) != 1:
            raise TranslationUnavailable("本机翻译没有保留链接标记，请重试此句")
        match = matching[0]
        spans.append(
            {
                "start": match.start(),
                "end": match.end(),
                "kind": "link",
                "segments": replacement["segments"],
            }
        )
        occupied.append((match.start(), match.end()))

    for match in _ENGLISH_TOKEN.finditer(sentence):
        start, end = match.span()
        if any(start < old_end and end > old_start for old_start, old_end in occupied):
            continue
        word = match.group(0)
        if word.lower().replace("’", "'") in _ENGLISH_GRAMMAR_WORDS:
            continue
        spans.append(
            {
                "start": start,
                "end": end,
                "kind": "vocabulary",
                "term": word,
                "item_id": None,
                "state": "untracked",
                "meaning_zh": "",
                "source_text": word,
                "text": "",
                "needs_translation": True,
            }
        )

    spans.sort(key=lambda span: (span["start"], span["end"]))
    untracked = [span for span in spans if span.get("needs_translation")]
    if untracked:
        meanings = _translate_apple_terms([span["term"] for span in untracked], "en")
        for span, meaning in zip(untracked, meanings, strict=True):
            span["meaning_zh"] = meaning
            span["text"] = meaning

    segments: list[dict[str, Any]] = []
    cursor = 0
    for span in spans:
        if span["start"] < cursor:
            raise TranslationUnavailable("本机译文中的词项范围发生重叠")
        _append_grammar(segments, sentence, cursor, span["start"], [])
        if span["kind"] == "link":
            segments.extend(span["segments"])
        else:
            segments.append(
                {
                    "kind": "vocabulary",
                    "text": span["text"],
                    "source": span["source_text"],
                    "term": span["term"],
                    "item_id": span["item_id"],
                    "state": span["state"],
                    "meaning_zh": span["meaning_zh"],
                }
            )
        cursor = span["end"]
    _append_grammar(segments, sentence, cursor, len(sentence), [])
    return segments or [{"kind": "grammar", "text": sentence, "state": "grammar"}]


def _segments_from_english(
    sentence: str,
    candidates: list[dict[str, Any]],
    links: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    spans: list[dict[str, Any]] = []
    for candidate in candidates:
        if normalize_term(str(candidate["text"])) in _ENGLISH_GRAMMAR_WORDS:
            continue
        start, end = int(candidate["source_start"]), int(candidate["source_end"])
        matched_source = sentence[start:end]
        state = reading_state(candidate["score"])
        spans.append(
            {
                "start": start,
                "end": end,
                "term": str(candidate["text"]),
                "item_id": str(candidate["id"]),
                "state": state,
                "meaning_zh": str(candidate.get("meaning_zh") or ""),
                "text": matched_source if state == "mastered" else str(candidate.get("meaning_zh") or matched_source),
                "source_text": matched_source,
            }
        )
    covered = [(span["start"], span["end"]) for span in spans]
    for match in _ENGLISH_TOKEN.finditer(sentence):
        start, end = match.span()
        if any(start < old_end and end > old_start for old_start, old_end in covered):
            continue
        word = match.group(0)
        if word.lower().replace("’", "'") in _ENGLISH_GRAMMAR_WORDS:
            continue
        spans.append(
            {
                "start": start,
                "end": end,
                "term": word,
                "item_id": None,
                "state": "untracked",
                "meaning_zh": "",
                "text": "",
                "source_text": word,
                "needs_translation": True,
            }
        )
    spans.sort(key=lambda span: (span["start"], span["end"]))
    untracked = [span for span in spans if span.get("needs_translation")]
    if untracked:
        translations = _translate_apple_terms([span["term"] for span in untracked], "en")
        for span, meaning in zip(untracked, translations, strict=True):
            span["meaning_zh"] = meaning
            span["text"] = meaning

    segments: list[dict[str, Any]] = []
    cursor = 0
    for span in spans:
        if span["start"] < cursor:
            raise TranslationUnavailable("词汇范围发生重叠")
        _append_grammar(segments, sentence, cursor, span["start"], links)
        segments.append(
            _vocabulary_span(
                sentence,
                span["start"],
                span["end"],
                span["term"],
                span["item_id"],
                span["state"],
                span["meaning_zh"],
                links,
                text=span["text"],
                source_text=span["source_text"],
            )
        )
        cursor = span["end"]
    _append_grammar(segments, sentence, cursor, len(sentence), links)
    return segments or [{"kind": "grammar", "text": sentence, "state": "grammar"}]


def _placeholder(index: int) -> str:
    return f"zxqterm{index:04d}qxz"


def _apply_replacements(text: str, replacements: list[dict[str, Any]]) -> str:
    pieces: list[str] = []
    cursor = 0
    for replacement in sorted(replacements, key=lambda item: item["start"]):
        if replacement["start"] < cursor:
            raise TranslationUnavailable("词汇和链接范围发生重叠")
        pieces.append(text[cursor : replacement["start"]])
        pieces.append(f" {replacement['marker']} ")
        cursor = replacement["end"]
    pieces.append(text[cursor:])
    return "".join(pieces)


def _segments_from_chinese(
    conn: sqlite3.Connection,
    sentence: str,
    user_id: str | None,
    candidates: list[dict[str, Any]],
    links: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    replacements: list[dict[str, Any]] = []
    index = 0
    linked_ranges = [(link["start"], link["end"]) for link in links]
    for link in links:
        nested = translate_sentence(conn, link["text"], user_id, "auto", [])
        nested_segments = nested["segments"]
        for segment in nested_segments:
            segment["link_id"] = link["id"]
        replacements.append(
            {
                "start": link["start"],
                "end": link["end"],
                "marker": _placeholder(index),
                "kind": "link",
                "segments": nested_segments,
            }
        )
        index += 1

    masked = _apply_replacements(sentence, replacements)
    translated = _translate_apple_sentence(masked, "zh")
    outside_link_candidates = [
        candidate
        for candidate in candidates
        if not any(
            candidate["source_start"] < link_end and candidate["source_end"] > link_start
            for link_start, link_end in linked_ranges
        )
    ]
    english_candidates = _load_candidates(conn, translated, user_id, "en")
    return _segments_from_translated_english(translated, outside_link_candidates, replacements, english_candidates)


def _refresh_segment_states(conn: sqlite3.Connection, segments: list[dict[str, Any]], user_id: str | None) -> None:
    """A slow translation may finish after the learner has marked a word."""
    terms = {normalize_term(segment["term"]) for segment in segments if segment.get("term")}
    if not terms:
        return
    placeholders = ",".join("?" for _ in terms)
    rows = conn.execute(
        f"""SELECT li.id, li.text, li.meaning_zh, COALESCE(reading.score, 0) AS reading_score
            FROM learning_items li
            LEFT JOIN item_skill_states reading
              ON reading.item_id = li.id AND reading.user_id IS li.user_id AND reading.skill = 'reading'
            WHERE li.user_id IS ? AND lower(li.text) IN ({placeholders})""",
        (user_id, *terms),
    ).fetchall()
    current = {}
    for row in rows:
        current.setdefault(normalize_term(row["text"]), row)
    for segment in segments:
        item = current.get(normalize_term(segment.get("term", "")))
        if item is None:
            continue
        previous_state = segment["state"]
        segment["item_id"] = item["id"]
        segment["state"] = reading_state(item["reading_score"])
        segment["meaning_zh"] = item["meaning_zh"] or segment.get("meaning_zh", "")
        if segment["state"] == "mastered" and previous_state != "mastered":
            segment["text"] = segment["term"]


def translate_sentence(
    conn: sqlite3.Connection,
    text: str,
    user_id: str | None,
    source_language: Literal["auto", "en", "zh"] = "auto",
    links: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    sentence = text.strip()
    if not sentence:
        raise ValueError("句子不能为空")
    language = detect_source_language(sentence) if source_language == "auto" else source_language
    link_ranges = _link_ranges(sentence, text, links or [])
    candidates = _load_candidates(conn, sentence, user_id, language)

    if language == "en":
        segments = _segments_from_english(sentence, candidates, link_ranges)
    else:
        if link_ranges:
            segments = _segments_from_chinese(conn, sentence, user_id, candidates, link_ranges)
        else:
            translated = _translate_apple_sentence(sentence, "zh")
            english_candidates = _load_candidates(conn, translated, user_id, "en")
            segments = _segments_from_translated_english(translated, candidates, [], english_candidates)

    _refresh_segment_states(conn, segments, user_id)

    leading = text[: len(text) - len(text.lstrip())]
    trailing = text[len(text.rstrip()) :]
    if leading:
        segments.insert(0, {"kind": "grammar", "text": leading, "state": "grammar"})
    if trailing:
        segments.append({"kind": "grammar", "text": trailing, "state": "grammar"})

    allowed_link_ids = {link["id"] for link in link_ranges}
    seen_link_ids = {str(segment["link_id"]) for segment in segments if segment.get("link_id")}
    if seen_link_ids != allowed_link_ids:
        raise TranslationUnavailable("本机翻译没有保留全部链接文字")
    return {"source_language": language, "segments": segments}
