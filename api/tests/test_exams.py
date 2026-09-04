from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

# exams 已拆为包；patch 内部协作函数时必须指向调用方子模块的命名空间
from api.services.exams import jobs as exam_jobs


def sample_exam_markdown() -> str:
    lines = ["# sample", "## Section I", "### Part A"]
    for number in range(1, 41):
        lines.extend([
            f"#### {number}. Choose the best answer",
            "- [A] option A",
            "- [B] option B",
            "- [C] option C",
            "- [D] option D",
        ])
    lines.extend(["### Part B - Shared Options"])
    for key in "ABCDEFG":
        lines.append(f"- [{key}] shared option {key}")
    for number in range(41, 46):
        lines.extend([f"#### {number}. Match the statement"])
    lines.extend(["### Part C - Translation"])
    for number in range(46, 51):
        lines.extend([f"#### {number}. Translate this sentence"])
    lines.extend(["### Writing", "#### 51. Write a notice", "#### 52. Write an essay"])
    return "\n".join(lines)


def exam_app(tmp_path, monkeypatch):
    monkeypatch.setenv("CET_WORD_LIST_PATH", str(tmp_path / "words.txt"))
    (tmp_path / "words.txt").write_text("apple\nbanana\n", encoding="utf-8")
    monkeypatch.setenv("CET4_WORD_LIST_PATH", str(tmp_path / "cet4.txt"))
    (tmp_path / "cet4.txt").write_text("apple\nbanana\n", encoding="utf-8")
    monkeypatch.setenv("CET6_WORD_LIST_PATH", str(tmp_path / "cet6.txt"))
    (tmp_path / "cet6.txt").write_text("market\n", encoding="utf-8")
    monkeypatch.setenv("KAOYAN_WORD_LIST_PATH", str(tmp_path / "kaoyan.txt"))
    (tmp_path / "kaoyan.txt").write_text("apple\nbanana\nmarket\n", encoding="utf-8")
    monkeypatch.setenv("IELTS_WORD_LIST_PATH", str(tmp_path / "ielts.txt"))
    (tmp_path / "ielts.txt").write_text("reading\n", encoding="utf-8")
    from api import deps
    import api.main as main
    from api.services import exams as exam_service

    monkeypatch.setattr(deps, "DB_PATH", tmp_path / "exam.sqlite")
    monkeypatch.setattr(deps, "EXAM_DIR", tmp_path / "exams")
    monkeypatch.setattr(deps, "env_path", lambda: tmp_path / "settings.env")
    monkeypatch.setattr(exam_jobs, "_launch", lambda _job_id: None)
    main.init_db()
    return TestClient(main.app), deps, exam_service


def persist_sample_paper(client: TestClient, deps, exam_service) -> dict:
    response = client.post(
        "/api/exams/import",
        files={"file": ("sample.pdf", b"%PDF-1.7 fake test payload", "application/pdf")},
    )
    assert response.status_code == 202
    paper = response.json()
    parsed = exam_service.parse_exam_document(
        sample_exam_markdown(),
        ["1. sample page"],
        [{"type": "image", "img_path": "images/writing.jpg", "page_idx": 0, "bbox": [1, 2, 3, 4]}],
    )
    with deps.connect() as conn:
        exam_service._persist_parsed(conn, paper["id"], parsed)
    return client.get(f"/api/exams/{paper['id']}").json()


