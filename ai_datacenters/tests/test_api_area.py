"""Area search: sites inside a polygon drawn on the map, saved per user.

Testland data from conftest: 1 degree of latitude is ~111 km, so the
0-2 x 0-2 degree square below is ~49,000 km² on the equator.
"""

import json

import pytest
from django.contrib.gis.geos import GEOSGeometry
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from ai_datacenters.models import AreaSearch

URL = "/api/area-searches/"


def polygon(*corners):
    ring = [list(c) for c in corners]
    return {"type": "Polygon", "coordinates": [ring + [ring[0]]]}


SQUARE = polygon((0, 0), (2, 0), (2, 2), (0, 2))


@pytest.fixture
def sites(testland, make_dc):
    return {
        "A": make_dc("A", 1.0, 1.0, power_mw=100, capital_cost_busd=1.0, owner="Google"),
        "B": make_dc("B", 1.5, 1.5, power_mw=300, capital_cost_busd=2.0, owner="Meta"),
        "C": make_dc("C", 5.0, 5.0, power_mw=500, capital_cost_busd=3.0, owner="Google"),
    }


def names(collection):
    return [f["properties"]["name"] for f in collection["features"]]


def test_area_search_finds_sites_inside_largest_first(demo_client, sites):
    response = demo_client.post(URL, {"area": SQUARE}, format="json")
    assert response.status_code == 201, response.content
    data = response.json()
    assert names(data["sites"]) == ["B", "A"]  # C is outside
    assert data["summary"] == {"site_count": 2, "total_mw": 400.0, "total_cost_busd": 3.0}
    assert data["search"]["geometry"]["type"] == "Polygon"


def test_area_is_measured_on_the_spheroid(demo_client, sites):
    data = demo_client.post(URL, {"area": SQUARE}, format="json").json()
    # 2 x 2 degrees at the equator: ~221.4 km x ~221.1 km, not 4 square degrees.
    assert data["search"]["properties"]["area_km2"] == pytest.approx(49_000, rel=0.01)


def test_area_edges_follow_the_parallels_as_drawn(demo_client, sites):
    # A rectangle on the map has straight edges along lines of latitude, not
    # great circles. 130°W-60°W x 20°N-60°N on the WGS 84 ellipsoid:
    # ~26.0 million km² (as great circles it would be ~25.2 million).
    wide = polygon((-130, 20), (-60, 20), (-60, 60), (-130, 60))
    data = demo_client.post(URL, {"area": wide}, format="json").json()
    assert data["search"]["properties"]["area_km2"] == pytest.approx(26_004_000, rel=0.001)


def test_map_view_of_the_whole_world_has_its_full_area(demo_client, sites):
    # "Use map view as area" zoomed out: -180..180 x -85..85, more than half
    # the Earth (~508 million km²), not 0.
    world = polygon((-180, -85), (180, -85), (180, 85), (-180, 85))
    data = demo_client.post(URL, {"area": world}, format="json").json()
    assert data["search"]["properties"]["area_km2"] == pytest.approx(508_107_000, rel=0.001)
    assert data["summary"]["site_count"] == 3


def test_area_search_honours_search_and_filters(demo_client, sites):
    data = demo_client.post(f"{URL}?owner=Meta", {"area": SQUARE}, format="json").json()
    assert names(data["sites"]) == ["B"]
    data = demo_client.post(f"{URL}?search=zzz", {"area": SQUARE}, format="json").json()
    assert data["summary"] == {"site_count": 0, "total_mw": 0.0, "total_cost_busd": 0.0}


def test_area_search_is_saved_with_the_totals_found(demo_client, demo_user, sites):
    demo_client.post(URL, {"area": SQUARE}, format="json")
    search = AreaSearch.objects.get()
    assert search.user == demo_user
    assert (search.site_count, search.total_mw) == (2, 400.0)


def test_saved_search_runs_again_with_current_filters_without_saving(demo_client, sites):
    search_id = demo_client.post(URL, {"area": SQUARE}, format="json").json()["search"]["id"]
    response = demo_client.get(f"{URL}{search_id}/", {"owner": "Google"})
    assert response.status_code == 200
    assert names(response.json()["sites"]) == ["A"]
    assert AreaSearch.objects.count() == 1


def test_recent_searches_are_the_users_own_newest_first(demo_client, staff_user, sites):
    AreaSearch.objects.create(user=staff_user, area=_geos(SQUARE), site_count=0, total_mw=0)
    for corner in (1, 2, 3):
        demo_client.post(URL, {"area": polygon((0, 0), (corner, 0), (corner, corner))}, format="json")
    data = demo_client.get(URL).json()
    assert data["type"] == "FeatureCollection"
    assert len(data["features"]) == 3
    sizes = [f["properties"]["area_km2"] for f in data["features"]]
    assert sizes == sorted(sizes, reverse=True)  # the largest triangle was drawn last


def test_recent_searches_list_at_most_ten(demo_client, sites):
    for _ in range(12):
        demo_client.post(URL, {"area": SQUARE}, format="json")
    assert len(demo_client.get(URL).json()["features"]) == 10


