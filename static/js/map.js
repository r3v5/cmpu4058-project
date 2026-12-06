/* The Leaflet map: base tiles and basemaps, layer groups, clustered site
 * circles (sized and coloured by the chosen measure), their value tooltip
 * and popups, and the site buttons used in every list.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { $, el, mapElement, filterForm, sidebar, reduceMotion, desktop } = A;

  // ---- Map ------------------------------------------------------------

  const map = L.map(mapElement, {
    keyboard: true,
    worldCopyJump: true,
    zoomAnimation: !reduceMotion,
    fadeAnimation: !reduceMotion,
    markerZoomAnimation: !reduceMotion,
  }).setView([30, 0], 2);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  map.attributionControl.addAttribution(
    'Data: <a href="https://epoch.ai/data/data_centers">Epoch AI</a> (CC BY) · Borders: Natural Earth',
  );

  // Basemaps are the same OpenStreetMap tiles with a CSS filter on the tile
  // pane (app.css), so switching needs no new tiles or tile provider.
  const BASEMAPS = { standard: "Standard", dark: "Dark" };
  function setBasemap(name) {
    map.getPane("tilePane").dataset.basemap = name;
    mapElement.dataset.basemap = name; // lines and marks take colours that show on it (app.css)
  }

  map.createPane("choropleth").style.zIndex = 350; // below the markers and results
  const choroplethLayer = L.layerGroup();
  const linksLayer = L.layerGroup();
  const queryLayer = L.layerGroup().addTo(map);
  const resultsLayer = L.layerGroup().addTo(map);
  // From this zoom on every marker is drawn on its own, so a site chosen
  // from a list is visible under its popup.
  const SITE_ZOOM = 9;
  const cluster = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 40,
    disableClusteringAtZoom: SITE_ZOOM,
    animate: !reduceMotion,
    // Leaflet makes each cluster a focusable role="button"; the hidden text
    // gives it a name ("12 sites: zoom in") instead of a bare number.
    iconCreateFunction: (group) =>
      L.divIcon({
        html: `${group.getChildCount()}<span class="visually-hidden"> sites: zoom in</span>`,
        className: "cluster-icon",
        iconSize: L.point(36, 36),
      }),
  }).addTo(map);
  // A cluster opened from the keyboard disappears as the map zooms in: keep
  // focus on the map, where Tab reaches the sites now shown.
  cluster.on("clusterclick", (event) => {
    if (event.layer.getElement() === document.activeElement) {
      map.once("moveend", () => mapElement.focus({ preventScroll: true }));
    }
  });

  const fitOptions = { padding: [30, 30], maxZoom: 8, animate: !reduceMotion };

  // ---- Markers --------------------------------------------------------

  A.sites = []; // GeoJSON features currently shown (set by filters.js)

  // Circle size: area proportional to the chosen value, as on the Epoch AI
  // map. legend[0] is drawn at MAX_RADIUS; the other two show the scale.
  const MAX_RADIUS = 22;
  const MIN_RADIUS = 3;
  const SIZES = {
    power_mw: { title: "IT Power (MW)", legend: [1000, 500, 100], format: A.fmtMW, short: (v) => v.toLocaleString("en") },
    capital_cost_busd: { title: "Capital cost ($B)", legend: [40, 16, 4], format: A.fmtCost, short: (v) => `$${v}B` },
    h100e: { title: "H100 equivalents", legend: [1e6, 4e5, 1e5], format: A.fmtH100e, short: A.shortCount },
  };
  const sizeMetric = () => filterForm.elements.size.value;

  // Circle colour: four steps of the "inferno" ramp (colour-blind safe,
  // light to dark), split at the three legend values, so a bigger value is
  // both a bigger and a darker circle. Colour repeats the size; it is never
  // the only way to read a value (tooltip, popup and aria-label have it).
  const SITE_COLOURS = ["#fca50a", "#dd513a", "#932667", "#420a68"];
  const NOT_RUNNING_COLOUR = "#8c9596";
  function colourFor(value, metric = sizeMetric()) {
    if (!(value > 0)) return NOT_RUNNING_COLOUR;
    const [high, middle, low] = SIZES[metric].legend;
    return SITE_COLOURS[value >= high ? 3 : value >= middle ? 2 : value >= low ? 1 : 0];
  }

  function radiusFor(value, metric = sizeMetric()) {
    const reference = SIZES[metric].legend[0];
    return Math.max(MIN_RADIUS, MAX_RADIUS * Math.sqrt(Math.max(value, 0) / reference));
  }

  function markerStyle(props) {
    // bubblingMouseEvents: false, so tapping a site opens its popup and
    // does not also count as a tap on the map (which picks a search point).
    // The outline colour comes from the site-circle class (theme).
    return {
      radius: radiusFor(props[sizeMetric()]), className: "site-circle", weight: 1,
      fillColor: colourFor(props[sizeMetric()]), fillOpacity: 0.9, bubblingMouseEvents: false,
    };
  }

  /** A popup no taller than the map; longer content scrolls inside it.
   * Otherwise opening it (or the weather making it grow) pans the map so far
   * that its circle leaves the view: markercluster then removes the circle,
   * which closes the popup. Short maps are phones, and landscape tablets. */
  function capPopupHeight(popup) {
    popup.options.maxHeight = Math.max(120, map.getSize().y - 70);
  }

  /** Re-measure the open popup after its content grew, so Leaflet pans the
   * map to show all of it (it only does that by itself when it opens).
   *
   * A circle's popup is built by a function, and update() would call it
   * again: a fresh popup without the weather. So the popup keeps the shown
   * element until it closes, then gets its function back for the next open.
   */
  function refitPopup(node) {
    map.eachLayer((layer) => {
      if (!(layer instanceof L.Popup) || !layer.isOpen()) return;
      capPopupHeight(layer);
      const content = layer.getContent();
      if (typeof content === "function") {
        layer.setContent(node.closest(".site-popup")); // also re-measures and pans
        layer.once("remove", () => layer.setContent(content));
      } else {
        layer.update();
      }
    });
  }

  /** "Current weather" button; the answer replaces it in the popup. */
  function weatherSection(feature) {
    const section = el("div", { class: "weather", "aria-live": "polite" });
    const button = el("button", { class: "btn btn-outline-primary btn-sm w-100", type: "button" }, "Current weather");
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "Loading weather…";
      try {
        const w = await A.api(`/api/datacenters/${feature.id}/weather/`);
        const value = (v, unit) => (v === null || v === undefined ? "—" : `${Math.round(v)}${unit}`);
        const rows = [
          ["Now", w.description || "—"],
          ["Temperature", value(w.temperature_c, " °C")],
          ["Feels like", value(w.feels_like_c, " °C")],
          ["Humidity", value(w.humidity, "%")],
          ["Wind", value(w.wind_kph, " km/h")],
        ];
        section.replaceChildren(
          el("h3", { class: "h6 mb-1" }, "Current weather"),
          el("dl", {}, rows.map(([term, v]) => [el("dt", {}, term), el("dd", {}, v)])),
          w.cooling ? el("p", { class: `cooling-note cooling-${w.cooling.level}` }, w.cooling.text) : null,
          el("p", { class: "weather-source" }, "XWeather, nearest station"),
        );
      } catch (error) {
        section.replaceChildren(el("p", { class: "weather-error" }, `⚠ ${error.message}`), button);
        button.disabled = false;
        button.textContent = "Try again";
        if (!(error instanceof A.ApiError)) console.error(error);
      }
      refitPopup(section);
    });
    section.append(button);
    return section;
  }

  function popupContent(feature) {
    const props = feature.properties;
    const rows = [
      ["Owner", props.owner],
      ["Users", props.users || "—"],
      ["Country", props.country || "—"],
      ["IT Power", A.siteMW(props)],
      ["Capital cost", A.siteCost(props)],
      ["H100 equivalents", A.siteH100e(props)],
    ];
    if (props.nearest_km !== null && props.nearest_km !== undefined) {
      rows.push(["Nearest other site", A.fmtKm(props.nearest_km)]);
    }
    return el(
      "div",
      { class: "site-popup" },
      el("h2", { class: "h6" }, props.name),
      el("dl", {}, rows.map(([term, value]) => [el("dt", {}, term), el("dd", {}, value)])),
      weatherSection(feature),
      // editor.js adds "Edit site" for accounts that may edit.
      A.popupActions ? A.popupActions(feature) : null,
    );
  }

  function latLngOf(feature) {
    const [lon, lat] = feature.geometry.coordinates;
    return L.latLng(lat, lon);
  }

  /** The value a circle is sized by, e.g. "1,037 MW". */
  function sizeValue(props) {
    const value = props[sizeMetric()];
    return value > 0 ? SIZES[sizeMetric()].format(value) : A.NOT_OPERATIONAL;
  }

  // One value tooltip for all circles, shown on hover and on keyboard focus.
  // WCAG 1.4.13: the pointer can move onto it without it closing, it stays
  // until the pointer or focus leaves, and Escape closes it.
  const valueTip = L.tooltip({ direction: "top", className: "value-tooltip", interactive: true });
  let tipTimer;
  function showValueTip(marker) {
    clearTimeout(tipTimer);
    valueTip.options.offset = L.point(0, -marker.getRadius());
    valueTip.setLatLng(marker.getLatLng()).setContent(sizeValue(marker.feature.properties)).openOn(map);
  }
  function hideValueTip() {
    clearTimeout(tipTimer);
    valueTip.close();
  }
  function hideValueTipSoon() {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(hideValueTip, 300); // time to move the pointer onto it
  }
  valueTip.once("add", () => {
    const node = valueTip.getElement();
    node.addEventListener("mouseenter", () => clearTimeout(tipTimer));
    node.addEventListener("mouseleave", hideValueTipSoon);
    L.DomEvent.disableClickPropagation(node); // a click on it is not a map click
  });

  /** Make a drawn circle a keyboard button: Tab to it, Enter or Space opens its popup. */
  function makeFocusable(marker) {
    const node = marker.getElement();
    const props = marker.feature.properties;
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", `${props.name}, ${sizeValue(props)}`);
    node.addEventListener("focus", () => showValueTip(marker));
    node.addEventListener("blur", hideValueTip);
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation(); // not a map key press
      popupOpeners.set(marker.getPopup(), node);
      marker.openPopup();
    });
  }

  function renderMarkers() {
    hideValueTip();
    cluster.clearLayers();
    cluster.addLayers(
      A.sites.map((feature) => {
        const marker = L.circleMarker(latLngOf(feature), markerStyle(feature.properties));
        marker.feature = feature;
        marker.bindPopup(() => popupContent(feature));
        marker.on("mouseover", () => showValueTip(marker));
        marker.on("mouseout", hideValueTipSoon);
        // The cluster group adds and removes circles as the zoom changes, and
        // each add draws a new SVG element.
        marker.on("add", () => makeFocusable(marker));
        return marker;
      }),
    );
    A.renderSizeLegend();
  }

  // A popup opened from the keyboard or a list takes the focus, so screen
  // readers read it. Closing it gives focus back to the element that opened
  // it, unless the user has already moved focus somewhere else.
  const popupOpeners = new WeakMap(); // popup -> element that opened it
  // A closed side panel is visibility: hidden, which still has a size.
  const isVisible = (node) =>
    node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  // Leaflet draws its controls above popups. On a phone a popup is nearly
  // as wide as the map, so the controls at the top would cover its edges:
  // hide them while a popup is open (app.css).
  const narrow = window.matchMedia("(max-width: 575.98px)");
  map.on("popupopen", (event) => {
    mapElement.classList.toggle("popup-open", narrow.matches);
    const before = event.popup.options.maxHeight;
    capPopupHeight(event.popup);
    if (event.popup.options.maxHeight !== before) event.popup.update();
  });
  map.on("popupclose", () => mapElement.classList.remove("popup-open"));
  map.on("popupopen", (event) => {
    if (!popupOpeners.has(event.popup)) return;
    const heading = event.popup.getElement().querySelector("h2");
    heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  });
  map.on("popupclose", (event) => {
    const opener = popupOpeners.get(event.popup);
    popupOpeners.delete(event.popup);
    const active = document.activeElement;
    if (!opener || (active !== document.body && !event.popup.getElement().contains(active))) return;
    // On phones the list is in the closed panel: use the ☰ button that opens it.
    const menuButton = $("[aria-controls='sidebar']");
    (isVisible(opener) ? opener : isVisible(menuButton) ? menuButton : mapElement).focus({ preventScroll: true });
  });

  /** Zoom to a site chosen from a list and open its popup.
   *
   * A standalone popup, not the marker's own: with "Only sites in map view"
   * a nearby result can lie outside the view, so it has no marker yet.
   * (markercluster's zoomToShowLayer never calls back for circle markers.)
   */
  function showSite(feature, opener) {
    const latlng = latLngOf(feature);
    const reveal = () => {
      map.once("moveend", () => {
        const popup = L.popup({ offset: [0, -4] }).setLatLng(latlng).setContent(popupContent(feature));
        popupOpeners.set(popup, opener);
        popup.openOn(map);
      });
      map.setView(latlng, Math.max(map.getZoom(), SITE_ZOOM), { animate: !reduceMotion });
    };
    if (!desktop.matches && sidebar.classList.contains("show")) {
      // Wait until the panel has closed and handed focus back to ☰, then
      // open the popup and focus it.
      sidebar.addEventListener("hidden.bs.offcanvas", reveal, { once: true });
      bootstrap.Offcanvas.getOrCreateInstance(sidebar).hide();
    } else {
      reveal();
    }
  }

  function siteButton(feature, detail) {
    return el(
      "li",
      {},
      el(
        "button",
        { type: "button", "data-id": feature.id, onclick: (event) => showSite(feature, event.currentTarget) },
        feature.properties.name,
        el("span", { class: "detail" }, detail),
      ),
    );
  }

  Object.assign(A, {
    map, choroplethLayer, linksLayer, queryLayer, resultsLayer, cluster, fitOptions,
    BASEMAPS, setBasemap, SIZES, MAX_RADIUS, SITE_COLOURS, NOT_RUNNING_COLOUR, sizeMetric, radiusFor, colourFor,
    renderMarkers, hideValueTip, siteButton, showSite,
  });
})();
