/* Area search: draw a shape or rectangle on the map (Leaflet.draw), or use
 * the map view, and list the sites inside it (or within a margin of it)
 * with their totals. Each new
 * area is saved on the server; the user's recent areas can be shown again.
 * One area at a time: drawing a new one replaces the old one.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { $, el, map, sidebar, desktop, run } = A;

  const shapeOptions = { className: "result-area", weight: 2, fillOpacity: 0.1 };
  const drawOptions = {
    // showArea is off: Leaflet.draw 1.0.4 throws while drawing a rectangle
    // with it on, and the server measures the area more accurately anyway.
    polygon: { allowIntersection: false, showArea: false, shapeOptions },
    rectangle: { showArea: false, shapeOptions },
  };
  const drawn = L.featureGroup().addTo(map);
  // The area grown by the margin; kept apart from "drawn" so the draw
  // toolbar's edit and delete only touch the shape the user drew.
  const marginLayer = L.layerGroup().addTo(map);
  map.addControl(
    new L.Control.Draw({
      position: "topleft",
      draw: { ...drawOptions, polyline: false, circle: false, marker: false, circlemarker: false },
      edit: { featureGroup: drawn },
    }),
  );

  let current = null; // { id, filters, sites }

  // ---- Drawing --------------------------------------------------------

  // While a shape is drawn or edited, a click on the map adds a corner;
  // it must not also pick a point for the nearby search (nearby.js).
  A.drawing = false;
  const DRAWING_HELP = {
    polygon: "Click the map to add corners. Click the first corner to finish, or press Escape to stop.",
    rectangle: "Press and drag on the map to draw the rectangle, or press Escape to stop.",
  };
  map.on("draw:drawstart draw:editstart draw:deletestart", (event) => {
    A.drawing = true;
    $("#drawing-help").textContent = DRAWING_HELP[event.layerType] || "";
    $("#drawing-help").hidden = !DRAWING_HELP[event.layerType];
  });
  map.on("draw:drawstop draw:editstop draw:deletestop", () => {
    // Leaflet fires the click of the last corner after drawstop.
    setTimeout(() => (A.drawing = false), 0);
    $("#drawing-help").hidden = true;
  });

  /** The polygon as GeoJSON, moved back into -180..180 if it was drawn on
   * a copy of the world (Leaflet keeps counting longitudes past ±180). */
  function areaGeometry(layer) {
    const geometry = layer.toGeoJSON().geometry;
    const lngs = geometry.coordinates[0].map(([lng]) => lng);
    const shift = 360 * Math.round((Math.min(...lngs) + Math.max(...lngs)) / 2 / 360);
    geometry.coordinates[0] = geometry.coordinates[0].map(([lng, lat]) => [lng - shift, lat]);
    return geometry;
  }

  function showArea(layer) {
    drawn.clearLayers();
    marginLayer.clearLayers();
    drawn.addLayer(layer);
  }

  // ---- Margin -----------------------------------------------------------

  const MAX_MARGIN = 500;
  /** The margin in km, or null (with an error message) if it is not valid. */
  function validMargin() {
    const input = $("#area-km");
    const error = $("#area-km-error");
    const km = input.value === "" ? 0 : Number(input.value);
    const ok = Number.isFinite(km) && km >= 0 && km <= MAX_MARGIN;
    if (ok) input.removeAttribute("aria-invalid");
    else input.setAttribute("aria-invalid", "true");
    error.textContent = ok ? "" : `⚠ Enter a margin from 0 to ${MAX_MARGIN} km.`;
    error.hidden = ok;
    return ok ? km : null;
  }
  // A new margin searches the current shape again.
  $("#area-km").addEventListener("change", () => {
    if (validMargin() === null) return;
    drawn.eachLayer((layer) => run(() => search(layer)));
  });

  map.on("draw:created", (event) => {
    showArea(event.layer);
    run(() => search(event.layer));
  });
  map.on("draw:edited", () => drawn.eachLayer((layer) => run(() => search(layer))));
  map.on("draw:deleted", clearArea);

  /** Start drawing from the panel buttons. On small screens the panel
   * covers the map, so it closes first. */
  function startDrawing(Handler, options) {
    const start = () => new Handler(map, options).enable();
    if (!desktop.matches && sidebar.classList.contains("show")) {
      sidebar.addEventListener("hidden.bs.offcanvas", start, { once: true });
      bootstrap.Offcanvas.getOrCreateInstance(sidebar).hide();
    } else {
      start();
    }
  }
  $("#draw-polygon").addEventListener("click", () => startDrawing(L.Draw.Polygon, drawOptions.polygon));
  $("#draw-rectangle").addEventListener("click", () => startDrawing(L.Draw.Rectangle, drawOptions.rectangle));

  // Drawing needs a pointer. The visible map is the same search for
  // keyboard and switch users (WCAG 2.5.7 Dragging Movements).
  $("#area-from-view").addEventListener("click", () => {
    const bounds = map.getBounds();
    const south = Math.max(bounds.getSouth(), -85);
    const north = Math.min(bounds.getNorth(), 85);
    let west = bounds.getWest();
    let east = bounds.getEast();
    if (east - west >= 360) [west, east] = [-180, 180];
    const layer = L.rectangle([[south, west], [north, east]], shapeOptions);
    showArea(layer);
    run(() => search(layer));
  });

  // ---- Search and results ---------------------------------------------

  async function search(layer) {
    const km = validMargin();
    if (km === null) {
      bootstrap.Tab.getOrCreateInstance($("#tab-area")).show();
      A.openPanel();
      $("#area-km").focus();
      return;
    }
    const data = await A.api("/api/area-searches/", A.searchFilters(), { area: areaGeometry(layer), km });
    showResults(data, { reveal: true });
    loadHistory();
  }

  /** Run a saved area again with the current search and filters. */
  async function rerun({ id }, options) {
    showResults(await A.api(`/api/area-searches/${id}/`, A.searchFilters()), options);
  }

  function refreshArea() {
    if (current && current.filters !== A.searchFilters().toString()) run(() => rerun(current));
  }

  /** List the sites found. reveal: also show the Area tab and, on small
   * screens, open the panel (not when a filter change refreshes them). */
  function showResults(data, { reveal = false } = {}) {
    const props = data.search.properties;
    const { site_count: count, total_mw: mw, total_cost_busd: cost } = data.summary;
    const filtered = A.searchFilters().toString() !== "";
    current = { id: data.search.id, filters: A.searchFilters().toString(), sites: data.sites.features };
    marginLayer.clearLayers();
    if (props.buffer) {
      L.geoJSON(props.buffer, { style: { className: "result-margin", weight: 2, dashArray: "6 6", fillOpacity: 0.05 }, interactive: false })
        .addTo(marginLayer);
    }
    const where = props.margin_km ? `in or within ${A.fmtKm(props.margin_km)} of this area` : "in this area";
    $("#area-heading").textContent = `${count} ${count === 1 ? "site" : "sites"} ${where}`;
    $("#area-summary").textContent =
      `${A.fmtMW(mw)} · ${A.fmtCost(cost)} · area ${Math.round(props.area_km2).toLocaleString("en")} km²`;
    $("#area-note").hidden = !filtered;
    for (const id of ["#area-heading", "#area-summary", "#area-actions"]) $(id).hidden = false;
    $("#area-csv").disabled = count === 0;
    const empty = filtered ? "No sites match your search and filters here." : "No sites in this area.";
    $("#area-sites").replaceChildren(
      ...(count
        ? current.sites.map((f) => A.siteButton(f, `${f.properties.owner} · ${A.siteMW(f.properties)}`))
        : [el("li", { class: "text-secondary py-2" }, empty)]),
    );
    if (reveal) {
      bootstrap.Tab.getOrCreateInstance($("#tab-area")).show();
      A.openPanel();
    }
  }

  function clearArea() {
    current = null;
    drawn.clearLayers();
    marginLayer.clearLayers();
    for (const id of ["#area-heading", "#area-summary", "#area-note", "#area-actions"]) $(id).hidden = true;
    $("#area-sites").replaceChildren();
  }
  $("#area-clear").addEventListener("click", () => {
    clearArea();
    $("#draw-polygon").focus(); // the clear button is gone; keep keyboard focus in the panel
  });

  // ---- CSV export -----------------------------------------------------

  /** One CSV cell. Text starting with = + - @ is prefixed with ' so a
   * spreadsheet shows it as text instead of running it as a formula
   * (numbers are written as they are: -95.3 is a longitude). */
  function csvCell(value) {
    if (typeof value === "number") return String(value);
    let text = value === null || value === undefined ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  $("#area-csv").addEventListener("click", () => {
    const columns = ["name", "owner", "users", "country", "power_mw", "capital_cost_busd", "h100e"];
    const rows = current.sites.map((f) => {
      const [lon, lat] = f.geometry.coordinates;
      return [...columns.map((name) => f.properties[name]), lat, lon];
    });
    const csv = [[...columns, "latitude", "longitude"], ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
    const name = `area-search-${current.id}.csv`;
    // An iOS app cannot download a link: the mobile app saves the file itself.
    if (A.client && A.client.saveFile) {
      A.run(() => A.client.saveFile(name, csv, "text/csv"));
      return;
    }
    const link = el("a", {
      href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })),
      download: name,
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  });

  // ---- Recent areas ---------------------------------------------------

  const dateFormat = new Intl.DateTimeFormat("en-IE", { dateStyle: "medium", timeStyle: "short" });

  async function loadHistory() {
    const data = await A.api("/api/area-searches/");
    $("#area-history").replaceChildren(
      ...(data.features.length
        ? data.features.map((f) => {
            const p = f.properties;
            const margin = p.margin_km ? ` · +${A.fmtKm(p.margin_km)}` : "";
            return el(
              "li",
              {},
              el(
                "button",
                { type: "button", onclick: () => run(() => showSaved(f)) },
                `${p.site_count} ${p.site_count === 1 ? "site" : "sites"} · ${A.fmtMW(p.total_mw)}`,
                el("span", { class: "detail" }, `${Math.round(p.area_km2).toLocaleString("en")} km²${margin} · ${dateFormat.format(new Date(p.created_at))}`),
              ),
            );
          })
        : [el("li", { class: "text-secondary py-2" }, "None yet.")]),
    );
  }

  /** Draw a saved area again (with its margin) and list what is in it now. */
  async function showSaved(feature) {
    const layer = L.geoJSON(feature, { style: shapeOptions }).getLayers()[0];
    showArea(layer);
    $("#area-km").value = String(feature.properties.margin_km);
    validMargin();
    const outline = feature.properties.buffer ? L.geoJSON(feature.properties.buffer) : layer;
    map.fitBounds(outline.getBounds(), A.fitOptions);
    await rerun(feature, { reveal: true });
  }

  // The list is loaded the first time the tab is opened.
  $("#tab-area").addEventListener("shown.bs.tab", () => run(loadHistory), { once: true });

  Object.assign(A, { refreshArea });
})();
