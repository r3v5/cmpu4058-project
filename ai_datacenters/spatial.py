"""Spatial queries, written with the GeoDjango ORM as in the labs."""

from django.contrib.gis.db.models import PointField, PolygonField
from django.contrib.postgres.expressions import ArraySubquery
from django.contrib.gis.db.models.functions import Area, Distance, GeoFunc, Transform
from django.contrib.gis.gdal import OGRGeometry, SpatialReference
from django.contrib.gis.geos import LineString, Point, Polygon
from django.contrib.gis.measure import D
from django.db.models import (
    BooleanField, Case, Count, Expression, F, Field, FloatField, Func, IntegerField, OuterRef, Q, QuerySet, Subquery,
    Sum, When,
)
from django.db.models.functions import Cast, Coalesce

from .models import AreaSearch, Country, DataCenter

# (min_lon, min_lat, max_lon, max_lat)
BBox = tuple[float, float, float, float]


def recompute_nearest_links():
    """Store, for every site, a line to its closest other site and its length.

    ``Distance`` on a longitude/latitude field measures metres on the Earth's
    surface, so "closest" is a true ground distance, not a difference in
    degrees. ``spheroid=True`` uses the WGS 84 ellipsoid (ST_DistanceSpheroid)
    instead of a perfect sphere, which is accurate to well under 1%.

    Rows are written with ``QuerySet.update()``, which does not call
    ``DataCenter.save()``, so this cannot recurse. The dataset is ~100 rows,
    so recomputing every site is cheap.
    """
    for site in DataCenter.objects.all():
        nearest = (
            DataCenter.objects.exclude(pk=site.pk)
            .annotate(distance=Distance("location", site.location, spheroid=True))
            .order_by("distance")
            .first()
        )
        if nearest is None:
            link, km = None, None
        else:
            link = LineString(site.location, nearest.location, srid=4326)
            km = nearest.distance.km
        DataCenter.objects.filter(pk=site.pk).update(nearest_link=link, nearest_km=km)


def nearest_datacenters(point: Point, n: int, sites: QuerySet[DataCenter] | None = None):
    """Nearest neighbours: the n sites closest to a point, closest first.

    ``sites`` limits the search (e.g. to the filtered list); default all.
    """
    sites = DataCenter.objects.all() if sites is None else sites
    return (
        sites.select_related("country")
        .annotate(distance=Distance("location", point, spheroid=True))
        .order_by("distance")[:n]
    )


def datacenters_within(point: Point, km: float, sites: QuerySet[DataCenter] | None = None):
    """Radius search: sites within km of a point, closest first.

    Two steps. First the boxes around the search circle (``in_bbox``), which
    the GiST index on location answers without reading every row. Then the
    exact distance on the ellipsoid, which PostGIS computes only for the
    sites inside the boxes. ``sites`` limits the search; default all.
    """
    sites = DataCenter.objects.all() if sites is None else sites
    in_boxes = Q()
    for box in _circle_boxes(point, km):
        in_boxes |= Q(location__within=Polygon.from_bbox(box))
    return (
        sites.select_related("country")
        .filter(in_boxes)
        .filter(location__distance_lte=(point, D(km=km), "spheroid"))
        .annotate(distance=Distance("location", point, spheroid=True))
        .order_by("distance")
    )


def in_bbox(queryset: QuerySet[DataCenter], bbox: BBox):
    """Bounding box: sites inside a (min_lon, min_lat, max_lon, max_lat) box.

    Polygon.from_bbox + __within. The GiST index on
    location makes this a fast index lookup, which is what the map needs to
    show only the sites in the current view.
    """
    return queryset.filter(location__within=Polygon.from_bbox(bbox))


def _circle_boxes(point: Point, km: float):
    """Bounding boxes that together cover the circle of radius km.

    Taken from the buffer polygon, drawn 0.1% larger: its straight edges
    cut slightly inside the true circle (by 0.03% of the radius), and a site
    there must not be missed. A circle crossing the date line has
    longitudes beyond ±180, so its box is split into one box on each side.
    """
    min_x, min_y, max_x, max_y = buffer_polygon(point, km * 1.001).extent
    boxes = [(max(min_x, -180), min_y, min(max_x, 180), max_y)]
    if min_x < -180:
        boxes.append((min_x + 360, min_y, 180, max_y))
    if max_x > 180:
        boxes.append((-180, min_y, max_x - 360, max_y))
    return boxes


