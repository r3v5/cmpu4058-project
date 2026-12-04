"""Cross-origin access for the mobile app: only listed origins, only /api/."""

import pytest
from rest_framework.authtoken.models import Token

APP_ORIGIN = "app://localhost"
URL = "/api/datacenters/"


@pytest.fixture(autouse=True)
def app_origin_allowed(settings):
    settings.CORS_ALLOWED_ORIGINS = [APP_ORIGIN]


def preflight(client, origin, url=URL):
    return client.options(
        url,
        HTTP_ORIGIN=origin,
        HTTP_ACCESS_CONTROL_REQUEST_METHOD="GET",
        HTTP_ACCESS_CONTROL_REQUEST_HEADERS="authorization",
    )


def test_preflight_from_allowed_origin_permits_token_header(client):
    response = preflight(client, APP_ORIGIN)
    assert response.status_code == 200
    assert response["Access-Control-Allow-Origin"] == APP_ORIGIN
    assert "authorization" in response["Access-Control-Allow-Headers"]
    # Token auth only: cookies are never shared cross-origin.
    assert "Access-Control-Allow-Credentials" not in response


def test_preflight_from_other_origin_gets_no_cors_headers(client):
    response = preflight(client, "https://unexpected.example")
    assert "Access-Control-Allow-Origin" not in response


def test_no_origins_allowed_by_default(client, settings):
    settings.CORS_ALLOWED_ORIGINS = []
    assert "Access-Control-Allow-Origin" not in preflight(client, APP_ORIGIN)


@pytest.mark.django_db
def test_token_request_from_app_origin_is_readable(client, demo_user):
    token = Token.objects.create(user=demo_user)
    response = client.get(URL, HTTP_ORIGIN=APP_ORIGIN, HTTP_AUTHORIZATION=f"Token {token.key}")
    assert response.status_code == 200
    assert response["Access-Control-Allow-Origin"] == APP_ORIGIN


@pytest.mark.django_db
def test_pages_outside_api_get_no_cors_headers(client):
    response = client.get("/health/ready/", HTTP_ORIGIN=APP_ORIGIN)
    assert response.status_code == 200
    assert "Access-Control-Allow-Origin" not in response
