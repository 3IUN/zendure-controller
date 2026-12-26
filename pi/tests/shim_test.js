// Tests fuer shelly_shim.js: KVS (atomar, Backup-Fallback) und HTTP-Client (Timeout bricht Request ab).
//   node tests/shim_test.js
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zdmc-shim-"));
const KV = path.join(dir, "kvs.json");
process.env.ZDMC_KVS_FILE = KV;
process.env.ZDMC_BATTERYLESS_AFTER_MS = "400";
fs.writeFileSync(KV, '{"gut":"1"');                    // kaputt (abgeschnitten)
fs.writeFileSync(KV + ".bak", '{"lastFull":"2026-12-26"}');   // letzte gute Sicherung

const shim = require("../shelly_shim.js");
const log = [];
function step(n){ log.push(n); }

// 1) Korrupte kvs.json -> Fallback auf .bak (lastFull bleibt erhalten)
shim.Shelly.call("KVS.Get", { key: "lastFull" }, (r, err) => {
  assert.strictEqual(err, 0, "Fallback auf kvs.json.bak");
  assert.strictEqual(r.value, "2026-12-26"); step("fallback-bak");
});

// 2) KVS.Set schreibt atomar: gueltiges JSON, kein .tmp, vorherige Fassung als .bak
shim.Shelly.call("KVS.Set", { key: "a", value: "1" }, () => {
  shim.Shelly.call("KVS.Set", { key: "b", value: "2" }, () => {
    const cur = JSON.parse(fs.readFileSync(KV, "utf8"));
    assert.strictEqual(cur.a, "1"); assert.strictEqual(cur.b, "2");
    assert.ok(!fs.existsSync(KV + ".tmp"), "kein .tmp uebrig");
    const bak = JSON.parse(fs.readFileSync(KV + ".bak", "utf8"));
    assert.strictEqual(bak.a, "1"); assert.strictEqual(bak.b, undefined, ".bak = vorherige Fassung");
    step("atomar");
  });
});

// 3) Status-Handler werden bei KVS.Set benachrichtigt
let ev = 0;
shim.Shelly.addStatusHandler(() => ev++);
shim.Shelly.call("KVS.Set", { key: "c", value: "3" }, () => { assert.ok(ev >= 1); step("handler"); });

// 4) HTTP-Timeout: Antwort bleibt aus -> Fehler -104 UND Verbindung wird abgebrochen
let closed = false;
const srv = http.createServer((req, res) => { req.socket.on("close", () => { closed = true; }); /* antwortet nie */ });
srv.listen(0, "127.0.0.1", () => {
  const port = srv.address().port;
  const t0 = Date.now();
  shim.httpPerform("GET", "http://127.0.0.1:" + port + "/", null, null, 1, (res, code, msg) => {
    assert.strictEqual(res, null); assert.strictEqual(code, -104);
    assert.ok(Date.now() - t0 < 2500, "Timeout nach ~1 s");
    setTimeout(() => {
      assert.ok(closed, "Socket nach Timeout geschlossen (kein Leck)"); step("http-timeout");
      // 5) Fehlender Callback und ungueltige URL duerfen nicht werfen
      shim.httpPerform("GET", "", null, null, 1);
      shim.httpPerform("GET", "kein url", null, null, 1, (r, c) => { assert.strictEqual(c, -105); step("bad-url"); });
      // 6) Endpoint-Tabelle hat keine Prototyp-Eintraege
      assert.strictEqual(shim.HTTPServer._eps["constructor"], undefined);
      assert.strictEqual(shim.HTTPServer._eps["__proto__"], undefined); step("eps");
      srv.close();
      batteryTests(() => {
      const want = ["fallback-bak", "atomar", "handler", "http-timeout", "bad-url", "eps", "wr-frisch", "wr-erkannt", "akku-unveraendert", "akku-teilreport", "wr-packnum0", "wr-leer"];
      assert.deepStrictEqual(log.slice().sort(), want.slice().sort());
      fs.rmSync(dir, { recursive: true, force: true });
      console.log("OK shim_test (" + want.length + " Checks)");
      process.exit(0);
      });
    }, 300);
  });
});

// 7) Geraete ohne Akku: Report ohne electricLevel wird ergaenzt (nach Erkennungszeit), Akku-Geraete bleiben unveraendert
function batteryTests(done) {
  const bodies = {
    "/wr/properties/report":     '{"sn":"W1","properties":{"outputHomePower":300,"solarInputPower":350}}',
    "/bat/properties/report":    '{"sn":"B1","properties":{"electricLevel":40,"socLimit":0,"acMode":2}}',
    "/pack0/properties/report":  '{"sn":"P1","properties":{"packNum":0,"outputHomePower":10}}',
    "/leer/properties/report":   '{"sn":"L1","properties":{}}',
  };
  let batNow = bodies["/bat/properties/report"];
  const s2 = http.createServer((req, res) => {
    const b = req.url.startsWith("/bat/") ? batNow : bodies[req.url];
    res.writeHead(b ? 200 : 404); res.end(b || "");
  });
  s2.listen(0, "127.0.0.1", () => {
    const base = "http://127.0.0.1:" + s2.address().port;
    const get = (p) => new Promise(r => shim.httpPerform("GET", base + p, null, null, 2, (res) => r(res && res.body)));
    (async () => {
      let b = await get("/wr/properties/report");
      assert.strictEqual(b, bodies["/wr/properties/report"], "frisch: unveraendert (Erkennung laeuft)"); step("wr-frisch");
      await new Promise(r => setTimeout(r, 500));
      b = await get("/wr/properties/report");
      const j = JSON.parse(b);
      assert.strictEqual(j.properties.electricLevel, 100); assert.strictEqual(j.properties.socLimit, 1);
      assert.strictEqual(j.properties.outputHomePower, 300, "echte Werte bleiben"); assert.strictEqual(j.sn, "W1"); step("wr-erkannt");
      assert.strictEqual(await get("/bat/properties/report"), batNow); step("akku-unveraendert");
      batNow = '{"sn":"B1","properties":{"outputHomePower":5}}';          // Teil-Report eines Akku-Geraets
      await new Promise(r => setTimeout(r, 500));
      assert.strictEqual(await get("/bat/properties/report"), batNow, "Akku-Geraet nie veraendern"); step("akku-teilreport");
      const p0 = JSON.parse(await get("/pack0/properties/report"));
      assert.strictEqual(p0.properties.electricLevel, 100, "packNum 0 sofort"); step("wr-packnum0");
      await get("/leer/properties/report");                 // Erkennungszeit startet
      await new Promise(r => setTimeout(r, 500));
      assert.strictEqual(JSON.parse(await get("/leer/properties/report")).properties.electricLevel, 100, "leeres properties-Objekt bleibt gueltiges JSON"); step("wr-leer");
      s2.close(); done();
    })().catch(e => { console.error("FAIL batteryTests:", e && e.message || e); process.exit(1); });
  });
}
setTimeout(() => { console.error("FAIL shim_test: Timeout, erledigt: " + log.join(",")); process.exit(1); }, 15000);
