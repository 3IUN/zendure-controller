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
      const want = ["fallback-bak", "atomar", "handler", "http-timeout", "bad-url", "eps"];
      assert.deepStrictEqual(log.slice().sort(), want.slice().sort());
      fs.rmSync(dir, { recursive: true, force: true });
      console.log("OK shim_test (" + want.length + " Checks)");
      process.exit(0);
    }, 300);
  });
});
setTimeout(() => { console.error("FAIL shim_test: Timeout, erledigt: " + log.join(",")); process.exit(1); }, 15000);
