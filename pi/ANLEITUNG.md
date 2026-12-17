# Zendure-Controller auf dem Raspberry Pi — komplette Bauanleitung

Ersetzt die **2 Script-Shellys** (Controller + Watchdog) durch **einen Node-Dienst**
auf dem Raspberry Pi. Die Hardware (Smartmeter + Zendure-Speicher) bleibt — nur
der Ort der Regel-Scripts ändert sich.

Diese Anleitung ist **vollständig**: Alle Dateien sind 1:1 enthalten, alle
Schritte sind konkrete Befehle. Wer sie von Anfang bis Ende durcharbeitet,
hat das Setup lauffähig.

---

## 0. Überblick + IP-Tabelle

| Begriff | Beispiel-IP | Wofür |
|---|---|---|
| **Pi (lokal)** | `127.0.0.1` / `localhost` | der Pi selbst — alle Dienste laufen hier |
| **Pi (LAN)** | `<PI-IP>` | der Pi, von außen im Netz |
| **Smartmeter-IP** | `<SMARTMETER-IP>` | Netzmessgerät (z. B. Shelly Pro 3EM, **oder** beliebiger Zähler per HTTP-JSON) — misst Netzbezug/-einspeisung (**bleibt**) |
| **SolarFlow 1** | `<SOLARFLOW-1-IP>` | erster Speicher — Regelziel |
| **SolarFlow 2** | `<SOLARFLOW-2-IP>` | zweiter Speicher — Regelziel |
| **SolarFlow 3** | `<SOLARFLOW-3-IP>` | dritter Speicher — Regelziel |

> Die Tabelle zeigt **drei Speicher als Beispiel** — es gehen **beliebig viele** (1 bis n):
> die `devices`-Liste in `cfg/ctrl.js`/`cfg/zdw.js` einfach erweitern/kürzen.
> Auch das Netzmessgerät muss keine Shelly sein (siehe `gridSource`).

**Merkregel:** Nur was **den Pi selbst anspricht**, steht auf `localhost`/
`127.0.0.1`. Die Zendure-Geräte (Smartmeter + Speicher) behalten ihre echten
LAN-IPs.

**Was wird ersetzt / was bleibt:**

| Komponente | Vorher (auf Shelly) | Jetzt (Pi) |
|---|---|---|
| Controller (Regelung) | Script auf Shelly `.210` | **Pi-Dienst** (`zendure-controller-pi`) |
| Watchdog (API/Status) | Script auf Shelly `.211` | **Pi-Dienst** (gleicher Prozess) |
| Dashboard/Proxy | Zendure-Proxy (Pi) | bleibt (zeigt auf `127.0.0.1`) |
| Smartmeter (Netzmessung) | Shelly Pro 3EM (o. a. Zähler) | **bleibt** (Pi liest remote) |
| SolarFlow-Speicher | eigene Geräte | **bleiben** (Regelziele) |

> **Falls du andere echte IPs hast**, ersetze die Platzhalter
> `<SMARTMETER-IP>`, `<SOLARFLOW-1-IP>` usw. unten überall durch deine Werte.

---

## 1. Verzeichnis + alle Dateien

Baum (alle später beschriebenen Dateien):

```
/opt/zendure-controller-pi/
  main.js                     # Dienst: lädt beide Scripts + HTTP-Server (Port 80)
  shelly_shim.js              # Shelly-API → Node-Adapter (fixiert Content-Length)
  codehash.py                 # sha256-noconfig-v1 (Prüfsumme, exakt wie Surfer)
  update.sh                   # EIN Updater (Suite + Scripts + Neustart)
  zendure-controller-pi.service            # systemd-Unit (Port 80, Autostart)
  zendure-controller-pi-update.service     # einmaliger Update-Job (03:00 Timer)
  zendure-controller-pi-update.timer       # Timer: täglich 03:00
  kvs.json                    # persistenter KVS-Speicher (entsteht automatisch)
  cfg/ctrl.js                 # CONFIG des Controllers
  cfg/zdw.js                  # CONFIG des Watchdogs
  src/controller.js           # Surfers Controller (UNVERÄNDERT, von GitHub)
  src/zendash_watch_mini.js   # Surfers Watchdog (UNVERÄNDERT, von GitHub)
```

```bash
mkdir -p /opt/zendure-controller-pi/{cfg,src}
cd /opt/zendure-controller-pi
```

---

## 2. Die Kern-Dateien anlegen

### 2.1 `main.js`

