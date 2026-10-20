"""Record provenance metadata for locally generated pronunciation audio.

The AI voices are synthesized locally, so there is no upstream file page to
link to. Their origin is still fully determined: the provider, the model and
the voice that produced them. This tool stores that description on every
cached asset, plus a link to the source notes that explain the tiering and
the terms of each provider.

Usage::

    python -m tools.pronunciation_synthetic_provenance
"""

from __future__ import annotations

import argparse
import sqlite3
from pathlib import Path

from api import deps

SOURCE_NOTES = "docs/product/pronunciation-sources.md"

PROVIDERS = {
    "elevenlabs": {
        "speaker": "ElevenLabs · Rachel",
        "license_name": "ElevenLabs 服务条款（AI 生成）",
        "license_url": "https://elevenlabs.io/terms",
        "source_url": "https://elevenlabs.io/",
    },
    "minimax_web": {
        "speaker": "MiniMax Web · 活力学姐",
        "license_name": "MiniMax 语音付费服务协议（AI 生成）",
        "license_url": "https://www.minimax.cn/audio/doc/payment-policy.html",
        "source_url": "https://www.minimax.cn/audio/text-to-speech",
    },
    "macos_say": {
        "speaker": "macOS 系统语音 · Eddy",
        "license_name": "macOS 系统语音合成（本地生成）",
        "license_url": "https://support.apple.com/guide/mac-help/speak-text-listen-to-it-mchlp1168/mac",
        "source_url": "https://support.apple.com/guide/mac-help/speak-text-listen-to-it-mchlp1168/mac",
    },
    "gemini_tts": {
        "speaker": "Gemini TTS · Kore",
        "license_name": "Google Gemini API 服务条款（AI 生成）",
        "license_url": "https://ai.google.dev/terms",
        "source_url": "https://ai.google.dev/gemini-api/docs/speech-generation",
    },
    "Gemini 3.8 Flash TTS · gemini-3.8-flash-tts": {
        "speaker": "Gemini 3.8 Flash TTS · Kore",
        "license_name": "Google Gemini API 服务条款（AI 生成）",
        "license_url": "https://ai.google.dev/terms",
        "source_url": "https://ai.google.dev/gemini-api/docs/speech-generation",
    },
    "ElevenLabs TTS · eleven_multilingual_v2": {
        "speaker": "ElevenLabs TTS · Rachel",
        "license_name": "ElevenLabs 服务条款（AI 生成）",
        "license_url": "https://elevenlabs.io/terms",
        "source_url": "https://elevenlabs.io/",
    },
}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Only report what would change.")
    args = parser.parse_args()

    deps.load_env_file()
    conn = sqlite3.connect(deps.DB_PATH, timeout=30)
    try:
        updated = 0
        for provider, meta in PROVIDERS.items():
            rows = conn.execute(
                """
                SELECT id FROM pronunciation_audio_assets
                WHERE provider = ?
                  AND (source_url IS NULL OR source_url = '' OR license_name IS NULL OR license_name = '')
                """,
                (provider,),
            ).fetchall()
            if not rows:
                continue
            if not args.dry_run:
                conn.execute(
                    """
                    UPDATE pronunciation_audio_assets
                    SET source_url = ?, license_name = ?, license_url = ?, speaker = COALESCE(speaker, ?)
                    WHERE provider = ?
                    """,
                    (
                        meta["source_url"],
                        meta["license_name"],
                        meta["license_url"],
                        meta["speaker"],
                        provider,
                    ),
                )
            updated += len(rows)
            print(f"{provider}: {len(rows)} rows", flush=True)
        if not args.dry_run:
            conn.commit()
        print(f"done updated={updated} notes={SOURCE_NOTES}", flush=True)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
