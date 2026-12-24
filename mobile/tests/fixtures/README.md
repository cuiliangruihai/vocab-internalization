# Media fixtures

`playback.mp4` is a three-second, 64 × 36 H.264 video with an AAC sine-wave track, generated locally for playback tests. It contains no third-party source material. Tests mute playback and verify actual decoding, elapsed playback, byte preservation and subtitle restoration.

`preview.wav` and `preview.mp3` contain the same locally generated 0.8-second, 440 Hz sine wave. They provide valid audio containers for mocked Gemini and ElevenLabs responses. These fixtures test decoding and asynchronous requests; they do not demonstrate live provider speech generation. Playback is muted.

`exam-mobile.pdf` is a locally generated, two-page English test with two fictional multiple-choice questions. It has a real selectable text layer and no third-party material.

`exam-scanned.pdf` contains rasterized pages of `exam-mobile.pdf` without a text layer. It is used to exercise device OCR and review, and contains no third-party material.

`exam-many.pdf` is a locally generated four-page test with 52 fictional questions, used to check long review lists on a small screen.

`answer-key.pdf` is a locally generated, one-page text PDF containing the fictional answers `1. A` and `2. B`. It checks that answer import parses the document once and preserves the answers.