```bash
cat > /opt/zendure-controller-pi/main.js <<'EOF'
/* main.js — Zendure-Controller + Watchdog als EIN Node-Dienst auf dem Pi.
 * Ersetzt die 2 Shellys (.210 Controller, .211 Watchdog) durch einen Prozess.
 * Bedient Surfers Proxy/Dashboard unter den SURFER-IDENTISCHEN URLs:
 *   /script/<id>/config_api | status_api | kvs_set_api   (Watchdog-Endpoints)
 *   /rpc/Sys.GetConfig, /rpc/Shelly.GetStatus, /status, /rpc/Script.*
 */
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");

// Ein Fehler in einem Script (z. B. Timer-Callback) darf den Dienst NICHT killen.
process.on("uncaughtException", function(err){
  console.error("[main] uncaughtException (Script-Fehler, Dienst läuft weiter): " + (err && err.stack ? err.stack.split("\n").slice(0,4).join(" | ") : err));
});
process.on("unhandledRejection", function(err){
  console.error("[main] unhandledRejection: " + err);
});

const shim = require("./shelly_shim.js");
const { Shelly, Timer, Script, HTTPServer, KVS, kvsSave, runScript, loadConfigFile } = shim;

const DIR = __dirname;
const CFG_DIR = path.join(DIR, "cfg");
const SRC_DIR = path.join(DIR, "src");       // controller.js + zendash_watch_mini.js (Surfer)
const CTRL_JS = path.join(SRC_DIR, "controller.js");
const WATCH_JS = path.join(SRC_DIR, "zendash_watch_mini.js");

// ---------- CONFIG-Block in Script ersetzen (verbatim wie im ESP-Tool) ----------
function replaceConfigBlock(script, cfgJs){
  // finde 'let CONFIG = {' (Anfang) und das zugehoerige schliessende ';'
  const m = script.search(/\blet\s+CONFIG\s*=\s*\{/);
  if(m<0) return script;
  const ob = script.indexOf("{", m);
  let depth=1, i=ob+1;
  while(i<script.length && depth>0){
    const c=script[i];
    if(c==="{ ") ;
    if(c==="\""||c==="'"){ const q=c; i++; while(i<script.length && script[i]!==q){ if(script[i]==="\\") i++; i++; } }
    else if(c==="/" && script[i+1]==="/"){ const j=script.indexOf("\n", i); i = j<0?script.length:j; continue; }
    else if(c==="/" && script[i+1]==="*"){ const j=script.indexOf("*/", i+2); i = j<0?script.length:j+2; continue; }
    else if(c==="{") depth++;
    else if(c==="}"){ depth--; if(depth===0){ i++; if(script[i]===";") i++; break; } }
    i++;
  }
  // cfgJs enthaelt selbst 'let CONFIG = {...}' -> ganzen Block ersetzen
  let cfg = String(cfgJs).trim();
  // sicherstellen, dass es als voller Block ohne Halbschnitt endet
  if(!cfg.endsWith(";")) cfg += ";";
  return script.slice(0, m) + cfg + script.slice(i);
}

function loadAndInject(jsFile, cfgFile){
  const js = fs.readFileSync(jsFile,"utf8");
  const cfg = loadConfigFile(cfgFile);
  if(!cfg){ console.log("[main] keine CONFIG: "+cfgFile+" (lauf ohne Injektion)"); return js; }
  const out = replaceConfigBlock(js, cfg.trim());
  console.log("[main] "+path.basename(jsFile)+" geladen mit CONFIG aus "+path.basename(cfgFile));
  return out;
}

// ---------- Load & Runner: eigene IIFE-Scopes pro Script ----------
let CTRL, WATCH;
function loadScripts(){
  CTRL = loadAndInject(CTRL_JS, "ctrl.js");
  WATCH = loadAndInject(WATCH_JS, "zdw.js");
  // Controller zuerst (ruft printBanner + startet Regel-Takt via Timer)
  runScript("(function(){\n"+CTRL+"\n}).call(this);");
  // Watchdog (registriert config_api/status_api/kvs_set_api)
  runScript("(function(){\n"+WATCH+"\n}).call(this);");
  console.log("[main] beide Scripts gestartet.");
}

// ---------- HTTP-Server ----------
const PORT = parseInt(process.env.ZDMC_PORT||"80",10);
function jsonHeaders(){ return [["Content-Type","application/json"],["Access-Control-Allow-Origin","*"]]; }

function handle(req, res){
  const url = req.url || "/";
  const qm = url.indexOf("?");
  const pathP = qm>=0 ? url.substr(0,qm) : url;
  const query = qm>=0 ? url.substr(qm+1) : "";
  const pathOnly = pathP.replace(/\/$/,"");
  const seg = pathOnly.substr(pathOnly.lastIndexOf("/")+1);
  const isRpc = /^\/rpc(\/|$)/.test(pathP);
  const rpcMethod = isRpc ? pathP.substr(5).split("?")[0] : null;
  const method = (req.method||"GET").toUpperCase();

  const t = { code:200, headers:[["Content-Type","text/plain"]], body:"", send(){ try{ const h={}; for(const p of this.headers||[]) h[p[0]]=p[1]; res.writeHead(this.code,h); res.end(String(this.body==null?"":this.body)); }catch(e){ res.end(""); } } };

  // CORS-Preflight
  if(method==="OPTIONS"){ t.code=200; t.headers=jsonHeaders(); t.body=""; t.send(); return; }

  // RPC-/status-Pfade
  if(pathP==="/status"){ t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({apower:0,a_act_power:0,total_act_power:0}); t.send(); return; }
  if(rpcMethod==="Sys.GetConfig"){ t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({location:{lat:<LAT>,lon:<LON>}}); t.send(); return; } // Standort <BEISPIELORT> (für Sonnenzeit im Zeitplan)
  if(rpcMethod==="Shelly.GetStatus"){ t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({em:null,emdata:{total_act_power:0},switch:{apower:0},apower:0}); t.send(); return; }
  if(rpcMethod && rpcMethod.indexOf("Script.")===0){
    t.code=200; t.headers=jsonHeaders();
    if(rpcMethod==="Script.GetStatus"||rpcMethod==="Script.GetConfig") t.body=JSON.stringify({id:0,running:true,enable:true});
    else if(rpcMethod==="Script.List") t.body=JSON.stringify({scripts:[{id:1,name:"zendash_api_src"}]});
    else if(rpcMethod==="Script.GetCode") t.body=JSON.stringify({code:WATCH||""});
    else t.body=JSON.stringify({});
    t.send(); return;
  }

  // registrierter Endpoint (config_api/status_api/kvs_set_api vom Watchdog)
  const hdl = HTTPServer._eps[seg];
  if(!hdl){ t.code=404; t.body=JSON.stringify({error:"unknown endpoint",path:pathP}); t.send(); return; }
  try {
    // Senden NUR über t.send() (alle 3 Watchdog-Endpoints rufen es auf): so wird
    // auch die asynchrone config_api-Antwort (wartet auf KVS) korrekt ausgeliefert.
    // Sicherheitsnetz: Timeout nach 10 s sendet 500, falls ein Endpoint nie antwortet.
    let sent = false;
    const origSend = t.send.bind(t);
    t.send = function(){ if(sent) return; sent = true; clearTimeout(_fb); origSend(); };
    var _fb = setTimeout(()=>{ if(!sent){ t.code=500; t.body=JSON.stringify({error:"timeout"}); origSend(); } }, 10000);
    hdl({method, url, query}, t);
  } catch(err){ console.log("[main] Endpoint-Fehler "+seg+": "+err); t.code=500; t.body=JSON.stringify({error:"internal"}); t.send(); }
}

// ---------- Start ----------
loadScripts();
console.log("[main] HTTP-Dienst bereit auf Port "+PORT+" (config_api/status_api/kvs_set_api + /rpc/* + /status)");
http.createServer(handle).listen(PORT, "0.0.0.0");

process.on("SIGTERM", ()=>{ console.log("[main] beendet"); process.exit(0); });
process.on("SIGINT", ()=>{ console.log("[main] beendet"); process.exit(0); });
EOF
```

### 2.2 `shelly_shim.js`

