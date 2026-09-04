from __future__ import annotations

from api.services.exam_audio import _audio_island_props, _parse_transcript


def test_audio_source_parser_keeps_section_and_question_boundaries():
    page = """
    <astro-island component-url="/_astro/ListeningAudioBar.js"
      props="{&quot;src&quot;:[0,&quot;https://listening.example/cet4/1/index.m3u8&quot;],&quot;pieces&quot;:[1,[[0,{&quot;label&quot;:[0,&quot;Section A · 第 1 篇 · 1–2 题&quot;],&quot;start&quot;:[0,12.5],&quot;end&quot;:[0,42.75]}]]]}" />
    """
    source, pieces = _audio_island_props(page)
    assert source == "https://listening.example/cet4/1/index.m3u8"
    assert pieces == [{
        "key": "piece-1",
        "label": "Section A · 第 1 篇 · 1–2 题",
        "section": "A",
        "start_ms": 12500,
        "end_ms": 42750,
        "question_start": 1,
        "question_end": 2,
    }]


def test_transcript_parser_ignores_printed_paragraph_numbers():
    page = """
    <div id="lt-1" class="lt-piece">
      <p class="lt-en"><span class="exam-pno">1</span>A real sentence.</p>
      <p class="lt-zh">真实句子。</p>
    </div>
    <div id="lt-3" class="lt-piece">
      <p class="lt-en"><span class="exam-pno">1</span>Another sentence.</p>
    </div>
    """
    assert _parse_transcript(page) == [
        {"piece_key": "lt-1", "english": ["A real sentence."], "chinese": ["真实句子。"]},
        {"piece_key": "lt-3", "english": ["Another sentence."], "chinese": []},
    ]
