"""Sign-up from the mobile app: same rules as the website form, read-only accounts, rate limit."""

import pytest
from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework.authtoken.models import Token
from rest_framework.throttling import SimpleRateThrottle

URL = "/api/signup/"
GOOD = {"username": "newuser", "password1": "a-Long-pass-2026", "password2": "a-Long-pass-2026"}


@pytest.fixture(autouse=True)
def fresh_throttle(monkeypatch):
    """Each test starts with no sign-ups counted, and a known limit."""
    cache.clear()
    monkeypatch.setattr(SimpleRateThrottle, "THROTTLE_RATES", {"signup": "3/hour"})
    yield
    cache.clear()


@pytest.mark.django_db
def test_signup_creates_a_read_only_account_and_returns_its_token(api_client):
    response = api_client.post(URL, GOOD)
    assert response.status_code == 201
    user = get_user_model().objects.get(username="newuser")
    assert response.json() == {"username": "newuser", "token": Token.objects.get(user=user).key}
    assert not user.is_staff and not user.is_superuser
    assert not user.has_perm("ai_datacenters.add_datacenter")
    assert user.check_password(GOOD["password1"])


@pytest.mark.django_db
def test_the_token_works_for_the_api(api_client):
    token = api_client.post(URL, GOOD).json()["token"]
    api_client.credentials(HTTP_AUTHORIZATION=f"Token {token}")
    assert api_client.get("/api/me/").json()["username"] == "newuser"


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"password2": "something-else-2026"}, "password2"),
        ({"password1": "12345678", "password2": "12345678"}, "password2"),
        ({"password1": "short", "password2": "short"}, "password2"),
        ({"username": "bad name!"}, "username"),
        ({"username": ""}, "username"),
    ],
)
def test_invalid_signups_are_400_with_the_field(api_client, change, field):
    response = api_client.post(URL, {**GOOD, **change})
    assert response.status_code == 400
    assert field in response.json()
    assert not get_user_model().objects.exists()


@pytest.mark.django_db
def test_taken_username_is_400(api_client, demo_user):
    response = api_client.post(URL, {**GOOD, "username": "demo"})
    assert response.status_code == 400
    assert "username" in response.json()


@pytest.mark.django_db
def test_signup_ignores_a_session_so_no_csrf_is_needed(client, demo_user):
    client.force_login(demo_user)
    from django.test import Client

    strict = Client(enforce_csrf_checks=True)
    strict.cookies = client.cookies
    assert strict.post(URL, GOOD).status_code == 201


@pytest.mark.django_db
def test_signup_is_limited_per_client_address(api_client):
    for n in range(3):
        api_client.post(URL, {**GOOD, "username": f"user{n}"}, REMOTE_ADDR="10.0.0.1", HTTP_X_FORWARDED_FOR="203.0.113.5")
    blocked = api_client.post(URL, {**GOOD, "username": "user9"}, REMOTE_ADDR="10.0.0.1", HTTP_X_FORWARDED_FOR="203.0.113.5")
    assert blocked.status_code == 429
    other = api_client.post(URL, {**GOOD, "username": "user10"}, REMOTE_ADDR="10.0.0.1", HTTP_X_FORWARDED_FOR="203.0.113.6")
    assert other.status_code == 201


@pytest.mark.django_db
def test_a_made_up_forwarded_address_does_not_escape_the_limit(api_client):
    # nginx appends the real address; only the last one counts (NUM_PROXIES = 1).
    for n in range(4):
        response = api_client.post(URL, {**GOOD, "username": f"user{n}"}, HTTP_X_FORWARDED_FOR=f"198.51.100.{n}, 203.0.113.5")
    assert response.status_code == 429
