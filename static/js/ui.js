/* Page behaviour around the map: the side panel on small screens, the
 * first-visit hint, keyboard shortcuts, and the first load of the sites.
 * Loaded last, so every other file has added its functions to AIDC.
 */
"use strict";

(() => {
  const A = window.AIDC;
  const { $, map, mapElement, sidebar, desktop, tablet } = A;
  const HINT_KEY = "aidcm.hintDismissed";

  // ---- Sidebar placement on small screens ----------------------------

  function setPlacement(placement) {
    sidebar.classList.remove("offcanvas-start", "offcanvas-end", "offcanvas-bottom");
    sidebar.classList.add(`offcanvas-${placement}`);
  }

  /** Below 992 px the nearby panel slides in from the bottom (phone) or right (tablet). */
  function openNearbyPanel() {
    if (desktop.matches || sidebar.classList.contains("show")) return;
    setPlacement(tablet.matches ? "end" : "bottom");
    bootstrap.Offcanvas.getOrCreateInstance(sidebar).show();
  }

  sidebar.addEventListener("hidden.bs.offcanvas", () => {
    setPlacement("start"); // the ☰ button opens the filters from the left
    map.invalidateSize();
  });
  sidebar.addEventListener("shown.bs.offcanvas", () => map.invalidateSize());
  window.addEventListener("resize", () => map.invalidateSize());

  // ---- First-visit hint and keyboard ---------------------------------

  function dismissHint() {
    $("#hint").hidden = true;
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* private mode: the hint simply shows again next time */
    }
  }
  try {
    $("#hint").hidden = localStorage.getItem(HINT_KEY) === "1";
  } catch {
    $("#hint").hidden = false;
  }
  $("#hint-close").addEventListener("click", () => {
    dismissHint();
    mapElement.focus({ preventScroll: true });
  });
  $("#alerts").addEventListener("closed.bs.alert", () => mapElement.focus({ preventScroll: true }));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      map.closePopup();
      A.hideValueTip();
      A.closeCountryTips();
    }
    // Ctrl+K (⌘K on a Mac) jumps to the search box. A shortcut with a
    // modifier key cannot be set off by speech input or a stray key press
    // (WCAG 2.1.4), unlike a single "/".
    if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      $("#f-search").focus();
      $("#f-search").select();
    }
  });

  Object.assign(A, { openNearbyPanel, dismissHint });

  A.run(() => A.loadSites({ fit: false }));
})();
