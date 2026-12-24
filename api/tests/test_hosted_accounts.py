import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from threading import Barrier
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import hosted.accounts as account_store
from hosted.accounts import SESSION_COOKIE, AccountError, Accounts
from hosted.portal import FORM_LIMIT, router_for

ORIGIN = "https://learn.example.test"
PASSWORD = "only a test password 834"
EMAIL = "learner@example.test"
LOGIN = "/account/login"
REGISTER = "/account/register"


def client_for(accounts, origin=ORIGIN):
    app = FastAPI()
    app.include_router(router_for(accounts, origin))
    return TestClient(app, base_url=origin, follow_redirects=False, headers={"Origin": origin})


@pytest.fixture
def accounts(tmp_path):
    return Accounts(tmp_path)


@pytest.fixture
def client(accounts):
    with client_for(accounts) as browser:
        yield browser


def register(client, invite, email=EMAIL):
    return client.post(REGISTER, data={"email": email, "password": PASSWORD, "invite": invite})


def login(client, email=EMAIL, password=PASSWORD):
    return client.post(LOGIN, data={"email": email, "password": password})


def token_from_url(link):
    parsed = urlsplit(link)
    assert parsed.path == REGISTER
    assert not parsed.query
    return parse_qs(parsed.fragment)["invite"][0]


def test_session_rotation_keeps_learner_id_and_logout_revokes(client, accounts):
    assert client.get("/account").headers["location"] == LOGIN
    assert client.get(LOGIN).status_code == 200
    page = client.get(REGISTER)
    assert 'name="invite"' in page.text and "location.hash" in page.text
    assert page.headers["cache-control"] == "no-store"

    response = register(client, accounts.invite(), "Learner@Example.test")
    assert response.status_code == 303 and response.headers["location"] == "/"
    cookie = response.headers["set-cookie"]
    assert all(attribute in cookie.lower() for attribute in ("httponly", "samesite=strict", "; secure", "path=/"))
    first = client.cookies[SESSION_COOKIE]
    learner = accounts.learner(first)
    assert re.fullmatch(r"[0-9a-f]{32}", learner.id)
    assert learner.email == EMAIL and not learner.owner
    assert EMAIL in client.get("/account").text
    assert login(client, password="another test password").status_code == 401
    assert accounts.learner(first) == learner

    response = login(client)
    assert response.status_code == 303 and response.headers["location"] == "/"
    second = client.cookies[SESSION_COOKIE]
    assert second != first and accounts.learner(first) is None
    assert accounts.learner(second) == learner

    response = client.post("/account/logout")
    assert response.status_code == 303
    assert "Max-Age=0" in response.headers["set-cookie"]
    assert accounts.learner(second) is None
    assert client.get("/account").headers["location"] == LOGIN


def test_switching_accounts_revokes_old_cookie(client, accounts):
    assert register(client, accounts.invite()).status_code == 303
    first_token = client.cookies[SESSION_COOKIE]
    first = accounts.learner(first_token)
    second_email = "second@example.test"
    assert register(client, accounts.invite(), second_email).status_code == 303
    second = accounts.learner(client.cookies[SESSION_COOKIE])
    assert second.id != first.id and second.email == second_email
    assert accounts.learner(first_token) is None
    center = client.get("/account")
    assert second_email in center.text and EMAIL not in center.text


def test_only_owner_can_create_regular_invite_from_account_center(client, accounts):
    assert register(client, accounts.invite(owner=True), "owner@example.test").status_code == 303
    assert accounts.learner(client.cookies[SESSION_COOKIE]).owner
    assert "创建邀请链接" in client.get("/account").text
    response = client.post("/account/invite")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    link = unescape(re.search(r'id="invite-link" readonly value="([^"]+)"', response.text)[1])
    assert link.startswith(ORIGIN + REGISTER + "#invite=")

    token = token_from_url(link)
    assert register(client, token).status_code == 303
    assert not accounts.learner(client.cookies[SESSION_COOKIE]).owner
    assert "创建邀请链接" not in client.get("/account").text
    assert client.post("/account/invite").status_code == 403
    assert register(client, token, "third@example.test").status_code == 400
    with pytest.raises(AccountError, match="已存在站主"):
        accounts.invite(owner=True)