```bash
cat > /opt/zendure-controller-pi/shelly_shim.js <<'EOF'
/* shelly_shim.js — Node-Shell: Shelly-API → Node
 *
 * Ersetzt die 2 Shelly (Controller .210 + Watchdog .211) durch EINEN Node-Prozess
 * auf dem Pi. Lädt die Surfers-Scripts UNVERÄNDERT, indem es deren Shelly-Aufrufe
 * auf Node abbildet. Bedient Surfers Proxy/Dashboard über dieselben URLs
 * (config_api/status_api/kvs_set_api + /rpc/* + /status).
 *
 * KVS = eine persistente JSON-Datei (überlebt Neustarts).
 */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const KVS_FILE = path.join(DIR, "kvs.json");
const CFG_DIR = path.join(DIR, "cfg");

// ---------------- KVS (persistent) ----------------
let KVS = {};
try { KVS = JSON.parse(fs.readFileSync(KVS_FILE, "utf8")); } catch (e) { KVS = {}; }
let __kvs_rev = 0;
let __kvs_handlers = [];
function kvsSave(){
  try { fs.writeFileSync(KVS_FILE, JSON.stringify(KVS, null, 2)); } catch(e){ console.log("[kvs] save Fehler: "+e); }
  // Live-Event: alle registrierten addStatusHandler benachrichtigen (Controller lädt Overrides)
  __kvs_rev++;
  for (let i=0;i<__kvs_handlers.length;i++){
    try { __kvs_handlers[i]({ component:"sys", delta:{ kvs_rev: __kvs_rev } }); }
    catch(e){ console.log("[kvs] handler #"+i+" Fehler: "+e); }
  }
}

// ---------------- Timer (Shelly Timer.set/clear) ----------------
const Timer = {
  set(ms, repeat, cb){ return repeat ? setInterval(cb, ms) : setTimeout(cb, ms); },
  clear(t){ if(t!=null){ try{ clearInterval(t); }catch(e){} try{ clearTimeout(t); }catch(e){} } }
};

// ---------------- Script ----------------
const Script = { id: 0 };

// ---------------- HTTP-Client (Shelly.call HTTP.Request/GET) ----------------
function httpPerform(method, url, headers, body, timeout, cb){
  if(!url || typeof url!=="string"){ return cb(null,-105,"no url"); }
  let done = false;
  function fail(code,msg){ if(done)return; done=true; if(cb)cb(null,code,msg); }
  let u;
  try { u = new URL(url); } catch(e){ return cb(null,-105,"bad url: "+url); }
  const opt = { hostname: u.hostname, port: u.port || (u.protocol==="https:"?443:80), path: u.pathname+u.search, method: method||"GET" };
  if (headers){ opt.headers = {}; for (const hk in headers){ opt.headers[hk] = headers[hk]; } }
  // Content-Length fuer POST-Requests explizit setzen (sonst 'Invalid content length')
  if (body && (method==="POST"||method==="PUT")){
    if(!opt.headers) opt.headers={};
    if(!("Content-Length" in opt.headers)) opt.headers["Content-Length"]=Buffer.byteLength(String(body));
  }
  const req = (u.protocol==="https:"? require("https") : http).request(opt, function(res){
    if(done) return;
    let data="";
    res.on("data", d => data+=d);
    res.on("end", ()=>{ done=true; cb({code:res.statusCode, body:data},0,""); });
    res.on("error", e=>fail(-104,"net:"+e));
  });
  req.on("error", e=>fail(-104,"net:"+e));
  if(body) req.write(body);
  req.end();
  setTimeout(()=>fail(-104,"http timeout"), (timeout||4)*1000);
}

const Shelly = {
  call(method, params, cb){
    params = params || {};
    if (method==="HTTP.Request"){
      httpPerform("POST", params.url, params.headers, params.body||"", params.timeout||4, cb);
    } else if (method==="HTTP.GET"){
      httpPerform("GET", params.url, null, null, params.timeout||4, cb);
    } else if (method==="KVS.Get"){
      const v = KVS[params.key];
      if(v===undefined) cb(null,-105,"no key"); else cb({value:v},0,"");
    } else if (method==="KVS.GetMany"){
      const items=[]; const m=(params.match||"").replace(/\*/g,"");
      for (const k in KVS){ if(m===""||k.indexOf(m)===0) items.push({key:k,value:KVS[k]}); }
      cb({items:items},0,"");
    } else if (method==="KVS.Set"){
      KVS[params.key]=params.value; kvsSave(); cb({},0,"");
    } else if (method==="Schedule.Create"){ cb({id:(params&&params.id)||0},0,""); }
    else if (method==="Schedule.Delete"){ cb({},0,""); }
    else if (method==="Schedule.List"){ cb({jobs:[]},0,""); }
    else cb(null,-1,"unsupported:"+method);
  },
  getComponentStatus(name){
    // Der Watchdog (zendash) holt sys.unixtime + sys.time, um das aktuelle
    // Datum (readLocalDate -> TODAY) zu berechnen. Ohne sie bleibt TODAY=0
    // und „lastFull" (100 %-Kalibrierung) wird nie gespeichert. Also liefern
    // wir hier die echte Systemzeit des PIs.
    if (name === "sys"){
      const now = Math.floor(Date.now()/1000);
      const d = new Date();
      const hh = String(d.getHours()).padStart(2,"0");
      const mm = String(d.getMinutes()).padStart(2,"0");
      return { unixtime: now, time: hh+":"+mm, mem_used: 0, mem_free: 0, mem_peak: 0 };
    }
    return null;
  },
  getCurrentScriptId(){ return Script.id; },
  // KVS-Änderungen: registrieren den Controller-Handler; kvsSave feuert ihn (Live-Override-Update)
  addStatusHandler(fn){ __kvs_handlers.push(fn); }
};

// ---------------- HTTPServer (registerEndpoint → eigene Routen) ----------------
const HTTPServer = { _eps:{}, registerEndpoint(name,h){ HTTPServer._eps[name]=h; } };

// ---------------- print/console ----------------
global.print = function(...a){ console.log(a.join(" ")); };
global.console = console;

module.exports = { Timer, Script, Shelly, HTTPServer, KVS, kvsSave, httpPerform };

// ---------------- CONFIG lädt (verbatim aus cfg-Datei) ----------------
function loadConfigFile(name){
  const p = path.join(CFG_DIR, name);
  if(!fs.existsSync(p)){ console.log("[cfg] fehlt: "+p); return null; }
  return fs.readFileSync(p, "utf8");
}

function runScript(code){
  // Im Kontext von Shelly/Timer/HTTPServer ausführen (unverändertes Surfers-Script)
  const fn = new Function("Shelly","Timer","Script","HTTPServer","print", code + "\n;");
  fn(Shelly, Timer, Script, HTTPServer, global.print);
}

module.exports.runScript = runScript;
module.exports.loadConfigFile = loadConfigFile;
EOF
```