def buffer_polygon(point: Point, km: float):
    """Buffer: a circle of radius km around a point, as a lon/lat Polygon.

    Buffering in degrees would give an oval that is wrong away from the
    equator, so the circle is drawn in metres in an azimuthal equidistant
    projection centred on the point, then converted back to lon/lat.

    Two cases need care after the conversion:
    - Near the date line, longitudes jump from 180 to -180. They are
      unwrapped (shifted by 360) so the ring stays continuous around the
      point; Leaflet draws longitudes beyond ±180 next to the date line.
    - A circle around a pole cannot close in lon/lat: the unwrapped ring
      ends 360 degrees from where it starts. It becomes a polar cap from
      -180 to 180, closed along the pole.
    """
    local = SpatialReference(f"+proj=aeqd +lat_0={point.y} +lon_0={point.x} +datum=WGS84 +units=m")
    circle = OGRGeometry(Point(0, 0).buffer(km * 1000, quadsegs=32).wkt, srs=local)
    circle.transform(SpatialReference(4326))

    ring = []
    previous_x = point.x
    for x, y in circle.geos.coords[0]:
        x += 360 * round((previous_x - x) / 360)
        ring.append((x, y))
        previous_x = x
    if abs(ring[-1][0] - ring[0][0]) > 180:
        ring = _polar_cap(ring[:-1], pole=90 if point.y > 0 else -90)
    return Polygon(ring, srid=4326)


def _polar_cap(vertices: list[tuple[float, float]], pole: float):
    """Turn a ring that winds around a pole into a closed lon/lat polygon."""
    edge = sorted(((x + 180) % 360 - 180, y) for x, y in vertices)
    # Latitude where the ring crosses the date line, between the last and
    # the first vertex.
    (last_x, last_y), (first_x, first_y) = edge[-1], edge[0]
    t = (180 - last_x) / (first_x + 360 - last_x)
    seam_y = last_y + t * (first_y - last_y)
    return [(-180, seam_y), *edge, (180, seam_y), (180, pole), (-180, pole), (-180, seam_y)]


def country_at(point: Point):
    """Containment: the country polygon containing a point, or None."""
    return Country.objects.filter(geom__contains=point).first()


def datacenters_in(country: Country, sites: QuerySet[DataCenter] | None = None):
    """Containment: sites located inside a country polygon."""
    sites = DataCenter.objects.all() if sites is None else sites
    return sites.select_related("country").filter(location__within=country.geom)


def _sites_inside(expression: Expression, output_field: Field):
    """A subquery aggregating the sites inside the outer country's polygon.

    ``Func`` rather than ``Count``/``Sum`` so Django does not add GROUP BY:
    the subquery returns one row per country.
    """
    sites = DataCenter.objects.filter(location__within=OuterRef("geom")).order_by()
    return Subquery(sites.annotate(value=expression).values("value"), output_field=output_field)


def country_stats():
    """Spatial join + aggregate: totals per country, by point-in-polygon.

    Joins on geometry (location within geom), not on the country foreign
    key, so the result comes straight from the spatial relationship.
    """
    count = Func(F("id"), function="COUNT")
    total_mw = Coalesce(Func(F("power_mw"), function="SUM"), 0.0, output_field=FloatField())
    total_cost = Coalesce(Func(F("capital_cost_busd"), function="SUM"), 0.0, output_field=FloatField())
    return (
        Country.objects.annotate(
            site_count=_sites_inside(count, IntegerField()),
            total_mw=_sites_inside(total_mw, FloatField()),
            total_cost_busd=_sites_inside(total_cost, FloatField()),
        )
        .filter(site_count__gt=0)
        .order_by("-total_mw")
    )


def site_totals(sites: QuerySet[DataCenter]):
    """Count, MW and cost of a queryset of sites."""
    return sites.aggregate(
        site_count=Count("id"),
        total_mw=Coalesce(Sum("power_mw"), 0.0),
        total_cost_busd=Coalesce(Sum("capital_cost_busd"), 0.0),
    )


def datacenters_in_area(area: Polygon, sites: QuerySet[DataCenter] | None = None):
    """Containment: sites inside a polygon drawn on the map, largest first.

    ``location__within`` is ST_Within, answered with the GiST index on
    location. ``sites`` limits the search; default all.
    """
    sites = DataCenter.objects.all() if sites is None else sites
    return sites.select_related("country").filter(location__within=area).order_by("-power_mw", "name")


