/* Editing sites on the map, for accounts with the add or change permission
 * (the Edit tab is only on the page for them; the API checks the same
 * permissions on every write).
 *
 * The form is in the side panel. The location is typed, picked with one
 * click on the map, or set by dragging the pin, so a keyboard user can do
 * everything a mouse user can (WCAG 2.5.7). Server errors are shown under
 * the field they belong to.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { $, el, map, sidebar, desktop, run, ApiError } = A;

  const pane = $("#pane-edit");
  const can = {
    add: pane.dataset.canAdd === "true",
    change: pane.dataset.canChange === "true",
    delete: pane.dataset.canDelete === "true",
  };
  const form = $("#site-form");
  const FIELDS = ["name", "owner", "users", "power_mw", "capital_cost_busd", "h100e", "address"];
  const NUMBERS = new Set(["power_mw", "capital_cost_busd", "h100e"]);
  const input = (name) => $(`#sf-${name}`);

  let editing = null; // the feature being changed, or null when adding

  // ---- Location pin ---------------------------------------------------

  const pin = L.marker([0, 0], {
    draggable: true,
    keyboard: false, // the latitude and longitude fields are the keyboard way
    icon: L.divIcon({ className: "edit-pin", iconSize: [22, 22] }),
    title: "New location: drag to move",
  });
  pin.on("dragend", () => {
    const { lat, lng } = pin.getLatLng().wrap();
    setLocation(lat, lng);
  });

  /** Fill the coordinate fields (6 decimals, about 0.1 m) and move the pin. */
  function setLocation(lat, lng) {
    input("lat").value = lat.toFixed(6);
    input("lon").value = lng.toFixed(6);
    showPin();
  }

  function typedLocation() {
    const lat = input("lat").value === "" ? NaN : Number(input("lat").value);
    const lon = input("lon").value === "" ? NaN : Number(input("lon").value);
    const ok = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    return ok ? { lat, lon } : null;
  }

  function showPin() {
    const where = typedLocation();
    if (where) pin.setLatLng([where.lat, where.lon]).addTo(map);
    else pin.remove();
  }
  input("lat").addEventListener("input", showPin);
  input("lon").addEventListener("input", showPin);

  // "Pick on the map": the next click on the map sets the location. On
  // small screens the panel covers the map, so it closes first.
  A.picking = false;
  function stopPicking() {
    A.picking = false;
    mapElementClass(false);
    $("#sf-pick").textContent = "Pick on the map";
  }
  const mapElementClass = (on) => A.mapElement.classList.toggle("picking", on);
  $("#sf-pick").addEventListener("click", () => {
    if (A.picking) return stopPicking();
    A.picking = true;
    mapElementClass(true);
    $("#sf-pick").textContent = "Stop picking";
    status("Click the map where the site is. Press Escape to stop.");
    if (!desktop.matches && sidebar.classList.contains("show")) {
      bootstrap.Offcanvas.getOrCreateInstance(sidebar).hide();
    }
  });
  map.on("click", (event) => {
    if (!A.picking) return;
    const { lat, lng } = event.latlng.wrap();
    setLocation(lat, lng);
    stopPicking();
    status(`Location set to ${lat.toFixed(4)}, ${lng.toFixed(4)}. Save to keep it.`);
    showPanel(input("lat"));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && A.picking) {
      stopPicking();
      status("");
      showPanel($("#sf-pick"));
    }
  });

  // ---- Form -----------------------------------------------------------

  function status(message) {
    $("#edit-status").textContent = message;
  }

  /** Open the side panel (on small screens it slides in) and focus a field
   * in it. The panel focuses itself when it has opened, so wait for that. */
  function showPanel(field) {
    if (!desktop.matches && !sidebar.classList.contains("show")) {
      sidebar.addEventListener("shown.bs.offcanvas", () => field.focus(), { once: true });
      A.openPanel();
    } else {
      field.focus();
    }
  }

  /** Open the form: empty to add a site, or filled from a feature to change it. */
  function openForm(feature) {
    editing = feature;
    clearErrors();
    status("");
    form.reset();
    $("#site-form-title").textContent = feature ? `Edit ${feature.properties.name}` : "Add a site";
    $("#sf-save").textContent = feature ? "Save changes" : "Add site";
    if (feature) {
      for (const name of FIELDS) input(name).value = feature.properties[name] ?? "";
      const [lon, lat] = feature.geometry.coordinates;
      setLocation(lat, lon);
    } else {
      input("h100e").value = "0";
      pin.remove();
    }
    const deleteButton = $("#sf-delete");
    if (deleteButton) deleteButton.hidden = !feature;
    setFormOpen(true);
    bootstrap.Tab.getOrCreateInstance($("#tab-edit")).show();
    showPanel(input("name"));
  }

  function closeForm(message) {
    editing = null;
    stopPicking();
    pin.remove();
    setFormOpen(false);
    clearErrors();
    status(message || "");
    ($("#edit-new") || $("#pane-edit")).focus();
  }

  /** While the form is open, the intro and "Add a new site" are hidden, so
   * the form starts at the top of the panel (most of the screen on a phone). */
  function setFormOpen(open) {
    form.hidden = !open;
    $("#edit-intro").hidden = open;
    if ($("#edit-new")) $("#edit-new").hidden = open;
  }

  $("#sf-cancel").addEventListener("click", () => closeForm());
  if ($("#edit-new")) $("#edit-new").addEventListener("click", () => openForm(null));

  // ---- Errors ---------------------------------------------------------

  const errorBox = (name) => $(`#sf-${name}-error`);

  // A corrected field loses its old message as the user types.
  form.addEventListener("input", (event) => {
    const field = event.target;
    if (!field.hasAttribute("aria-invalid")) return;
    const name = field.name === "lat" || field.name === "lon" ? "location" : field.name;
    const fields = name === "location" ? [input("lat"), input("lon")] : [field];
    fields.forEach((node) => node.removeAttribute("aria-invalid"));
    errorBox(name).hidden = true;
  });

  function clearErrors() {
    form.querySelectorAll("[aria-invalid]").forEach((node) => node.removeAttribute("aria-invalid"));
    form.querySelectorAll(".field-error").forEach((node) => {
      node.textContent = "";
      node.hidden = true;
    });
  }

  /** Show messages per field ({name: [messages]}); focus the first field. */
  function showErrors(errors) {
    clearErrors();
    let first = null;
    for (const [name, messages] of Object.entries(errors)) {
      const text = [].concat(messages).join(" ");
      const box = errorBox(name) || $("#sf-form-error");
      // Errors without a field of their own go under the form, with a label.
      const label = errorBox(name) || name === "form" ? "" : `${A.FIELD_LABELS[name] || name}: `;
      box.textContent = `⚠ ${label}${text}`;
      box.hidden = false;
      const fields = name === "location" ? [input("lat"), input("lon")] : [input(name)].filter(Boolean);
      fields.forEach((field) => field.setAttribute("aria-invalid", "true"));
      first = first || fields[0] || null;
    }
    status("The site was not saved. Correct the fields marked ⚠.");
    (first || $("#sf-save")).focus();
  }

  /** Checks in the browser, so obvious mistakes need no round trip. The
   * server checks everything again. */
  function check() {
    const errors = {};
    for (const name of ["name", "owner"]) {
      if (!input(name).value.trim()) errors[name] = ["This field is required."];
    }
    for (const name of NUMBERS) {
      const value = input(name).value;
      if (value === "" && name !== "h100e") errors[name] = ["Enter a number."];
      else if (value !== "" && !(Number(value) >= 0)) errors[name] = ["Enter a number of 0 or more."];
    }
    if (!typedLocation()) {
      errors.location = ["Enter a latitude from -90 to 90 and a longitude from -180 to 180, or pick the place on the map."];
    }
    return errors;
  }

  // ---- Save and delete -------------------------------------------------

  function payload() {
    const properties = {};
    for (const name of FIELDS) {
      const value = input(name).value.trim();
      properties[name] = NUMBERS.has(name) ? Number(value || 0) : value;
    }
    const { lat, lon } = typedLocation();
    const moved = !editing || editing.geometry.coordinates[0] !== lon || editing.geometry.coordinates[1] !== lat;
    // A site placed or moved by hand has a manual location, not a geocoded one.
    if (moved) properties.geocode_precision = "manual";
    return { type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties };
  }

  /** Reload the map and lists, then show the saved site with its popup. */
  async function afterSave(feature, message) {
    closeForm(message);
    await A.loadSites({ fit: false });
    A.showSite(A.sites.find((f) => f.id === feature.id) || feature, $("#edit-new") || $("#pane-edit"));
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    stopPicking();
    const errors = check();
    if (Object.keys(errors).length) return showErrors(errors);
    const body = payload();
    $("#sf-save").disabled = true;
    try {
      const saved = editing
        ? await A.api(`/api/datacenters/${editing.id}/`, null, body, "PATCH")
        : await A.api("/api/datacenters/", null, body);
      await afterSave(saved, `${editing ? "Saved" : "Added"} ${saved.properties.name}.`);
    } catch (error) {
      if (error instanceof ApiError && error.fields) showErrors(error.fields);
      else if (error instanceof ApiError) showErrors({ form: [error.message] });
      else {
        console.error(error);
        showErrors({ form: ["Something went wrong. Please try again."] });
      }
    } finally {
      $("#sf-save").disabled = false;
    }
  });

  if ($("#sf-delete")) {
    $("#sf-delete").addEventListener("click", () =>
      run(async () => {
        const { name } = editing.properties;
        if (!window.confirm(`Delete ${name}? This cannot be undone.`)) return;
        await A.api(`/api/datacenters/${editing.id}/`, null, undefined, "DELETE");
        map.closePopup();
        closeForm(`Deleted ${name}.`);
        await A.loadSites({ fit: false });
      }),
    );
  }

  // ---- Popup button ---------------------------------------------------

  if (can.change) {
    A.popupActions = (feature) =>
      el(
        "button",
        {
          class: "btn btn-primary btn-sm w-100 mt-2",
          type: "button",
          onclick: () => {
            map.closePopup();
            openForm(feature);
          },
        },
        "Edit site",
      );
  }
})();
