/* Nearby search around a chosen point: nearest sites, sites within a
 * radius, and the country at the point (the Nearby tab, and a popup at the
 * tapped point on phones and tablets).
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { $, el, map, queryLayer, resultsLayer, desktop, run } = A;

  let queryPoint = null;
  const actionButtons = ["#run-nearest", "#run-within", "#run-country"].map((id) => $(id));

  function choosePoint(latlng) {
    queryPoint = latlng.wrap();
    lastNearby = null;
    queryLayer.clearLayers();
    clearResults();
    L.marker(latlng, {
      icon: L.divIcon({ className: "query-point", html: '<span aria-hidden="true">✕</span>', iconSize: [24, 24] }),
      interactive: false,
      keyboard: false,
    }).addTo(queryLayer);
    $("#query-point").textContent = `Point: ${queryPoint.lat.toFixed(2)}, ${queryPoint.lng.toFixed(2)}`;
    actionButtons.forEach((button) => (button.disabled = false));
    $("#clear-point").hidden = false;
    bootstrap.Tab.getOrCreateInstance($("#tab-nearby")).show();
    A.dismissHint();
  }

  // Nearby searches use the same search and filters as the map, so they
  // only find sites the map shows. "Only sites in map view" is left out:
  // the search zooms the map to its results, which would change the view.
  function nearbyFilters() {
    const params = A.filterParams();
    params.delete("bbox");
    return params;
  }

  function pointParams(extra = {}) {
    const params = nearbyFilters();
    params.set("lat", queryPoint.lat.toFixed(6));
    params.set("lon", queryPoint.lng.toFixed(6));
    for (const [name, value] of Object.entries(extra)) params.set(name, value);
    return params;
  }

  // The last successful nearby search, run again (without moving the map)
  // when the search or filters change, so its results always match the map.
  let lastNearby = null; // { filters, redo }
  function remember(redo) {
    lastNearby = { filters: nearbyFilters().toString(), redo };
  }
  function refreshNearby() {
    if (lastNearby && queryPoint && lastNearby.filters !== nearbyFilters().toString()) {
      run(lastNearby.redo);
    }
  }

  function clearResults() {
    resultsLayer.clearLayers();
    $("#results-heading").hidden = true;
    $("#results-note").hidden = true;
    $("#results").replaceChildren();
  }

  function showResults(heading, items) {
    const filtered = nearbyFilters().toString() !== "";
    $("#results-heading").textContent = heading;
    $("#results-heading").hidden = false;
    $("#results-note").hidden = !filtered;
    const empty = filtered ? "No sites match your search and filters here." : "No sites found.";
    $("#results").replaceChildren(...(items.length ? items : [el("li", { class: "text-secondary py-2" }, empty)]));
  }

  function fitTo(layer) {
    const bounds = layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, A.fitOptions);
  }

  async function nearest({ fit = true } = {}) {
    const data = await A.api("/api/datacenters/nearest/", pointParams({ n: 5 }));
    remember(() => nearest({ fit: false }));
    clearResults();
    const lines = L.geoJSON(
      data.features.map((f) => f.properties.link),
      { style: { className: "result-line", weight: 2, dashArray: "6 6" }, interactive: false },
    ).addTo(resultsLayer);
    if (fit) fitTo(lines);
    const count = data.features.length;
    showResults(
      count === 1 ? "Nearest site" : `Nearest ${count} sites`,
      data.features.map((f) =>
        A.siteButton(f, `${A.fmtKm(f.properties.distance_km)} · ${A.siteMW(f.properties)}`),
      ),
    );
  }

  function validRadius() {
    const input = $("#within-km");
    const error = $("#within-error");
    const km = Number(input.value);
    const ok = input.value !== "" && Number.isFinite(km) && km > 0 && km <= 5000;
    if (ok) input.removeAttribute("aria-invalid");
    else input.setAttribute("aria-invalid", "true");
    error.textContent = ok ? "" : "⚠ Enter a radius from 1 to 5000 km.";
    error.hidden = ok;
    return ok ? km : null;
  }

  async function within(km, { fit = true } = {}) {
    const data = await A.api("/api/datacenters/within/", pointParams({ km }));
    remember(() => within(km, { fit: false }));
    clearResults();
    const buffer = L.geoJSON(data.buffer, {
      style: { className: "result-area", weight: 2, fillOpacity: 0.1 },
      interactive: false,
    }).addTo(resultsLayer);
    if (fit) fitTo(buffer);
    const found = data.sites.features;
    showResults(
      `${found.length} ${found.length === 1 ? "site" : "sites"} within ${A.fmtKm(km)}`,
      found.map((f) => A.siteButton(f, `${A.fmtKm(f.properties.distance_km)} · ${A.siteMW(f.properties)}`)),
    );
  }

  async function countryHere({ fit = true } = {}) {
    clearResults();
    const data = await A.api("/api/countries/at/", pointParams());
    remember(() => countryHere({ fit: false }));
    const outline = L.geoJSON(data.country, { style: { className: "result-outline", weight: 4, fill: false }, interactive: false })
      .addTo(resultsLayer);
    if (fit) fitTo(outline);
    const c = data.country.properties;
    showResults(
      `${c.name}: ${c.site_count} ${c.site_count === 1 ? "site" : "sites"} · ${A.fmtMW(c.total_mw)} · ${A.fmtCost(c.total_cost_busd)}`,
      data.sites.features.map((f) => A.siteButton(f, `${f.properties.owner} · ${A.siteMW(f.properties)}`)),
    );
  }

  /** Popup at a tapped point offering the three nearby searches.
   *
   * Phones and tablets only: there the panel is hidden (a bottom sheet or a
   * side drawer) and opens only once the user picks a search, so a tap to
   * look around the map does not cover it. On desktop the Nearby tab is
   * always visible and already has these buttons.
   */
  function pointPopup(latlng) {
    const action = (label, primary, task) => {
      const button = el("button", { class: `btn ${primary ? "btn-primary" : "btn-outline-primary"} btn-sm`, type: "button" }, label);
      button.addEventListener("click", () => {
        map.closePopup();
        A.openNearbyPanel();
        task();
      });
      return button;
    };
    const content = el(
      "div",
      { class: "point-popup" },
      el("h2", { class: "h6" }, "Search near this point"),
      action($("#run-nearest").textContent, true, () => run(nearest)),
      action($("#run-within").textContent, true, () => {
        const radius = validRadius();
        if (radius !== null) run(() => within(radius));
        else $("#within-km").focus();
      }),
      action("Country here", false, () => run(countryHere)),
    );
    L.popup({ className: "point-popup-wrap", maxWidth: 240 }).setLatLng(latlng).setContent(content).openOn(map);
  }

  map.on("click", (event) => {
    choosePoint(event.latlng);
    if (!desktop.matches) pointPopup(event.latlng);
  });
  $("#use-centre").addEventListener("click", () => choosePoint(map.getCenter()));

  /** Undo a nearby search: remove the point, its results and their shapes. */
  function clearPoint() {
    queryPoint = null;
    lastNearby = null;
    queryLayer.clearLayers();
    clearResults();
    map.closePopup();
    $("#query-point").textContent = "No point chosen yet. Click the map, or search around the map centre.";
    actionButtons.forEach((button) => (button.disabled = true));
    $("#clear-point").hidden = true;
    $("#use-centre").focus(); // the clear button is gone; keep keyboard focus in the panel
  }
  $("#clear-point").addEventListener("click", clearPoint);

  // The radius button names its search, e.g. "Find within 250 km".
  $("#within-km").addEventListener("input", () => {
    const km = Number($("#within-km").value);
    const valid = $("#within-km").value !== "" && Number.isFinite(km) && km > 0 && km <= 5000;
    $("#run-within").textContent = valid ? `Find within ${km.toLocaleString("en")} km` : "Find within radius";
    if (valid) validRadius(); // a corrected value clears the old error message
  });
  $("#run-nearest").addEventListener("click", () => run(nearest));
  $("#run-country").addEventListener("click", () => run(countryHere));
  $("#within-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const km = validRadius();
    if (km !== null) run(() => within(km));
    else $("#within-km").focus();
  });

  Object.assign(A, { refreshNearby });
})();
