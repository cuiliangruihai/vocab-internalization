import logging
import re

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
            {"candidate_scan": 1.2, "get_plan": 2.3},
            3.5,
            threshold_ms=0,
        )
        return {"ok": True}

    request_id = "plan-action-probe-123"
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        response = TestClient(app).get("/slow", headers={"X-Request-ID": request_id})

    assert response.status_code == 200
    assert re.search(
        rf"request_phase_timing request_id={request_id} operation=plan_action "
        r"elapsed_ms=3\.5 phases_ms=candidate_scan=1\.2,get_plan=2\.3",
        caplog.text,
    )
