/* Shared helpers for the map page: the window.AIDC namespace, DOM and
 * number formatting helpers, and the JSON API client.
 *
 * The map page loads these scripts in order (all with defer): core.js,
 * map.js, filters.js, nearby.js, area.js, layers.js, ui.js, and editor.js
 * for accounts that may edit. Each file adds its
 * functions to window.AIDC; a call to a function from a later file runs
 * only after all files have loaded (on an event or on the first load).
 *
 * All data comes from the REST API (/api/...). Text from the data is always
 * inserted with textContent (through el()), never as HTML.
 *
 * The mobile app (mobile/) runs these same files. It sets window.AIDC_CLIENT
 * first; its fetch() adds the API address and the token header, keeps
 * copies for offline use and sends the user to sign in after a 401.
 */
"use strict";

(() => {
  const $ = (selector) => document.querySelector(selector);

  // ---- Small helpers --------------------------------------------------

  /** Create an element. Strings in children become text nodes. */
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (name === "class") node.className = value;
      else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child !== null && child !== undefined) node.append(child);
    }
    return node;
  }

  const fmtMW = (mw) => `${Math.round(mw).toLocaleString("en")} MW`;
  const fmtCost = (busd) => `$${busd.toFixed(1)}B`;
  /** Short H100-equivalent count: 1.11M, 293k or 850. */
  function shortCount(n) {
    if (n >= 1e6) return `${Number((n / 1e6).toFixed(2))}M`;
    if (n >= 1e3) return `${Math.round(n / 1e3).toLocaleString("en")}k`;
    return String(Math.round(n));
  }
  const fmtH100e = (n) => `${shortCount(n)} H100e`;
  // Epoch AI records only current figures, so a site that is not running
  // yet has 0 MW and $0 cost. Show that in words instead of as a zero.
  const NOT_OPERATIONAL = "Not yet operational";
  const siteMW = (props) => (props.power_mw > 0 ? fmtMW(props.power_mw) : NOT_OPERATIONAL);
  const siteH100e = (props) => (props.h100e > 0 ? fmtH100e(props.h100e) : "—");
  const siteCost = (props) => (props.capital_cost_busd > 0 ? fmtCost(props.capital_cost_busd) : "—");
  const fmtKm = (km) => `${km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString("en")} km`;
  const FIELD_LABELS = {
    lat: "Latitude", lon: "Longitude", km: "Radius", n: "Number of sites", area: "Area",
    name: "Name", owner: "Owner", users: "Users", power_mw: "IT power", capital_cost_busd: "Capital cost",
    h100e: "H100 equivalents", address: "Address", location: "Location",
  };

  // ---- API ------------------------------------------------------------

  /** A failure with a message to show. fields: the API's errors per field (400). */
  class ApiError extends Error {
    constructor(message, fields = null) {
      super(message);
      this.fields = fields;
    }
  }

  function csrfToken() {
    const match = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  /** fetch() for the API: the mobile app's client, or the browser session
   * with its CSRF token on this site. */
  const client = window.AIDC_CLIENT || null;
  function apiFetch(url, init) {
    if (client) return client.fetch(url, init);
    return fetch(url, { ...init, credentials: "same-origin", headers: { ...init.headers, "X-CSRFToken": csrfToken() } });
  }

  const mapElement = $("#map");
  let pending = 0;
  function setLoading(delta) {
    pending += delta;
    $("#loading").hidden = pending === 0;
    mapElement.setAttribute("aria-busy", pending > 0 ? "true" : "false");
  }

  /** Call a JSON API path: GET, or POST with a JSON body (or another
   * method, e.g. PATCH or DELETE). Failures become an ApiError with a plain
   * message. */
  async function api(path, params, payload, method = payload === undefined ? "GET" : "POST") {
    const url = params && params.toString() ? `${path}?${params}` : path;
    const headers = { Accept: "application/json" };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    setLoading(1);
    try {
      let response;
      try {
        response = await apiFetch(url, {
          method,
          headers,
          body: payload === undefined ? undefined : JSON.stringify(payload),
        });
      } catch {
        throw new ApiError("Cannot reach the server. Check your connection and try again.");
      }
      if (response.status === 204) return null; // deleted: no body
      if (response.ok) return response.json();
      const body = await response.json().catch(() => ({}));
      if (response.status === 403 && /permission/i.test(body.detail || "")) {
        throw new ApiError("Your account may not make this change.");
      }
      if (response.status === 401 || response.status === 403) {
        throw new ApiError("Your session has ended. Please sign in again.");
      }
      if (response.status === 404) throw new ApiError(body.detail || "Nothing was found here.");
      // An outside service failed or is not set up (weather): its message is safe to show.
      if ((response.status === 502 || response.status === 503) && typeof body.detail === "string") {
        throw new ApiError(body.detail);
      }
      if (response.status === 400) {
        const messages = Object.entries(body).map(
          ([field, errors]) => `${FIELD_LABELS[field] || field}: ${[].concat(errors).join(" ")}`,
        );
        throw new ApiError(messages.join(" ") || "Some values are not valid.", body);
      }
      throw new ApiError("Something went wrong on the server. Please try again.");
    } finally {
      setLoading(-1);
    }
  }

  function showAlert(message) {
    const alert = el(
      "div",
      { class: "alert alert-app alert-dismissible", role: "alert" },
      el("span", { "aria-hidden": "true" }, "⚠ "),
      message,
      el("button", { type: "button", class: "btn-close", "data-bs-dismiss": "alert", "aria-label": "Close message" }),
    );
    $("#alerts").replaceChildren(alert);
  }

  /** Run an async task and show any error as an alert. */
  async function run(task) {
    try {
      await task();
    } catch (error) {
      if (error instanceof ApiError) showAlert(error.message);
      else {
        console.error(error);
        showAlert("Something went wrong. Please try again.");
      }
    }
  }

  window.AIDC = {
    // Page elements and screen sizes used by several files.
    $,
    mapElement,
    filterForm: $("#filters"),
    sidebar: $("#sidebar"),
    reduceMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    desktop: window.matchMedia("(min-width: 992px)"),
    tablet: window.matchMedia("(min-width: 768px)"),
    // Helpers
    el, fmtMW, fmtCost, shortCount, fmtH100e, NOT_OPERATIONAL, siteMW, siteH100e, siteCost, fmtKm,
    api, run, ApiError, FIELD_LABELS, client,
  };
})();
