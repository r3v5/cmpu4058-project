# Architecture

The app runs as four Docker containers on one private network. Nginx is the
only entry point for the web app; Django, gunicorn and PostGIS are not
reachable from the host.

## Components and network

```mermaid
flowchart LR
    subgraph host["Host machine"]
        browser["Browser<br/>Bootstrap 5 + Leaflet<br/>static/js/*.js"]
    end

    subgraph internet["Internet"]
        osm["OpenStreetMap<br/>tile servers"]
        cdn["jsDelivr / unpkg<br/>Bootstrap, Leaflet,<br/>markercluster, Leaflet.draw,<br/>Chart.js (SRI pinned)"]
        xweather["XWeather API<br/>conditions/closest"]
    end

    subgraph frontend["Docker network frontend"]
        nginx["nginx<br/>nginx:1.27-alpine + config<br/>+ collected static files<br/>port 80 (published)"]
        web["web<br/>gunicorn, 3 workers<br/>Django 5.2 + DRF<br/>port 8000 (internal)<br/>also on backend"]
        pgadmin["pgadmin<br/>dpage/pgadmin4:9<br/>port 5050 (published)<br/>also on backend"]
    end

    subgraph backend["Docker network backend (internal: no outside route)"]
        db[("db<br/>postgis/postgis:16-3.4<br/>port 5432")]
    end

    pgdata[["volume: pgdata"]]
    pgadmindata[["volume: pgadmin_data"]]

    browser -- "HTTP :80<br/>pages, /api/, /static/" --> nginx
    browser -- "map tiles" --> osm
    browser -- "CSS / JS" --> cdn
    nginx -- "proxy_pass<br/>X-Forwarded-*" --> web
    web -- "SQL (psycopg 3)<br/>GeoDjango ORM" --> db
    web -- "HTTPS, keys server-side<br/>cached 10 min per site<br/>(table django_cache)" --> xweather
    db --- pgdata
    browser -- "HTTP :5050" --> pgadmin
    pgadmin -- "SQL" --> db
    pgadmin --- pgadmindata
```

| Container | Image | Host port | Role |
|---|---|---|---|
| `nginx` | `Dockerfile` target `nginx` (nginx:1.27-alpine) | 80 | Reverse proxy. Serves `/static/` from files baked into its image (cached 7 days, gzip), proxies everything else to gunicorn, sets security headers, hides its version. |
| `web` | `Dockerfile` target `web` (python:3.12-slim + GDAL/GEOS/PROJ) | none (`expose 8000`) | Django app under gunicorn, running as the non-root user `app`. |
| `db` | `postgis/postgis:16-3.4` | none | PostgreSQL 16 with PostGIS 3.4. Healthcheck with `pg_isready`. |
| `pgadmin` | `dpage/pgadmin4:9` | 5050 | Database admin UI. The server "AI Data Center Map DB" is pre-registered by `pgadmin/servers.json`. |

Networks: `frontend` carries browser traffic (nginx, web, pgadmin).
`backend` is `internal: true`, so it has no route outside Docker and no
published ports; only `web` and `pgadmin` join it to reach `db`. Nginx is
not on `backend` and cannot reach the database.

Start order: `db` becomes healthy, then `web` and `pgadmin` start. `web` is
healthy when `/health/ready/` answers 200 (Compose healthcheck), and only
then `nginx` starts. Nginx has its own healthcheck that fetches the login
page through the whole chain.

Volumes keep data across restarts: `pgdata` (database) and `pgadmin_data`
(pgAdmin settings).

## Images

One multi-stage `Dockerfile` builds both application images:

- `web` runs `collectstatic` during the build, so the hashed file names in
  `staticfiles.json` always match the code in the same image. The settings
  need a secret key and database names to load; that build step gets
  placeholder values that are not kept in the image.
- `nginx` copies `nginx/default.conf.template` and the collected files from
  the `web` stage. At start-up the nginx image fills two variables into
  the config, so the same image works locally and in the cloud:
  - `UPSTREAM_HOST` (default `web:8000`): Django's address. Nginx sends it
    as `Host`, because a cloud internal ingress routes by Host. The host the
    browser used goes in `X-Forwarded-Host`; Django reads it
    (`USE_X_FORWARDED_HOST`) and checks it against `ALLOWED_HOSTS`.
  - `FORWARDED_PROTO` (default `$scheme`): the value of
    `X-Forwarded-Proto`. Django trusts that header
    (`SECURE_PROXY_SSL_HEADER`), so locally Nginx overwrites any value a
    client sends. Behind a TLS edge that sets the header itself, it is
    `$http_x_forwarded_proto`, so Django sees HTTPS.

Code, static files and proxy config are versioned together; no shared
volume is needed between the two containers.

All settings come from `.env` (see `.env.example`): database credentials,
`DJANGO_SECRET_KEY`, `DJANGO_DEBUG`, allowed hosts, CSRF origins, the pgAdmin
login and the two test-account passwords.

## Start-up of the `web` container

