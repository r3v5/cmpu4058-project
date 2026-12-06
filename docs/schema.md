# Database schema

PostgreSQL 16 with PostGIS 3.4. The schema is created by the Django
migrations in `ai_datacenters/migrations/` (`0001_initial`,
`0002_datacenter_h100e`, `0003_areasearch`, `0004_areasearch_margin_km`). Every geometry is stored as `geometry` with SRID
4326 (longitude/latitude on WGS 84). Distances are measured on the
ellipsoid at query time, so they are true ground distances in metres.

## Entity-relationship diagram

```mermaid
erDiagram
    ai_datacenters_country ||--o{ ai_datacenters_datacenter : "contains (country_id)"
    auth_user ||--o| authtoken_token : "has API token"
    auth_user ||--o{ ai_datacenters_areasearch : "drew (user_id)"

    ai_datacenters_country {
        bigint id PK
        varchar(100) name UK "Natural Earth NAME_LONG"
        varchar(3) iso_a3 "Natural Earth ADM0_A3"
        geometry geom "MultiPolygon, 4326, GiST"
    }

    ai_datacenters_datacenter {
        bigint id PK
        varchar(200) name UK
        varchar(100) owner "B-tree index"
        text users
        bigint country_id FK "nullable, set in save()"
        float power_mw ">= 0"
        float capital_cost_busd ">= 0"
        float h100e ">= 0"
        varchar(300) address
        geometry location "Point, 4326, GiST"
        varchar(10) geocode_precision "address, postcode, city, manual"
        geometry nearest_link "LineString, 4326, GiST, derived"
        float nearest_km "derived"
        timestamptz created_at
        timestamptz updated_at
    }

    ai_datacenters_areasearch {
        bigint id PK
        int user_id FK "ON DELETE CASCADE"
        geometry area "Polygon, 4326, GiST"
        float margin_km "0 to 500"
        int site_count ">= 0, at search time"
        float total_mw "at search time"
        timestamptz created_at
    }

    auth_user {
        int id PK
        varchar username UK
        varchar password "PBKDF2 hash"
        bool is_superuser "all permissions"
    }

    authtoken_token {
        varchar key PK
        int user_id FK
    }
```

`auth_user` and `authtoken_token` are Django's own tables (`django.contrib.auth`
and DRF's `rest_framework.authtoken`). Who may add, change and delete data
centers is decided by Django's model permissions (`auth_permission`,
`auth_group`): the Editor group has `add_datacenter` and `change_datacenter`,
and the admin, a superuser, has every permission. A token is deleted when its
user signs out of the app (`POST /api/token/revoke/`).

## Geometry types

| Type | Column | Stored or computed | Used for |
|---|---|---|---|
| Point | `datacenter.location` | Stored | Site position: markers, every distance query |
| LineString | `datacenter.nearest_link` | Stored (derived) | Line to the closest other site ("Cluster links" layer) |
| LineString | `link` in nearest results | Computed per request | Dashed line from the chosen point to each nearest site |
| MultiPolygon | `country.geom` | Stored | Containment, the spatial join, the choropleth |
| Polygon | `buffer` in radius results | Computed per request | The search circle drawn on the map |
| Polygon | `areasearch.area` | Stored | An area drawn on the map; its sites by containment |
| Polygon | `?bbox=` envelope | Computed per request | "Only sites in map view" |

## Tables

### `ai_datacenters_country`

Country borders from Natural Earth admin 0, 1:50m (242 rows), loaded by
`load_countries` from `data/countries.geojson`.

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | `bigint` | no | Primary key |
| `name` | `varchar(100)` | no | Unique. Natural Earth `NAME_LONG`, e.g. "United States" |
| `iso_a3` | `varchar(3)` | no | Natural Earth `ADM0_A3` (its `ISO_A3` is `-99` for some countries, e.g. Norway) |
| `geom` | `geometry(MultiPolygon, 4326)` | no | Border; single polygons are stored as one-part multipolygons |

### `ai_datacenters_datacenter`

96 AI data centers from the Epoch AI dataset, loaded by `import_datacenters`
from `data/datacenters_geocoded.csv`. Admin and API edits change this table.

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | `bigint` | no | Primary key |
| `name` | `varchar(200)` | no | Unique. The importer updates by name, so a second import changes nothing |
| `owner` | `varchar(100)` | no | B-tree index (filtered on often). Empty owners become "Unknown" |
| `users` | `text` | no | Comma-separated organisations using the site; may be empty |
| `country_id` | `bigint` | yes | FK to `country`, `ON DELETE SET NULL`. Set in `DataCenter.save()` from the polygon that contains `location`, so it always matches the point. Read-only in the admin |
| `power_mw` | `double precision` | no | IT power in MW, validated `>= 0`. 0 = not yet operational |
| `capital_cost_busd` | `double precision` | no | Capital cost, billions of 2025 US dollars, `>= 0` |
| `h100e` | `double precision` | no | Computing power in Nvidia H100 equivalents, `>= 0`, default 0 |
| `address` | `varchar(300)` | no | Address as given by Epoch AI; may be empty |
| `location` | `geometry(Point, 4326)` | no | Validated: longitude within ±180, latitude within ±90 |
| `geocode_precision` | `varchar(10)` | no | How the point was found: `address` (51), `postcode` (1), `city` (27), `manual` (17) |
| `nearest_link` | `geometry(LineString, 4326)` | yes | Line from this site to the closest other site. NULL when it is the only site |
| `nearest_km` | `double precision` | yes | Length of `nearest_link` in km on the WGS 84 ellipsoid |
| `created_at`, `updated_at` | `timestamptz` | no | Set by Django |

