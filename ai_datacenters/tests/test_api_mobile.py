"""Endpoints for the mobile app: who am I, and logging out by revoking the token."""

import pytest
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

ME = "/api/me/"
REVOKE = "/api/token/revoke/"


def token_client(user):
    token, _ = Token.objects.get_or_create(user=user)
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Token {token.key}")
    return client, token


@pytest.mark.django_db
def test_login_returns_a_token_for_the_right_password(api_client, demo_user):
    response = api_client.post("/api/token/", {"username": "demo", "password": "demo-pass-123!"})
    assert response.status_code == 200
    assert response.json()["token"] == Token.objects.get(user=demo_user).key


@pytest.mark.django_db
def test_login_with_a_wrong_password_is_400(api_client, demo_user):
    response = api_client.post("/api/token/", {"username": "demo", "password": "wrong"})
    assert response.status_code == 400
    assert not Token.objects.exists()


@pytest.mark.django_db
def test_me_for_a_read_only_user(demo_user):
    client, _ = token_client(demo_user)
    response = client.get(ME)
    assert response.status_code == 200
    assert response.json() == {"username": "demo", "can_add": False, "can_change": False, "can_delete": False}


@pytest.mark.django_db
def test_me_for_an_editor_has_add_and_change_but_not_delete(editor_user):
    client, _ = token_client(editor_user)
    assert client.get(ME).json() == {
        "username": "editor", "can_add": True, "can_change": True, "can_delete": False,
    }


@pytest.mark.django_db
def test_me_for_the_admin_has_every_flag(staff_user):
    client, _ = token_client(staff_user)
    body = client.get(ME).json()
    assert body["can_add"] and body["can_change"] and body["can_delete"]


@pytest.mark.django_db
def test_me_needs_a_login(api_client):
    assert api_client.get(ME).status_code in (401, 403)


@pytest.mark.django_db
def test_revoke_deletes_the_token_so_it_stops_working(demo_user):
    client, token = token_client(demo_user)
    assert client.post(REVOKE).status_code == 204
    assert not Token.objects.filter(key=token.key).exists()
    assert client.get(ME).status_code == 401


@pytest.mark.django_db
def test_revoke_only_deletes_the_callers_token(demo_user, editor_user):
    client, _ = token_client(demo_user)
    _, other = token_client(editor_user)
    client.post(REVOKE)
    assert Token.objects.filter(key=other.key).exists()


@pytest.mark.django_db
def test_revoke_needs_a_login(api_client):
    assert api_client.post(REVOKE).status_code in (401, 403)


@pytest.mark.django_db
def test_revoke_is_post_only(demo_user):
    client, token = token_client(demo_user)
    assert client.get(REVOKE).status_code == 405
    assert Token.objects.filter(key=token.key).exists()


@pytest.mark.django_db
def test_login_after_revoke_gives_a_new_token(api_client, demo_user):
    client, old = token_client(demo_user)
    client.post(REVOKE)
    response = api_client.post("/api/token/", {"username": "demo", "password": "demo-pass-123!"})
    assert response.json()["token"] != old.key