`entrypoint.sh` waits for PostGIS, then starts gunicorn. The release steps
(migrate to seed_users) live in `release.sh`, because migrations are a
deliberate release operation, not something every web replica does on
start-up. The entrypoint runs `release.sh` only when `RUN_RELEASE=true`:
local Compose sets it, so one `docker compose up` gives a working stack; in
the cloud the release runs once as a separate job. Every release step is
idempotent, so a restart never duplicates data.

```mermaid
flowchart TD
    a["Wait for PostGIS<br/>(up to 30 tries)"] --> r{"RUN_RELEASE=true?"}
    r -- no --> g
    r -- yes --> b["migrate"]
    b --> c["createcachetable<br/>django_cache, for weather"]
    c --> d["load_countries<br/>Natural Earth polygons,<br/>skipped if loaded"]
    d --> e["import_datacenters --if-empty<br/>96 sites from the CSV,<br/>skipped if any exist"]
    e --> f["seed_users<br/>Editor group; admin, editor, demo,<br/>accounts skipped if they exist"]
    f --> g["exec gunicorn"]
```

Geocoding (`geocode_datacenters`) is not part of start-up. It ran once
during development against Nominatim, and its output
`data/datacenters_geocoded.csv` is committed, so start-up needs no network
access to a geocoder.

## Code layers (MVC)

```mermaid
flowchart TB
    subgraph browser["Browser"]
        html["map.html, analytics.html<br/>server-rendered"]
        js["static/js/ (core, map, filters,<br/>nearby, area, layers, ui, editor,<br/>analytics)<br/>fetch + Leaflet, Chart.js"]
    end

    subgraph django["Django · ai_datacenters app"]
        urls["urls.py<br/>routing"]
        views["views.py<br/>MapView, AnalyticsView,<br/>SignupView (pages)"]
        api["api.py<br/>DataCenterViewSet,<br/>AreaSearchViewSet,<br/>country_at, country_stats,<br/>filter_options, stats (REST)"]
        perms["permissions.py<br/>ReadOrModelPermissions"]
        filters["filters.py<br/>DataCenterFilter, BBoxField"]
        ser["serializers.py<br/>GeoJSON features,<br/>query-parameter checks"]
        stats["stats.py<br/>totals, by owner, country, user,<br/>per-MW figures, hubs, cost vs power,<br/>searches per day"]
        spatial["spatial.py<br/>nearest, within, buffer,<br/>containment, drawn areas, bbox,<br/>country stats, nearest links, hubs"]
        models["models.py<br/>Country, DataCenter"]
        admin["admin.py<br/>GISModelAdmin (CRUD)"]
    end

    db[("PostGIS")]

    html --> urls
    js -- "JSON / GeoJSON" --> urls
    urls --> views
    urls --> api
    api --> perms
    api --> filters
    api --> ser
    api --> spatial
    views --> models
    filters --> spatial
    spatial --> models
    api --> stats
    stats --> spatial
    stats --> models
    admin --> models
    models --> db
```

| MVC role | Django files |
|---|---|
| Model | `models.py` (fields, validators, `save()`/`delete()` that keep the derived country and nearest-site line correct), `spatial.py` (the spatial queries), `stats.py` (the totals for the analytics page) |
| View (presentation) | `templates/` (HTML), `serializers.py` (GeoJSON representation), `static/` (CSS, JS) |
| Controller | `views.py` (pages), `api.py` (REST endpoints), `urls.py` (routing), `filters.py` and `permissions.py` |

## Security

| Area | Measure |
|---|---|
| Exposure | Only Nginx (80) and pgAdmin (5050) are published. Django is reachable only through Nginx; PostGIS only on the internal `backend` network. |
| Secrets | All in `.env`, which is git-ignored. `.env.example` holds placeholders only. pgAdmin's `servers.json` stores no password. |
| Django | `DEBUG=False` by default, explicit `ALLOWED_HOSTS` and `CSRF_TRUSTED_ORIGINS`, `HttpOnly` + `SameSite=Lax` cookies (`Secure` too when `DJANGO_SECURE_COOKIES=True`, i.e. behind HTTPS, which also turns on HSTS), CSRF on every form and on API writes, password validators on sign-up. |
| CORS | `django-cors-headers`, limited to `/api/`. Only origins in `CORS_ALLOWED_ORIGINS` (e.g. the iOS app's `app://localhost`) get CORS headers; credentials are not allowed, so cross-origin clients must use a token. |
| API | Every endpoint needs a login. Both methods are enabled: the session cookie (browser) and `Authorization: Token` (API clients). Writes need the Django model permission (`ReadOrModelPermissions`): add and change for the Editor group, delete only for the admin. The Edit tab is only on the page for accounts with those permissions, but the API checks them on every request. Unknown and derived fields (country, nearest site) are rejected, not ignored. Query parameters are validated (400 with field errors). Text from the data is inserted with `textContent` in the browser, never as HTML. |
| Headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `server_tokens off`. |
| Containers | gunicorn runs as an unprivileged user; request bodies are capped at 2 MB. |
| Front-end assets | CDN files are pinned to exact versions with Subresource Integrity hashes. |