### `ai_datacenters_areasearch`

One row per area search (a shape drawn on the map, or the map view used as
an area), so each user can list and redraw their recent searches. Created
by `POST /api/area-searches/`; users only ever see their own rows.

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | `bigint` | no | Primary key |
| `user_id` | `integer` | no | FK to `auth_user`, `ON DELETE CASCADE` |
| `area` | `geometry(Polygon, 4326)` | no | Validated by `AreaQuerySerializer`: a valid polygon (edges do not cross), no holes, 3–200 corners, all within ±180 / ±90 |
| `margin_km` | `double precision` | no | Also include sites within this distance of the area, 0–500, default 0 (`0004_areasearch_margin_km`) |
| `site_count` | `integer` | no | Sites found when the search ran (with the search box and filters active then), `>= 0` |
| `total_mw` | `double precision` | no | Their total IT power then |
| `created_at` | `timestamptz` | no | Set by Django; rows are listed newest first |

The size of the area is not stored: `spatial.with_area_km2()` measures it
when it is read: `ST_Segmentize` adds a corner every degree, so the edges
follow the parallels as drawn on the map, then `ST_Transform` to EPSG:6933
(EASE-Grid 2.0, equal-area on WGS 84) and `ST_Area` in square metres. A
`geography` would join the corners with great circles and read an area
larger than half the Earth (the whole world in view) as the small side.

**Derived columns.** `nearest_link` and `nearest_km` are rewritten for every
site by `spatial.recompute_nearest_links()` after each `save()` and
`delete()`, because moving or removing one site can change another site's
nearest neighbour. The admin's bulk "Delete selected" skips the model's
`delete()`, so `DataCenterAdmin.delete_queryset()` calls the recompute too.
The recompute writes with `QuerySet.update()`, which does not call `save()`,
so it cannot recurse.

**Validation.** Model validators (`MinValueValidator(0)`, the coordinate
range in `clean()`) apply in the admin. The API serializer repeats the
coordinate check, and DRF applies the model validators, so bad values return
400 instead of being stored.

## Indexes

Django creates a GiST index on every geometry column. PostGIS adds a
bounding-box test (`@`, `~`) to `ST_Within` and `ST_Contains`, and the GiST
index answers that test, so these queries use it:

- **Radius search**: first the boxes around the search circle
  (`ST_Within(location, box)`, via the index), then the exact ellipsoid
  distance (`ST_DistanceSpheroid`) only for the sites inside the boxes. The
  box comes from the buffer circle drawn 0.1% larger, and is split in two
  when the circle crosses the date line, so no site inside the radius is
  missed. Checked against the distance-only query on 1,224 searches
  (random points, the date line, both poles; 50–5000 km): identical results.
- **Bounding box, containment and the spatial join**: `ST_Within` /
  `ST_Contains`.
- **KNN** `ORDER BY location <-> point` (query 1 in the SQL file).

Two queries do not use it:

- **Nearest neighbours** orders every site by `ST_DistanceSpheroid`. The
  index-backed `<->` measures in degrees, which gives the wrong order far
  from the equator (a degree of longitude shrinks towards the poles). With
  96 rows the exact sort takes a few milliseconds.
- **Hubs, `ST_DWithin(location::geography, ...)`**: the cast to
  `geography` hides the column from the `geometry` index, so each site is
  compared with every other (96 × 96 pairs, a few milliseconds). An index
  on the expression `(location::geography)` would let it use an index on a
  larger table. `ST_ClusterDBSCAN` would group the sites in SQL, but only
  with a distance in degrees for these points, which is ~50 km on the
  equator and ~25 km of longitude at 60° north; the app groups the
  50 km pairs in Python instead (query 8 in the SQL file shows both).

On a table this small PostgreSQL often prefers a sequential scan even when
an index fits. Run `SET enable_seqscan = off;` before `EXPLAIN` to see the
index plan.

| Table | Index | Type | Column |
|---|---|---|---|
| `datacenter` | `ai_datacenters_datacenter_location_1759fc8e_id` | GiST | `location` |
| `datacenter` | `ai_datacenters_datacenter_nearest_link_1de433d2_id` | GiST | `nearest_link` |
| `country` | `ai_datacenters_country_geom_24ba1279_id` | GiST | `geom` |
| `datacenter` | `ai_datacenters_datacenter_owner_322ec9a3` (+ `_like`) | B-tree | `owner` |
| `datacenter` | `ai_datacenters_datacenter_country_id_dada1e5c` | B-tree | `country_id` |
| `datacenter` | `ai_datacenters_datacenter_name_key` | unique B-tree | `name` |
| `country` | `ai_datacenters_country_name_key` | unique B-tree | `name` |

