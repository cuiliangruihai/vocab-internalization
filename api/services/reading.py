from __future__ import annotations

import html
import ipaddress
import json
import re
import socket
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urlparse

import httpx

from api.services.inflections import reviewed_forms


STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "if", "then", "than", "as", "at", "by", "for", "from",
    "in", "into", "of", "on", "to", "with", "is", "am", "are", "was", "were", "be", "been", "being",
    "do", "does", "did", "have", "has", "had", "i", "you", "he", "she", "it", "we", "they", "this",
    "that", "these", "those", "my", "your", "his", "her", "its", "our", "their", "not", "no", "so",
}


def listening_audio_contexts(article_id: str, analysis: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Map analyzed vocabulary segments to their source audio and sentence timing."""
    sentences = [
        sentence
        for paragraph in analysis.get("paragraphs", [])
        for sentence in paragraph.get("sentences", [])
    ]
    total_weight = sum(max(int(sentence.get("word_count") or 0), 1) for sentence in sentences) or 1
    contexts: dict[str, dict[str, Any]] = {}
    offset = 0
    audio_url = f"/api/reading/articles/{article_id}/audio"
    for sentence in sentences:
        weight = max(int(sentence.get("word_count") or 0), 1)
        context = {
            "source_article_id": article_id,
            "source_audio_url": audio_url,
            "source_sentence": sentence.get("text"),
            "source_translation": sentence.get("translation"),
            "source_start_ratio": offset / total_weight,
            "source_end_ratio": (offset + weight) / total_weight,
        }
        offset += weight
        for segment in sentence.get("segments", []):
            item_id = segment.get("item_id")
            if item_id and item_id not in contexts:
                contexts[item_id] = context
    return contexts


class ArticleHTMLParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.title = ""
        self._tag = ""
        self._blocked = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._tag = tag
        if tag in {"script", "style", "nav", "footer", "header", "noscript"}:
            self._blocked += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "nav", "footer", "header", "noscript"} and self._blocked:
            self._blocked -= 1
        if tag in {"p", "h1", "h2", "h3", "li", "blockquote"} and self.parts and self.parts[-1] != "\n":
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._blocked or not data.strip():
            return
        clean = re.sub(r"\s+", " ", html.unescape(data)).strip()
        if self._tag == "title" and not self.title:
            self.title = clean
        elif self._tag in {"p", "h1", "h2", "h3", "li", "blockquote", "article", "main", "div"}:
            self.parts.append(clean + " ")


def fetch_article(url: str) -> dict[str, str]:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("只支持公开的 HTTP/HTTPS 文章地址")
    for result in socket.getaddrinfo(parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80)):
        address = ipaddress.ip_address(result[4][0])
        if address.is_private or address.is_loopback or address.is_link_local or address.is_reserved:
            raise ValueError("不能导入本地或内网地址")
    response = httpx.get(url, timeout=15, follow_redirects=True, headers={"User-Agent": "VocabularyReader/1.0"})
    response.raise_for_status()
    if len(response.content) > 2_500_000:
        raise ValueError("文章页面过大")
    parser = ArticleHTMLParser()
    parser.feed(response.text)
    content = re.sub(r"\n{3,}", "\n\n", "".join(parser.parts)).strip()
    paragraphs = [p.strip() for p in content.splitlines() if len(p.strip()) >= 25]
    content = "\n\n".join(dict.fromkeys(paragraphs))
    if len(content) < 20:
        raise ValueError("没有从页面中提取到可阅读正文")
    return {"title": parser.title or parsed.hostname, "content": content, "source_name": parsed.hostname}


def lemma_candidates(word: str) -> list[str]:
    word = word.lower().replace("’", "'")
    values = [word, reviewed_forms().get(word, "")]
    return list(dict.fromkeys(value for value in values if value))


def _sentence_split(text: str) -> list[str]:
    return [part.strip() for part in re.split(r"(?<=[.!?])\s+|\n+", text) if part.strip()]


def analyze_article(conn, content: str, user_id: str | None = None) -> dict[str, Any]:
    item_rows = conn.execute(
        """SELECT li.*, terms.normalized_text AS matched_term, COALESCE(s.score, 0) AS reading_score
           FROM learning_items li JOIN learning_item_terms AS terms ON terms.item_id = li.id
           LEFT JOIN item_skill_states s ON s.item_id = li.id AND s.skill = 'reading'
           WHERE li.user_id IS ?""",
        (user_id,),
    ).fetchall()
    items = {row["matched_term"]: dict(row) for row in item_rows}
    phrases = sorted((term for term in items if " " in term), key=len, reverse=True)
    decision_rows = conn.execute(
        """SELECT lower(lemma) lemma, event_type FROM reading_events
           WHERE event_type IN ('unknown_word', 'known')
             AND user_id IS ?
           ORDER BY created_at DESC, rowid DESC"""
        , (user_id,)
    ).fetchall()
    decisions: dict[str, str] = {}
    for row in decision_rows:
        decisions.setdefault(row["lemma"], row["event_type"])
    pattern_parts = [re.escape(phrase) for phrase in phrases[:500]] + [r"[A-Za-z]+(?:['’-][A-Za-z]+)*", r"\s+", r"[^A-Za-z\s]+"]
    token_pattern = re.compile("|".join(pattern_parts), re.IGNORECASE)
    paragraphs = []
    word_count = 0
    unique_words: set[str] = set()
    known_count = 0
    assessed_count = 0
    long_sentences = 0
    for paragraph_index, raw_paragraph in enumerate(re.split(r"\n\s*\n", content.strip())):
        sentences = []
        for sentence_index, sentence in enumerate(_sentence_split(raw_paragraph)):
            segments = []
            sentence_words = 0
            for match in token_pattern.finditer(sentence):
                token = match.group(0)
                if token.isspace():
                    segments.append({"kind": "space", "text": token})
                    continue
                if not re.search(r"[A-Za-z]", token):
                    segments.append({"kind": "punct", "text": token})
                    continue
                lower = token.lower().replace("’", "'")
                item = items.get(lower)
                lemma = lower
                if not item:
                    for candidate in lemma_candidates(lower):
                        if candidate in items:
                            lemma, item = candidate, items[candidate]
                            break
                ignored = lower in STOPWORDS or (token[:1].isupper() and sentence_index > 0 and not item)
                if ignored and not item:
                    state = "ignored"
                elif decisions.get(lower) == "unknown_word" or decisions.get(lemma) == "unknown_word":
                    state = "unknown"
                elif decisions.get(lower) == "known" or decisions.get(lemma) == "known":
                    state = "known"
                elif item and int(item["reading_score"] or 0) >= 8:
                    state = "known"
                elif item:
                    state = "learning"
                else:
                    state = "unfamiliar"
                if not ignored:
                    assessed_count += 1
                    known_count += int(state == "known")
                word_count += 1
                sentence_words += 1
                unique_words.add(lemma)
                segments.append({
                    "kind": "phrase" if " " in token else "word", "text": token, "lemma": lemma,
                    "state": state, "item_id": item["id"] if item else None,
                    "meaning_zh": item["meaning_zh"] if item else None,
                    "reading_score": int(item["reading_score"] or 0) if item else 0,
                })
            long_sentences += int(sentence_words >= 22)
            sentences.append({"id": f"p{paragraph_index}s{sentence_index}", "text": sentence, "word_count": sentence_words, "segments": segments})
        paragraphs.append({"id": f"p{paragraph_index}", "sentences": sentences})
    coverage = round(known_count * 100 / assessed_count, 1) if assessed_count else 0
    unknown_percent = 100 - coverage
    difficulty = "舒适" if unknown_percent <= 8 else "挑战" if unknown_percent <= 20 else "较难"
    return {
        "paragraphs": paragraphs,
        "metrics": {"word_count": word_count, "unique_word_count": len(unique_words), "known_percent": coverage,
                    "difficulty": difficulty, "long_sentence_count": long_sentences},
    }


def merge_analysis_context(previous: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    old_sentences = {sentence.get("id"): sentence for paragraph in previous.get("paragraphs", []) for sentence in paragraph.get("sentences", [])}
    for paragraph in current.get("paragraphs", []):
        for sentence in paragraph.get("sentences", []):
            old = old_sentences.get(sentence.get("id"))
            if not old or old.get("text") != sentence.get("text"):
                continue
            if old.get("translation"):
                sentence["translation"] = old["translation"]
            old_words = [segment for segment in old.get("segments", []) if segment.get("lemma")]
            new_words = [segment for segment in sentence.get("segments", []) if segment.get("lemma")]
            for old_segment, new_segment in zip(old_words, new_words):
                if old_segment.get("lemma") == new_segment.get("lemma") and old_segment.get("context_meaning_zh"):
                    new_segment["context_meaning_zh"] = old_segment["context_meaning_zh"]
    return current


def explain_sentence(sentence: str) -> dict[str, Any]:
    clauses = [part.strip() for part in re.split(r"[,;:]\s*|\s+(?:but|because|although|while|which|that)\s+", sentence, flags=re.I) if part.strip()]
    return {"sentence": sentence, "clauses": clauses, "structure": "主干 + 修饰/从句" if len(clauses) > 1 else "单一主句"}
