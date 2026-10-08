from fastapi.testclient import TestClient


def test_ui_qa_starts_from_fixed_data_and_isolates_runtime_files(tmp_path):
    from scripts.ui_qa import create_qa_app

    with TestClient(create_qa_app(tmp_path)) as client:
        assert client.get("/api/health").json() == {"ok": True}
        manifest = client.get("/__qa__/manifest").json()
        assert manifest["scenario"] == "populated"
        for path in manifest["paths"].values():
            assert str(tmp_path) in path
        response = client.get("/api/items")
        assert response.status_code == 200
        items = response.json()["items"]
        by_text = {item["text"]: item for item in items}
        assert by_text["kerning"]["skills"]["reading"] == 0
        assert by_text["contrast"]["skills"]["reading"] == 72
        assert by_text["rhythm"]["skills"]["reading"] == 84
        assert len(items) >= 40


def test_ui_qa_empty_scenario_has_no_learning_records_and_restores_paths(tmp_path):
    from api import deps
    from scripts.ui_qa import create_qa_app

    previous_db = deps.DB_PATH
    previous_videos = deps.VIDEO_LIBRARY_DIR
    with TestClient(create_qa_app(tmp_path, "empty")) as client:
        assert client.get("/api/items").json()["items"] == []
        assert client.get("/api/stats").json()["summary"]["total_results"] == 0
    assert deps.DB_PATH == previous_db
    assert deps.VIDEO_LIBRARY_DIR == previous_videos