List them in pgAdmin with the first query in
[`sql/spatial_queries.sql`](sql/spatial_queries.sql). `EXPLAIN` on the
bounding-box query there shows a `Bitmap Index Scan` on the `location`
index.

## Spatial queries

The app writes every query with the GeoDjango ORM (`ai_datacenters/spatial.py`).
[`sql/spatial_queries.sql`](sql/spatial_queries.sql) has the same queries
as plain SQL to run in pgAdmin.

| Query | Function | Endpoint | PostGIS |
|---|---|---|---|
| Nearest neighbours | `nearest_datacenters(point, n)` | `GET /api/datacenters/nearest/` | `ORDER BY ST_DistanceSpheroid ... LIMIT n`; a line from the point to each result |
| Radius search | `datacenters_within(point, km)` | `GET /api/datacenters/within/` | `ST_Within(location, box)` (index), then `ST_DistanceSpheroid(location, point) <= km × 1000` |
| Buffer | `buffer_polygon(point, km)` | `GET /api/datacenters/within/` | Circle in metres in an azimuthal equidistant projection (`ST_Transform` equivalent via GDAL), back to 4326 |
| Containment (point in country) | `country_at(point)` | `GET /api/countries/at/` | `ST_Contains(geom, point)` |
| Containment (sites in country) | `datacenters_in(country)` | `GET /api/countries/at/` | `ST_Within(location, geom)` |
| Spatial join + aggregate | `country_stats()` | `GET /api/countries/stats/` | Per-country subquery on `ST_Within`, `COUNT` / `SUM` |
| Containment (sites in a drawn area) | `datacenters_in_area(area)` | `POST /api/area-searches/`, `GET /api/area-searches/{id}/` | `ST_Within(location, area)` (GiST index) |
| Buffer (margin around a drawn area) | `with_search_area(searches)` with `GeographyBuffer` | `/api/area-searches/` with `km` | `ST_Buffer(area::geography, km × 1000)::geometry`, then `ST_Within(location, buffer)` |
| Area as drawn | `with_area_km2(searches)` | `/api/area-searches/` | `ST_Area(ST_Transform(ST_Segmentize(area, 1), 6933))`: m² on WGS 84 in an equal-area projection (on lon/lat `geometry` it would be square degrees) |
| Bounding box | `in_bbox(queryset, bbox)` | `GET /api/datacenters/?bbox=` | `ST_Within(location, envelope)` |
| Nearest other site (stored lines) | `recompute_nearest_links()` | after every save/delete | `ST_DistanceSpheroid` order, `ST_MakeLine`, `UPDATE` |

### PostGIS functions used

Each PostGIS function the app's SQL contains, taken from the queries Django
sends (captured with `CaptureQueriesContext`), and what it does here.

| PostGIS | Django (ORM) | Used by | Why this one |
|---|---|---|---|
| `ST_DistanceSpheroid` | `Distance(..., spheroid=True)`, `location__distance_lte=(..., "spheroid")` | nearest, radius search, nearest-site lines | Metres on the WGS 84 ellipsoid: correct anywhere on Earth, unlike degrees |
| `ST_Within` | `location__within=` | radius search (box step), bounding box, sites in a country, choropleth, drawn areas | Point-in-polygon; its bounding-box test uses the GiST index |
| `ST_Contains` | `geom__contains=` | country at a point, `DataCenter.save()` (country of a site) | Polygon-contains-point, from the country's side |
| `ST_Buffer` on `geography` | `GeographyBuffer` (a `GeoFunc` declared in `spatial.py`) | margin around a drawn area | Grows the shape by metres, not degrees |
| `ST_DWithin` on `geography` | `GeographyDWithin` (a `Func` declared in `spatial.py`) in an `ArraySubquery` | hubs on the analytics page | Pairs of sites within 50 km in metres on the spheroid; one query gives every site its neighbours |
| `ST_Area` after `ST_Segmentize` and `ST_Transform` to EPSG:6933 | `Area(Transform(Segmentize(area, 1.0), 6933))` | size of a drawn area | Square metres with the edges as drawn (along the parallels), also for areas larger than half the Earth; a `geography` uses great circles and the smaller side |
| `::geography` cast | `Cast(..., PolygonField(geography=True))`, `Cast(..., PointField(geography=True))` | the three rows above | Switches PostGIS to measuring on the Earth |
| GiST index | created by Django on every geometry column | every `ST_Within` / `ST_Contains` | Answers the bounding-box test without reading every row |

The radius search circle is the one buffer made outside the database:
`buffer_polygon()` builds it with GDAL in an azimuthal equidistant
projection, because the circle must also work across the date line and
around the poles, and the same polygon is sent back to draw on the map.
`sql/spatial_queries.sql` also shows the KNN operator `<->` and
`ST_MakeEnvelope`, which give the same results in plain SQL.
