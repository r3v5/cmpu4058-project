"""Reads need a login; writes need the Django model permission.

Roles: demo (read only), editor (Editor group: add and change) and admin
(superuser: also delete).
"""

import pytest
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from ai_datacenters.models import DataCenter

URL = "/api/datacenters/"


def feature(**properties):
    base = {
        "name": "New Site",
        "owner": "Google",
        "power_mw": 50,
        "capital_cost_busd": 1.5,
        "geocode_precision": "manual",
    }
    base.update(properties)
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [3, 3]}, "properties": base}


@pytest.mark.parametrize(
    "url", [URL, "/api/datacenters/nearest/?lat=0&lon=0", "/api/countries/stats/", "/api/filters/"]
)
def test_anonymous_requests_are_rejected(api_client, db, url):
    assert api_client.get(url).status_code in (401, 403)


def test_regular_user_can_read(demo_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    assert demo_client.get(URL).status_code == 200
    assert demo_client.get(f"{URL}{dc.pk}/").status_code == 200


def test_regular_user_cannot_write(demo_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    assert demo_client.post(URL, feature(), format="json").status_code == 403
    assert demo_client.patch(f"{URL}{dc.pk}/", {"properties": {"owner": "X"}}, format="json").status_code == 403
    assert demo_client.delete(f"{URL}{dc.pk}/").status_code == 403
    assert DataCenter.objects.count() == 1


def test_create_response_includes_the_nearest_site(staff_client, make_dc):
    # The nearest-site line is computed after the row is saved; the response
    # must show it, not the empty value from before the save.
    make_dc("Alpha", 1, 1)
    response = staff_client.post(URL, feature(), format="json")
    assert response.status_code == 201, response.content
    props = response.json()["properties"]
    stored = DataCenter.objects.get(pk=response.json()["id"])
    assert props["nearest_km"] is not None
    assert props["nearest_km"] == pytest.approx(stored.nearest_km)
    assert props["nearest_link"] is not None


def test_staff_can_create_update_and_delete(staff_client, testland):
    response = staff_client.post(URL, feature(), format="json")
    assert response.status_code == 201, response.content
    pk = response.json()["id"]
    created = DataCenter.objects.get(pk=pk)
    assert (created.location.x, created.location.y) == (3, 3)
    assert created.country == testland  # set from the polygon, not the request

    response = staff_client.patch(
        f"{URL}{pk}/", {"type": "Feature", "properties": {"owner": "Meta"}}, format="json"
    )
    assert response.status_code == 200, response.content
    assert DataCenter.objects.get(pk=pk).owner == "Meta"

    assert staff_client.delete(f"{URL}{pk}/").status_code == 204
    assert not DataCenter.objects.filter(pk=pk).exists()


@pytest.mark.parametrize(
    "payload, field",
    [
        ({**feature(), "geometry": {"type": "Point", "coordinates": "nonsense"}}, "location"),
        ({**feature(), "geometry": {"type": "Point", "coordinates": [0, 95]}}, "location"),
        (feature(power_mw=-5), "power_mw"),
        (feature(geocode_precision="country"), "geocode_precision"),
    ],
)
def test_invalid_create_returns_400(staff_client, db, payload, field):
    response = staff_client.post(URL, payload, format="json")
    assert response.status_code == 400
    assert field in response.json()
    assert DataCenter.objects.count() == 0


def test_token_authentication_allows_get(api_client, demo_user):
    token = Token.objects.create(user=demo_user)
    api_client.credentials(HTTP_AUTHORIZATION=f"Token {token.key}")
    assert api_client.get(URL).status_code == 200


def test_obtain_token_with_username_and_password(api_client, demo_user):
    response = api_client.post("/api/token/", {"username": "demo", "password": "demo-pass-123!"})
    assert response.status_code == 200
    assert response.json()["token"] == Token.objects.get(user=demo_user).key


def test_api_schema_is_served(demo_client):
    assert demo_client.get("/api/schema/").status_code == 200


@pytest.mark.parametrize("url", ["/api/schema/", "/api/docs/"])
def test_api_docs_need_login(api_client, db, url):
    assert api_client.get(url).status_code in (401, 403)


@pytest.mark.parametrize(
    "path, expected",
    [
        ("/api/datacenters/nearest/", {"lat", "lon", "n", "owner", "search", "mw_min"}),
        ("/api/datacenters/within/", {"lat", "lon", "km", "owner", "search", "mw_min"}),
        ("/api/countries/at/", {"lat", "lon", "owner", "search", "mw_min"}),
    ],
)
def test_api_schema_documents_the_query_parameters(demo_client, path, expected):
    # Swagger UI lists these, so API users can see and try every parameter.
    schema = demo_client.get("/api/schema/", {"format": "json"}).json()
    names = {p["name"] for p in schema["paths"][path]["get"].get("parameters", [])}
    assert expected <= names


def test_api_schema_has_no_errors_or_warnings(db):
    # drf-spectacular reports views whose request or response it cannot describe.
    from django.core.management import call_command

    call_command("spectacular", "--validate", "--fail-on-warn", "--file", "/dev/null")


# --- Editing roles ---------------------------------------------------------


def test_editor_can_add_and_change_a_site(editor_client, testland):
    response = editor_client.post(URL, feature(), format="json")
    assert response.status_code == 201, response.content
    pk = response.json()["id"]
    response = editor_client.patch(
        f"{URL}{pk}/",
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [4, 5]}, "properties": {"power_mw": 75}},
        format="json",
    )
    assert response.status_code == 200, response.content
    site = DataCenter.objects.get(pk=pk)
    assert site.power_mw == 75
    assert (site.location.x, site.location.y) == (4, 5)
    assert site.country == testland  # still derived from the new point