### 2.3 `codehash.py`

```bash
cat > /opt/zendure-controller-pi/codehash.py <<'EOF'
#!/usr/bin/env python3
"""sha256-noconfig-v1 — exakt wie Surfer's .github/scripts/build_manifest.py.
Nutzung: python3 codehash.py <jsfile>   → druckt hex-Hash (oder nichts bei Fehler).
Konsistent mit esp32-setup.py _code_hash (verifiziert beim Upstream-Fetch).
"""
import sys, hashlib, re

CONFIG_PLACEHOLDER = "let CONFIG = __CONFIG__;"
RE_CONFIG_START = re.compile(r"\blet\s+CONFIG\s*=\s*\{")


def config_block_offsets(text):
    m = RE_CONFIG_START.search(text)
    if not m:
        return None
    i = m.end() - 1  # oeffnende {
    depth = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c in "\"'":
            i += 1
            while i < n and text[i] != c:
                if text[i] == "\\":
                    i += 1
                i += 1
            i += 1
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                if end < n and text[end] == ";":
                    end += 1
                return m.start(), end
        i += 1
    return None


def code_hash(text):
    if text.startswith("\ufeff"):
        text = text[1:]
    t = text.replace("\r\n", "\n").replace("\r", "\n").rstrip()
    rng = config_block_offsets(t)
    if rng is None:
        return None
    t = t[:rng[0]] + CONFIG_PLACEHOLDER + t[rng[1]:]
    return hashlib.sha256(t.encode("utf-8")).hexdigest()


if __name__ == "__main__":
    data = open(sys.argv[1], encoding="utf-8").read()
    h = code_hash(data)
    if h:
        print(h)
    else:
        sys.exit(1)
EOF
chmod +x /opt/zendure-controller-pi/codehash.py
```

---

## 3. Surfers-Scripts + CONFIG-Dateien

### 3.1 Surfers-Scripts (UNVERÄNDERT) kopieren

Aus deinem Surfer-Setup-Lauf im `~/zendure`-Ordner:

```bash
cd /opt/zendure-controller-pi
cp /opt/zendure/Controller/zerooutput_multi_kvs_mini.js      src/controller.js
cp /opt/zendure/zendash_watch_API_ZenSDK/zendash_watch_mini.js src/zendash_watch_mini.js
```

> Alternativ holt `update.sh` (Schritt 7) beide automatisch vom Surfer-GitHub-Manifest
> (inkl. Checksummen-Prüfung) — das ist der normale, empfohlene Weg.

### 3.2 Controller-CONFIG `cfg/ctrl.js`

Vorlage — ersetze die `<...>`-IPs durch deine Werte. Der `gridSourceIp` ist
dein Smartmeter, die `ip:`-Zeilen sind deine Speicher.

```bash
cat > /opt/zendure-controller-pi/cfg/ctrl.js <<'EOF'
let CONFIG = {
  devices: [
    {
      ip: "<SOLARFLOW-1-IP>",
      label: "SF2400 (Speicher 1)",
      minSoc: 10,
      maxSoc: 100,
      dischargeAllowed: true,
      reverse: true,
      maxInputPower: 2400,
      maxOutput: 2400,
      dryRun: false
    },
    {
      ip: "<SOLARFLOW-2-IP>",
      label: "SF2400 (Speicher 2)",
      minSoc: 10,
      maxSoc: 100,
      dischargeAllowed: true,
      reverse: true,
      maxInputPower: 2400,
      maxOutput: 2400,
      dryRun: false
    },
    {
      ip: "<SOLARFLOW-3-IP>",
      label: "SF800 Pro2",
      minSoc: 10,
      maxSoc: 100,
      dischargeAllowed: true,
      reverse: true,
      maxInputPower: 1000,
      maxOutput: 800,
      dryRun: false
    }
  ],
  gridSource: "remote",
  gridSourceIp: "<SMARTMETER-IP>",
  gridSourceEmId: 0,
  gridSourceUrl: "http://<IP-of-your-meter>/properties/report",
  gridSourceField: "total_power",
  gridSourceInvert: false,
  setpoint: 0,
  hysteresis: 12,
  dampingFactor: 0.65,
  discharge: { concentrateBelow: 780, spreadAbove: 1200 },
  charge: { concentrateBelow: 1000, spreadAbove: 2400 },
  concentrateHoldMinutes: 2,
  rebalance: { socMargin: 10 },
  reverseStartupPower: 35,
  reverseStopPower: 15,
  gridReverseMode: "dynamic",
  chargeResetMargin: 10,
  dischargeStartupPower: 35,
  dischargeStopPower: 15,
  interval: 4500,
  errorThreshold: 5,
  directionChangeHoldCycles: 4,
  standbySmartModeZero: false,
  kvsEnabled: true,
  kvsForceReseed: false,
  debug: false,
  idleSkip: { enabled: true, cyclesUnchanged: 4, maxSkipSeconds: 44 },
  signal: {
    enabled: true,
    typ: "WHATSAPP",
    phone: "<DEINE-HANDYNUMMER>",
    apiKey: "<CALLMEBOT-APIKEY>",
    webhookUrl: "http://<IP-ADRESSE>:8123/api/webhook/<deine-webhook-id>"
  },
  runtime: { ctr_kvs: "<SMARTMETER-IP>", apidash_watch: "<WATCHDOG-IP>" }
};
EOF
```

**Pi-spezifische CONFIG-Fixes (WICHTIG — sonst misst/regelt nichts):**

```bash
cd /opt/zendure-controller-pi

# [Controller] gridSource: "local" → "remote" (Pi hat kein EM-Modul)
sed -i 's/gridSource: "local",/gridSource: "remote",/' cfg/ctrl.js

# [Controller] gridSourceIp: Platzhalter → Smartmeter-IP
sed -i "s|gridSourceIp: \"<IP address Shelly Pro 3EM>\",|gridSourceIp: \"<SMARTMETER-IP>\",|" cfg/ctrl.js

# Ersetze die Geräte-IPs, falls sie als Platzhalter stehen
sed -i "s|<SOLARFLOW-1-IP>|<DEINE-IP-1>|g" cfg/ctrl.js
sed -i "s|<SOLARFLOW-2-IP>|<DEINE-IP-2>|g" cfg/ctrl.js
sed -i "s|<SOLARFLOW-3-IP>|<DEINE-IP-3>|g" cfg/ctrl.js
```

