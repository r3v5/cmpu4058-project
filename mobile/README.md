# AI Data Centers: mobile app (Cordova, iOS)

The AI Data Center Map website as an iPhone app, one to one. It has the same
pages, the same controls and the same look, on the same REST API:

- **Map**: search and filters (owner, country, power, cost, H100e, in view),
  the sites list, nearby search (nearest 5, within a radius, country at a
  point), drawing an area and searching inside it (with history and CSV
  export), layers (standard or dark basemap, choropleth by country, nearest-site
  links), circle size by MW, $B or H100e, site popups with live weather, and
  adding, changing, moving and deleting sites for accounts with those
  permissions.
- **Charts**: the analytics page with its stat tiles and seven charts.
- **Sign in**, **Sign up** and **Log out**, and the light/dark toggle.

## How it shares the website's code

The app does not have its own copy of the map code. `hooks/copy-web.js` runs
before every Cordova build and copies the website's scripts and styles from
`static/` in the repository into `www/web/` (not committed). A change to the
website is in the app at the next build.

The app's pages (`www/index.html`, `analytics.html`, `login.html`,
`signup.html`) are the website's templates with the same element ids. What the
Django templates do on the server, `www/js/shell.js` does in the app:

| Website (server) | App |
|---|---|
| Session cookie and CSRF token | `Authorization: Token …` from `POST /api/token/` or `POST /api/signup/` |
| `{{ owners }}`, `{{ countries }}` in the filter form | `GET /api/filters/` |
| `{% if perms… %}` around the Edit tab and buttons | `GET /api/me/` (`can_add`, `can_change`, `can_delete`) |
| Sign-out form | `POST /api/token/revoke/` (the token stops working everywhere) |
| CSV download link | Saved in the app's Documents folder (Files app › On My iPhone › AI Data Centers), as iOS apps cannot download links |

The website's scripts look for `window.AIDC_CLIENT` (set by `www/js/client.js`)
and call the API through it when it is there. The client also keeps a copy of
every API answer it reads (at most 40). When the server cannot be reached, the
pages show the saved copy with "Offline: showing saved data from …". Changes
need a connection; offline they get "Cannot reach the server", as on the
website. A 401 (token revoked or wrong) goes back to sign in.

Sign-up makes a read-only account with the website's rules (same form and
password checks). It is limited to 10 an hour per client address.

## Security

- **No secrets in the app.** The token comes from the user's own sign-in and is deleted on the server at log out.
- **CORS, not a proxy.** The iOS app loads from `app://localhost`, and the API allows that origin only on `/api/` and never with cookies (`CORS_ALLOWED_ORIGINS`).
- **Strict Content Security Policy** in every page: scripts only from the app itself. Bootstrap 5.3.8, Leaflet 1.9.4, Leaflet.markercluster 1.5.3, Leaflet.draw 1.0.4 and Chart.js 4.5.1 are in `www/lib/`, checked against the same SRI hashes as the website's CDN links. The app connects only to the API and the OpenStreetMap tile server.
- **No arbitrary HTTP.** `config.xml` lists only the API and the tile server. App Transport Security allows plain HTTP only to the local network (`NSAllowsLocalNetworking`), for the Simulator against the local stack.

## Layout

```
mobile/
  Dockerfile.cordova     Node 22 + Cordova 13 for the browser build
  compose.yaml           cordova (build) and preview (nginx on :8000) services
  preview.conf           Serves the browser build; passes /api/ to the main stack
  scripts/make_icons.py  Draws the app icon
  app/                   The Cordova project (com.tud.aidatacenters)
    config.xml           Name, origin app://localhost, Files app sharing, icon, ATS
    package.json         Platforms and the file plugin
    hooks/copy-web.js    Copies static/js and static/css/app.css into www/web/
    res/icon/ios/        App icon
    www/index.html       Map page (templates/map.html)
    www/analytics.html   Charts page (templates/analytics.html)
    www/login.html       Sign in (templates/registration/login.html)
    www/signup.html      Sign up (templates/registration/signup.html)
    www/css/app-shell.css  App-only styles: offline notice
    www/js/client.js     AIDC_CLIENT: API address, token, saved copies, files
    www/js/shell.js      Page start-up: sign-in check, header, filters, Edit tab, website scripts
    www/js/account.js    Sign-in and sign-up forms
    www/lib/             The libraries above
    www/web/             The website's scripts and styles (copied, not committed)
```

