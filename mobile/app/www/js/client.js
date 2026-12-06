/* The app's API client, window.AIDC_CLIENT.
 *
 * The website's own scripts (www/web/js, copied from static/js) call the
 * API through this when it is there (see core.js and analytics.js):
 * - the API address: same origin in the browser preview (its server passes
 *   /api/ on), the Azure app in the iOS app;
 * - "Authorization: Token <key>" instead of the website's session cookie;
 * - a copy of every GET answer, used when the server cannot be reached
 *   (with a notice saying how old it is);
 * - a 401 means the token was revoked or is wrong: back to sign in.
 * The sign-in and sign-up pages use signIn() and signUp() directly.
 */
"use strict";

(() => {
  const IS_NATIVE = Boolean(window.cordova && window.cordova.platformId !== "browser");
  // The Azure app (deploy/azure/deploy.sh). Also in the CSP connect-src of
  // each page and in an <access> line in config.xml. To use the local stack
  // from the iOS Simulator instead, put "http://localhost" in all three.
  const API_BASE_URL = IS_NATIVE ? "https://nginx.bravecliff-50118da8.spaincentral.azurecontainerapps.io" : "";

  const KEYS = { token: "aidc.app.token", user: "aidc.app.user", index: "aidc.app.cache", entry: "aidc.app.cache:" };
  // Saved answers kept at most; the oldest go first.
  const CACHE_LIMIT = 40;

  // ---- Storage --------------------------------------------------------

  function read(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false; // full or blocked: the app works on, without that copy
    }
  }

  function remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* nothing to remove */
    }
  }

  /** Keep the answer to a GET; drop the oldest copies beyond the limit. */
  function keep(path, body) {
    const index = (read(KEYS.index) || []).filter((p) => p !== path);
    index.push(path);
    while (index.length > CACHE_LIMIT) remove(KEYS.entry + index.shift());
    if (!write(KEYS.entry + path, { body, time: Date.now() })) {
      // Storage full: free the older half and try once more.
      index.splice(0, Math.floor(index.length / 2)).forEach((p) => remove(KEYS.entry + p));
      write(KEYS.entry + path, { body, time: Date.now() });
    }
    write(KEYS.index, index);
  }

  function forgetAll() {
    (read(KEYS.index) || []).forEach((p) => remove(KEYS.entry + p));
    [KEYS.index, KEYS.token, KEYS.user].forEach(remove);
  }

  // ---- Offline notice -------------------------------------------------

  const timeFormat = new Intl.DateTimeFormat("en-IE", { dateStyle: "medium", timeStyle: "short" });

  /** A line under the header: offline with saved data, or a saved file. */
  function notice(message) {
    const box = document.getElementById("app-notice");
    if (!box) return;
    box.textContent = message || "";
    box.hidden = !message;
  }

  // ---- Requests -------------------------------------------------------

  const token = () => read(KEYS.token);

  /** Forget the account on this phone and go to the sign-in page. */
  function leave(reason = "") {
    forgetAll();
    window.location.replace(`login.html${reason ? `?${reason}` : ""}`);
  }

  /** fetch() for an API path, with the token, the saved copies and 401 handling. */
  async function apiFetch(path, init = {}) {
    const method = (init.method || "GET").toUpperCase();
    const headers = { ...(init.headers || {}) };
    const key = token();
    if (key) headers.Authorization = `Token ${key}`;
    let response;
    try {
      // The token is the login: cookies are never sent to the API.
      response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers, credentials: "omit" });
    } catch (error) {
      const saved = method === "GET" ? read(KEYS.entry + path) : null;
      if (!saved) throw error;
      notice(`Offline: showing saved data from ${timeFormat.format(saved.time)}.`);
      return new Response(saved.body, { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (response.status === 401 && key) leave("expired");
    if (method === "GET" && response.ok) {
      keep(path, await response.clone().text());
      notice("");
    }
    return response;
  }

  /** JSON answer of a request, or an Error with the API's field errors. */
  async function request(path, init = {}) {
    let response;
    try {
      response = await apiFetch(path, { ...init, headers: { Accept: "application/json", "Content-Type": "application/json", ...(init.headers || {}) } });
    } catch {
      throw Object.assign(new Error("Cannot reach the server. Check your connection and try again."), { fields: null });
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) return body;
    const error = new Error(response.status === 429
      ? "Too many attempts. Please wait a while and try again."
      : "Something went wrong on the server. Please try again.");
    error.status = response.status;
    error.fields = response.status === 400 ? body : null;
    throw error;
  }

  // ---- Account --------------------------------------------------------

  async function start(tokenKey) {
    write(KEYS.token, tokenKey);
    write(KEYS.user, await request("/api/me/"));
  }

  async function signIn(username, password) {
    const { token: key } = await request("/api/token/", { method: "POST", body: JSON.stringify({ username, password }) });
    await start(key);
  }

  async function signUp(fields) {
    const { token: key } = await request("/api/signup/", { method: "POST", body: JSON.stringify(fields) });
    await start(key);
  }

  /** Sign out: delete the token on the server (when it can be reached), then here. */
  async function signOut() {
    try {
      await apiFetch("/api/token/revoke/", { method: "POST" });
    } catch {
      /* offline: the token is still forgotten on this phone */
    }
    leave();
  }

  /** The account's name and permission flags, fresh from the server or saved. */
  async function loadUser() {
    try {
      const response = await apiFetch("/api/me/", { headers: { Accept: "application/json" } });
      if (response.ok) write(KEYS.user, await response.json());
    } catch {
      /* offline without a saved copy: use the one from sign-in */
    }
    return read(KEYS.user) || { username: "", can_add: false, can_change: false, can_delete: false };
  }

  // ---- Files ----------------------------------------------------------

  /** Save a text file in the app's Documents folder (Files app > On My
   * iPhone > AI Data Centers). Only in the native app; the browser
   * preview downloads files like the website. */
  function saveFile(name, text, type) {
    return new Promise((resolve, reject) => {
      window.resolveLocalFileSystemURL(window.cordova.file.documentsDirectory, (folder) => {
        folder.getFile(name, { create: true }, (entry) => {
          entry.createWriter((writer) => {
            writer.onwriteend = () => {
              notice(`Saved ${name}: Files app › On My iPhone › AI Data Centers.`);
              resolve();
            };
            writer.onerror = reject;
            writer.write(new Blob([text], { type }));
          }, reject);
        }, reject);
      }, reject);
    });
  }

  window.AIDC_CLIENT = {
    fetch: apiFetch,
    request,
    signIn,
    signUp,
    signOut,
    loadUser,
    signedIn: () => Boolean(token()),
    saveFile: IS_NATIVE ? saveFile : undefined,
  };
})();
