// Unit-Tests fuer diagnose.js (Schwaerzung, Log-Filter, Config-Bereinigung, Branch-Warnung).
const assert = require("assert");
const d = require("../diagnose.js");

// Geheimnisse und Adressen werden geschwaerzt
const r = d.redact("Token geheim123 an 192.168.3.35 und 192.168.3.48 sowie 192.168.3.35; sn EEB4AEP1P042273; url=http://x/y?token=abc&z=1", ["geheim123"]);
assert.ok(!/geheim123/.test(r), "Geheimnis geschwaerzt");
assert.ok(/IP-1/.test(r) && /IP-2/.test(r) && !/192\.168/.test(r), "IPs anonymisiert und konsistent");
assert.strictEqual((r.match(/IP-1/g) || []).length, 2, "gleiche IP = gleiche Nummer");
assert.ok(!/EEB4AEP1P042273/.test(r) && /\*\*\*2273/.test(r), "Seriennummer gekuerzt");
assert.ok(/token=\*\*\*/.test(r), "token= in URL geschwaerzt");
assert.strictEqual(d.redact("Loopback 127.0.0.1 bleibt", []), "Loopback 127.0.0.1 bleibt");

// Config bereinigen
const c = d.sanitizeConfig({ devices: [{ ip: "10.0.0.1", label: "SF", dryRun: true, maxOutput: 800 }], gridSourceUrl: "http://m/x", gridSourceField: "total_power", setpoint: 0, hysteresis: 12, notifyPhone: "+49123", apiKey: "k" });
assert.strictEqual(c.devices[0].ip, "10.0.0.1"); // IPs werden erst im Bericht anonymisiert (redact) assert.strictEqual(c.devices[0].maxOutput, 800); assert.strictEqual(c.devices[0].dryRun, true);
assert.strictEqual(c.gridSourceUrl, "<gesetzt>"); assert.strictEqual(c.notifyPhone, "<gesetzt>"); assert.strictEqual(c.apiKey, "<gesetzt>");
assert.strictEqual(c.setpoint, 0); assert.strictEqual(c.hysteresis, 12);

// Log-Filter
const lines = []; for (let i = 0; i < 50; i++) lines.push("[t] normal " + i);
lines[20] = "[t] Geraet offline"; lines[40] = "[t] Fehler beim Schreiben";
const iss = d.logExcerpt(lines, "issues", 300);
assert.deepStrictEqual(iss, [lines[19], lines[20], lines[39], lines[40]], "nur Auffaelliges mit 1 Zeile Kontext");
assert.strictEqual(d.logExcerpt(lines, "all", 3).length, 10, "Untergrenze 10");
assert.strictEqual(d.logExcerpt(lines, "all", 20).length, 20);
assert.strictEqual(d.logExcerpt(lines, "all", 20)[19], lines[49]);

// Branch-Warnung
assert.ok(/fix\/x/.test(d.branchWarning({ source: "git", branch: "fix/x" })));
assert.strictEqual(d.branchWarning({ source: "git", branch: "main" }), "");
assert.strictEqual(d.branchWarning({ source: "release", branch: "" }), "");
console.log("OK diagnose_test");