def test_another_users_search_is_not_found(demo_client, staff_user, sites):
    other = AreaSearch.objects.create(user=staff_user, area=_geos(SQUARE), site_count=0, total_mw=0)
    assert demo_client.get(f"{URL}{other.pk}/").status_code == 404


@pytest.mark.parametrize(
    "area, message",
    [
        ({"type": "Point", "coordinates": [1, 1]}, "Send a GeoJSON Polygon."),
        ("not json", "Send a GeoJSON Polygon."),
        ({"type": "Polygon", "coordinates": "x"}, "This is not a valid GeoJSON Polygon."),
        (polygon((0, 0), (2, 2), (2, 0), (0, 2)), "The edges of the area cross each other."),
        (polygon((170, 0), (190, 0), (190, 10)), "an area cannot cross the date line"),
        (polygon(*[(i / 100, (i % 2) / 100) for i in range(201)], (0, 5)), "at most 200 corners"),
        ({"type": "Polygon", "coordinates": [[[0, 0], [1, 1], [0, 0]]]}, "at least three corners"),
        (
            {"type": "Polygon", "coordinates": [
                [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]],
            ]},
            "cannot have holes",
        ),
    ],
)
def test_invalid_area_is_a_400_with_a_message(demo_client, sites, area, message):
    response = demo_client.post(URL, {"area": area}, format="json")
    assert response.status_code == 400
    assert message in response.json()["area"][0]
    assert AreaSearch.objects.count() == 0


def test_area_search_needs_a_login(api_client, sites):
    assert api_client.post(URL, {"area": SQUARE}, format="json").status_code in (401, 403)
    assert api_client.get(URL).status_code in (401, 403)


def test_session_post_needs_the_csrf_token(demo_user, sites):
    client = APIClient(enforce_csrf_checks=True)
    client.login(username="demo", password="demo-pass-123!")
    response = client.post(URL, {"area": SQUARE}, format="json")
    assert response.status_code == 403
    assert "CSRF" in response.json()["detail"]


def test_token_post_needs_no_csrf_token(demo_user, sites):
    client = APIClient(enforce_csrf_checks=True)
    client.credentials(HTTP_AUTHORIZATION=f"Token {Token.objects.create(user=demo_user).key}")
    assert client.post(URL, {"area": SQUARE}, format="json").status_code == 201


def _geos(geojson):
    return GEOSGeometry(json.dumps(geojson), srid=4326)


# --- Margin around the area (ST_Buffer on geography) --------------------

def test_margin_includes_sites_near_the_area(demo_client, sites, make_dc):
    # D is 0.5 degrees (~55.6 km) east of the square's edge at longitude 2.
    make_dc("D", 2.5, 1.0, power_mw=50)
    without = demo_client.post(URL, {"area": SQUARE}, format="json").json()
    assert "D" not in names(without["sites"])
    near = demo_client.post(URL, {"area": SQUARE, "km": 50}, format="json").json()
    assert "D" not in names(near["sites"])  # 55.6 km away
    wider = demo_client.post(URL, {"area": SQUARE, "km": 60}, format="json").json()
    assert names(wider["sites"]) == ["B", "A", "D"]
    assert wider["summary"]["site_count"] == 3


def test_margin_buffer_is_returned_and_saved(demo_client, sites):
    data = demo_client.post(URL, {"area": SQUARE, "km": 100}, format="json").json()
    props = data["search"]["properties"]
    assert props["margin_km"] == 100
    assert props["buffer"]["type"] == "Polygon"
    # The buffer reaches ~100 km (~0.9 degrees) past each edge of the square.
    xs = [x for x, _ in props["buffer"]["coordinates"][0]]
    assert min(xs) == pytest.approx(-0.9, abs=0.05) and max(xs) == pytest.approx(2.9, abs=0.05)
    assert props["area_km2"] == pytest.approx(49_000, rel=0.01)  # the drawn area, not the buffer
    assert AreaSearch.objects.get().margin_km == 100


def test_saved_search_keeps_its_margin_when_run_again(demo_client, sites, make_dc):
    make_dc("D", 2.5, 1.0, power_mw=50)
    search_id = demo_client.post(URL, {"area": SQUARE, "km": 60}, format="json").json()["search"]["id"]
    assert "D" in names(demo_client.get(f"{URL}{search_id}/").json()["sites"])


def test_no_margin_has_no_buffer(demo_client, sites):
    props = demo_client.post(URL, {"area": SQUARE}, format="json").json()["search"]["properties"]
    assert props["margin_km"] == 0 and props["buffer"] is None


@pytest.mark.parametrize("km", [-1, 501, "far"])
def test_bad_margin_is_a_400(demo_client, sites, km):
    response = demo_client.post(URL, {"area": SQUARE, "km": km}, format="json")
    assert response.status_code == 400
    assert "km" in response.json()
    assert AreaSearch.objects.count() == 0


def test_bad_filter_saves_nothing(demo_client, sites):
    response = demo_client.post(f"{URL}?mw_min=lots", {"area": SQUARE}, format="json")
    assert response.status_code == 400
    assert AreaSearch.objects.count() == 0


def test_saved_search_reads_well_in_the_admin(demo_client, sites):
    demo_client.post(URL, {"area": SQUARE}, format="json")
    assert str(AreaSearch.objects.get()).startswith("demo · 2 sites · ")