### 3.3 Watchdog-CONFIG `cfg/zdw.js`

```bash
cat > /opt/zendure-controller-pi/cfg/zdw.js <<'EOF'
let CONFIG = {
  devices: [
    { ip: "<SOLARFLOW-1-IP>", label: "SF2400 (Speicher 1)", minSoc: 10, maxSoc: 100,
      dischargeAllowed: true, reverse: true, maxInputPower: 2400, maxOutput: 2400,
      inputLimit: 0, watch: true },
    { ip: "<SOLARFLOW-2-IP>", label: "SF2400 (Speicher 2)", minSoc: 10, maxSoc: 100,
      dischargeAllowed: true, reverse: true, maxInputPower: 2400, maxOutput: 2400,
      inputLimit: 0, watch: true },
    { ip: "<SOLARFLOW-3-IP>", label: "SF800 Pro2", minSoc: 10, maxSoc: 100,
      dischargeAllowed: true, reverse: true, maxInputPower: 1000, maxOutput: 800,
      inputLimit: 0, watch: true }
  ],
  api: {
    enabled: true,
    kvsHost: "local",       // WICHTIG: Controller+Watchdog teilen EIN KVS auf dem Pi
    hysteresis: 12,
    dischargeStartupPower: 35,
    gridSource: "remote",
    gridSourceIp: "<SMARTMETER-IP>",
    gridSourceEmId: 0,
    gridSourceUrl: "http://<IP-of-your-meter>/properties/report",
    gridSourceField: "total_power",
    gridSourceInvert: false,
    pollIntervalSec: 8
  },
  watchdog: {
    enabled: true,
    intervalSec: 120,
    vollSchwelle: 99,
    entladeReset: 90,
    minVoltWarn: 2.9,
    minVoltReset: 3.1,
    tempWarn: 45,
    tempReset: 30,
    offlineAlarmMin: 10,
    sunriseOffset: 0,
    sunsetOffset: 0
  },
  notify: {
    enabled: true,
    typ: "WHATSAPP",
    phone: "<DEINE-HANDYNUMMER>",
    apiKey: "<CALLMEBOT-APIKEY>",
    webhookUrl: "http://<IP-ADRESSE>:8123/api/webhook/<deine-webhook-id>",
    maxMessageLength: 900,
    apiEvents: true
  },
  httpTimeout: 5,
  debug: false,
  runtime: { ctr_kvs: "<SMARTMETER-IP>", apidash_watch: "<WATCHDOG-IP>" }
};
EOF
```

> **Der `kvsHost: "local"` ist wichtig:** Controller + Watchdog teilen sich
> jetzt eine KVS-Datei auf dem Pi. Steht noch eine IP dort, auf `local` ändern:
> ```bash
> sed -i 's|kvsHost: "<SMARTMETER-IP>"|kvsHost: "local"|' cfg/zdw.js
> ```

---

## 4. systemd-Units

### 4.1 `zendure-controller-pi.service`

```bash
cat > /opt/zendure-controller-pi/zendure-controller-pi.service <<'EOF'
[Unit]
Description=Zendure Controller + Watchdog (Pi-Variante, Node) - ersetzt Shelly .210/.211
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=sun
WorkingDirectory=/opt/zendure-controller-pi
ExecStart=/usr/bin/env node main.js
Environment=ZDMC_PORT=80
# Port 80 ohne root binden können
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
SyslogIdentifier=zdmc-pi

[Install]
WantedBy=multi-user.target
EOF
```

### 4.2 `zendure-controller-pi-update.service` (einmaliger Update-Job)

```bash
cat > /opt/zendure-controller-pi/zendure-controller-pi-update.service <<'EOF'
[Unit]
Description=Zendure Controller pi - Autoupdate (holt neue Scripts von Surfer GitHub + Dienst-Neustart)
After=network-online.target

[Service]
Type=oneshot
User=sun
WorkingDirectory=/opt/zendure-controller-pi
ExecStart=/opt/zendure-controller-pi/update.sh
StandardOutput=journal
StandardError=journal
EOF
```

### 4.3 `zendure-controller-pi-update.timer` (täglich 03:00)

```bash
cat > /opt/zendure-controller-pi/zendure-controller-pi-update.timer <<'EOF'
[Unit]
Description=Zendure Controller pi - taegliches Autoupdate 03:00

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
EOF
```

### 4.4 Installieren + starten

```bash
sudo cp /opt/zendure-controller-pi/zendure-controller-pi.service /etc/systemd/system/
sudo cp /opt/zendure-controller-pi/zendure-controller-pi-update.service /etc/systemd/system/
sudo cp /opt/zendure-controller-pi/zendure-controller-pi-update.timer  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now zendure-controller-pi
sudo systemctl enable --now zendure-controller-pi-update.timer
journalctl -u zendure-controller-pi -f   # Logs ansehen
```

### 4.5 Logger `pi_log_grabber.py` + systemd (Logdatei für Auswertung/Bericht)

Der Regler schreibt seine Logs nach **journald** (`journalctl -u zendure-controller-pi`).
Die Auswertung (`analyse.py`, `bericht.py`) braucht sie aber als Tagesdatei
`stat/shelly_debug_YYMMDD.log` im Format

```
[YYYY-MM-DD HH:MM:SS] [Script 1] Netzsaldo: ... W | Ist-Summe: ... W | ...
[YYYY-MM-DD HH:MM:SS] [Script 1]   SF2400 (Speicher 1): SOC 51% | socL 0 | gridR 1 | ...
```

Das übernimmt `pi_log_grabber.py`: es folgt dem journald-Stream des Dienstes
(`journalctl -u zendure-controller-pi -f -o cat`) und schreibt jede Zeile mit
Zeitstempel + `[Script 1]`-Präfix in die Tagesdatei (Rotation bei Tageswechsel).

**Datei:** `/opt/zendure/Script_poller/pi_log_grabber.py` (liegt in diesem Paket
unter `Script_poller/pi_log_grabber.py`) — `LOG_FILE` auf den gewünschten
stat-Ordner zeigen (Standard: `/opt/zendure/stat/shelly_debug.log`).