def test_invite_requires_valid_token_and_duplicate_email_keeps_invite(client, accounts):
    assert register(client, "").status_code == 400
    assert register(client, accounts.invite()).status_code == 303
    unused = accounts.invite()
    assert register(client, unused, EMAIL.upper()).status_code == 400
    assert register(client, unused, "another@example.test").status_code == 303


def test_invites_and_sessions_expire(client, accounts, monkeypatch):
    now = 100_000_000
    monkeypatch.setattr(account_store, "time", lambda: now)
    assert register(client, accounts.invite()).status_code == 303
    session = client.cookies[SESSION_COOKIE]
    expired_invite = accounts.invite(owner=True)
    with pytest.raises(AccountError, match="已有有效"):
        accounts.invite(owner=True)
    now += account_store.INVITE_AGE
    assert register(client, expired_invite, "owner@example.test").status_code == 400
    replacement = accounts.invite(owner=True)
    assert register(client, replacement, "owner@example.test").status_code == 303
    owner_session = client.cookies[SESSION_COOKIE]
    now += account_store.SESSION_AGE
    assert accounts.learner(session) is None
    assert accounts.learner(owner_session) is None
    assert login(client, "owner@example.test").status_code == 303


def test_one_registration_wins_when_two_requests_use_the_same_invite(accounts, tmp_path):
    invite = accounts.invite()
    barrier = Barrier(2)

    def registration(email):
        with client_for(Accounts(tmp_path)) as browser:
            barrier.wait(timeout=10)
            return register(browser, invite, email).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(registration, [EMAIL, "another@example.test"]))
    assert sorted(statuses) == [303, 400]


def test_post_requires_configured_origin_and_form_size_limit(accounts, client):
    invite = accounts.invite()
    form = {"email": EMAIL, "password": PASSWORD, "invite": invite}
    with client_for(accounts) as browser:
        del browser.headers["Origin"]
        assert browser.post(REGISTER, data=form).status_code == 403
    assert client.post(REGISTER, data=form, headers={"Origin": "https://other.example.test"}).status_code == 403
    response = client.post(LOGIN, data={"email": EMAIL, "password": "x" * FORM_LIMIT})
    assert response.status_code == 413
    assert register(client, invite).status_code == 303
    token = client.cookies[SESSION_COOKIE]
    assert client.post("/account/logout", headers={"Origin": "null"}).status_code == 403
    assert accounts.learner(token) is not None


def test_rate_limit_survives_router_recreation_and_recovers(client, accounts, tmp_path, monkeypatch):
    now = 100_000_000
    monkeypatch.setattr(account_store, "time", lambda: now)
    monkeypatch.setattr(account_store, "PEER_LIMIT", 2)
    for _ in range(2):
        assert login(client, password="short").status_code == 401
    with client_for(Accounts(tmp_path)) as another:
        response = login(another)
        assert response.status_code == 429
        assert response.headers["retry-after"] == "60"
        assert another.post("/account/logout").status_code == 303
        now += account_store.RATE_WINDOW
        assert register(another, accounts.invite()).status_code == 303


def test_loopback_http_session_cookie_is_usable_in_local_dev(accounts):
    with client_for(accounts, "http://127.0.0.1:5173") as browser:
        response = register(browser, accounts.invite())
        assert response.status_code == 303
        assert "; secure" not in response.headers["set-cookie"].lower()
        assert EMAIL in browser.get("/account").text
    with pytest.raises(ValueError, match="HTTPS"):
        router_for(accounts, "http://learn.example.test")


def test_cli_prints_one_complete_link_and_bootstraps_only_one_owner(tmp_path, client, monkeypatch):
    monkeypatch.setenv("VOCAB_HOST_ROOT", str(tmp_path))
    monkeypatch.setenv("VOCAB_PUBLIC_ORIGIN", ORIGIN + "/")
    command = [sys.executable, "-m", "hosted.manage", "invite"]
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    result = subprocess.run(command + ["--owner"], capture_output=True, text=True, check=True, env=env)
    link = result.stdout.strip()
    assert result.stderr == "" and link.startswith(ORIGIN + REGISTER)
    assert register(client, token_from_url(link)).status_code == 303

    result = subprocess.run(command + ["--owner"], capture_output=True, text=True, env=env)
    assert result.returncode == 2 and not result.stdout
    assert "已存在站主" in result.stderr and link not in result.stderr

    result = subprocess.run(command, capture_output=True, text=True, check=True, env=env)
    assert register(client, token_from_url(result.stdout.strip()), "friend@example.test").status_code == 303