def test_parser_builds_standardized_52_question_shape_and_keeps_image_metadata():
    from api.services.exams import parse_exam_document

    parsed = parse_exam_document(
        sample_exam_markdown(),
        ["1. sample page"],
        [{"type": "image", "img_path": "images/writing.jpg", "page_idx": 7, "bbox": [10, 20, 30, 40]}],
    )
    assert len(parsed["questions"]) == 52
    assert [question["number"] for question in parsed["questions"]] == list(range(1, 53))
    assert {question["question_type"] for question in parsed["questions"][:40]} == {"single_choice"}
    assert {question["question_type"] for question in parsed["questions"][40:45]} == {"shared_choice"}
    assert {question["question_type"] for question in parsed["questions"][45:50]} == {"short_text"}
    assert {question["question_type"] for question in parsed["questions"][50:]} == {"long_text"}
    assert all(len(question["options"]) == 7 for question in parsed["questions"][40:45])
    image = next(block for block in parsed["blocks"] if block["block_type"] == "image")
    assert image["source_page"] == 8
    assert image["source_bbox"] == [10, 20, 30, 40]
    assert parsed["issues"] == []


def test_cet_parser_keeps_writing_and_translation_sections():
    from api.services.cet import parse_cet_document

    lines = [
        "Part I Writing (30 minutes)",
        "Directions: Write an essay on the given topic.",
        "Part II Listening Comprehension (30 minutes)",
    ]
    for number in range(1, 26):
        lines.append(f"{number}. A) option A B) option B C) option C D) option D")
    lines.extend(["Part III Reading Comprehension", "Section A"])
    lines.extend(["A) word A B) word B C) word C D) word D"])
    lines.append("Section B")
    lines.extend(["A) paragraph A", "B) paragraph B", "C) paragraph C", "D) paragraph D"])
    for number in range(36, 46):
        lines.append(f"{number}. A) option A B) option B C) option C D) option D")
    lines.append("Section C")
    for number in range(46, 56):
        lines.append(f"{number}. A) option A B) option B C) option C D) option D")
    lines.extend([
        "Part IV Translation (30 minutes)",
        "Directions: Translate the following passage into English.",
        "数字经济正在改变农村生活。",
    ])

    parsed = parse_cet_document(["\n".join(lines)], "cet6_sample.pdf")

    assert [section["title"] for section in parsed["sections"]] == [
        "Part I 写作",
        "Part II 听力理解",
        "Part III Section A 选词填空",
        "Part III Section B 段落匹配",
        "Part III Section C 阅读理解",
        "Part IV 翻译",
    ]
    assert len(parsed["questions"]) == 57
    assert [question["question_type"] for question in (parsed["questions"][0], parsed["questions"][-1])] == ["long_text", "short_text"]
    assert parsed["questions"][0]["prompt"].startswith("Directions: Write an essay")
    assert parsed["questions"][-1]["prompt"].startswith("Directions: Translate")
    assert parsed["issues"] == []


def test_parser_flags_duplicate_question_and_incomplete_options():
    from api.services.exams import parse_exam_document

    parsed = parse_exam_document(
        "## Section I\n#### 1. First\n- [A] one\n- [B] two\n#### 1. Duplicate",
        ["1. sample page"],
    )
    assert [question["number"] for question in parsed["questions"]] == [1, 1]
    assert any(issue["code"] == "duplicate_or_out_of_order" for issue in parsed["issues"])
    assert any(issue["code"] == "missing_options" for issue in parsed["issues"])


