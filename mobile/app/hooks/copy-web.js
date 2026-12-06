/* Cordova hook (before_prepare): copy the website's scripts and styles
 * into www/web/, so the app runs the same code as the website.
 *
 * The source is static/ in the repository root (two folders up). In the
 * Docker build that folder is mounted at /static (see mobile/compose.yaml),
 * which is the same relative path from /workspace.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FILES = {
  js: ["theme.js", "core.js", "map.js", "filters.js", "nearby.js", "area.js", "layers.js", "ui.js", "editor.js", "analytics.js"],
  css: ["app.css"],
};

module.exports = function copyWeb(context) {
  const root = context.opts.projectRoot;
  const source = path.resolve(root, "..", "..", "static");
  const target = path.join(root, "www", "web");
  if (!fs.existsSync(source)) {
    throw new Error(`Website files not found at ${source}. Build from the repository (mobile/app).`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  for (const [folder, names] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(target, folder), { recursive: true });
    for (const name of names) {
      fs.copyFileSync(path.join(source, folder, name), path.join(target, folder, name));
    }
  }
  console.log(`Copied the website's scripts and styles into ${path.relative(root, target)}/`);
};
