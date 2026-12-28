#!/usr/bin/env node
// Erzeugt esp32/zendure_controller_arduino/bug_page.h aus der Bug-melden-Seite der Node-Varianten (pi/diagnose.js),
// damit ESP32 und Node-Varianten dieselbe Seite ausliefern.  Aufruf: node esp32/tools/gen_bug_page.js [--check]
"use strict";
const fs = require("fs");
const path = require("path");
const { BUG_HTML } = require("../../pi/diagnose.js");
const out = path.join(__dirname, "..", "zendure_controller_arduino", "bug_page.h");
const body = "// Automatisch erzeugt von esp32/tools/gen_bug_page.js aus pi/diagnose.js - nicht von Hand aendern.\n" +
  "static const char BUG_PAGE[] PROGMEM = R\"HTMLPAGE(" + BUG_HTML + ")HTMLPAGE\";\n";
if (process.argv.includes("--check")) {
  const cur = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
  if (cur !== body) { console.error("bug_page.h ist veraltet - node esp32/tools/gen_bug_page.js ausfuehren"); process.exit(1); }
  console.log("bug_page.h aktuell"); process.exit(0);
}
fs.writeFileSync(out, body, "utf8");
console.log("geschrieben: " + out + " (" + body.length + " Bytes)");
