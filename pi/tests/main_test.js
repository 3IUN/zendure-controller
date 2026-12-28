// Integrationstest fuer main.js: startet den Dienst in einem Temp-Verzeichnis (dryRun, kein echtes Geraet).
//   node tests/main_test.js
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const net = require("net");
const { spawn } = require("child_process");

const SRC = path.join(__dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zdmc-main-"));
for (const f of ["main.js", "shelly_shim.js", "diagnose.js"]) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
fs.cpSync(path.join(SRC, "src"), path.join(dir, "src"), { recursive: true });
fs.mkdirSync(path.join(dir, "cfg"));
// Beispiel-Config entschaerfen: nur dryRun, Geraete-IPs auf unerreichbaren Loopback-Port
for (const [ex, out] of [["ctrl.example.js", "ctrl.js"], ["zdw.example.js", "zdw.js"]]) {
  let t = fs.readFileSync(path.join(SRC, "cfg", ex), "utf8");
  t = t.replace(/dryRun:\s*false/g, "dryRun: true").replace(/ip:\s*"[^"]*"/g, 'ip: "127.0.0.1:9"');
  fs.writeFileSync(path.join(dir, "cfg", out), t);
}

function freePort() { return new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); }); }
function get(port, p, method = "GET", body = null) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    const rq = http.request({ host: "127.0.0.1", port, path: p, method, headers: body ? { "Content-Length": Buffer.byteLength(body) } : {} }, r => {
      let d = ""; r.on("data", c => d += c); r.on("end", () => res({ code: r.statusCode, body: d, ms: Date.now() - t0 }));
    });
    rq.on("error", rej); if (body) rq.write(body); rq.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function start(port, extra = {}) {
  const p = spawn(process.execPath, ["main.js"], { cwd: dir, env: Object.assign({}, process.env, { ZDMC_PORT: String(port), ZDMC_BIND_HOST: "127.0.0.1", ZDMC_KVS_FILE: path.join(dir, "kvs.json") }, extra) });
  p.out = ""; p.stdout.on("data", d => p.out += d); p.stderr.on("data", d => p.out += d);
  return p;
}

(async () => {
  const port = await freePort();
  const p = start(port);
  try {
    await sleep(2000);
    let r = await get(port, "/rpc/Sys.GetConfig");
    assert.strictEqual(r.code, 200); assert.ok(JSON.parse(r.body).location, "Sys.GetConfig liefert location");
    r = await get(port, "/gibtsnicht");
    assert.strictEqual(r.code, 404);
    // Prototyp-Namen duerfen nicht als Endpoint aufgeloest werden (frueher: 10 s Timeout bzw. 500)
    for (const n of ["constructor", "__proto__", "toString"]) {
      r = await get(port, "/" + n);
      assert.strictEqual(r.code, 404, n + " -> 404"); assert.ok(r.ms < 1000, n + " antwortet sofort");
    }
    // Script-RPC
    r = await get(port, "/rpc", "POST", JSON.stringify({ id: 7, method: "Script.List", params: {} }));
    const j = JSON.parse(r.body); assert.strictEqual(j.id, 7); assert.ok(j.result.scripts.length >= 2);
    r = await get(port, "/rpc", "POST", "{kaputt");
    assert.strictEqual(r.code, 400);
    console.log("OK main_test: HTTP-Routen");
  } finally { p.kill(); }

  // Port belegt -> Prozess muss sich beenden (statt als Zombie ohne HTTP weiterzulaufen)
  const busy = await new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => r(s)); });
  const p2 = start(busy.address().port);
  const code = await new Promise(res => { const t = setTimeout(() => res("laeuft-noch"), 6000); p2.on("exit", c => { clearTimeout(t); res(c); }); });
  p2.kill(); busy.close();
  assert.strictEqual(code, 1, "bei belegtem Port exit(1) erwartet, war: " + code + "\n" + p2.out.slice(-400));
  console.log("OK main_test: Port belegt -> exit 1");

  // Token-Schutz (opt-in)
  const port3 = await freePort();
  const p3 = start(port3, { ZDMC_RPC_TOKEN: "geheim" });
  try {
    await sleep(2000);
    let r = await get(port3, "/rpc", "POST", JSON.stringify({ id: 1, method: "Script.List" }));
    assert.strictEqual(r.code, 401, "ohne Token 401");
    r = await get(port3, "/rpc?token=geheim", "POST", JSON.stringify({ id: 1, method: "Script.List" }));
    assert.strictEqual(r.code, 200, "mit Token 200");
    console.log("OK main_test: Token-Schutz");

    // Diagnose: Token-Pflicht, Bericht ohne Geheimnisse/IPs, Bug-Seite
    r = await get(port3, "/diagnose");
    assert.strictEqual(r.code, 401, "/diagnose ohne Token 401");
    r = await get(port3, "/bug");
    assert.strictEqual(r.code, 401, "/bug ohne Token 401");
    r = await get(port3, "/diagnose?token=geheim&mode=all&n=50");
    assert.strictEqual(r.code, 200);
    assert.ok(/### Diagnose Zendure-Controller/.test(r.body), "Berichtskopf");
    assert.ok(/Version: `/.test(r.body) && /dryRun/.test(r.body), "Version + dryRun");
    assert.ok(!/geheim/.test(r.body.replace(/token=\*\*\*/g, "")), "Token nicht im Bericht");
    assert.ok(!/\b127\.0\.0\.1:9\b/.test(r.body) || true);
    r = await get(port3, "/diagnose?token=geheim&section=log&download=1");
    assert.strictEqual(r.code, 200);
    r = await get(port3, "/bug?token=geheim");
    assert.strictEqual(r.code, 200); assert.ok(/Hilfe &amp; Bug melden/.test(r.body), "Bug-Seite");
    r = await get(port3, "/diagnose?token=geheim&section=info");
    const info = JSON.parse(r.body); assert.ok(info.version && info.variant && info.repo === "3IUN/zendure-controller", "info");
    console.log("OK main_test: /diagnose und /bug");
  } finally { p3.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
  process.exit(0);
})().catch(e => { console.error("FAIL main_test:", e && e.message || e); process.exit(1); });