def test_exam_answer_key_manual_priority_attempt_autosave_and_grading(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)
    paper_id = paper["id"]
    q1 = next(question for question in paper["questions"] if question["number"] == 1)
    q2 = next(question for question in paper["questions"] if question["number"] == 2)
    q46 = next(question for question in paper["questions"] if question["number"] == 46)

    manual = client.patch(
        f"/api/exams/{paper_id}/questions/{q1['id']}",
        json={"correct_answer": "A", "issue_codes": []},
    )
    assert manual.status_code == 200

    imported = client.post(
        f"/api/exams/{paper_id}/answer-key",
        data={"text": "1.B 2.C 41.A"},
    )
    assert imported.status_code == 202
    job_id = imported.json()["latest_job"]["id"]
    exam_service._run_job(job_id)
    paper = client.get(f"/api/exams/{paper_id}").json()
    assert paper["answer_key_status"] == "partial"
    assert next(question for question in paper["questions"] if question["number"] == 1)["correct_answer"] == "A"
    assert next(question for question in paper["questions"] if question["number"] == 1)["answer_source"] == "manual"
    assert next(question for question in paper["questions"] if question["number"] == 2)["correct_answer"] == "C"

    attempt_response = client.post(f"/api/exams/{paper_id}/attempts", json={"mode": "practice"})
    assert attempt_response.status_code == 200
    attempt = attempt_response.json()
    attempt_id = attempt["id"]
    assert client.put(f"/api/exam-attempts/{attempt_id}/answers/{q1['id']}", json={"answer": "A"}).status_code == 200
    assert client.put(f"/api/exam-attempts/{attempt_id}/answers/{q46['id']}", json={"answer": "My translation"}).status_code == 200
    saved = client.get(f"/api/exam-attempts/{attempt_id}").json()
    assert next(answer for answer in saved["answers"] if answer["question_id"] == q1["id"])["answer"] == "A"

    section_id = q1["section_id"]
    assert client.post(f"/api/exam-attempts/{attempt_id}/sections/{section_id}/submit").status_code == 200
    assert client.put(f"/api/exam-attempts/{attempt_id}/answers/{q1['id']}", json={"answer": "B"}).status_code == 409
    assert client.post(f"/api/exam-attempts/{attempt_id}/submit").status_code == 200

    results = client.get(f"/api/exam-attempts/{attempt_id}/results")
    assert results.status_code == 200
    result = results.json()
    assert result["attempt"]["status"] == "submitted"
    assert result["attempt"]["correct_count"] == 1
    assert result["attempt"]["graded_count"] == 3
    assert next(answer for answer in result["attempt"]["answers"] if answer["question_id"] == q1["id"])["is_correct"] == 1
    assert next(answer for answer in result["attempt"]["answers"] if answer["question_id"] == q46["id"])["answer"] == "My translation"
    assert q2["id"] in {answer["question_id"] for answer in result["attempt"]["answers"]}


