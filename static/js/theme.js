/* Light and dark mode for every page.
 *
 * Loaded in <head> without defer, so the theme is set before the page is
 * drawn (no flash of the wrong colours). The default follows the system
 * setting; the navbar button (#theme-toggle) overrides it, and the choice is
 * remembered. Other scripts listen for the "aidc:themechange" event.
 */
"use strict";

(() => {
  const KEY = "aidcm.theme";
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

  function stored() {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null; // private mode: follow the system setting
    }
  }

  function apply(theme) {
    document.documentElement.setAttribute("data-bs-theme", theme);
    const button = document.getElementById("theme-toggle");
    if (button) button.setAttribute("aria-pressed", String(theme === "dark"));
    document.dispatchEvent(new CustomEvent("aidc:themechange", { detail: { theme } }));
  }

  apply(stored() || (systemDark.matches ? "dark" : "light"));
  systemDark.addEventListener("change", (event) => {
    if (!stored()) apply(event.matches ? "dark" : "light");
  });

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("theme-toggle");
    if (!button) return;
    button.setAttribute("aria-pressed", String(document.documentElement.dataset.bsTheme === "dark"));
    button.addEventListener("click", () => {
      const theme = document.documentElement.dataset.bsTheme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, theme);
      } catch {
        /* private mode: the choice lasts until the page is closed */
      }
      apply(theme);
    });
  });
})();
