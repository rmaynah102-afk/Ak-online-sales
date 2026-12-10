"use strict";
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const output = path.join(root, "www", "vendor", "firebase-compat.js");
fs.mkdirSync(path.dirname(output), { recursive: true });

esbuild.buildSync({
  entryPoints: [path.join(__dirname, "firebase-entry.js")],
  bundle: true,
  minify: true,
  legalComments: "none",
  platform: "browser",
  format: "iife",
  target: ["es2020"],
  outfile: output
});

if (!fs.existsSync(output) || fs.statSync(output).size < 100000) {
  throw new Error("Firebase local bundle is missing or unexpectedly small.");
}
console.log("Bundled Firebase App/Auth/Firestore SDK locally:", fs.statSync(output).size, "bytes");