**systemd-Unit** (`shelly-log-grabber.service` → `/etc/systemd/system/`):

```ini
[Unit]
Description=Zendure Pi - Debug-Log Grabber (journald von zendure-controller-pi)
After=zendure-controller-pi.service

[Service]
Type=simple
User=sun
ExecStart=/usr/bin/python3 -u /opt/zendure/Script_poller/pi_log_grabber.py
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

**Installieren + starten:**

```bash
sudo cp /opt/zendure/Script_poller/shelly-log-grabber.service /etc/systemd/system/   # (Datei aus diesem Paket: shelly-log-grabber.service)
sudo systemctl daemon-reload
sudo systemctl enable --now shelly-log-grabber
journalctl -u shelly-log-grabber -f          # Grabber-Log
tail -f /opt/zendure/stat/shelly_debug_$(date +%y%m%d).log   # Tagesdatei
```

**Auswertung/Bericht:** `shelly-analyse.timer` (täglich 01:00) ruft
`stat/auswertung/analyse.py` → erzeugt `bericht.html`; der Proxy liefert das
unter `/bericht_zendure`.

Hinweis: `pi_log_grabber.py` ist **eine eigene Pi-Ergänzung** (nicht von
surfer1264) — deshalb liegt sie hier im Paket; `analyse.py`/`bericht.py` sind
aus Surfers Suite.

---

---

## 5. Test (ohne systemd, optional)

Beim ersten Mal erst ohne systemd auf Port 8080 testen, dann scharf schalten:

```bash
cd /opt/zendure-controller-pi
ZDMC_PORT=8080 node main.js
```
Im zweiten Terminal:
```bash
curl http://127.0.0.1:8080/script/1/config_api
curl http://127.0.0.1:8080/script/1/status_api
curl http://127.0.0.1:8080/rpc/Sys.GetConfig
curl http://127.0.0.1:8080/status
```
→ JSON-Antworten (200) erwartet.

**KVS-Kette live prüfen** (Schreiben KVS → Controller → Gerät):

```bash
# harmloser Testwert: minSoc Gerät 0, 45→46, danach zurück auf 45
DATA='{"zdmc_dev0_minSoc":46}'
ENC=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" "$DATA")
curl -s -X POST "http://127.0.0.1/script/1/kvs_set_api?data=$ENC&by=ext"
# → {"success":true,"written":1}; Log zeigt:
#   KVS-Aenderung erkannt (Rev N) … minSoc auf Geraet synchronisiert (46%)
```

---

## 6. Surfers Dashboard/Proxy auf den Pi zeigen

Das einzige, was sich im Surfer-Ökosystem ändert, ist die Ziel-IP — von der
ehemaligen Watchdog-Shelly auf den **Pi (lokal)**:

```bash
cd /opt/zendure/zendash_watch_API_ZenSDK
cp zendure_proxy_config.json /tmp/zendure_proxy_config.json.bak
echo '{"shelly_ip": "127.0.0.1", "shelly_script_id": 1}' > zendure_proxy_config.json
sudo systemctl restart zendure-proxy
```
Dashboard → `http://127.0.0.1:8000/` (im LAN `http://<PI-LAN-IP>:8000/`).

---

## 7. Update-Skript `update.sh`

