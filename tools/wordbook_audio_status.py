"""Report word-book material/audio completeness for all five built-in books."""

from __future__ import annotations

import re
import sqlite3

from tools.learning_data import apply_profile_environment  # noqa: E402

apply_profile_environment()

from api import config, deps

TERM_COMPLETE = """COALESCE(enrichment_status, 'pending') = 'completed'
      AND trim(COALESCE(meaning_zh, '')) != ''
      AND meaning_zh != '待补充释义'
      AND trim(COALESCE(phonetic, '')) != ''
      AND trim(COALESCE(example_sentence, '')) != ''
      AND trim(COALESCE(example_translation, '')) != ''"""


def main() -> None:
    deps.load_env_file()
    conn = sqlite3.connect(config.DEFAULT_DB_PATH)
    conn.row_factory = sqlite3.Row
    model = deps.setting_value("MIMO_TTS_MODEL", config.MIMO_TTS_MODEL)
    voice = deps.setting_value("MIMO_TTS_VOICE", config.MIMO_TTS_VOICE)
    audio_dir = deps.AUDIO_DIR

    print(f"model={model} voice={voice}")
    print(f"audio_dir={audio_dir}")
    print()

    books = conn.execute("SELECT id, name, total_words FROM word_books").fetchall()
    print("=== per-book entries ===")
    for book in books:
        total = conn.execute(
            "SELECT COUNT(*) c FROM word_book_entries WHERE book_id = ?", (book["id"],)
        ).fetchone()["c"]
        complete = conn.execute(
            f"SELECT COUNT(*) c FROM word_book_entries WHERE book_id = ? AND ({TERM_COMPLETE})",
            (book["id"],),
        ).fetchone()["c"]
        failed = conn.execute(
            "SELECT COUNT(*) c FROM word_book_entries WHERE book_id = ? AND enrichment_status = 'failed'",
            (book["id"],),
        ).fetchone()["c"]
        audio = conn.execute(
            """
            SELECT COUNT(DISTINCT a.normalized_text) c
            FROM word_book_entries e
            JOIN word_book_audio_assets a
              ON a.normalized_text = lower(trim(e.text))
             AND a.provider = 'mimo' AND a.model = ? AND a.voice = ? AND a.format = 'wav'
            WHERE e.book_id = ?
            """,
            (model, voice, book["id"]),
        ).fetchone()["c"]
        print(
            f"{book['name']}: total={total} complete={complete} failed={failed} "
            f"audio_terms={audio}"
        )

    print()
    print("=== union ===")
    union_total = conn.execute(
        "SELECT COUNT(*) c FROM (SELECT lower(trim(text)) FROM word_book_entries GROUP BY lower(trim(text)))"
    ).fetchone()["c"]
    complete_union = conn.execute(
        f"""SELECT COUNT(*) c FROM (
          SELECT lower(trim(text)) FROM word_book_entries
          GROUP BY lower(trim(text))
          HAVING SUM(CASE WHEN NOT ({TERM_COMPLETE}) THEN 1 ELSE 0 END) = 0)"""
    ).fetchone()["c"]
    print(f"union_total={union_total} complete_union={complete_union}")

    rows = conn.execute(
        f"""SELECT lower(trim(text)) normalized, MIN(text) text FROM word_book_entries
          GROUP BY lower(trim(text))
          HAVING SUM(CASE WHEN NOT ({TERM_COMPLETE}) THEN 1 ELSE 0 END) = 0"""
    ).fetchall()
    missing = []
    for row in rows:
        asset = conn.execute(
            """SELECT file_path FROM word_book_audio_assets
               WHERE normalized_text = ? AND provider = 'mimo' AND model = ? AND voice = ? AND format = 'wav'""",
            (row["normalized"], model, voice),
        ).fetchone()
        ok = bool(asset) and (audio_dir / asset["file_path"].split("/")[-1]).exists()
        if not ok:
            missing.append(row["text"])
    print(f"missing_audio_terms={len(missing)}")
    print("sample_missing:", missing[:15])


if __name__ == "__main__":
    main()
