from __future__ import annotations

import httpx
import pytest

from api.services.sync_cloud import SyncCloudClient, SyncCloudConfig, SyncCloudError


def settings():
    return SyncCloudConfig.from_values({
        "SUPABASE_URL": "https://test.supabase.co/",
        "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
    })


@pytest.mark.parametrize("url", [
    "http://test.supabase.co", "https://user:password@test.supabase.co",
    "https://test.supabase.co/extra", "https://test.supabase.co?key=secret",
    "https://[broken", "https://test.supabase.co:invalid",
])
def test_sync_config_rejects_insecure_or_ambiguous_url(url):
    with pytest.raises(SyncCloudError):
        SyncCloudConfig.from_values({
            "SUPABASE_URL": url, "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
        })


def test_sync_config_rejects_admin_key_without_disclosing_it():
    secret = "sb_secret_do_not_expose"
    with pytest.raises(SyncCloudError) as error:
        SyncCloudConfig.from_values({
            "SUPABASE_URL": "https://test.supabase.co", "SUPABASE_PUBLISHABLE_KEY": secret,
        })
    assert secret not in str(error.value)
    assert "sb_publishable_test" not in repr(settings())


def test_sync_push_uses_user_token_and_does_not_advance_pull_cursor():
    event = {"event_id": "one"}

    def respond(request):
        assert request.headers["apikey"] == "sb_publishable_test"
        assert request.headers["authorization"] == "Bearer user-session"
        assert request.url.path == "/rest/v1/rpc/learning_sync_push"
        return httpx.Response(200, json={"acknowledged": [{"event_id": "one", "sequence": "50"}]})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        result = SyncCloudClient(settings(), http).push([event], "user-session")
    assert "cursor" not in result


def test_sync_pull_preserves_large_cursor_as_string():
    import json

    cursor = "9007199254740993"

    def respond(request):
        assert json.loads(request.content)["after_sequence"] == cursor
        return httpx.Response(200, json={"events": [], "cursor": cursor, "has_more": False})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        assert SyncCloudClient(settings(), http).pull(cursor, "session")["cursor"] == cursor


def test_sync_error_does_not_leak_response_or_access_token():
    def respond(request):
        return httpx.Response(401, json={"message": "private-record session-secret"})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        with pytest.raises(SyncCloudError) as error:
            SyncCloudClient(settings(), http).pull("0", "session-secret")
    assert "401" in str(error.value)
    assert "private-record" not in str(error.value)
    assert "session-secret" not in str(error.value)


def test_sync_requires_login_before_sending_data():
    def unexpected(request):
        raise AssertionError("must not send an unauthenticated upload")

    with httpx.Client(transport=httpx.MockTransport(unexpected)) as http:
        with pytest.raises(SyncCloudError):
            SyncCloudClient(settings(), http).push([], " ")


def test_sync_auth_sends_credentials_only_to_supabase_and_returns_user_session():
    import json

    def respond(request):
        assert request.headers["apikey"] == "sb_publishable_test"
        assert request.url.path == "/auth/v1/token"
        assert request.url.params["grant_type"] == "password"
        assert json.loads(request.content) == {"email": "learner@example.com", "password": "password123"}
        return httpx.Response(200, json={
            "access_token": "access-token",
            "refresh_token": "refresh-token",
            "expires_in": 3600,
            "user": {"id": "user-id", "email": "learner@example.com"},
        })

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        session = SyncCloudClient(settings(), http).sign_in("learner@example.com", "password123")
    assert session["access_token"] == "access-token"
    assert session["user"]["id"] == "user-id"


def test_sync_auth_failures_do_not_include_credentials_or_upstream_body():
    def respond(_request):
        return httpx.Response(400, json={"message": "Invalid login for password123"})

    with httpx.Client(transport=httpx.MockTransport(respond)) as http:
        with pytest.raises(SyncCloudError) as error:
            SyncCloudClient(settings(), http).sign_in("learner@example.com", "password123")
    assert error.value.status_code == 400
    assert "password123" not in str(error.value)
    assert "Invalid login" not in str(error.value)


@pytest.mark.parametrize("anonymous_status,expected", [(403, 0), (200, 1), (404, 1)])
def test_sync_doctor_requires_permissions_to_be_denied(monkeypatch, capsys, anonymous_status, expected):
    from scripts import sync_doctor

    original_client = httpx.Client

    def respond(request):
        if request.url.path.endswith("learning_sync_protocol"):
            return httpx.Response(200, json={"protocol": 1})
        if request.url.path == "/auth/v1/settings":
            return httpx.Response(200, json={"external": {"email": True}})
        return httpx.Response(anonymous_status, json={"private": "must-not-print"})

    monkeypatch.setattr(sync_doctor, "load_cloud_config", settings)
    monkeypatch.setattr(sync_doctor.httpx, "Client", lambda: original_client(
        transport=httpx.MockTransport(respond)))
    assert sync_doctor.main() == expected
    assert "must-not-print" not in capsys.readouterr().out


def test_refresh_request_accepts_opaque_provider_token_without_assuming_length():
    from api.schemas import SyncRefreshRequest

    assert SyncRefreshRequest(refresh_token="aB3dE6gH9jK2").refresh_token == "aB3dE6gH9jK2"
    with pytest.raises(ValueError):
        SyncRefreshRequest(refresh_token="")
