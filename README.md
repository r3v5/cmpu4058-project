# AI Data Center Map

A location-based services web app that shows the map with the world's largest AI data
centers. Signed-in users explore 96 sites from the
[Epoch AI data centers dataset](https://epoch.ai/data/data-centers-documentation) on an
interactive Leaflet map, filter them by owner, country, power, cost and
computing power, and run spatial searches: the nearest sites to a point,
every site within a radius, the country under a point, and every site inside
an area drawn on the map. Each site's popup shows its current weather, and a
Charts page sums the data. Editors add, change and move sites on the map; the
admin can also delete them, in the map, the Django admin or through the REST
API. An iOS app (Cordova) has the same pages and features.

**Live:** <https://nginx.bravecliff-50118da8.spaincentral.azurecontainerapps.io/>
(Azure Container Apps; sign in or sign up. Deployment:
[deploy/azure/README.md](deploy/azure/README.md).)

![Map page on a desktop: the United States with clustered sites, the sites list and the Layers panel](docs/screenshots/map-desktop.png)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Technology stack](#technology-stack)
- [Setup (local Docker deployment)](#setup-local-docker-deployment)
- [Mobile app (iOS)](#mobile-app-ios)
- [Test credentials](#test-credentials)
- [User guide](#user-guide)
- [API documentation](#api-documentation)
- [Tests](#tests)
- [Project structure](#project-structure)
- [Known issues and limitations](#known-issues-and-limitations)
- [References](#references)
- Separate documents: [architecture](docs/architecture.md),
  [database schema](docs/schema.md),
  [spatial SQL for pgAdmin](docs/sql/spatial_queries.sql)

## Features

**Map**
- OpenStreetMap tiles in colour, or darkened in dark mode (Standard and Dark
  basemaps). Zoom and pan with mouse, touch or keyboard.
- One circle per site, its area proportional to the chosen measure: IT power
  (MW), capital cost ($B) or H100 equivalents, and its colour a step of a
  colour-blind-safe ramp for the same value (bigger means darker). A legend
  shows reference sizes and the colour steps.
- Nearby sites group into numbered clusters that split apart as you zoom in.
- Popups with owner, users, country, power, cost, H100e and the distance to
  the nearest other site. Hovering or focusing a circle shows its value.
- Current weather in each popup (XWeather): temperature, feels
  like, humidity, wind, and whether outside air could cool the site now
  (compared with the 18–27 °C ASHRAE inlet range).
- Layers: a choropleth of total MW per country in a colour-blind-safe
  yellow-green-blue ramp (with a "Show as table" version), and "Cluster links": a line from each site to its nearest
  neighbour.

**Search and filters**
- Free-text search over site, owner, users, address and country, as you type.
- Filters: owners (several at once), country, and min/max ranges for MW,
  cost and H100e. Active filters show as removable chips.
- "Only sites in map view" limits the list to the visible map area and
  updates as you pan.
- Sites list: every matching site; selecting one zooms to it and opens its
  popup.

**Spatial searches** (Nearby tab, or tap the map on a phone)
- Nearest 5 sites to a point, with a dashed line to each.
- All sites within a radius (1–5000 km), with the search circle drawn.
- Country here: the country under the point, outlined, with its totals and
  sites.
- All three use the current search and filters, so "Nearest 5" with the
  search "Meta" finds the 5 nearest Meta sites. Changing the search or
  filters updates the results.

**Area search** (Area tab)
- Draw a shape or a rectangle on the map (Leaflet.draw), or use the map
  view as the area: lists the sites inside it, largest first, with their
  count, total MW, total cost and the size of the area in km².
- Optional margin: also include sites within 0–500 km of the area's edge
  (PostGIS `ST_Buffer` on geography); the widened area is drawn dashed.
- Edit or delete the area with the map's draw toolbar; an edited area is
  searched again.
- Download the results as CSV.
- Each area is saved to the user's account; "Your recent areas" lists the
  last 10, and selecting one draws it again and lists what is inside it now.
- Uses the current search and filters, like the nearby searches.

**Accounts and data management**
- Sign up, log in, log out. The map and the API need a login.
- Roles with Django model permissions: everyone signed in may read; the
  Editor group may add and change sites; only the admin may delete.
- Editing on the map (Edit tab, for editors and the admin): add a site,
  change its details from its popup, and move it by typing coordinates,
  picking the place with one click, or dragging the pin. Errors show under
  the field they belong to. Delete (admin) asks for confirmation.
- The same in the Django admin (with a map widget) or through the REST API.
  The country and the nearest-site line update automatically after every
  change.
- REST API with GeoJSON responses, both session and token authentication
  (the browser uses its session, scripts and API clients use a token), and
  Swagger docs.

**Analytics (Charts page)**
- Headline numbers: sites (and how many run), IT power, capital cost,
  H100 equivalents, countries, owners.
- Charts (Chart.js): IT power of the top 10 owners, IT power by country,
  capital cost against IT power per running site, the biggest hubs (sites
  within 50 km of each other, found with PostGIS `ST_DWithin` on the
  spheroid), the top 10 users (Anthropic, OpenAI, ...), H100 equivalents
  per MW of each owner, and area searches per day over the last 30 days.
  The cost against power is a straight line: Epoch AI estimates every
  site's cost at $37.9M per MW, and the page says so. Each bar shows its value; each chart has a
  **Show as table** with the same numbers and a text description for
  screen readers. Colours follow light and dark mode.
- The numbers come from one API call (`/api/stats/`), computed in the
  database with ORM `GROUP BY` queries, so they include every edit.

**Design**
- Teal and amber theme with light and dark mode: it follows the system
  setting until the navbar button switches it, and the choice is remembered.
  The basemap follows the mode (Dark in dark mode); one picked in Layers stays until the mode is switched again.
- Responsive from 280 px phones to wide desktops, portrait and landscape.
- Accessible, targeting WCAG 2.1 AA: full keyboard use (site circles and
  clusters are buttons), visible focus, labelled controls, errors in text,
  live result counts, 44 px touch targets, reduced-motion support, no
  colour-only information. axe-core reports no violations in light or dark
  mode.

## Screenshots

### Map, search and filters

![Map page in dark mode with the Dark basemap and the choropleth of MW per country](docs/screenshots/map-dark.png)

Dark mode: the Dark basemap, with the choropleth of MW per country (light mode is at the top of this page).

| | |
|---|---|
| ![Popup of Colossus 2 with owner, users, country, power, cost, H100e and nearest site](docs/screenshots/popup.png) | ![Four active filters shown as removable chips, 25 results](docs/screenshots/filters.png) |
| A site popup (Colossus 2), opened from the Sites list | Filters as removable chips: owners Google and Meta, IT power ≥ 100 MW, capital cost ≥ $1B, H100e ≥ 50k |
| ![Only sites in map view: 73 results in the central and eastern United States](docs/screenshots/in-map-view.png) | ![Panel explaining IT power, capital cost and H100 equivalents](docs/screenshots/measures-help.png) |
| "Only sites in map view": the list shows the 73 sites in view and updates on pan | The ⓘ panel explaining the three measures |

![Popup of Colossus 2 with the current weather and a free-air cooling note](docs/screenshots/weather-popup.png)

**Current weather** in the popup (XWeather): conditions, temperature, humidity, wind, and whether outside air could cool the site.

### Spatial searches

| | |
|---|---|
| ![Nearest five sites to a point near Omaha, with dashed lines](docs/screenshots/nearest.png) | ![34 sites within 1,000 km of a point in Oklahoma, with the search circle](docs/screenshots/within-radius.png) |
| Nearest 5 sites near Omaha, with a dashed line to each | Find within 1,000 km: the search circle and 34 sites, closest first |
| ![Country here: the United States outlined, with its totals and sites](docs/screenshots/country-here.png) | ![Cluster links joining each site to its nearest neighbour, circles sized by H100e](docs/screenshots/cluster-links.png) |
| Country here: the United States outlined, with its totals (77 sites, 12,374 MW, $468.8B) | Cluster links: each site joined to its nearest other site; circles sized by H100 equivalents |

### Area search

| | |
|---|---|
| ![A shape drawn over Kansas, Oklahoma and Missouri with a dashed 100 km margin, 17 sites listed](docs/screenshots/area-search.png) | ![The map view of north-west Europe used as the area, 4 sites, and the list of recent areas](docs/screenshots/area-history.png) |
| A drawn shape with a 100 km margin (dashed): 17 sites, 3,352 MW, $127.0B, 796,821 km² | The map view used as the area, and "Your recent areas" (saved per account; select one to draw it again) |

### Choropleth

| | |
|---|---|
| ![Choropleth of total MW per country with a hover tooltip](docs/screenshots/choropleth.png) | ![Choropleth legend with the Show as table list of countries](docs/screenshots/choropleth-table.png) |
| Choropleth of MW per country, with its legend and a country tooltip | "Show as table": the same figures as text (the accessible version) |

### Validation and errors

| | |
|---|---|
| ![Filter menu with the error: the minimum is larger than the maximum](docs/screenshots/filter-error.png) | ![Radius field with the error: enter a radius from 1 to 5000 km](docs/screenshots/radius-error.png) |
| Filter validation: the minimum is larger than the maximum (focus moves to the field) | Radius validation: from 1 to 5000 km |
| ![No sites match this search and these filters, with a Reset button](docs/screenshots/empty-state.png) | ![Sign-up form with errors: username taken, passwords do not match](docs/screenshots/signup-errors.png) |
| Empty state with a Reset button | Sign-up errors under each field |

### Editing (Editor group and admin)

| | |
|---|---|
| ![Edit tab with the form for Colossus 2 next to the map](docs/screenshots/edit-site.png) | ![New site form with errors under the owner, IT power, capital cost and location fields](docs/screenshots/edit-errors.png) |
| **Edit site** from a popup: the form in the Edit tab, the site highlighted on the map | A new site with mistakes: each error under its field (owner missing, negative MW, no cost, no location) |

### Analytics

| | |
|---|---|
| ![Analytics page in light mode: six stat tiles and the first two bar charts](docs/screenshots/analytics.png) | ![Analytics page in dark mode](docs/screenshots/analytics-dark.png) |
| Charts page: headline numbers and the bar charts ([whole page](docs/screenshots/analytics-full.png)) | The same in dark mode |

### Tablet and phone

| | |
|---|---|
| ![Map on a tablet in portrait](docs/screenshots/tablet-map.png) | ![Tablet with the Sites list panel open from the side](docs/screenshots/tablet-panel.png) |
| Tablet (768 px, portrait) | Tablet: the ☰ panel with the Sites list |

<p>
  <img src="docs/screenshots/phone-map.png" alt="Map on a phone, zoomed to the United States with clustered sites" width="240">
  <img src="docs/screenshots/phone-point.png" alt="Nearby search popup after tapping the map on a phone" width="240">
  <img src="docs/screenshots/phone-results.png" alt="Nearest five sites listed in the bottom sheet on a phone" width="240">
</p>

Phone: the map, the popup after tapping the map, and the nearest sites in the panel.

### Data management and API

| | |
|---|---|
| ![Django admin form for Colossus 2 with the map widget to move the point](docs/screenshots/admin-edit.png) | ![Django admin list of data centers](docs/screenshots/admin-list.png) |
| The admin edits a site in the Django admin; the map widget moves its point | Django admin list with filters by owner, country and precision |
| ![Swagger UI listing every API endpoint](docs/screenshots/swagger.png) | ![Swagger UI for the nearest endpoint, showing its query parameters](docs/screenshots/swagger-nearest.png) |
| Swagger UI: every endpoint (<http://localhost/api/docs/>) | The nearest endpoint with its parameters (lat and lon required, plus the list filters) |

### Database (pgAdmin)

| | |
|---|---|
| ![pgAdmin Query Tool running the radius search SQL with 35 result rows](docs/screenshots/pgadmin-query.png) | ![pgAdmin Geometry Viewer showing the buffer circle, the sites and lines to them](docs/screenshots/pgadmin-geometry.png) |
| A spatial query in the pgAdmin Query Tool | Its result in the Geometry Viewer: a polygon (buffer), points (sites) and lines |

![pgAdmin listing the three GiST spatial indexes](docs/screenshots/pgadmin-indexes.png)

The GiST spatial indexes on `location`, `nearest_link` and `geom`.

### Accounts

| | |
|---|---|
| ![Sign-in page](docs/screenshots/login.png) | ![Create account page](docs/screenshots/signup.png) |
| Sign in | Create an account |

### iOS app (Simulator, iPhone 15, using the app deployed on Azure)

| | | |
|---|---|---|
| <img src="docs/screenshots/ios/ios-signin.png" alt="Sign-in page" width="240"> | <img src="docs/screenshots/ios/ios-signup.png" alt="Create account form" width="240"> | <img src="docs/screenshots/ios/ios-map.png" alt="World map with clustered sites" width="240"> |
| Sign in | Sign up (read-only account) | Map after sign-in |
| <img src="docs/screenshots/ios/ios-search.png" alt="Search for Meta: 17 results" width="240"> | <img src="docs/screenshots/ios/ios-filters.png" alt="Filter panel with power, cost and H100e minimums" width="240"> | <img src="docs/screenshots/ios/ios-owner-picker.png" alt="iOS multi-select list of owners" width="240"> |
| Search | Filters | Owner list (iOS picker) |
| <img src="docs/screenshots/ios/ios-filter-chips.png" alt="Owner and country filter chips above the map" width="240"> | <img src="docs/screenshots/ios/ios-sites-list.png" alt="Explore sites panel with the sites list" width="240"> | <img src="docs/screenshots/ios/ios-measures-help.png" alt="What the measures mean popover" width="240"> |
| Active filters as chips | Sites list | What the measures mean |
| <img src="docs/screenshots/ios/ios-nearest-map.png" alt="Lines from a tapped point to the five nearest sites" width="240"> | <img src="docs/screenshots/ios/ios-nearest.png" alt="Nearest 5 sites list with distances" width="240"> | <img src="docs/screenshots/ios/ios-within-radius.png" alt="Radius search circle over the central United States" width="240"> |
| Nearest 5 on the map | Nearest 5 list | Within a radius |
| <img src="docs/screenshots/ios/ios-country-here.png" alt="United States outline after Country here" width="240"> | <img src="docs/screenshots/ios/ios-area-rectangle.png" alt="Rectangle drawn around Columbus, Ohio" width="240"> | <img src="docs/screenshots/ios/ios-area.png" alt="Area tab: 3 sites in the area with MW, cost and area, CSV button, site list and recent areas" width="240"> |
| Country at a point | Area search: rectangle | Area result, CSV and recent areas |
| <img src="docs/screenshots/ios/ios-layers.png" alt="Layers panel with basemap, choropleth, cluster links and legend" width="240"> | <img src="docs/screenshots/ios/ios-cluster-links.png" alt="Lines joining each site to its nearest other site" width="240"> | <img src="docs/screenshots/ios/ios-choropleth.png" alt="Countries shaded by total MW" width="240"> |
| Layers and legend | Cluster links | Choropleth |
| <img src="docs/screenshots/ios/ios-weather.png" alt="Meta Prometheus popup with current weather" width="240"> | <img src="docs/screenshots/ios/ios-charts-tiles.png" alt="Analytics stat tiles" width="240"> | <img src="docs/screenshots/ios/ios-charts-tooltip.png" alt="IT power by country chart with a tooltip" width="240"> |
| Site popup with weather | Charts: headline numbers | Charts: tap for a tooltip |
| <img src="docs/screenshots/ios/ios-charts-scatter.png" alt="Capital cost against IT power scatter chart" width="240"> | <img src="docs/screenshots/ios/ios-charts-hubs.png" alt="Biggest hubs bar chart" width="240"> | <img src="docs/screenshots/ios/ios-charts-searches.png" alt="Area searches per day chart" width="240"> |
| Charts: cost against power | Charts: biggest hubs | Charts: area searches per day |
| <img src="docs/screenshots/ios/ios-dark-map.png" alt="Map in dark mode" width="240"> | <img src="docs/screenshots/ios/ios-dark-weather.png" alt="Google Omaha popup with weather in dark mode" width="240"> | <img src="docs/screenshots/ios/ios-dark-choropleth.png" alt="Choropleth in dark mode" width="240"> |
| Dark mode | Dark mode: weather | Dark mode: choropleth |

More: [area-polygon](docs/screenshots/ios/ios-area-polygon.png), [charts-owners](docs/screenshots/ios/ios-charts-owners.png), [charts-users](docs/screenshots/ios/ios-charts-users.png), [charts-per-mw](docs/screenshots/ios/ios-charts-per-mw.png), [dark-popup](docs/screenshots/ios/ios-dark-popup.png), [dark-cluster-links](docs/screenshots/ios/ios-dark-cluster-links.png), [dark-signin](docs/screenshots/ios/ios-dark-signin.png).

## Technology stack

| Layer | Technology |
|---|---|
| Database | PostgreSQL 16 + PostGIS 3.4 (`postgis/postgis:16-3.4`), managed with pgAdmin 4 (`dpage/pgadmin4:9`) |
| Back end | Python 3.12, Django 5.2 with GeoDjango, Django REST Framework, djangorestframework-gis, django-filter, drf-spectacular, django-cors-headers, gunicorn |
| Front end | Bootstrap 5.3.8, Leaflet 1.9.4, Leaflet.markercluster 1.5.3, Leaflet.draw 1.0.4, Chart.js 4.5.1, plain JavaScript (no build step) |
| Mobile | Apache Cordova 13 with cordova-ios 8 (iOS app, iOS 15+) and cordova-plugin-file (CSV in the Files app); the same scripts and libraries as the website, bundled in the app |
| Map data | OpenStreetMap tiles, Natural Earth 1:50m country borders |
| External APIs | XWeather (current weather, called by the server), Nominatim (geocoding the dataset once, during development) |
| Deployment | Docker Compose: `web` (Django + gunicorn), `db` (PostGIS), `pgadmin`, `nginx` (reverse proxy) on two networks: `frontend` and the internal `backend` (database only reachable from `web` and `pgadmin`). Cloud: Azure Container Apps + Azure Database for PostgreSQL with PostGIS, live at https://nginx.bravecliff-50118da8.spaincentral.azurecontainerapps.io/ (see [deploy/azure/README.md](deploy/azure/README.md)) |
| Testing | pytest, pytest-django, pytest-cov; Playwright + axe-core for browser and accessibility checks |

See [docs/architecture.md](docs/architecture.md) for the component diagram.

## Setup (local Docker deployment)

**Requirements:** Docker Desktop (or Docker Engine with the Compose v2
plugin), git, free ports **80** and **5050**, and an internet connection
(map tiles and the CDN-hosted CSS/JS load in the browser).

### 1. Get the code

```bash
git clone https://github.com/r3v5/cmpu4058-project.git
cd cmpu4058-project
```

### 2. Configure the environment

```bash
cp .env.example .env
```

Open `.env` and replace every `change-me` value:

| Variable | Purpose |
|---|---|
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_HOST`, `POSTGRES_PORT` | Database. Keep `POSTGRES_DB` and `POSTGRES_USER` as `ai_datacenters`, the names `pgadmin/servers.json` uses |
| `DJANGO_SECRET_KEY` | A long random string, e.g. from `python3 -c "import secrets; print(secrets.token_urlsafe(50))"` |
| `DJANGO_DEBUG` | `False` (default). `True` only for local debugging |
| `DJANGO_ALLOWED_HOSTS`, `DJANGO_CSRF_TRUSTED_ORIGINS` | Comma-separated host names and origins |
| `DJANGO_SECURE_COOKIES` | `False` (default) for local HTTP. `True` behind HTTPS: session and CSRF cookies are sent over HTTPS only, and HSTS is on (one year) |
| `DJANGO_NUM_PROXIES` | Proxies in front of Django that add to `X-Forwarded-For`: `1` (default, nginx) locally, `2` on Azure (ingress and nginx). The sign-up limit counts the address before them, so a made-up header cannot get round it |
| `CORS_ALLOWED_ORIGINS` | Comma-separated origins allowed to call `/api/` cross-origin, e.g. `app://localhost` for the iOS app. Empty (default): none |
| `PGADMIN_DEFAULT_EMAIL`, `PGADMIN_DEFAULT_PASSWORD` | pgAdmin login |
| `SEED_ADMIN_PASSWORD`, `SEED_EDITOR_PASSWORD`, `SEED_DEMO_PASSWORD` | Passwords of the three test accounts |
| `XWEATHER_CLIENT_ID`, `XWEATHER_CLIENT_SECRET` | Optional. XWeather API keys for the weather in popups. Empty: the weather button says it is not set up; everything else works |

### 3. Build the image

```bash
docker compose build
```

This builds two images from the multi-stage `Dockerfile`. `web`: Python
3.12 with GDAL, GEOS and PROJ, the packages in `requirements.txt`, the
project code and the collected static files. `nginx`: nginx with the proxy
config and a copy of those static files. The other two services use
ready-made images (`postgis/postgis`, `dpage/pgadmin4`), which Compose
downloads on the first start.

### 4. Start the containers

```bash
docker compose up -d
```

`-d` runs them in the background. Steps 3 and 4 can be combined as
`docker compose up -d --build`. Follow the start-up with:

```bash
docker compose logs -f web
```

The first start takes longer: `entrypoint.sh` waits for PostGIS, then
`release.sh` (enabled locally by `RUN_RELEASE=true`) runs the
migrations, loads 242 country borders, imports
the 96 data centers and creates the test accounts. It is ready when the log
shows `Listening at: http://0.0.0.0:8000`. Press Ctrl+C to stop following
the log (the containers keep running). Later starts skip the data loads.

Check that every service is up:

```bash
docker compose ps
```

`db` and `nginx` show `(healthy)`; `web` and `pgadmin` show `Up`.

### 5. Open the app

| Service | URL | Notes |
|---|---|---|
| App | <http://localhost> | Sign in with a [test account](#test-credentials) |
| API docs (Swagger) | <http://localhost/api/docs/> | Needs a login |
| Django admin | <http://localhost/admin/> | Staff only (`admin`) |
| pgAdmin | <http://localhost:5050> | Log in with `PGADMIN_DEFAULT_EMAIL` / `PGADMIN_DEFAULT_PASSWORD`. The server "AI Data Center Map DB" is already listed; enter `POSTGRES_PASSWORD` once |

Only Nginx (80) and pgAdmin (5050) are published on the host. Django
(port 8000) and PostGIS (5432) are reachable only inside the Docker network.

### 6. Run the tests

```bash
docker compose exec web pytest
```

See [Tests](#tests) for coverage and what each file covers.

## Mobile app (iOS)

`mobile/` holds a Cordova app for iPhone: the website one to one. It has
the same map page (filters, sites list, nearby search, area drawing and
searches, layers, choropleth, weather, editing for editors), the analytics
charts, sign-in, sign-up and light/dark mode. It runs the website's own
scripts and styles from `static/`, copied in at every build, and signs in
with an API token instead of a session. The last answers are kept on the
phone for offline viewing. The iOS app uses the API on Azure over HTTPS;
the browser build runs in Docker against the local stack (preview on
<http://localhost:8000>). The iOS build needs Xcode on a Mac. How it works,
build steps and a manual check list: [mobile/README.md](mobile/README.md).

## Test credentials

Three accounts and the Editor group are created on the first start by the
`seed_users` command:

| Username | Password | Role |
|---|---|---|
| `admin` | value of `SEED_ADMIN_PASSWORD` in `.env` | Superuser: map, editing including delete, Django admin, all API writes |
| `editor` | value of `SEED_EDITOR_PASSWORD` in `.env` | Editor group: map, Edit tab to add, change and move sites; API create and update (no delete) |
| `demo` | value of `SEED_DEMO_PASSWORD` in `.env` | Regular user: map and read-only API |

Passwords are not stored in the repository. If `.env` is copied from
`.env.example` without changes, all three passwords are `change-me`.
The Azure deployment has the same three accounts, with its own passwords
from `deploy/azure/azure.env` (not in the repository). Anyone can also
create a read-only account at `/accounts/signup/`, locally or on Azure.
To make another account an editor, add it to the Editor group in the
Django admin.

## User guide

1. **Sign in** at <http://localhost> with `demo` (or [sign up](http://localhost/accounts/signup/)). The map shows
   every site; the count above the map says how many match.
2. **Explore the map.** Drag or use the arrow keys to pan, scroll, pinch or
   `+`/`−` to zoom. Click a numbered cluster to zoom into it. Click a circle
   for its details; hover it to see its value. **Current weather** in the
   popup shows the weather at the site now and whether outside air could
   cool it.
3. **Change what the circles show.** The toggles next to Filter size the
   circles by IT Power (MW), Capital cost ($B) or H100 equivalents. The ⓘ
   button explains each measure.
4. **Search.** Type in the search box (shortcut **Ctrl+K**, or **⌘K** on a
   Mac), for example `texas`, `Meta` or `Stargate`. The map and list update
   as you type.
5. **Filter.** Open **Filter** to choose owners (Ctrl/⌘ for several), a
   country, and min/max values, then press **Apply**. Each active filter
   appears as a chip under the toolbar; click its × to remove it. Tick
   **Only sites in map view** to list just the sites you can see.
6. **Sites list.** The *Sites list* tab (the ☰ button on phones and tablets)
   lists every matching site. Select one to zoom to it and open its popup.
7. **Search near a point.** On a desktop, click the map (an ✕ marks the
   point) or press **Use map centre** in the *Nearby* tab, then choose:
   - **Nearest 5 sites**: dashed lines to the five closest sites.
   - **Find within … km**: set the radius (1–5000 km) first; the circle and
     the sites inside it appear.
   - **Country here**: outlines the country and lists its totals and sites.

   On a phone, tap the map and pick a search in the popup. Results are
   numbered and sorted by distance; select one to show it. **Clear point and
   results** removes the search.

   These searches only look at sites that match the search box and the
   filters (but not "Only sites in map view"), and the note "Only sites
   that match your search and filters" says so. Change the search or a
   filter and the results update.
8. **Search an area.** Open the *Area* tab and press **Draw a shape**
   (click the corners, then the first corner again to finish) or **Draw a
   rectangle** (press and drag), or use the same buttons under the zoom
   buttons on the map. **Use map view as area** searches the part of the
   map you can see, without drawing. The sites inside, their totals and
   the size of the area appear in the tab. **Download CSV** saves the list;
   **Clear area** removes it. The pencil and bin buttons on the map edit or
   delete the area. *Your recent areas* lists your last 10 areas; select one
   to show it again. To include sites near the area too, set **Also include
   sites within (km)** (0–500); the current area is searched again with
   that margin, drawn as a dashed outline.
9. **Layers** (top right of the map, a button on phones): **Choropleth**
   shades countries by total MW (use **Show as table** for the figures);
   **Cluster links** joins each site to its nearest neighbour.
10. **Keyboard.** Every control works with Tab, Enter and Space. Site
   circles and clusters are in the Tab order. **Escape** closes popups,
   menus and tooltips.
11. **Edit sites on the map (editor or admin).** Sign in as `editor` and
    open the **Edit** tab. **Add a new site** opens an empty form; **Edit
    site** in a site's popup opens it filled in. Set the location by typing
    latitude and longitude, with **Pick on the map** and one click, or by
    dragging the pin. **Save** adds or updates the site, then shows it with
    its popup. As `admin`, **Delete site** removes it after a confirmation.
12. **Manage data in the Django admin (admin).** Sign in as `admin` and open
    **Admin** in the top bar. Under *Data centers* you can add, edit or
    delete sites; move a site by placing its point on the map widget. The
    country and the nearest-site lines update on save.
13. **See the totals.** **Charts** in the top bar opens the analytics page.
    Hover or tap a bar or dot for its value (a hub lists its sites);
    **Show as table** under each chart lists the same numbers.

## API documentation

**Interactive docs (Swagger UI): <http://localhost/api/docs/>**. Sign in at
<http://localhost> first; the docs need a login like the rest of the API. The
OpenAPI 3 schema is at <http://localhost/api/schema/>.

Base URL `http://localhost/api/`. Every endpoint needs authentication: the
browser session (after signing in), or a token in the header
`Authorization: Token <key>`. A missing, wrong or revoked token is a 401; a
signed-in account without the permission for a write gets a 403. Responses are JSON; site lists are GeoJSON
`FeatureCollection`s with `Point` geometries.

| Method and path | Description | Who |
|---|---|---|
| `POST /api/token/` | Body `username`, `password`; returns `{"token": "..."}` | anyone |
| `POST /api/signup/` | Body `username`, `password1`, `password2`: creates a read-only account with the website's sign-up rules (same field errors, 400) and returns `{"username", "token"}`, 201. At most 10 an hour per client address (429) | anyone |
| `POST /api/token/revoke/` | Sign out of the app: deletes your token on the server (every copy stops working); 204. The next `POST /api/token/` makes a new one | logged in |
| `GET /api/me/` | `{"username", "can_add", "can_change", "can_delete"}`: what you may do with sites (the app shows its editing controls from these) | logged in |
| `GET /api/datacenters/` | All sites, filtered by the parameters below | logged in |
| `POST /api/datacenters/` | Create a site (GeoJSON Feature). Unknown or derived properties (`country`, `nearest_km`, ...) are a 400 | `add_datacenter` (Editor, admin) |
| `GET /api/datacenters/{id}/` | One site | logged in |
| `PUT` / `PATCH /api/datacenters/{id}/` | Update a site; send only `geometry` to move it | `change_datacenter` (Editor, admin) |
| `DELETE /api/datacenters/{id}/` | Delete a site | `delete_datacenter` (admin) |
| `GET /api/datacenters/nearest/?lat=&lon=&n=` | The `n` nearest sites (default 5, max 20), closest first, each with `distance_km` and a `link` LineString from the point. Accepts the list filters | logged in |
| `GET /api/datacenters/within/?lat=&lon=&km=` | Sites within `km` (0 < km ≤ 5000): `{"buffer": Polygon, "sites": FeatureCollection}`. Accepts the list filters | logged in |
| `GET /api/countries/at/?lat=&lon=` | The country containing the point with its totals, and its sites: `{"country": Feature, "sites": FeatureCollection}`; 404 in the sea. Accepts the list filters; the totals count only matching sites | logged in |
| `POST /api/area-searches/` | Body `{"area": GeoJSON Polygon, "km": 0}` (longitude/latitude, at most 200 corners, edges must not cross, not across the date line; optional `km` 0–500 also includes sites within that distance of the area): the sites found, largest first, and saves the search. Returns `{"search": Feature, "summary": {site_count, total_mw, total_cost_busd}, "sites": FeatureCollection}`; `search` has `area_km2`, `margin_km` and `buffer` (the widened area, or null). Accepts the list filters in the query string | logged in |
| `GET /api/area-searches/` | Your 10 most recent area searches (polygon, `area_km2`, `margin_km`, `buffer`, `site_count`, `total_mw`, `created_at`), newest first | logged in (own only) |
| `GET /api/area-searches/{id}/` | A saved search run again (with its margin) with the list filters, same response as the POST; not saved again. 404 for another user's search | logged in (own only) |
| `GET /api/datacenters/{id}/weather/` | Current weather at the site from XWeather: `temperature_c`, `feels_like_c`, `humidity`, `wind_kph`, `description`, `observed_at`, and `cooling` (`level`: likely, partly or unlikely; `text`). Cached 10 minutes per site in Django's database cache (table `django_cache`), shared by all gunicorn workers and replicas; each hit and miss is logged (`docker compose logs -f web`). 502 `{"detail": ...}` when XWeather fails, 503 when the server has no XWeather keys | logged in |
| `GET /api/countries/stats/` | Countries with at least one site: polygon, `site_count`, `total_mw`, `total_cost_busd` | logged in |
| `GET /api/filters/` | Owners, countries and the min/max of MW, cost and H100e | logged in |
| `GET /api/stats/` | Analytics: `totals` (sites, running sites, countries, owners, MW, cost, H100e), `owners` (top 10 by MW), `countries` (MW and sites per country), `sites` (name, owner, MW and cost of each running site with a cost), `area_searches` (count per day, last 30 days, all users, no user or area details), `users` (top 10 by MW; a site used by two counts for both), `efficiency` (each owner's `musd_per_mw` and `h100e_per_mw` over running sites with a value, or null), `hubs` (top 10 groups of sites within 50 km of each other: largest site, country, count, MW, site names). Takes the list filters (owner, country, mw_min, search, ...); they apply to everything except `area_searches`. 400 on a bad filter | logged in |

**List filters** (`GET /api/datacenters/`, all bounds inclusive, all
combinable; `nearest`, `within`, `countries/at` and `area-searches` accept them too, e.g.
`/api/datacenters/nearest/?lat=32.78&lon=-96.80&owner=Meta`):

| Parameter | Example | Meaning |
|---|---|---|
| `owner` | `?owner=Google&owner=Meta` | One or more owners (unknown owner: 400) |
| `country` | `?country=Malaysia` | Country name |
| `mw_min`, `mw_max` | `?mw_min=100` | IT power range, MW |
| `cost_min`, `cost_max` | `?cost_max=10` | Capital cost range, billions of 2025 USD |
| `h100e_min`, `h100e_max` | `?h100e_min=100000` | H100-equivalent range |
| `search` | `?search=texas` | Text in name, owner, users, address or country |
| `bbox` | `?bbox=-90,30,-70,45` | Only sites in the box `min_lon,min_lat,max_lon,max_lat` |

**Site fields:** `id`, `name`, `owner`, `users`, `country` (read-only, from
the location), `power_mw`, `capital_cost_busd`, `h100e`, `address`,
`geocode_precision` (`address`, `postcode`, `city`, `manual`),
`nearest_link` and `nearest_km` (read-only).

**Errors:** `400` with a message per field (for example
`{"lat": ["Ensure this value is less than or equal to 90."]}`), `401`/`403`
without a login or for a write without the permission, `404` for an unknown id or a point
outside every country.

**Examples**

```bash
# Get a token
TOKEN=$(curl -s -X POST http://localhost/api/token/ \
  -d username=demo -d password="$SEED_DEMO_PASSWORD" | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")

# Google and Meta sites of 100 MW or more
curl -H "Authorization: Token $TOKEN" \
  "http://localhost/api/datacenters/?owner=Google&owner=Meta&mw_min=100"

# 5 nearest sites to Dallas, and every site within 500 km
curl -H "Authorization: Token $TOKEN" "http://localhost/api/datacenters/nearest/?lat=32.78&lon=-96.80"
curl -H "Authorization: Token $TOKEN" "http://localhost/api/datacenters/within/?lat=32.78&lon=-96.80&km=500"

# Create a site (editor or admin token)
curl -X POST -H "Authorization: Token $EDITOR_TOKEN" -H "Content-Type: application/json" \
  http://localhost/api/datacenters/ -d '{
    "type": "Feature",
    "geometry": {"type": "Point", "coordinates": [-6.26, 53.35]},
    "properties": {"name": "Example Dublin", "owner": "Example", "power_mw": 50,
                   "capital_cost_busd": 1.5, "h100e": 20000, "geocode_precision": "manual"}
  }'
```

## Tests

```bash
docker compose exec web pytest                       # run all tests
docker compose exec web pytest --cov=ai_datacenters  # with a coverage report
```

The tests run inside the `web` container against a real PostGIS test
database, because the spatial queries need PostGIS. They use small
hand-made geometries (a square "Testland" country and points at known
distances), so the expected results are exact. Nominatim is mocked; no test
uses the network. 281 tests; line coverage of the app code is 94% (`.coveragerc` leaves out
the tests and migrations); the gap is the development-only geocoding command, which
calls Nominatim.

| Test file | Covers |
|---|---|
| `test_setup.py` | PostGIS is available |
| `test_health.py` | `/health/ready/`: 200 when the database answers, 503 when it does not, GET only |
| `test_models.py` | Validation, unique names, country set from the point |
| `test_geocoding.py`, `test_import.py`, `test_load_countries.py`, `test_seed_users.py` | Geocoding fallback chain, idempotent data loading, test accounts |
| `test_nearest_links.py` | Stored nearest-site lines after save, move, delete and admin bulk delete |
| `test_api_list.py` | GeoJSON list, every filter, bounding box, search, 400 on bad values |
| `test_api_spatial.py` | Nearest, radius + buffer, containment, country stats, parameter validation |
| `test_api_area.py` | Area search: inside/outside, area in km² as drawn (edges along the parallels, the whole world in view), margin (ST_Buffer), filters, saved per user and private, invalid shapes (crossing edges, holes, too few or too many corners, date line), CSRF and token |
| `test_api_signup.py` | Sign-up: read-only account and working token, field errors (passwords differ, too common, too short, bad or taken username), no CSRF needed, limit per client address and a made-up `X-Forwarded-For` does not get round it |
| `test_cors.py` | CORS for the iOS app: preflight from `app://localhost` allows the token header, other origins and pages outside `/api/` get no CORS headers, none allowed by default |
| `test_api_mobile.py` | Token sign-in (right and wrong password), `/api/me/` flags for viewer, editor and admin, token revoke (401 afterwards, only your own token, POST only, new token on the next sign-in) |
| `test_api_stats.py` | Analytics totals, top 10 owners, countries, scatter points, searches per day with empty days, filters (and 400), users split, cost and H100e per MW, hubs by single linkage and in km not degrees (60° north vs equator), empty database, login |
| `test_weather.py` | Weather with XWeather mocked: success, shared cache, failures without the secret, 503 without keys, logging, cooling note |
| `test_permissions.py` | Roles: anonymous, viewer, editor (no delete), admin; PATCH and full PUT (missing required field or location: 400); CSRF on session writes, token writes; unknown, derived and off-globe values rejected; a move updates other sites' nearest site |
| `test_views.py` | Login, sign-up, logout, redirects, map and analytics page content, header links, Edit tab only for editors (delete only for the admin) |

The project was built test-first: for each feature a failing test came
first (`test:` commits in the history), then the code that makes it pass
(`feat:`/`fix:`). The JavaScript is checked in a real browser with
Playwright (each page at 280–1440 px, keyboard-only use, axe-core
accessibility scans) rather than with unit tests.

## Project structure

```
ai_datacenter_map/       Django project: settings (from environment), root URLs, WSGI, health check
ai_datacenters/          The app
  models.py              Country (MultiPolygon), DataCenter (Point + LineString), AreaSearch (Polygon)
  spatial.py             All spatial queries (GeoDjango ORM)
  stats.py               Analytics totals (GROUP BY queries through the ORM)
  weather.py             Current weather from XWeather, called on the server and cached
  api.py                 REST endpoints (DRF), including token revoke, /api/me/ and sign-up
  views.py               HTML pages: map, analytics, sign-up
  serializers.py         GeoJSON serializers, query-parameter validation
  forms.py               Login and sign-up forms (Bootstrap styling)
  filters.py             List filters, bounding-box parsing
  permissions.py         ReadOrModelPermissions (read for any account, writes need the model permission)
  admin.py               GIS admin (staff CRUD)
  geocoding.py           Nominatim fallback chain (development only)
  management/commands/   geocode_datacenters, import_datacenters, load_countries, seed_users
  migrations/            Database schema
  tests/                 pytest suite
templates/               base, map and analytics pages
  registration/          Login and sign-up pages
  includes/field.html    One form field with its label and errors
static/                  css/app.css, img/favicon.svg, js/ (one script per part, sharing
                         window.AIDC: core, map, filters, nearby, area, layers, ui, editor;
                         analytics.js draws the charts; theme.js sets light or dark mode
                         on every page)
data/                    Geocoded sites CSV, manual coordinate overrides, Natural Earth borders
docs/                    Architecture, schema, spatial SQL, screenshots
nginx/default.conf.template  Reverse proxy config (UPSTREAM_HOST, FORWARDED_PROTO filled in at start-up)
pgadmin/servers.json     Pre-registered pgAdmin server
mobile/                  Cordova iOS app (the website's pages, scripts and styles) and its browser preview (see mobile/README.md)
deploy/azure/            deploy.sh (Azure Container Apps), azure.env.example, README.md
Dockerfile, docker-compose.yml, entrypoint.sh, release.sh, requirements.txt, .env.example, pytest.ini, .coveragerc
```

## Known issues and limitations

- **Geocoding precision.** Epoch AI gives addresses, not coordinates. Of
  the 96 sites, 51 were placed at address level, 1 at postcode level, 27 at
  city level and 17 by hand (sites with only a country or a wrong geocoder
  match, placed from public reports). City-level points can be several
  kilometres from the real site. The precision of each site is stored in
  `geocode_precision`.
- **Shared coordinates.** Sites with the same address (for example the
  campuses at Abilene, Richmond and Lake Mariner) sit on the same point, so
  their nearest-site distance is 0 km and their circles overlap.
- **US-heavy data.** 77 of the 96 sites are in the United States, so the
  choropleth is mostly one dark country.

## References

**Data**
- AI data centers: [Epoch AI data centers dataset](https://epoch.ai/data/data-centers-documentation),
  published under a Creative Commons Attribution (CC BY) licence.
  Coordinates were added by geocoding with
  [Nominatim](https://nominatim.org/) (OpenStreetMap data, ODbL) plus manual
  corrections; values are unchanged.
- Country borders: [Natural Earth](https://www.naturalearthdata.com/)
  Admin 0 Countries 1:50m, public domain.
- Current weather: [XWeather](https://www.xweather.com/) API (conditions).
- Map tiles: © [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors, ODbL.

**Libraries**
- [Leaflet](https://leafletjs.com/) (BSD 2-Clause),
  [Leaflet.markercluster](https://github.com/Leaflet/Leaflet.markercluster) (MIT),
  [Leaflet.draw](https://github.com/Leaflet/Leaflet.draw) (MIT),
  [Chart.js](https://www.chartjs.org/) (MIT),
  [Bootstrap](https://getbootstrap.com/) (MIT),
  [Apache Cordova](https://cordova.apache.org/) (Apache 2.0).
- [Django](https://www.djangoproject.com/) (BSD),
  [Django REST Framework](https://www.django-rest-framework.org/) (BSD),
  [djangorestframework-gis](https://github.com/openwisp/django-rest-framework-gis) (MIT),
  [django-filter](https://github.com/carltongibson/django-filter) (BSD),
  [drf-spectacular](https://github.com/tfranzel/drf-spectacular) (BSD),
  [django-cors-headers](https://github.com/adamchainz/django-cors-headers) (MIT),
  [gunicorn](https://gunicorn.org/) (MIT), [psycopg](https://www.psycopg.org/) (LGPL).
- [PostGIS](https://postgis.net/), [Nginx](https://nginx.org/),
  [pgAdmin 4](https://www.pgadmin.org/).
