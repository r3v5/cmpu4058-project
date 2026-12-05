"""Totals for the analytics page (GET /api/stats/)."""

from datetime import timedelta

import pytest
from django.contrib.gis.geos import Polygon
from django.utils import timezone

from ai_datacenters.models import AreaSearch

URL = "/api/stats/"
SQUARE = Polygon(((0, 0), (1, 0), (1, 1), (0, 0)), srid=4326)


@pytest.fixture
def sites(testland, make_dc):
    make_dc("A", 1, 1, owner="Google", power_mw=100, capital_cost_busd=2.0, h100e=1000)
    make_dc("B", 2, 2, owner="Google", power_mw=300, capital_cost_busd=4.0, h100e=3000)
    make_dc("C", 3, 3, owner="Meta", power_mw=500, capital_cost_busd=6.0, h100e=5000)
    make_dc("D", 50, 50, owner="Meta", power_mw=0, capital_cost_busd=0, h100e=0)  # outside Testland, not running


def test_totals(demo_client, sites):
    totals = demo_client.get(URL).json()["totals"]
    assert totals == {
        "site_count": 4, "operational_count": 3, "country_count": 1, "owner_count": 2,
        "total_mw": 900.0, "total_cost_busd": 12.0, "total_h100e": 9000.0,
    }


def test_owners_largest_first(demo_client, sites):
    assert demo_client.get(URL).json()["owners"] == [
        {"owner": "Meta", "site_count": 2, "total_mw": 500.0},
        {"owner": "Google", "site_count": 2, "total_mw": 400.0},
    ]


def test_only_the_top_ten_owners(demo_client, testland, make_dc):
    for i in range(12):
        make_dc(f"S{i}", 1 + i / 10, 1, owner=f"Owner {i:02}", power_mw=10 * (i + 1))
    owners = demo_client.get(URL).json()["owners"]
    assert len(owners) == 10
    assert owners[0]["owner"] == "Owner 11" and owners[-1]["owner"] == "Owner 02"


def test_countries_leave_out_sites_outside_every_country(demo_client, sites):
    assert demo_client.get(URL).json()["countries"] == [
        {"country_name": "Testland", "site_count": 3, "total_mw": 900.0},
    ]


def test_scatter_has_only_running_sites_with_a_cost(demo_client, sites):
    names = [s["name"] for s in demo_client.get(URL).json()["sites"]]
    assert names == ["A", "B", "C"]


def test_area_searches_per_day_fill_empty_days(demo_client, demo_user, sites):
    old = AreaSearch.objects.create(user=demo_user, area=SQUARE, site_count=0, total_mw=0)
    AreaSearch.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(days=40))  # too old
    for _ in range(2):
        AreaSearch.objects.create(user=demo_user, area=SQUARE, site_count=0, total_mw=0)
    days = demo_client.get(URL).json()["area_searches"]
    assert len(days) == 30
    assert days[-1] == {"date": timezone.localdate().isoformat(), "count": 2}
    assert sum(d["count"] for d in days) == 2
    assert set(days[0]) == {"date", "count"}  # counts only: no user, no area


def test_stats_of_an_empty_database(demo_client, db):
    data = demo_client.get(URL).json()
    assert data["totals"]["site_count"] == 0 and data["totals"]["total_mw"] == 0
    assert data["owners"] == [] and data["countries"] == [] and data["sites"] == []


def test_stats_need_a_login(api_client, db):
    assert api_client.get(URL).status_code in (401, 403)


# --- Filters, users, computing per MW, hubs -----------------------------


def test_stats_take_the_map_filters(demo_client, sites):
    data = demo_client.get(URL, {"owner": "Meta"}).json()
    assert data["totals"]["site_count"] == 2
    assert [o["owner"] for o in data["owners"]] == ["Meta"]
    data = demo_client.get(URL, {"mw_min": 200, "country": "Testland"}).json()
    assert [s["name"] for s in data["sites"]] == ["B", "C"]


def test_area_searches_are_not_filtered(demo_client, demo_user, sites):
    AreaSearch.objects.create(user=demo_user, area=SQUARE, site_count=0, total_mw=0)
    days = demo_client.get(URL, {"mw_min": 100000}).json()["area_searches"]  # no site matches
    assert sum(d["count"] for d in days) == 1


def test_bad_filter_is_a_400(demo_client, sites):
    response = demo_client.get(URL, {"mw_min": "lots"})
    assert response.status_code == 400 and "mw_min" in response.json()


def test_users_are_split_and_each_counts_the_whole_site(demo_client, testland, make_dc):
    make_dc("A", 1, 1, power_mw=100, users="OpenAI, Anthropic")
    make_dc("B", 2, 2, power_mw=50, users="OpenAI")
    make_dc("C", 3, 3, power_mw=500, users="")
    assert demo_client.get(URL).json()["users"] == [
        {"user": "OpenAI", "site_count": 2, "total_mw": 150.0},
        {"user": "Anthropic", "site_count": 1, "total_mw": 100.0},
    ]


def test_computing_and_cost_per_mw_use_only_running_sites_with_a_value(demo_client, testland, make_dc):
    make_dc("A", 1, 1, owner="Meta", power_mw=100, capital_cost_busd=4.0, h100e=100_000)
    make_dc("B", 2, 2, owner="Meta", power_mw=100, capital_cost_busd=4.0, h100e=0)  # no chip figure
    make_dc("C", 3, 3, owner="Meta", power_mw=0, capital_cost_busd=0, h100e=50_000)  # not running
    make_dc("D", 4, 4, owner="Tiny", power_mw=0, capital_cost_busd=0, h100e=0)
    rows = {r["owner"]: r for r in demo_client.get(URL).json()["efficiency"]}
    assert rows["Meta"] == {"owner": "Meta", "musd_per_mw": 40.0, "h100e_per_mw": 1000.0}
    assert rows["Tiny"] == {"owner": "Tiny", "musd_per_mw": None, "h100e_per_mw": None}


def test_hubs_join_chains_of_sites_within_50_km(demo_client, testland, make_dc):
    # 0.4 degrees of longitude on the equator is ~44.5 km: A-B and B-C are
    # within 50 km, A-C is not, but all three are one hub (single linkage).
    make_dc("A", 1.0, 1.0, power_mw=100)
    make_dc("B", 1.4, 1.0, power_mw=300)
    make_dc("C", 1.8, 1.0, power_mw=50)
    make_dc("D", 5.0, 5.0, power_mw=900)  # alone: not a hub
    assert demo_client.get(URL).json()["hubs"] == [
        {"largest_site": "B", "country": "Testland", "site_count": 3, "total_mw": 450.0, "sites": ["B", "A", "C"]},
    ]


def test_hub_distance_is_in_kilometres_not_degrees(demo_client, db, make_dc):
    # 0.8 degrees of longitude: ~44 km at 60° north, ~89 km on the equator.
    # Degrees would treat both pairs the same; the spheroid does not.
    make_dc("North A", 10.0, 60.0)
    make_dc("North B", 10.8, 60.0)
    make_dc("Equator A", 10.0, 0.0)
    make_dc("Equator B", 10.8, 0.0)
    hubs = demo_client.get(URL).json()["hubs"]
    assert [sorted(h["sites"]) for h in hubs] == [["North A", "North B"]]


def test_hubs_follow_the_filters(demo_client, testland, make_dc):
    make_dc("A", 1.0, 1.0, owner="Meta")
    make_dc("B", 1.2, 1.0, owner="Google")
    assert demo_client.get(URL).json()["hubs"][0]["site_count"] == 2
    assert demo_client.get(URL, {"owner": "Meta"}).json()["hubs"] == []
