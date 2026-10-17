import logging
import re
import time

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.request_diagnostics import RequestDiagnosticsMiddleware, log_slow_request_phases


def test_request_diagnostics_returns_and_logs_request_id(caplog):
    app = FastAPI()
    app.add_middleware(RequestDiagnosticsMiddleware)

    @app.get("/health")
    def health():
        return {"ok": True}

    request_id = "doctor-probe-123"
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        response = TestClient(app).get("/health", headers={"X-Request-ID": request_id})

    assert response.status_code == 200
    assert response.headers["x-request-id"] == request_id
    assert re.search(
        rf"request_complete request_id={request_id} method=GET path=/health status=200 elapsed_ms=\d+\.\d+",
        caplog.text,
    )


def test_request_diagnostics_replaces_malformed_request_id():
    app = FastAPI()
    app.add_middleware(RequestDiagnosticsMiddleware)

    @app.get("/health")
    def health():
        return {"ok": True}

    response = TestClient(app).get("/health", headers={"X-Request-ID": "bad id\n"})

    assert re.fullmatch(r"[0-9a-f-]{36}", response.headers["x-request-id"])


def test_slow_phase_diagnostics_carry_the_request_id_into_sync_handlers(caplog):
    app = FastAPI()
    app.add_middleware(RequestDiagnosticsMiddleware)

    @app.get("/slow")
    def slow():
        log_slow_request_phases(
            "plan_action",
            {"candidate_scan": 701.2, "get_plan": 2.3},
            703.5,
        )
        return {"ok": True}

    request_id = "plan-action-probe-123"
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        response = TestClient(app).get("/slow", headers={"X-Request-ID": request_id})

    assert response.status_code == 200
    assert re.search(
        rf"request_phase_timing request_id={request_id} operation=plan_action "
        r"elapsed_ms=703\.5 phases_ms=candidate_scan=701\.2,get_plan=2\.3",
        caplog.text,
    )


def test_request_diagnostics_reports_sql_count_and_response_size(tmp_path, monkeypatch, caplog):
    from api.tests.helpers import fresh_app

    client = fresh_app(tmp_path, monkeypatch)
    monkeypatch.setenv("LEARN_ENGLISH_PROFILE_SQL", "true")
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        response = client.get("/api/items?limit=50")
    assert response.status_code == 200
    assert int(response.headers["x-sql-queries"]) == 2
    assert response.headers["server-timing"].startswith("app;dur=")
    assert f"response_bytes={len(response.content)} sql_queries=2" in caplog.text


def test_browser_translation_logs_candidate_scan_and_translation_for_a_slow_request(
    tmp_path, monkeypatch, caplog
):
    from api.services import apple_translation
    from api.tests.helpers import fresh_app

    client = fresh_app(tmp_path, monkeypatch)
    def slow_translate_terms(terms, _language):
        time.sleep(0.71)
        return [f"{term}词义" for term in terms]

    monkeypatch.setattr(apple_translation, "translate_terms", slow_translate_terms)
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        response = client.post(
            "/api/browser-reading/translate",
            json={"text": "A distinctive sentence."},
            headers={"X-Request-ID": "slow-browser-translation"},
        )

    assert response.status_code == 200
    match = re.search(
        r"request_phase_timing request_id=slow-browser-translation "
        r"operation=browser_reading_translate elapsed_ms=(\d+\.\d+) phases_ms=([^\n]+)",
        caplog.text,
    )
    assert match is not None
    assert float(match.group(1)) >= 700
    assert "candidate_scan=" in match.group(2)
    assert re.search(r"apple_translation=7\d\d\.\d", match.group(2))


def test_practice_submit_reports_review_scheduling_separately_from_commit(
    tmp_path, monkeypatch, caplog
):
    from api.routers import practice as practice_router
    from api.tests.helpers import fresh_app

    client = fresh_app(tmp_path, monkeypatch)
    original_collector = practice_router.collect_request_phases

    def log_practice_phases(operation):
        return original_collector(operation, threshold_ms=0)

    monkeypatch.setattr(practice_router, "collect_request_phases", log_practice_phases)
    item_response = client.post(
        "/api/items",
        json={
            "text": "phase-probe",
            "meaning_zh": "阶段探针",
            "item_type": "word",
            "practice_skills": ["reading"],
        },
    )
    assert item_response.status_code == 201
    practice_response = client.post(f"/api/items/{item_response.json()['id']}/practice")
    assert practice_response.status_code == 201
    task = practice_response.json()["tasks"][0]
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        response = client.post(
            f"/api/practice/{task['id']}/submit",
            json={"user_answer": task["correct_answer"]},
            headers={"X-Request-ID": "slow-practice-submit"},
        )

    assert response.status_code == 200
    match = re.search(
        r"request_phase_timing request_id=slow-practice-submit "
        r"operation=practice_submit elapsed_ms=(\d+\.\d+) phases_ms=([^\n]+)",
        caplog.text,
    )
    assert match is not None
    assert "review_capacity=" in match.group(2)
    assert "db_commit=" in match.group(2)


def test_recent_slow_request_cli_shows_only_the_latest_matches(tmp_path, capsys):
    from scripts.recent_slow_requests import main

    log_path = tmp_path / "dev.log"
    log_path.write_text(
        "request_phase_timing request_id=slow-one operation=practice_submit "
        "elapsed_ms=650.0 phases_ms=review_capacity=630.0,db_commit=1.0\n"
        "request_complete request_id=slow-one method=POST path=/api/practice/task/submit "
        "status=200 elapsed_ms=652.0 response_bytes=90 sql_queries=12\n"
        "request_complete request_id=fast method=GET path=/api/health "
        "status=200 elapsed_ms=20.0 response_bytes=12 sql_queries=1\n"
        "request_complete request_id=slow-two method=POST path=/api/browser-reading/translate "
        "status=200 elapsed_ms=810.0 response_bytes=250 sql_queries=2\n",
        encoding="utf-8",
    )

    assert main([str(log_path), "--limit", "1"]) == 0
    output = capsys.readouterr().out
    assert "slow-two POST /api/browser-reading/translate 810.0 ms" in output
    assert "slow-one" not in output
    assert "review_capacity=630.0" not in output
