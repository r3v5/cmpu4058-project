/* Search and filters: the filter form (validation, "Only sites in map
 * view", active filter chips) and loading the sites that match from
 * /api/datacenters/ into the map and the sites list.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { $, el, map, filterForm, reduceMotion, run } = A;

  const RANGES = [
    { min: "mw_min", max: "mw_max", error: "#mw-error", label: "IT Power", unit: (v) => `${v.toLocaleString("en")} MW` },
    { min: "cost_min", max: "cost_max", error: "#cost-error", label: "Capital cost", unit: (v) => `$${v}B` },
    { min: "h100e_min", max: "h100e_max", error: "#h100e-error", label: "H100e", unit: A.shortCount },
  ];

  /** Check the min/max fields before calling the API. */
  function validateFilters() {
    let valid = true;
    for (const range of RANGES) {
      const inputs = [filterForm.elements[range.min], filterForm.elements[range.max]];
      const error = $(range.error);
      let message = "";
      inputs.forEach((input) => input.removeAttribute("aria-invalid"));
      for (const input of inputs) {
        const value = Number(input.value);
        if (input.validity.badInput || (input.value !== "" && (!Number.isFinite(value) || value < 0))) {
          message = `${range.label}: enter a number of 0 or more.`;
          input.setAttribute("aria-invalid", "true");
        }
      }
      const [min, max] = inputs.map((input) => input.value);
      if (!message && min !== "" && max !== "" && Number(min) > Number(max)) {
        message = `${range.label}: the minimum is larger than the maximum.`;
        inputs.forEach((input) => input.setAttribute("aria-invalid", "true"));
      }
      error.textContent = message ? `⚠ ${message}` : "";
      error.hidden = !message;
      if (message) valid = false;
    }
    return valid;
  }

  const inViewBox = $("#f-in-view");

  /** The visible map area as "min_lon,min_lat,max_lon,max_lat" for ?bbox=.
   *
   * Leaflet longitudes keep growing past ±180 when the user pans round the
   * world, so the box is shifted back into -180..180 first. A view that
   * crosses the date line, or shows the whole world, uses every longitude.
   */
  function viewBbox() {
    const bounds = map.getBounds();
    let west = bounds.getWest();
    let east = bounds.getEast();
    const shift = Math.floor((west + 180) / 360) * 360;
    west -= shift;
    east -= shift;
    if (east - west >= 360 || east > 180) [west, east] = [-180, 180];
    const south = Math.max(bounds.getSouth(), -90);
    const north = Math.min(bounds.getNorth(), 90);
    return [west, south, east, north].map((n) => n.toFixed(4)).join(",");
  }

  /** Query string for the API: search + filters ("size" only changes the drawing). */
  function filterParams() {
    const params = new URLSearchParams();
    for (const [name, value] of new FormData(filterForm)) {
      if (name !== "size" && String(value).trim() !== "") params.append(name, String(value).trim());
    }
    if (inViewBox.checked) params.set("bbox", viewBbox());
    return params;
  }

  // Nearby and area searches use the same search and filters as the map,
  // so they only find sites the map shows. "Only sites in map view" is left
  // out: these searches have their own boundary, and zoom the map to it.
  function searchFilters() {
    const params = filterParams();
    params.delete("bbox");
    return params;
  }

  /** Number of active filters, shown on the Filter button. */
  function updateFilterCount() {
    const active = [...filterParams().keys()].filter((name) => name !== "search");
    const owners = active.filter((name) => name === "owner").length;
    const count = active.length - Math.max(owners - 1, 0); // several owners count as one filter
    $("#filter-count").textContent = count ? String(count) : "";
    $("#filter-toggle").setAttribute("aria-label", count ? `Filter, ${count} active` : "Filter");
    renderChips();
  }

  // ---- Active filter chips ------------------------------------------
  // One removable chip per active filter under the toolbar, so the filters
  // stay visible with the menu closed (search has its own box).

  /** The active filters as {label, clear} pairs, read from the form. */
  function activeFilters() {
    const chips = [];
    for (const option of filterForm.elements.owner.selectedOptions) {
      chips.push({ label: `Owner: ${option.value}`, clear: () => (option.selected = false) });
    }
    const country = filterForm.elements.country;
    if (country.value) chips.push({ label: `Country: ${country.value}`, clear: () => (country.value = "") });
    for (const range of RANGES) {
      const min = filterForm.elements[range.min];
      const max = filterForm.elements[range.max];
      const [lo, hi] = [min.value.trim(), max.value.trim()];
      if (!lo && !hi) continue;
      const text = lo && hi ? `${range.unit(Number(lo))}–${range.unit(Number(hi))}`
        : lo ? `≥ ${range.unit(Number(lo))}` : `≤ ${range.unit(Number(hi))}`;
      chips.push({ label: `${range.label} ${text}`, clear: () => (min.value = max.value = "") });
    }
    if (inViewBox.checked) chips.push({ label: "In map view", clear: () => (inViewBox.checked = false) });
    return chips;
  }

  let chipFocus = null; // index of a removed chip, to move focus to its neighbour

  function removeFilters(clears, index) {
    clears.forEach((clear) => clear());
    chipFocus = index;
    if (validateFilters()) run(() => loadSites({ fit: false }));
  }

  function renderChips() {
    const box = $("#filter-chips");
    const chips = activeFilters();
    const buttons = chips.map(({ label, clear }, i) =>
      el(
        "button",
        { type: "button", class: "btn btn-sm filter-chip", "aria-label": `Remove filter: ${label}`, onclick: () => removeFilters([clear], i) },
        label,
        el("span", { "aria-hidden": "true" }, "×"),
      ),
    );
    if (chips.length > 1) {
      buttons.push(
        el("button", { type: "button", class: "btn btn-sm btn-link filter-chips-clear", onclick: () => removeFilters(chips.map((c) => c.clear), 0) }, "Clear all"),
      );
    }
    box.replaceChildren(...buttons);
    box.hidden = chips.length === 0;
    if (chipFocus !== null) {
      // The chip that had focus is gone: focus its neighbour, or the Filter button.
      const chipButtons = box.querySelectorAll(".filter-chip");
      (chipButtons[Math.min(chipFocus, chipButtons.length - 1)] || $("#filter-toggle")).focus();
      chipFocus = null;
    }
  }

  // ---- Loading the sites ---------------------------------------------

  let latestLoad = 0;
  async function loadSites({ fit }) {
    const load = ++latestLoad;
    const data = await A.api("/api/datacenters/", filterParams());
    if (load !== latestLoad) return; // a newer search is already running
    const sites = (A.sites = data.features);
    A.renderMarkers();
    updateFilterCount();
    $("#result-count").textContent = `${sites.length} ${sites.length === 1 ? "result" : "results"}`;
    $("#empty").hidden = sites.length > 0;
    // A rebuilt list (e.g. "Only sites in map view" after a pan) would drop
    // keyboard focus to the page: give it back to the same site, or to the
    // list panel if that site is no longer listed.
    const focused = document.activeElement.closest("#sites-list button")?.dataset.id;
    $("#sites-list").replaceChildren(
      ...sites.map((f) => A.siteButton(f, `${f.properties.owner} · ${A.siteMW(f.properties)}`)),
    );
    if (focused) ($(`#sites-list button[data-id="${focused}"]`) || $("#pane-sites")).focus();
    if (A.linksOn()) A.drawLinks();
    A.refreshNearby();
    A.refreshArea();
    if (fit && sites.length) map.fitBounds(A.cluster.getBounds(), A.fitOptions);
  }

  function applyFilters() {
    if (!validateFilters()) {
      // Open the menu (Enter in the search box submits too) and take the
      // user to the first error.
      bootstrap.Dropdown.getOrCreateInstance($("#filter-toggle")).show();
      filterForm.querySelector("[aria-invalid='true']").focus();
      return;
    }
    // Apply is inside the menu, so focus would be lost when it closes.
    if (filterForm.querySelector(".filter-menu").contains(document.activeElement)) $("#filter-toggle").focus();
    bootstrap.Dropdown.getOrCreateInstance($("#filter-toggle")).hide();
    // With "Only sites in map view" the view is the filter, so keep it.
    run(() => loadSites({ fit: !inViewBox.checked }));
  }

  function resetFilters() {
    filterForm.reset();
    validateFilters();
    run(() => loadSites({ fit: false }));
    map.setView([30, 0], 2, { animate: !reduceMotion });
  }

  filterForm.addEventListener("submit", (event) => {
    event.preventDefault();
    applyFilters();
  });
  $("#reset-filters").addEventListener("click", resetFilters);
  $("#empty-reset").addEventListener("click", () => {
    resetFilters();
    $("#f-search").focus(); // the empty message and its button are hidden now
  });

  // Search as you type, once typing pauses.
  let searchTimer;
  $("#f-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (validateFilters()) run(() => loadSites({ fit: false }));
    }, 300);
  });

  for (const toggle of filterForm.elements.size) toggle.addEventListener("change", A.renderMarkers);

  // The page itself never scrolls, so a dropdown taller than the space below
  // its button (phones, landscape) scrolls inside instead of being cut off.
  function fitMenu(menu) {
    // Measured from the button: Bootstrap positions the menu just after
    // "shown", so the menu's own position is not final yet.
    const button = menu.parentElement.querySelector("[data-bs-toggle='dropdown']");
    const top = button.getBoundingClientRect().bottom + 2; // Bootstrap's default 2 px offset
    menu.style.maxHeight = `${Math.max(160, window.innerHeight - top - 8)}px`;
  }
  for (const menu of document.querySelectorAll(".filter-menu, .help-menu")) {
    menu.parentElement.addEventListener("shown.bs.dropdown", () => fitMenu(menu));
  }
  window.addEventListener("resize", () => document.querySelectorAll(".dropdown-menu.show").forEach(fitMenu));

  // ⓘ buttons in the filter menu show or hide a one-line explanation.
  for (const button of document.querySelectorAll("[data-help-toggle]")) {
    button.addEventListener("click", () => {
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      document.getElementById(button.getAttribute("aria-controls")).hidden = !open;
    });
  }

  // "Only sites in map view": reload when ticked, and after each pan or zoom.
  inViewBox.addEventListener("change", () => {
    if (validateFilters()) run(() => loadSites({ fit: false }));
  });
  let viewTimer;
  map.on("moveend", () => {
    if (!inViewBox.checked) return;
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      if (validateFilters()) run(() => loadSites({ fit: false }));
    }, 300);
  });

  Object.assign(A, { filterParams, searchFilters, loadSites });
})();