class GeographyBuffer(GeoFunc):
    """ST_Buffer on a geography: grows a shape by a distance in metres.

    Django has no Buffer function, so this declares one, like Django's own
    GIS functions: the ORM writes ST_Buffer(<geography>, <metres>) with both
    values passed as parameters, never pasted into the SQL.

    On a geography the distance is metres on the Earth. PostGIS draws the
    buffer in a projection that suits the shape's size and place, then
    converts it back. ``buffer_polygon`` (the radius search circle) does the
    same in Python with GDAL, because it also handles circles that cross the
    date line or cover a pole, which a drawn area cannot do.
    """

    function = "ST_Buffer"
    output_field = PolygonField(srid=4326, geography=True)


def with_search_area(searches: QuerySet[AreaSearch]):
    """Adds ``search_area``: the drawn area grown by its ``margin_km``.

    With no margin it is the area itself (ST_Buffer by 0 m would still
    reproject and slightly move the corners).
    """
    geography = PolygonField(srid=4326, geography=True)
    grown = Cast(GeographyBuffer(Cast("area", geography), F("margin_km") * 1000), PolygonField(srid=4326))
    return searches.annotate(
        search_area=Case(When(margin_km=0, then=F("area")), default=grown, output_field=PolygonField(srid=4326))
    )


class Segmentize(GeoFunc):
    """ST_Segmentize: adds corners so no edge is longer than the given length
    (in degrees on a lon/lat geometry). Declared like GeographyBuffer."""

    function = "ST_Segmentize"
    output_field = PolygonField(srid=4326)


# WGS 84 / NSIDC EASE-Grid 2.0 Global: a cylindrical equal-area projection
# on the WGS 84 ellipsoid, so square metres in it are true square metres.
EQUAL_AREA_SRID = 6933


def with_area_km2(searches: QuerySet[AreaSearch]):
    """Adds ``area_size``: the size of each search area on the ellipsoid.

    ST_Area on a lon/lat geometry returns square degrees, which shrink
    towards the poles. A geography is no answer either: it joins corners
    with great circles, where the map draws rectangle edges along the
    parallels, and it reads an area larger than half the Earth (the whole
    world in view) as the small side. So the area is measured as drawn: the
    edges get a corner every degree, then the shape is projected to an
    equal-area projection (``area_size.sq_km`` for km²).
    """
    projected = Transform(Segmentize("area", 1.0), EQUAL_AREA_SRID)
    return searches.annotate(area_size=Area(projected))


class GeographyDWithin(Func):
    """ST_DWithin on two geographies: true when they are within a distance
    in metres, measured on the spheroid. Declared like GeographyBuffer: the
    ORM writes the SQL and passes the distance as a parameter."""

    function = "ST_DWithin"
    output_field = BooleanField()


HUB_KM = 50


def site_hubs(sites: QuerySet[DataCenter], km: float = HUB_KM):
    """Hubs: groups of sites where each site is within ``km`` of another
    site of the group (single-linkage clustering).

    PostGIS finds the pairs: one query gives every site the ids of the sites
    within ``km`` (ST_DWithin on geography, so true metres anywhere on
    Earth). ST_ClusterDBSCAN would do the grouping in SQL, but only in the
    units of the geometry, degrees here, and a degree of longitude shrinks
    from 111 km at the equator to 56 km at 60° north. Python then joins the
    pairs into groups (union-find). Returns the groups of two or more sites,
    largest first by total MW, each as a list of sites largest first.
    """
    geography = PointField(srid=4326, geography=True)
    within = GeographyDWithin(
        Cast("location", geography), Cast(OuterRef("location"), geography), km * 1000
    )
    rows = sites.select_related("country").annotate(
        neighbours=ArraySubquery(sites.filter(within).exclude(pk=OuterRef("pk")).values("pk"))
    )
    by_id = {site.pk: site for site in rows}

    parent = {pk: pk for pk in by_id}

    def root(pk):
        while parent[pk] != pk:
            parent[pk] = parent[parent[pk]]
            pk = parent[pk]
        return pk

    for site in by_id.values():
        for other in site.neighbours:
            if other in parent:
                parent[root(other)] = root(site.pk)

    groups = {}
    for pk in by_id:
        groups.setdefault(root(pk), []).append(by_id[pk])
    hubs = [
        sorted(group, key=lambda s: (-s.power_mw, s.name)) for group in groups.values() if len(group) > 1
    ]
    return sorted(hubs, key=lambda group: (-sum(s.power_mw for s in group), group[0].name))
