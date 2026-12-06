/* Map layers and legends: the "Layers" control with the basemap choice,
 * the choropleth (total MW per country) and cluster links (each site to its
 * nearest other site), the choropleth legend with its table, and the legend
 * for circle size and colour.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { el, map, choroplethLayer, linksLayer, run } = A;

  // ---- Choropleth -----------------------------------------------------

  // Sequential yellow-green-blue ramp (ColorBrewer YlGnBu, colour-blind
  // safe), light to dark. Countries without sites are not filled.
  const RAMP = [
    { below: 500, fill: "#c7e9b4", label: "< 500" },
    { below: 2000, fill: "#7fcdbb", label: "< 2 000" },
    { below: 10000, fill: "#1d91c0", label: "< 10 000" },
    { below: Infinity, fill: "#253494", label: "≥ 10 000" },
  ];
  const rampFill = (mw) => RAMP.find((step) => mw < step.below).fill;

  // Countries with sites, largest first: the same figures as the shading,
  // as text. Neighbouring steps are not all 3:1 apart (WCAG 1.4.11), and the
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

  // Bottom left: the Layers box fills the right-hand side on shorter screens.
  const choroplethLegend = L.control({ position: "bottomleft" });
  choroplethLegend.onAdd = () => {
    const legend = el(
      "div",
      { class: "map-legend" },
      el("div", { class: "fw-bold" }, "Total MW per country"),
      el("div", {}, el("span", { class: "ramp", style: "background:transparent" }), "0 (not filled)"),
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
        style: (f) => {
          const mw = f.properties.total_mw;
          return mw > 0
            ? { className: "country-shape", fillColor: rampFill(mw), fillOpacity: 0.7, weight: 0.5 }
            : { className: "country-shape", fillOpacity: 0, weight: 0.5 };
        },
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
    L.geoJSON(links, { style: { className: "link-line", weight: 1 }, interactive: false }).addTo(linksLayer);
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
    basemapChoice(),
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

  // ---- Basemap ----------------------------------------------------------
  // Standard (colour) in light mode, Dark in dark mode. A basemap picked in
  // the Layers box is remembered until the theme is switched again: then
  // the map follows the theme.

  const BASEMAP_KEY = "aidcm.basemap";
  function chosenBasemap() {
    try {
      const name = localStorage.getItem(BASEMAP_KEY);
      return name in A.BASEMAPS ? name : null;
    } catch {
      return null;
    }
  }
  const themeBasemap = () => (document.documentElement.dataset.bsTheme === "dark" ? "dark" : "standard");

  function showBasemap(name) {
    A.setBasemap(name);
    for (const radio of layersBox.querySelectorAll("input[name='basemap']")) radio.checked = radio.value === name;
  }

  function basemapChoice() {
    return el(
      "fieldset",
      { class: "basemap-choice" },
      el("legend", {}, "Basemap"),
      el("div", { class: "basemap-options" }, Object.entries(A.BASEMAPS).map(([name, label]) =>
        el(
          "div",
          { class: "form-check" },
          el("input", {
            class: "form-check-input", type: "radio", name: "basemap", id: `basemap-${name}`, value: name,
            onchange: () => {
              try {
                localStorage.setItem(BASEMAP_KEY, name);
              } catch {
                /* private mode: the choice lasts until the page is closed */
              }
              A.setBasemap(name);
            },
          }),
          el("label", { class: "form-check-label", for: `basemap-${name}` }, label),
        ),
      )),
    );
  }

  showBasemap(chosenBasemap() || themeBasemap());
  document.addEventListener("aidc:themechange", () => {
    try {
      localStorage.removeItem(BASEMAP_KEY);
    } catch {
      /* private mode: nothing was stored */
    }
    showBasemap(themeBasemap());
  });

  /** "Circles sized by …": three nested reference circles, then the colour steps. */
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
        return `<circle cx="${size / 2}" cy="${size - 1 - r}" r="${r}" fill="none" stroke="currentColor"/>` +
          `<line x1="${size / 2}" y1="${top}" x2="${labelX - 2}" y2="${labelY - 4}" stroke-width="0.75"/>` +
          `<text x="${labelX}" y="${labelY}">${metric.short(value)}</text>`;
      })
      .join("");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", size + 44);
    svg.setAttribute("height", size);
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = circles; // built only from the constants above
    // Colour steps, split at the same three values: "< 100", "100–500", …
    const [high, middle, low] = metric.legend.map(metric.short);
    const steps = [
      [A.SITE_COLOURS[0], `< ${low}`],
      [A.SITE_COLOURS[1], `${low}–${middle}`],
      [A.SITE_COLOURS[2], `${middle}–${high}`],
      [A.SITE_COLOURS[3], `≥ ${high}`],
      [A.NOT_RUNNING_COLOUR, "Not yet operational"],
    ];
    sizeLegend.replaceChildren(
      el("div", { class: "legend-intro" }, "Circles sized and coloured by"),
      el("div", { class: "fw-bold" }, metric.title),
      svg,
      el("div", { class: "visually-hidden" }, `Reference sizes: ${metric.legend.map(metric.format).join(", ")}.`),
      el(
        "div",
        { class: "colour-steps", "aria-hidden": "true" },
        steps.map(([colour, label]) => [el("span", { class: "swatch", style: `background:${colour}` }), el("span", {}, label)]),
      ),
    );
  }

  Object.assign(A, { closeCountryTips, linksOn, drawLinks, renderSizeLegend });
})();