```bash
cat > /opt/zendure-controller-pi/update.sh <<'EOF'
#!/usr/bin/env bash
# update.sh — EIN Update-Kommando fuer ALLES (Pi-Setup):
#   1) Surfers Suite (Configurator/Dashboard/Poller/stat) — offizieller Surfer-Installer
#   2) Zendure-Scripts (Controller + Watchdog) — Manifest von Surfer-GitHub, in den Pi-Dienst
# Aufruf:  ./update.sh            (alles, fragt bei Suite nach)
#          ./update.sh --check    (nur anzeigen, nichts aendern)
set -e
cd "$(dirname "$0")"
SUITE_DIR="/opt/zendure"
AUTOUPDATE="$SUITE_DIR/Multiconfigurator/local_helper/auto_update.py"
HELPER_DEFAULT="http://127.0.0.1:8787"

echo "=============================================="
echo " Zendure Pi-Setup — komplette Aktualisierung"
echo "=============================================="

# ---------- 1) Suite (Surfer-Suite-Dateien: Configurator/Dashboard/Poller/stat) ----------
if [ -f "$AUTOUPDATE" ]; then
  echo ""
  echo "📦 Schritt 1/2: Surfer-Suite (Installation auf diesem Rechner) ..."
  if [ "$1" == "--check" ]; then
    python3 "$AUTOUPDATE" --nur suite --pruefen 2>&1 | grep -vE "Laedt|fertig|^$"
  else
    python3 "$AUTOUPDATE" --nur suite 2>&1 | tail -20
  fi
else
  echo "  (auto_update.py nicht gefunden - Suite-Teil uebersprungen)"
fi

# ---------- 2) Zendure-Scripts (Controller + Watchdog → Pi-Dienst) ----------
MANIFEST="https://raw.githubusercontent.com/surfer1264/Zendure-Stuff/manifest/versions.json"
SRC=src
declare -A FILES=( ["zdmc-controller"]="controller.js" ["zdmc-zendash-watch"]="zendash_watch_mini.js" )

echo ""
echo "🔄 Schritt 2/2: Zendure-Scripts (Manifest) → Pi-Dienst ..."
if [ "$1" == "--check" ]; then
  echo "  (--check: werd e nur anzeigen)"
fi
MAN=$(curl -fsSL --max-time 30 "$MANIFEST" 2>/dev/null) || { echo "  ⚠️  Manifest nicht erreichbar (offline?) - Scripts bleiben unveraendert."; exit 0; }

for typ in "${!FILES[@]}"; do
  ent=$(echo "$MAN" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d.get('scripts',{}).get('$typ',{})))")
  url=$(echo "$ent" | python3 -c "import sys,json;print(json.load(sys.stdin).get('url',''))")
  ver=$(echo "$ent" | python3 -c "import sys,json;print(json.load(sys.stdin).get('version','?'))")
  want=$(echo "$ent" | python3 -c "import sys,json;print(json.load(sys.stdin).get('codeHash','').split(':')[-1])")
  out="$SRC/${FILES[$typ]}"
  echo "  $typ → $out (Version $ver)"
  [ -z "$url" ] && { echo "    ⚠️  keine URL - uebersprungen"; continue; }
  tmp="$out.tmp"
  curl -fsSL --max-time 60 -o "$tmp" "$url" || { echo "    ⚠️  Download fehlgeschlagen - uebersprungen"; continue; }
  have=$(python3 "$(dirname "$0")/codehash.py" "$tmp" 2>/dev/null)
  if [ -n "$want" ] && [ "$have" != "$want" ]; then
    echo "    ⚠️  Pruefsumme stimmt nicht - Update zurueckgehalten ($out)"
    rm -f "$tmp"; continue
  fi
  if [ "$1" == "--check" ]; then
    echo "    ✓ wuerde uebernehmen ($(stat -c%s "$tmp") B, verifiziert)"
    rm -f "$tmp"
  else
    mv "$tmp" "$out"
    echo "    ✓ uebernommen ($(stat -c%s "$out") B)"
  fi
done

# ---------- 3) Dienst neu starten (nur bei echtem Update) ----------
# Der Neustart ist PFLICHT: Ohne ihn läuft der alte Node-Prozess mit den
# alten Scripts im Speicher weiter, obwohl die Dateien schon neu sind.
# OHNE sudo: Der Dienst läuft als User=sun, also gehört der Prozess sun und
# darf von sun gekillt werden. Restart=always im Service startet ihn dann
# automatisch mit den neuen Scripts neu. Kein polkit-Timeout, kein Root nötig.
# alten Scripts im Speicher weiter, obwohl die Dateien schon neu sind.
# OHNE sudo: Der Dienst läuft als User=sun, also gehört der Prozess sun und
# darf von sun gekillt werden. Restart=always im Service startet ihn dann
# automatisch mit den neuen Scripts neu. Kein polkit-Timeout, kein Root nötig.
#
# WICHTIG: Wir starten BEIDE Dienste neu — den Pi-Dienst (Controller+Watchdog)
# UND den Proxy (Dashboard/Zeitplan). Ein Python-Prozess (Proxy) nimmt neue
# .py-Dateien nicht nach; ohne Neustart liefe er mit altem Code weiter und der
# Standort/die neue Zeitplan-Seite würden nicht übernommen (24-h-Cache).
restart_service() {
  local SVC="$1"
  if systemctl is-active --quiet "$SVC" 2>/dev/null; then
    local OLD_PID NEW_PID i
    OLD_PID=$(systemctl show "$SVC" -p MainPID --value)
    echo "  [$SVC] alter PID: ${OLD_PID:-?}"
    if [ -n "$OLD_PID" ] && [ "$OLD_PID" != "0" ]; then
      # Prozess ist User sun -> kill ohne sudo; Restart=always uebernimmt
      kill "$OLD_PID" 2>/dev/null \
        && echo "  [$SVC] beende Prozess $OLD_PID (Restart=always startet neu)" \
        || echo "  [$SVC] ⚠️  kill fehlgeschlagen (PID $OLD_PID)"
    else
      echo "  [$SVC] ⚠️  keine aktive PID - Dienst wird nicht neu gestartet"
    fi
    # Verifizieren: warten bis neue PID aktiv ist (Restart=always)
    NEW_PID="$OLD_PID"
    for i in $(seq 1 15); do
      sleep 1
      NEW_PID=$(systemctl show "$SVC" -p MainPID --value)
      if [ -n "$NEW_PID" ] && [ "$NEW_PID" != "0" ] && [ "$NEW_PID" != "$OLD_PID" ]; then
        break
      fi
    done
    if [ -n "$NEW_PID" ] && [ "$NEW_PID" != "0" ] && [ "$NEW_PID" != "$OLD_PID" ]; then
      echo "  [$SVC] ✓ neu gestartet (PID $OLD_PID -> $NEW_PID)"
    else
      echo "  [$SVC] ⚠️  Neustart nicht bestaetigt (PID $NEW_PID) - Service-Status pruefen:"
      systemctl status "$SVC" --no-pager 2>&1 | head -8 || true
    fi
  else
    echo "  [$SVC] ⚠️  Dienst nicht aktiv - wird uebersprungen (einmalig installieren)"
  fi
}

if [ "$1" != "--check" ]; then
  echo ""
  echo "🔄 Starte Dienste neu (kein sudo noetig) ..."
  restart_service zendure-controller-pi
  restart_service zendure-proxy
else
  echo ""
  echo "(--check: kein Neustart)"
fi
echo ""
echo "Fertig."
EOF
chmod +x /opt/zendure-controller-pi/update.sh
```

**Neustart-Logik kurz erklärt:**

- `systemctl restart` **ohne sudo** hängt am polkit-Timeout und lässt den alten
  Prozess weiterlaufen — deshalb NICHT verwenden!
- Der Dienst läuft als `User=sun` → der Prozess gehört `sun` → `kill` auf die
  PID geht ohne sudo, und `Restart=always` startet automatisch mit den neuen
  Scripts neu.

Manuell genügt jederzeit:

```bash
PID=$(systemctl show zendure-controller-pi -p MainPID --value)
kill "$PID"   # Restart=always startet neu (kein sudo nötig)
systemctl status zendure-controller-pi
```

---

## 8. dryRun — scharf schalten

Der Regler hat pro Gerät ein `dryRun`-Flag in `cfg/ctrl.js`:

- `dryRun: true` → misst Netz + SOC und rechnet Sollwerte, schreibt aber **nicht**
  an die Speicher (Testmodus).
- `dryRun: false` → regelt scharf, schreibt Sollwerte an die Geräte.

**Beim ersten Einrichten** sicherheitshalber `dryRun: true` lassen, alles
beobachten, dann scharf schalten:

```bash
sed -i 's/dryRun: true/dryRun: false/g' cfg/ctrl.js
./update.sh   # startet Dienst neu
```

---

## 9. Verifikation nach dem Start

Im Log sollte sowas stehen:

```
[main] controller.js geladen mit CONFIG aus ctrl.js
[main] zendash_watch_mini.js geladen mit CONFIG aus zdw.js
[Meldung] ✅ zenDash/Watchdog v4.9.0 gestartet (3/3 ueberwacht)
Endpunkte: config_api / status_api / kvs_set_api auf DIESEM Geraet
Version 5.4.0
Grid source: remote (<SMARTMETER-IP>)
Starte Regelbetrieb.
Netzsaldo: <x> W | Ist-Summe: <y> W | Regelsignal: <z> W
```

Plus nach KVS-Änderung:

