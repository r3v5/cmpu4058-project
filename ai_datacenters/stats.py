"""Totals for the analytics page, computed in the database with the ORM.

Most functions are one GROUP BY query (``values()`` then ``annotate()``),
so the numbers always match the current data, including edits made on the
map. Each takes the sites to count, so the page can use the same filters
as the map (owner, country, MW, ...).
"""

from collections import defaultdict
from datetime import timedelta

from django.db.models import Count, F, Q, QuerySet, Sum
from django.db.models.functions import TruncDate
from django.utils import timezone

from . import spatial
from .models import AreaSearch, DataCenter

TOP = 10
SEARCH_DAYS = 30


def totals(sites: QuerySet[DataCenter]):
    """Headline numbers."""
    result = sites.aggregate(
        site_count=Count("id"),
        total_mw=Sum("power_mw", default=0.0),
        total_cost_busd=Sum("capital_cost_busd", default=0.0),
        total_h100e=Sum("h100e", default=0.0),
        country_count=Count("country", distinct=True),
        owner_count=Count("owner", distinct=True),
    )
    result["operational_count"] = sites.filter(power_mw__gt=0).count()
    return result


def by_owner(sites: QuerySet[DataCenter]):
    """The 10 owners with the most IT power, largest first."""
    return list(
        sites.values("owner")
        .annotate(site_count=Count("id"), total_mw=Sum("power_mw"))
        .order_by("-total_mw", "owner")[:TOP]
    )


def by_country(sites: QuerySet[DataCenter]):
    """Every country with a site, by IT power. The country is the polygon
    that contains the site (set in DataCenter.save())."""
    return list(
        sites.filter(country__isnull=False)
        .values(country_name=F("country__name"))
        .annotate(site_count=Count("id"), total_mw=Sum("power_mw"))
        .order_by("-total_mw", "country_name")
    )


def cost_vs_power(sites: QuerySet[DataCenter]):
    """One point per running site with a known cost."""
    return list(
        sites.filter(power_mw__gt=0, capital_cost_busd__gt=0)
        .values("id", "name", "owner", "power_mw", "capital_cost_busd")
        .order_by("name")
    )


def area_searches_per_day(days=SEARCH_DAYS):
    """Area searches by all users per day, oldest first, with 0 for days
    without one, so the time axis has no gaps. Counts only: no user and no
    area is shown. Not filtered: a search is not tied to one owner or
    country."""
    today = timezone.localdate()
    first = today - timedelta(days=days - 1)
    counts = dict(
        AreaSearch.objects.filter(created_at__date__gte=first)
        .annotate(day=TruncDate("created_at"))
        .values("day")
        .annotate(count=Count("id"))
        .values_list("day", "count")
    )
    return [
        {"date": day.isoformat(), "count": counts.get(day, 0)}
        for day in (first + timedelta(days=n) for n in range(days))
    ]


def by_user(sites: QuerySet[DataCenter]):
    """The 10 organisations that use the most IT power, largest first.

    ``users`` is a comma-separated text field, so it is split here. A site
    used by two organisations counts in full for both: the data does not
    say how a site is shared. Sites without users are left out.
    """
    per_user = defaultdict(lambda: {"site_count": 0, "total_mw": 0.0})
    for users, mw in sites.exclude(users="").values_list("users", "power_mw"):
        for name in {part.strip() for part in users.split(",")} - {""}:
            per_user[name]["site_count"] += 1
            per_user[name]["total_mw"] += mw
    rows = [{"user": name, **values} for name, values in per_user.items()]
    return sorted(rows, key=lambda row: (-row["total_mw"], row["user"]))[:TOP]


def efficiency_by_owner(sites: QuerySet[DataCenter]):
    """Capital cost per MW and H100 equivalents per MW of each owner.

    Only running sites count, and only sites with a value for the measure:
    a site that is not built yet has 0 MW, and some sites have no cost or
    no H100e figure. Owners without such a site get null for that measure.
    """
    cost_sites = Q(power_mw__gt=0, capital_cost_busd__gt=0)
    chip_sites = Q(power_mw__gt=0, h100e__gt=0)
    rows = (
        sites.values("owner")
        .annotate(
            # Names unlike the fields: Q(h100e__gt=0) would otherwise
            # refer to the sum instead of the column.
            cost_total=Sum("capital_cost_busd", filter=cost_sites),
            cost_mw=Sum("power_mw", filter=cost_sites),
            chip_total=Sum("h100e", filter=chip_sites),
            chip_mw=Sum("power_mw", filter=chip_sites),
        )
        .order_by("owner")
    )
    return [
        {
            "owner": row["owner"],
            # $ billion per MW = $ million per MW / 1000
            "musd_per_mw": row["cost_total"] * 1000 / row["cost_mw"] if row["cost_mw"] else None,
            "h100e_per_mw": row["chip_total"] / row["chip_mw"] if row["chip_mw"] else None,
        }
        for row in rows
    ]


def hubs(sites: QuerySet[DataCenter]):
    """The 10 biggest hubs: sites within 50 km of each other (spatial.py)."""
    return [
        {
            "largest_site": group[0].name,
            "country": group[0].country.name if group[0].country else None,
            "site_count": len(group),
            "total_mw": sum(site.power_mw for site in group),
            "sites": [site.name for site in group],
        }
        for group in spatial.site_hubs(sites)[:TOP]
    ]