def test_editor_cannot_delete(editor_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    assert editor_client.delete(f"{URL}{dc.pk}/").status_code == 403
    assert DataCenter.objects.filter(pk=dc.pk).exists()


def test_moving_a_site_updates_the_nearest_site_of_others(editor_client, make_dc):
    a = make_dc("A", 1.0, 1.0)
    b = make_dc("B", 1.1, 1.0)
    c = make_dc("C", 5.0, 5.0)
    assert DataCenter.objects.get(pk=c.pk).nearest_km > 500
    editor_client.patch(
        f"{URL}{b.pk}/", {"type": "Feature", "geometry": {"type": "Point", "coordinates": [5.1, 5.0]}}, format="json"
    )
    assert DataCenter.objects.get(pk=c.pk).nearest_km == pytest.approx(11.1, abs=0.1)
    assert DataCenter.objects.get(pk=a.pk).nearest_km > 500


@pytest.mark.parametrize("field", ["country", "nearest_km", "created_at", "colour"])
def test_derived_and_unknown_fields_are_rejected(editor_client, make_dc, field):
    dc = make_dc("Alpha", 1, 1)
    response = editor_client.patch(
        f"{URL}{dc.pk}/", {"type": "Feature", "properties": {field: "x"}}, format="json"
    )
    assert response.status_code == 400
    assert response.json() == {field: ["This field cannot be set."]}


@pytest.mark.parametrize("coordinates", [[181, 0], [0, -91], [0, 95]])
def test_editor_cannot_place_a_site_off_the_globe(editor_client, make_dc, coordinates):
    dc = make_dc("Alpha", 1, 1)
    response = editor_client.patch(
        f"{URL}{dc.pk}/", {"type": "Feature", "geometry": {"type": "Point", "coordinates": coordinates}}, format="json"
    )
    assert response.status_code == 400
    assert "location" in response.json()


def test_duplicate_name_is_a_400(editor_client, make_dc):
    make_dc("Alpha", 1, 1)
    response = editor_client.post(URL, feature(name="Alpha"), format="json")
    assert response.status_code == 400
    assert "name" in response.json()


def test_session_write_needs_the_csrf_token(editor_user, make_dc):
    dc = make_dc("Alpha", 1, 1)
    client = APIClient(enforce_csrf_checks=True)
    client.login(username="editor", password="editor-pass-123!")
    response = client.patch(f"{URL}{dc.pk}/", {"properties": {"owner": "Meta"}}, format="json")
    assert response.status_code == 403
    assert "CSRF" in response.json()["detail"]


def test_token_write_needs_no_csrf_token(editor_user, make_dc):
    dc = make_dc("Alpha", 1, 1)
    client = APIClient(enforce_csrf_checks=True)
    client.credentials(HTTP_AUTHORIZATION=f"Token {Token.objects.create(user=editor_user).key}")
    response = client.patch(f"{URL}{dc.pk}/", {"type": "Feature", "properties": {"owner": "Meta"}}, format="json")
    assert response.status_code == 200
    assert DataCenter.objects.get(pk=dc.pk).owner == "Meta"


def test_anonymous_cannot_write(api_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    assert api_client.post(URL, feature(), format="json").status_code in (401, 403)
    assert api_client.patch(f"{URL}{dc.pk}/", {"properties": {"owner": "X"}}, format="json").status_code in (401, 403)
    assert api_client.delete(f"{URL}{dc.pk}/").status_code in (401, 403)


# --- Full update (PUT) -----------------------------------------------------
# The map's Edit form sends PATCH; PUT replaces every writable field and is
# for API clients.


def test_editor_can_replace_a_site_with_put(editor_client, make_dc):
    dc = make_dc("Alpha", 1, 1, owner="Google", power_mw=10)
    body = feature(name="Alpha Renamed", owner="Meta", power_mw=99, h100e=1000)
    body["geometry"]["coordinates"] = [1.5, 1.5]
    response = editor_client.put(f"{URL}{dc.pk}/", body, format="json")
    assert response.status_code == 200, response.content
    site = DataCenter.objects.get(pk=dc.pk)
    assert (site.name, site.owner, site.power_mw, site.h100e) == ("Alpha Renamed", "Meta", 99, 1000)
    assert (site.location.x, site.location.y) == (1.5, 1.5)


def test_put_needs_every_required_field(editor_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    body = feature()
    del body["properties"]["name"]
    response = editor_client.put(f"{URL}{dc.pk}/", body, format="json")
    assert response.status_code == 400
    assert "name" in response.json()
    assert DataCenter.objects.get(pk=dc.pk).name == "Alpha"


def test_put_without_a_location_is_a_400(editor_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    response = editor_client.put(f"{URL}{dc.pk}/", {"type": "Feature", "properties": feature()["properties"]}, format="json")
    assert response.status_code == 400
    assert "location" in response.json()


def test_viewer_and_anonymous_cannot_put(demo_client, api_client, make_dc):
    dc = make_dc("Alpha", 1, 1)
    assert demo_client.put(f"{URL}{dc.pk}/", feature(), format="json").status_code == 403
    assert api_client.put(f"{URL}{dc.pk}/", feature(), format="json").status_code in (401, 403)
    assert DataCenter.objects.get(pk=dc.pk).name == "Alpha"
