/* Page start-up in the app: what the website's Django templates do on the
 * server, done here from the API.
 *
 * - Pages that need an account go to the sign-in page without a token.
 * - The header gets the username and a Log out button (token revoked).
 * - Map page: the owner and country lists come from /api/filters/, and the
 *   Edit tab follows the account's permissions from /api/me/, as
 *   templates/map.html does with {{ owners }} and {% if perms... %}. Then the
 *   website's scripts load in the same order as on the website.
 */
"use strict";

(() => {
  const client = window.AIDC_CLIENT;
  const page = document.body.dataset.page;
  const needsAccount = page === "map" || page === "analytics";

  if (needsAccount && !client.signedIn()) {
    window.location.replace("login.html");
    return;
  }
  if (!needsAccount && client.signedIn()) {
    window.location.replace("index.html");
    return;
  }

  const $ = (selector) => document.querySelector(selector);

  /** Load scripts one after another (like <script defer> in page order). */
  function loadScripts(sources) {
    return sources.reduce((previous, src) => previous.then(() => new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Could not load ${src}`));
      document.body.append(script);
    })), Promise.resolve());
  }

  function fillHeader(user) {
    const name = $("#nav-username");
    if (name) name.textContent = user.username;
    const logout = $("#logout");
    if (logout) {
      logout.addEventListener("click", () => {
        logout.disabled = true;
        client.signOut();
      });
    }
  }

  function option(value, label = value) {
    const node = document.createElement("option");
    node.value = value;
    node.textContent = label;
    return node;
  }

  /** The owner and country lists of the filter form. */
  async function fillFilters() {
    try {
      const response = await client.fetch("/api/filters/", { headers: { Accept: "application/json" } });
      if (!response.ok) return;
      const { owners, countries } = await response.json();
      $("#f-owner").append(...owners.map((owner) => option(owner)));
      $("#f-country").append(...countries.map((country) => option(country)));
    } catch {
      /* offline with no saved copy: the lists stay empty, search still works */
    }
  }

  /** The Edit tab only for accounts that may add or change sites. */
  function fillEditing(user) {
    const canEdit = user.can_add || user.can_change;
    if (!canEdit) {
      $("#tab-edit").closest("li").remove();
      $("#pane-edit").remove();
      return false;
    }
    const pane = $("#pane-edit");
    pane.dataset.canAdd = String(user.can_add);
    pane.dataset.canChange = String(user.can_change);
    pane.dataset.canDelete = String(user.can_delete);
    const intro = [];
    if (user.can_change) intro.push("To change a site, choose ", Object.assign(document.createElement("strong"), { textContent: "Edit site" }), " in its popup. ");
    if (user.can_add) intro.push("To add one, choose ", Object.assign(document.createElement("strong"), { textContent: "Add a new site" }), ".");
    $("#edit-intro").replaceChildren(...intro);
    if (!user.can_add) $("#edit-new").remove();
    if (!user.can_delete) $("#sf-delete").remove();
    return true;
  }

  async function startMap() {
    const user = await client.loadUser();
    fillHeader(user);
    await fillFilters();
    const canEdit = fillEditing(user);
    const scripts = ["core", "map", "filters", "nearby", "area", "layers", "ui"];
    if (canEdit) scripts.push("editor");
    await loadScripts(scripts.map((name) => `web/js/${name}.js`));
  }

  async function startAnalytics() {
    fillHeader(await client.loadUser());
    await loadScripts(["lib/chart.js/chart.umd.min.js", "web/js/analytics.js"]);
  }

  function start() {
    // The status bar takes the header's colour, also after the light/dark
    // toggle (cordova-ios picks light or dark status bar text to match).
    const header = $(".app-header");
    const paintStatusBar = () => window.statusbar.setBackgroundColor(getComputedStyle(header).backgroundColor);
    if (window.statusbar && window.cordova.platformId === "ios") {
      paintStatusBar();
      document.addEventListener("aidc:themechange", paintStatusBar);
    }
    const run = page === "map" ? startMap : page === "analytics" ? startAnalytics : null;
    if (run) {
      run().catch((error) => {
        console.error(error);
        const box = $("#app-notice");
        box.textContent = "The app could not start. Close it and open it again.";
        box.hidden = false;
      });
    }
  }

  // Cordova sends deviceready when its plugins are ready (in the browser build too).
  if (window.cordova) document.addEventListener("deviceready", start, false);
  else start();
})();