def test_exam_summary_reports_learning_and_mastered_vocab_percentages(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    response = client.post(
        "/api/exams/import",
        files={"file": ("vocab.pdf", b"%PDF-1.7 fake test payload", "application/pdf")},
    )
    paper_id = response.json()["id"]
    parsed = exam_service.parse_exam_document(
        "## Reading\nApple and bananas drive markets.",
        ["Apple and bananas drive markets."],
    )
    with deps.connect() as conn:
        exam_service._persist_parsed(conn, paper_id, parsed)
        conn.execute(
            "INSERT INTO learning_items (id,text,item_type,meaning_zh,priority,status) VALUES (?,?,?,?,?,?)",
            ("learning-apple", "apple", "word", "苹果", "core", "learning"),
        )
        conn.execute(
            "INSERT INTO learning_items (id,text,item_type,meaning_zh,priority,status) VALUES (?,?,?,?,?,?)",
            ("mastered-banana", "banana", "word", "香蕉", "core", "internalized"),
        )
        conn.execute(
            "INSERT INTO item_skill_states (id,item_id,skill,score,stability_level) VALUES (?,?,?,?,?)",
            ("reading-apple", "learning-apple", "reading", 90, 3),
        )

    summary = client.get("/api/exams").json()["papers"][0]["vocab_progress"]
    assert summary == {
        "total_words": 4,
        "learned_words": 2,
        "mastered_words": 1,
        "reading_mastered_words": 1,
        "fully_mastered_words": 1,
        "kaoyan_words": 3,
        "learned_percent": 50.0,
        "mastered_percent": 25.0,
        "reading_mastered_percent": 25.0,
        "fully_mastered_percent": 25.0,
        "kaoyan_percent": 75.0,
        "coverage_book_id": "kaoyan-english",
        "coverage_label": "考研",
        "coverage_words": 3,
        "coverage_percent": 75.0,
    }
    light_list = client.get("/api/exams?include_vocab_progress=false")
    assert light_list.status_code == 200
    assert "vocab_progress" not in light_list.json()["papers"][0]
    progress = client.get("/api/exams/vocab-progress")
    assert progress.status_code == 200
    assert progress.json()["progress"][response.json()["id"]] == summary
    assert client.get(f"/api/exams/{paper_id}").json()["vocab_progress"] == summary


def test_exam_vocab_coverage_uses_the_paper_category_word_book(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    response = client.post(
        "/api/exams/import",
        files={"file": ("cet6.pdf", b"%PDF-1.7 fake test payload", "application/pdf")},
    )
    paper_id = response.json()["id"]
    parsed = exam_service.parse_exam_document(
        "## Reading\nApple and bananas drive markets.",
        ["Apple and bananas drive markets."],
    )
    with deps.connect() as conn:
        exam_service._persist_parsed(conn, paper_id, parsed)
        conn.execute("UPDATE exam_papers SET exam_category='cet6' WHERE id=?", (paper_id,))

    progress = client.get(f"/api/exams/{paper_id}").json()["vocab_progress"]
    assert progress["coverage_book_id"] == "cet6"
    assert progress["coverage_label"] == "CET6"
    assert progress["coverage_words"] == 1
    assert progress["coverage_percent"] == 25.0


def test_exam_completion_marker_round_trips(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)
    paper_id = paper["id"]

    completed = client.patch(f"/api/exams/{paper_id}/completion", json={"completed": True})
    assert completed.status_code == 200
    assert completed.json()["completion_status"] == "completed"
    assert completed.json()["completed_at"]
    assert client.get("/api/exams").json()["papers"][0]["completion_status"] == "completed"

    reset = client.patch(f"/api/exams/{paper_id}/completion", json={"completed": False})
    assert reset.status_code == 200
    assert reset.json()["completion_status"] == "not_started"
    assert reset.json()["completed_at"] is None


def test_exam_learning_marker_round_trips_and_is_independent_from_completion(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)
    paper_id = paper["id"]

    started = client.patch(f"/api/exams/{paper_id}/learning", json={"started": True})
    assert started.status_code == 200
    assert started.json()["is_learning"] is True
    assert started.json()["completion_status"] == "not_started"

    listed = client.get("/api/exams?include_vocab_progress=false")
    assert listed.status_code == 200
    assert listed.json()["papers"][0]["is_learning"] is True

    stopped = client.patch(f"/api/exams/{paper_id}/learning", json={"started": False})
    assert stopped.status_code == 200
    assert stopped.json()["is_learning"] is False


def test_exam_source_is_inline_for_embedded_pdf_preview(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)

    response = client.get(f"/api/exams/{paper['id']}/source")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/pdf")
    assert response.headers["content-disposition"].startswith("inline;")


def test_serialize_paper_recovers_unpersisted_writing_image_from_manifest(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)
    paper_dir = exam_service.paper_dir(paper["id"])
    (paper_dir / "content_list.json").write_text(
        json.dumps([{"type": "image", "img_path": "images/manifest-writing.jpg", "page_idx": 7, "bbox": [1, 2, 3, 4]}]),
        encoding="utf-8",
    )

    refreshed = client.get(f"/api/exams/{paper['id']}").json()
    image = next(block for block in refreshed["blocks"] if block.get("image_url", "").endswith("/manifest-writing.jpg"))
    question_52 = next(question for question in refreshed["questions"] if question["number"] == 52)

    assert image["section_id"] == question_52["section_id"]
    assert image["source_page"] == 8
    assert image["image_url"].endswith("/manifest-writing.jpg")


def test_exam_annotations_support_question_binding_color_updates_and_delete(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)
    passage = next(block for block in paper["blocks"] if block["block_type"] == "passage")
    question = next(question for question in paper["questions"] if question["number"] == 1)

    created = client.post(
        f"/api/exams/{paper['id']}/annotations",
        json={
            "content_block_id": passage["id"],
            "start_offset": 3,
            "end_offset": 11,
            "selected_text": "sample text",
            "question_id": "",
            "color": "yellow",
        },
    )
    assert created.status_code == 201
    annotation = created.json()
    assert annotation["question_id"] is None

    updated = client.patch(
        f"/api/exams/{paper['id']}/annotations/{annotation['id']}",
        json={"question_id": question["id"], "color": "teal"},
    )
    assert updated.status_code == 200
    assert updated.json()["question_id"] == question["id"]
    assert updated.json()["color"] == "teal"

    listed = client.get(f"/api/exams/{paper['id']}/annotations")
    assert listed.status_code == 200
    assert listed.json()["annotations"][0]["selected_text"] == "sample text"
    assert client.delete(f"/api/exams/{paper['id']}/annotations/{annotation['id']}").status_code == 204
    assert client.get(f"/api/exams/{paper['id']}/annotations").json()["annotations"] == []


def test_exam_job_reports_pipeline_states_and_resumes_queue(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    response = client.post(
        "/api/exams/import",
        files={"file": ("sample.pdf", b"%PDF-1.7 fake test payload", "application/pdf")},
    )
    paper = response.json()
    paper_id = paper["id"]
    job_id = paper["latest_job"]["id"]
    launched: list[str] = []
    monkeypatch.setattr(exam_jobs, "_launch", lambda value: launched.append(value))
    exam_service.resume_jobs()
    assert job_id in launched

    states: list[str] = []
    monkeypatch.setattr(exam_jobs, "_update_paper_status", lambda _paper_id, status, **_kwargs: states.append(status))
    monkeypatch.setattr(exam_jobs, "find_mineru", lambda: None)
    monkeypatch.setattr(
        exam_jobs,
        "_content_entries_from_bundle",
        lambda _bundle, _source: ([], ["1. sample page"], sample_exam_markdown(), "text-layer"),
    )
    monkeypatch.setattr(exam_jobs, "_render_pages", lambda _source, _pages: 1)
    source = Path(paper["original_path"] or exam_service.paper_dir(paper_id) / "original.pdf")
    exam_service._run_paper_job(job_id, paper_id, source)
    assert states == ["converting", "extracting", "validating"]
    assert client.get(f"/api/exams/{paper_id}").json()["status"] == "ready"


def test_mock_attempt_submits_after_server_time_expires(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    paper = persist_sample_paper(client, deps, exam_service)
    attempt = client.post(f"/api/exams/{paper['id']}/attempts", json={"mode": "mock", "duration_seconds": 60}).json()
    with deps.connect() as conn:
        conn.execute("UPDATE exam_attempts SET started_at='2000-01-01 00:00:00' WHERE id=?", (attempt["id"],))
    refreshed = client.get(f"/api/exam-attempts/{attempt['id']}")
    assert refreshed.status_code == 200
    assert refreshed.json()["status"] == "submitted"


def test_cet_attempts_are_blocked_until_real_listening_audio_is_ready(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "EXAM_AUDIO_DIR", tmp_path / "exam-audio")
    paper = persist_sample_paper(client, deps, exam_service)
    paper_id = paper["id"]
    listening_section = paper["sections"][0]["id"]

    with deps.connect() as conn:
        conn.execute(
            "UPDATE exam_papers SET exam_category='cet4',exam_year=2025,exam_variant='第1套' WHERE id=?",
            (paper_id,),
        )
        exam_service.exam_audio.refresh_audio_status(conn, paper_id)

    blocked = client.post(f"/api/exams/{paper_id}/attempts", json={"mode": "practice"})
    assert blocked.status_code == 409
    assert "听力" in blocked.json()["detail"]
    detail = client.get(f"/api/exams/{paper_id}").json()
    assert detail["status"] == "needs_audio"
    assert detail["audio_status"] == "pending"
    assert detail["audio_required_count"] == 1

    audio_path = tmp_path / "exam-audio" / "cache" / "sample.m4a"
    audio_path.parent.mkdir(parents=True)
    audio_path.write_bytes(b"fake audio payload")
    with deps.connect() as conn:
        conn.execute(
            """
            INSERT INTO exam_audio_assets
              (id,paper_id,section_id,source_url,source_page_url,original_name,file_path,mime_type,format,duration_ms,file_size,status,segments_json,transcript)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                "audio-1",
                paper_id,
                listening_section,
                "https://listening.example/cet4/sample/index.m3u8",
                "https://english-exam.example/cet4/paper/sample/",
                "cet4_sample.m4a",
                str(audio_path),
                "audio/mp4",
                "m4a",
                12_000,
                audio_path.stat().st_size,
                "ready",
                json.dumps([{"key": "piece-1", "section": "A", "start_ms": 0, "end_ms": 12000}]),
                json.dumps([{"piece_key": "lt-1", "english": ["A real transcript."], "chinese": ["真实原文。"]}], ensure_ascii=False),
            ),
        )
        exam_service.exam_audio.refresh_audio_status(conn, paper_id)

    ready = client.get(f"/api/exams/{paper_id}/audio")
    assert ready.status_code == 200
    assert ready.json()["status"] == "ready"
    assert ready.json()["assets"][0]["audio_url"].endswith("/audio/audio-1")
    assert ready.json()["assets"][0]["transcript"][0]["english"] == ["A real transcript."]
    served = client.get(f"/api/exams/{paper_id}/audio/audio-1")
    assert served.status_code == 200
    assert served.headers["content-type"].startswith("audio/mp4")
    assert served.headers["content-disposition"].startswith("inline;")
    assert client.post(f"/api/exams/{paper_id}/attempts", json={"mode": "practice"}).status_code == 200


def test_mock_listening_sections_are_recorded_once_per_attempt(tmp_path, monkeypatch):
    client, deps, exam_service = exam_app(tmp_path, monkeypatch)
    monkeypatch.setattr(deps, "EXAM_AUDIO_DIR", tmp_path / "exam-audio")
    paper = persist_sample_paper(client, deps, exam_service)
    paper_id = paper["id"]
    section_id = paper["sections"][0]["id"]
    audio_path = tmp_path / "exam-audio" / "cache" / "sample.m4a"
    audio_path.parent.mkdir(parents=True)
    audio_path.write_bytes(b"fake audio payload")
    with deps.connect() as conn:
        conn.execute("UPDATE exam_papers SET exam_category='cet6',exam_year=2025,exam_variant='第1套' WHERE id=?", (paper_id,))
        conn.execute(
            "INSERT INTO exam_audio_assets (id,paper_id,section_id,source_url,original_name,file_path,status) VALUES (?,?,?,?,?,?,?)",
            ("audio-mock", paper_id, section_id, "https://listening.example/mock.m3u8", "mock.m4a", str(audio_path), "ready"),
        )
        exam_service.exam_audio.refresh_audio_status(conn, paper_id)
    attempt = client.post(f"/api/exams/{paper_id}/attempts", json={"mode": "mock"}).json()
    first = client.post(f"/api/exam-attempts/{attempt['id']}/audio/audio-mock/plays", json={"scope_key": "section-A"})
    second = client.post(f"/api/exam-attempts/{attempt['id']}/audio/audio-mock/plays", json={"scope_key": "section-A"})
    assert first.status_code == 200 and first.json()["allowed"] is True
    assert second.status_code == 200 and second.json()["allowed"] is False
    refreshed = client.get(f"/api/exam-attempts/{attempt['id']}").json()
    assert [(item["audio_asset_id"], item["scope_key"]) for item in refreshed["audio_plays"]] == [("audio-mock", "section-A")]