```
KVS-Aenderung erkannt (Rev N) - Lade Overrides...
KVS <Key>: Wert uebernommen …
<Kabel>: minSoc auf Geraet synchronisiert (…)
```

---

## 10. Häufige Stolpersteine (aus der Praxis)

1. **Neustart nach Update vergessen** → alter Prozess läuft mit alten Scripts
   weiter. Immer `./update.sh` (oder den PID-Kill) nutzen, nicht nur Dateien
   tauschen.
2. **`systemctl restart` ohne sudo** → polkit-Timeout, nichts passiert. Nutz
   den Kill-Weg oder sudo.
3. **Suite-Update setzt KVS-Overrides zurück** → z. B. `zdmc_dev1_dischargeAllowed`
   1→0, dann darf das Gerät nicht mehr entladen. Nach jedem Update die
   Regelwerte in der KVS prüfen (Dashboard KVS-Reiter).
4. **`kvsHost` falsch** (noch IP statt `local`) → Controller + Watchdog
   schreiben in getrennte KVSe; Änderungen greifen nicht. Auf `local` stellen.
5. **`Content-Length` fehlt bei POST** → Zendure-Gerät antwortet "Invalid
   content length". Der ausgelieferte `shelly_shim.js` setzt den Header bereits
   (Abschnitt 2.2) — nicht entfernen.
6. **WhatsApp-Nachricht "gequeued", kommt aber nicht an** → CallMeBot-Sitzung
   abgelaufen. Einmalig dem Bot (`+34 644 71 81 99`) senden: „I allow callmebot
   to send me messages", neuen ApiKey zurückbekommen und in `ctrl.js`/`zdw.js`
   eintragen. Der Gerätewechsel ist NICHT die Ursache (API validiert nur
   phone+apikey).
7. **Sonnenzeit im Zeitplan fehlt** → Der Zeitplan holt die Sonnenzeiten über
   `Sys.GetConfig` des "Shellys" (= Pi-Dienst). In `main.js` muss dafür ein
   echter Standort hinterlegt sein, sonst sind Sonnenaufgang/-untergang nicht
   verfügbar. Koordinaten dort eintragen (Beispiel Berlin, <BEISPIELORT>):
   ```js
   // in main.js, Sys.GetConfig-Handler:
   t.body=JSON.stringify({location:{lat:<LAT>,lon:<LON>}});
   ```
   Danach **beide** Dienste neu starten (Pi-Dienst UND Proxy — der Proxy
   cached den Standort bis zu 24 h):
   ```bash
   PID=$(systemctl show zendure-controller-pi -p MainPID --value); kill "$PID"
   PID=$(systemctl show zendure-proxy -p MainPID --value); kill "$PID"
   ```
   Verifizieren: `http://127.0.0.1/rpc/Sys.GetConfig` muss lat/lon liefern,
   und im Zeitplan-Status (`/schedule`) muss `sun.known` = true sein.
8. **Kalibrierungs-Zähler (lastFull) nach dem Umzug übertragen** → Die
   `zdmc_dev*_lastFull`-Werte („letzte volle Kalibrierung", als Datum
   JJJJMMTT) liegen auf dem alten Shelly (`/rpc/KVS.GetMany?match=zdmc_dev*_lastFull`)
   und fehlen anfangs auf dem Pi. Ohne sie startet der 29-Tage-
   Kalibrierungs-Zähler bei 0 statt beim echten Stand. Übernehmen:
   ```bash
   cd /opt/zendure-controller-pi
   # Werte vom Shelly holen, dann in kvs.json eintragen, z. B.:
   python3 - <<'PYEOF'
   import json
   d = json.load(open("kvs.json"))
   d["zdmc_dev0_lastFull"] = 20261118
   d["zdmc_dev1_lastFull"] = 20261121
   d["zdmc_dev2_lastFull"] = 20261202
   json.dump(d, open("kvs.json","w"), indent=2, ensure_ascii=False)
   PYEOF
   # Dienst neu starten, dann im Zeitplan-Status prüfen:
   # /schedule → calib.devices[].lastFull + due (lastFull + 29 Tage)
   PID=$(systemctl show zendure-controller-pi -p MainPID --value); kill "$PID"
   ```
9. **lastFull wird nie geschrieben („100 %-Kalibrierung fehlt")** → Der Watchdog
   (zendash) holt das aktuelle Datum über `Shelly.getComponentStatus("sys")`
   (`unixtime` + `time`, genutzt von `readLocalDate()` → `TODAY`). Der Shim gab
   dafür anfangs immer `null` zurück → `TODAY` blieb `0` → bei 100 %-SoC wurde
   `zdmc_dev*_lastFull` nie gespeichert (die Kalibrierung schien zu fehlen).
   **Fix:** In `shelly_shim.js` muss `getComponentStatus("sys")` die echte
   Systemzeit liefern:
   ```js
   getComponentStatus(name){
     if (name === "sys"){
       const now = Math.floor(Date.now()/1000);
       const d = new Date();
       const hh = String(d.getHours()).padStart(2,"0");
       const mm = String(d.getMinutes()).padStart(2,"0");
       return { unixtime: now, time: hh+":"+mm, mem_used: 0, mem_free: 0, mem_peak: 0 };
     }
     return null;
   },
   ```
   Danach beide Dienste neu starten. Prüfen: Bei einer echten 100 %-Kalibrierung
   muss `zdmc_dev*_lastFull` in der KVS auf das aktuelle Datum (JJJJMMTT) springen
   (Log: „… Vollladung (100 %) am … gespeichert.").

---

## Finale IP-/Dienst-Zuordnung

| Ziel | Adresse | Rolle |
|---|---|---|
| Pi-Dienst (Controller+Watchdog) | `127.0.0.1:80` | Ersatz der 2 Script-Shellys |
| Smartmeter (z. B. Shelly Pro 3EM) | `<SMARTMETER-IP>` | Netzmessung (bleibt Hardware) |
| SolarFlow-Speicher 1..n | `<SOLARFLOW-x-IP>` | Regelziele (bleiben) |
| Proxy/Dashboard (Pi) | `127.0.0.1:8000` (LAN `<PI-LAN-IP>:8000`) | Dashboard |
| Konfigurator (manuell `config`) | `127.0.0.1:8787` (LAN `<PI-LAN-IP>:8787`) | Einstellungen |
| Autoupdate-Timer | täglich 03:00 | `update.sh` (alles) |