`platforms/`, `plugins/` and `node_modules/` are made by Cordova and not committed.

## Run it

The iOS app uses the Azure app; the browser build uses the local stack, so
start it first (`docker compose up -d` in the repository root). Sign in with
an account from the website (see Test credentials in the main
README), or create one with **Sign up**. An Editor or the admin sees the Edit tab.

### Browser build (Docker)

```bash
cd mobile
docker compose build cordova
docker compose run --rm cordova cordova prepare browser   # platform, plugins, website files
docker compose run --rm cordova cordova build browser
docker compose up -d preview                              # http://localhost:8000
```

The preview server passes `/api/` to `http://localhost`, so the app calls the
API on its own origin. It downloads the CSV like the website. To test offline,
use the browser's developer tools (Network › Offline) after a first visit.

### iOS Simulator (on the Mac)

Xcode is needed, so this runs on the host, not in Docker.

Requirements: a Mac with Xcode 15 or newer and an iOS Simulator runtime
(Xcode › Settings › Components), and Node.js 20.17+ or 22.9+ (what
Cordova 13 and cordova-ios 8 need). `cordova requirements ios` checks them;
its `ios-deploy` line matters only for a real iPhone, not the Simulator.

```bash
npm install -g cordova@13.0.0
cd mobile/app
cordova prepare ios          # first time: installs cordova-ios 8 and the file plugin
                             # from package.json and creates platforms/ios;
                             # every time: copies the website files into www/web/
cordova build ios --emulator
open platforms/ios/App.xcworkspace   # then pick an iPhone Simulator and Run
```

`cordova build ios --emulator --release` makes an optimised build in
`platforms/ios/build/Release-iphonesimulator/AI Data Centers.app`; zipped, it
installs on any Mac's Simulator with `xcrun simctl install booted`.

Or install the build on a booted Simulator yourself:

```bash
xcrun simctl install booted "platforms/ios/build/Debug-iphonesimulator/AI Data Centers.app"
xcrun simctl launch booted com.tud.aidatacenters
```

The iOS app uses the Azure app
(`https://nginx.bravecliff-50118da8.spaincentral.azurecontainerapps.io`), set
in `API_BASE_URL` in `www/js/client.js`, in `connect-src` in the CSP of each
page in `www/`, and in an `<access>` line in `config.xml`. Azure allows the
app's origin `app://localhost` (`CORS_ORIGINS` in `deploy/azure/deploy.sh`).

To use the local stack from the Simulator instead, put `http://localhost` in
those three places: the Simulator shares the Mac's network, and App Transport
Security allows plain HTTP to the local network. The local API must allow the
app's origin: `CORS_ALLOWED_ORIGINS=app://localhost` in `.env` (as in
`.env.example`), then `docker compose up -d --force-recreate web`.

A real iPhone needs signing in Xcode (Signing & Capabilities, a free Apple ID
works for your own device). It works with the Azure address; it cannot reach
the Mac's `localhost`.

## Manual check on iOS

1. Start the app: the sign-in page shows. A wrong password gives "Username or password is incorrect."
2. **Sign up** with a new name: passwords that differ get "The two password fields didn’t match." A good form opens the map as that read-only account: no Edit tab.
3. **Log out**, then sign in as an Editor: the map, the filter bar and the ☰ button for the sites list, Nearby, Area and Edit tabs.
4. Filter by an owner and change the size to $B: the count and circles change.
5. Tap the map, then **Nearest 5 sites**: five sites in the list, nearest first.
6. **Area**, draw a shape (or use the map view): the summary shows MW, $B and the area. **CSV** saves the file; it is in the Files app under On My iPhone › AI Data Centers.
7. **Layers** › Choropleth: countries coloured by MW. The moon button turns on dark mode.
8. Tap a site, then **Current weather**; then **Edit site**, change a field and save: "Saved …".
9. **Charts**: the stat tiles and seven charts.
10. Turn the Mac's network off and reopen the app: the map and charts show "Offline: showing saved data from …". Saving a site gives "Cannot reach the server".
11. Network on, **Log out**: the sign-in page shows, and the old token now gets 401 from the API.
