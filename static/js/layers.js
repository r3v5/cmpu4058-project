/* Map layers and legends: the "Layers" control with the choropleth
 * (total MW per country) and cluster links (each site to its nearest other
 * site), the choropleth legend with its table, and the circle size legend.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { el, map, choroplethLayer, linksLayer, run } = A;

  // ---- Choropleth -----------------------------------------------------

  const RAMP = [
    { below: 500, fill: "#d9d9d9", label: "< 500" },
    { below: 2000, fill: "#a6a6a6", label: "< 2 000" },
    { below: 10000, fill: "#595959", label: "< 10 000" },
    { below: Infinity, fill: "#000", label: "≥ 10 000" },
  ];
  const rampFill = (mw) => (mw <= 0 ? "#fff" : RAMP.find((step) => mw < step.below).fill);

  // Countries with sites, largest first: the same figures as the shading,
  // as text. The grey steps are not 3:1 apart (WCAG 1.4.11), and the
  // country tooltips need a mouse, so this table is the accessible version.
  let countryTotals = [];
  function countryTable() {
    return el(
      "details",
      { class: "legend-table" },
      el("summary", {}, "Show as table"),
      el(
        "div",
        { class: "legend-table-scroll", tabindex: "0", role: "region", "aria-label": "Total IT power per country" },
        el(
          "table",
          { class: "table table-sm mb-0" },
          el("caption", { class: "visually-hidden" }, "Countries with AI data centers, by total IT power"),
          el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Country"), el("th", { scope: "col", class: "text-end" }, "MW"), el("th", { scope: "col", class: "text-end" }, "Sites"))),
          el(
            "tbody",
            {},
            countryTotals.map((p) =>
              el("tr", {}, el("th", { scope: "row" }, p.name), el("td", { class: "text-end" }, Math.round(p.total_mw).toLocaleString("en")), el("td", { class: "text-end" }, String(p.site_count))),
            ),
          ),
        ),
      ),
    );
  }

  const choroplethLegend = L.control({ position: "bottomright" });
  choroplethLegend.onAdd = () => {
    const legend = el(
      "div",
      { class: "map-legend" },
      el("div", { class: "fw-bold" }, "Total MW per country"),
      el("div", {}, el("span", { class: "ramp", style: "background:#fff" }), "0"),
      RAMP.map((step) => el("div", {}, el("span", { class: "ramp", style: `background:${step.fill}` }), step.label)),
      countryTable(),
    );
    L.DomEvent.disableClickPropagation(legend);
    L.DomEvent.disableScrollPropagation(legend);
    return legend;
  };

  const closeCountryTips = () => choroplethLayer.eachLayer((group) => group.eachLayer((layer) => layer.closeTooltip()));

  let choroplethLoaded = false;
  async function toggleChoropleth(on) {
    if (!on) {
      map.removeLayer(choroplethLayer);
      choroplethLegend.remove();
      return;
    }
    if (!choroplethLoaded) {
      const data = await A.api("/api/countries/stats/");
      countryTotals = data.features
        .map((f) => f.properties)
        .filter((p) => p.site_count > 0)
        .sort((a, b) => b.total_mw - a.total_mw);
      L.geoJSON(data, {
        pane: "choropleth",
        style: (f) => ({ fillColor: rampFill(f.properties.total_mw), fillOpacity: 0.75, color: "#000", weight: 0.5 }),
        onEachFeature: (f, layer) => {
          const p = f.properties;
          layer.bindTooltip(el("span", {}, `${p.name}: ${A.fmtMW(p.total_mw)} · ${p.site_count} sites`), { sticky: true });
        },
      }).addTo(choroplethLayer);
      choroplethLoaded = true;
    }
    choroplethLayer.addTo(map);
    choroplethLegend.addTo(map);
  }

  // ---- Cluster links --------------------------------------------------

  const linksOn = () => A.$("#toggle-links").checked;
  function drawLinks() {
    linksLayer.clearLayers();
    const links = A.sites.map((f) => f.properties.nearest_link).filter(Boolean);
    L.geoJSON(links, { style: { color: "#555", weight: 1 }, interactive: false }).addTo(linksLayer);
  }
  function toggleLinks(on) {
    if (on) {
      drawLinks();
      linksLayer.addTo(map);
    } else {
      map.removeLayer(linksLayer);
    }
  }

  // ---- Layers control -------------------------------------------------

  function checkbox(id, text, description, onChange) {
    const input = el("input", { class: "form-check-input", type: "checkbox", id, "aria-describedby": `${id}-help` });
    input.addEventListener("change", () => run(() => onChange(input.checked)));
    return el(
      "div",
      { class: "form-check" },
      input,
      el("label", { class: "form-check-label", for: id }, text),
      el("div", { class: "layer-help", id: `${id}-help` }, description),
    );
  }

  // Layer checkboxes and the size legend share one <details> control. It is
  // open on wider screens; on phones (portrait or landscape) it is a single
  // "Layers" button, so nothing covers the small map.
  const phone = window.matchMedia("(max-width: 575.98px), (max-height: 500px)");
  const sizeLegend = el("div", { class: "size-legend" });
  const layersBox = el(
    "details",
    { class: "map-toggles" },
    el("summary", {}, "Layers"),
    checkbox("toggle-choropleth", "Choropleth (MW)", "Shades countries by total IT power.", toggleChoropleth),
    checkbox("toggle-links", "Cluster links", "Joins each site to its nearest other site.", toggleLinks),
    sizeLegend,
  );
  layersBox.open = !phone.matches;
  const toggles = L.control({ position: "topright" });
  toggles.onAdd = () => {
    L.DomEvent.disableClickPropagation(layersBox);
    L.DomEvent.disableScrollPropagation(layersBox);
    return layersBox;
  };
  toggles.addTo(map);
  // Collapse again when the screen becomes phone-sized (rotation, resize)
  // and after a tap on the map, so the box never stays over the map there.
  phone.addEventListener("change", (event) => (layersBox.open = !event.matches));
  map.on("click", () => {
    if (phone.matches) layersBox.open = false;
  });

  /** "Circles sized by …" with three nested reference circles. */
  function renderSizeLegend() {
    const metric = A.SIZES[A.sizeMetric()];
    const size = A.MAX_RADIUS * 2 + 2;
    const labelX = size + 8;
    // Nested circles sharing their bottom edge; each label sits to the right
    // of its circle's top, joined by a short line.
    const circles = metric.legend
      .map((value, i) => {
        const r = A.radiusFor(value);
        const top = size - 1 - 2 * r;
        const labelY = Math.max(top, i * 12) + 4;
        return `<circle cx="${size / 2}" cy="${size - 1 - r}" r="${r}" fill="none" stroke="#000"/>` +
          `<line x1="${size / 2}" y1="${top}" x2="${labelX - 2}" y2="${labelY - 4}" stroke="#555" stroke-width="0.75"/>` +
          `<text x="${labelX}" y="${labelY}">${metric.short(value)}</text>`;
      })
      .join("");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", size + 44);
    svg.setAttribute("height", size);
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = circles; // built only from the constants above
    sizeLegend.replaceChildren(
      el("div", { class: "legend-intro" }, "Circles sized by"),
      el("div", { class: "fw-bold" }, metric.title),
      svg,
      el("div", { class: "visually-hidden" }, `Reference sizes: ${metric.legend.map(metric.format).join(", ")}.`),
    );
  }

  Object.assign(A, { closeCountryTips, linksOn, drawLinks, renderSizeLegend });
})();
