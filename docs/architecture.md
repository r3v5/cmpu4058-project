# Architecture

Locally, the app runs as four Docker containers on two Docker networks.
Nginx is the only entry point for the web app; Django, gunicorn and PostGIS
are not reachable from the host. In the cloud the same two images run on
Azure Container Apps ([Cloud deployment](#cloud-deployment-azure)), and an
iOS app uses the same REST API ([Mobile app and the API](#mobile-app-and-the-api)).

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
`DJANGO_SECRET_KEY`, `DJANGO_DEBUG`, allowed hosts, CSRF origins, secure
cookies, the number of proxies in front of Django, the CORS origins, the
pgAdmin login, the three test-account passwords and the optional XWeather
keys.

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
        api["api.py<br/>DataCenterViewSet,<br/>AreaSearchViewSet,<br/>country_at, country_stats,<br/>filter_options, stats,<br/>me, revoke_token, signup (REST)"]
        perms["permissions.py<br/>ReadOrModelPermissions"]
        filters["filters.py<br/>DataCenterFilter, BBoxField"]
        ser["serializers.py<br/>GeoJSON features,<br/>query-parameter checks"]
        stats["stats.py<br/>totals, by owner, country, user,<br/>per-MW figures, hubs, cost vs power,<br/>searches per day"]
        spatial["spatial.py<br/>nearest, within, buffer,<br/>containment, drawn areas, bbox,<br/>country stats, nearest links, hubs"]
        models["models.py<br/>Country, DataCenter,<br/>AreaSearch"]
        weather["weather.py<br/>XWeather client,<br/>database cache"]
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
    api --> weather
    stats --> spatial
    stats --> models
    admin --> models
    models --> db
```

| MVC role | Django files |
|---|---|
| Model | `models.py` (fields, validators, `save()`/`delete()` that keep the derived country and nearest-site line correct), `spatial.py` (the spatial queries), `stats.py` (the totals for the analytics page), `weather.py` (current weather from XWeather) |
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
| Accounts | Sign-up (page and `POST /api/signup/`) makes read-only accounts with Django's password validators. The API sign-up is limited to 10 an hour per client address; the address is taken from `X-Forwarded-For` after the known number of proxies (`DJANGO_NUM_PROXIES`), so a client cannot get round the limit with a made-up header. Log out in the app deletes the token on the server (`POST /api/token/revoke/`). |
| Headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `server_tokens off`. |
| Containers | gunicorn runs as an unprivileged user; request bodies are capped at 2 MB. |
| Front-end assets | CDN files are pinned to exact versions with Subresource Integrity hashes. |

## Cloud deployment (Azure)

`deploy/azure/deploy.sh` runs the same two images on Azure. Details, sizes,
the release steps and the fixes needed on Azure are in
[deploy/azure/README.md](../deploy/azure/README.md).

```mermaid
flowchart LR
    browser["Browser"] -- "HTTPS" --> edge
    ios["iOS app<br/>app://localhost"] -- "HTTPS + token<br/>CORS" --> edge
    edge["Container Apps edge<br/>managed TLS certificate"] -- "HTTP<br/>X-Forwarded-Proto: https" --> nginx["nginx app<br/>external ingress<br/>static files, headers"]
    nginx -- "Host: web<br/>X-Forwarded-Host: public name" --> ingress["internal ingress"]
    ingress --> web["web app<br/>gunicorn + Django"]
    web -- "TLS :5432" --> pg[("PostgreSQL Flexible Server<br/>B1ms + PostGIS")]
    web -- "HTTPS" --> xweather["XWeather API"]
    job["release job<br/>release.sh"] --> pg
    acr["Container Registry<br/>web:commit, nginx:commit"] -. "pull<br/>managed identity" .-> nginx
    acr -.-> web
    acr -.-> job
```

How it differs from the local stack:

| Local (Compose) | Azure |
|---|---|
| nginx container, port 80 | nginx Container App with external ingress; the edge adds HTTPS |
| `web:8000` on the Docker network | `web` Container App with internal ingress, reached as `http://web` (routed by `Host`) |
| `db` container (PostGIS image) | Azure Database for PostgreSQL Flexible Server, PostGIS allow-listed, TLS |
| `RUN_RELEASE=true`: the web container runs `release.sh` at start-up | `RUN_RELEASE` unset: the `release` job runs `release.sh` once per deploy, before the apps are updated |
| `.env` | Container Apps secrets, referenced from environment variables |
| `DJANGO_NUM_PROXIES=1` (nginx) | `2` (ingress and nginx) |
| `DJANGO_SECURE_COOKIES=False` | `True` (`Secure` cookies, HSTS) |

nginx works in both places from one config template: `UPSTREAM_HOST` and
`FORWARDED_PROTO` are filled in at start-up (see [Images](#images)). Two
proxy settings matter only on Azure: HTTP/1.1 upstream (the internal
ingress answers HTTP/1.0 with 426) and no `Connection: close` upstream
(with it, answers over 64 KiB were cut off).

## Mobile app and the API

The iOS app (`mobile/`, Cordova) runs the website's own scripts and styles
in a WebView with the origin `app://localhost`. It calls the same REST API
as the website, on the Azure URL. The scripts reach the API through
`window.AIDC_CLIENT` (`mobile/app/www/js/client.js`) when it exists; on the
website it does not, and they call the API on their own origin.

| | Website | iOS app |
|---|---|---|
| Sign-in | Login form, session cookie | `POST /api/token/` (or `POST /api/signup/`), token kept on the phone |
| Requests | Same origin, cookie + CSRF token on writes | Cross-origin, `Authorization: Token`, never cookies (`credentials: "omit"`) |
| Filter lists, Edit tab | Rendered by the Django template | `GET /api/filters/`, `GET /api/me/` |
| Sign-out | Logout form (session ends) | `POST /api/token/revoke/` (token deleted on the server) |
| Offline | Not available | The last answer of each GET is kept (at most 40) and shown with "Offline: showing saved data from ..." |

```mermaid
sequenceDiagram
    participant App as iOS app (app://localhost)
    participant API as nginx + Django on Azure
    App->>API: POST /api/token/ {username, password}
    API-->>App: {"token": "..."}
    App->>API: OPTIONS /api/me/ (CORS preflight)
    API-->>App: 200, Access-Control-Allow-Origin: app://localhost
    App->>API: GET /api/me/, Authorization: Token ...
    API-->>App: {"username", "can_add", "can_change", "can_delete"}
    App->>API: GET /api/filters/, GET /api/datacenters/ ...
    API-->>App: JSON / GeoJSON (kept for offline use)
    App->>API: POST /api/token/revoke/
    API-->>App: 204 (the token now gets 401 everywhere)
```

CORS is the only thing the API adds for the app: `django-cors-headers`
answers for `/api/` and only for origins in `CORS_ALLOWED_ORIGINS`
(`app://localhost`), without credentials. Every permission check is the
same as for the website. The app's pages have a Content Security Policy
that allows scripts only from the app and connections only to the API and
the OpenStreetMap tiles; `config.xml` allows the same two hosts.
