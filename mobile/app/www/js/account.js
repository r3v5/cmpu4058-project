/* Sign-in and sign-up pages: the same forms as the website, through the
 * API. A good answer stores the token and opens the map. Errors are shown
 * like the website's: field errors under their field, the rest above the
 * form. */
"use strict";

(() => {
  const client = window.AIDC_CLIENT;
  const page = document.body.dataset.page;
  const form = document.getElementById("account-form");
  const formError = document.getElementById("form-error");
  const submit = form.querySelector("button[type=submit]");
  const fields = [...form.querySelectorAll("input")];

  function showErrors(errors) {
    formError.hidden = true;
    for (const input of fields) {
      const box = document.getElementById(`${input.id}_error`);
      const messages = errors[input.name];
      box.replaceChildren(...(messages || []).map((message) => {
        const line = document.createElement("div");
        line.append(Object.assign(document.createElement("span"), { textContent: "⚠", ariaHidden: "true" }), ` ${message}`);
        return line;
      }));
      box.hidden = !messages;
      if (messages) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
    const general = errors.form || errors.non_field_errors || errors.__all__;
    if (general) {
      formError.textContent = `⚠ ${[].concat(general).join(" ")}`;
      formError.hidden = false;
    }
    const first = form.querySelector("[aria-invalid]");
    if (first) first.focus();
  }

  /** Required fields are checked here first, like the website's form. */
  function missing() {
    const errors = {};
    for (const input of fields) {
      if (!input.value) errors[input.name] = ["This field is required."];
    }
    return errors;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const errors = missing();
    if (Object.keys(errors).length) {
      showErrors(errors);
      return;
    }
    submit.disabled = true;
    const values = Object.fromEntries(fields.map((input) => [input.name, input.value]));
    try {
      if (page === "signup") await client.signUp(values);
      else await client.signIn(values.username.trim(), values.password);
      window.location.replace("index.html");
    } catch (error) {
      // The token endpoint says only "Unable to log in with provided credentials." in
      // non_field_errors; show the website's wording instead.
      if (page === "login" && error.status === 400) showErrors({ form: ["Username or password is incorrect."] });
      else if (error.fields) showErrors(error.fields);
      else showErrors({ form: [error.message] });
    } finally {
      submit.disabled = false;
    }
  });

  if (new URLSearchParams(window.location.search).has("expired")) {
    showErrors({ form: ["Your session has ended. Please sign in again."] });
  }
  // On the phone, focus would open the keyboard over the form at once.
  if (!window.cordova || window.cordova.platformId === "browser") fields[0].focus();
})();
