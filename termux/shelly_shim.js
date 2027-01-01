// Führt die Scripte von surfer1264/Zendure-Stuff aus (MIT): Copyright (c) 2025-2026 Jörg Ihlefeld,
// https://github.com/surfer1264/Zendure-Stuff, https://surfer1264.github.io/Zendure-Stuff/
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
const KVS_FILE = process.env.ZDMC_KVS_FILE || path.join(DIR, "kvs.json");
const CFG_DIR = path.join(DIR, "cfg");

// ---------------- KVS (persistent) ----------------
function kvsLoad(){
  // kvs.json kann nach Stromausfall/SD-Fehler halb geschrieben sein -> dann auf die letzte
  // gute Sicherung (.bak) zurueckfallen, statt still mit leerem KVS zu starten
  // (sonst gehen Overrides und die 100%-Kalibrierung "lastFull" verloren).
  for (const f of [KVS_FILE, KVS_FILE + ".bak"]) {
    try {
      const v = JSON.parse(fs.readFileSync(f, "utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) {
        if (f !== KVS_FILE) console.log("[kvs] " + path.basename(KVS_FILE) + " unlesbar/fehlt - Sicherung " + path.basename(f) + " geladen");
        return v;
      }
    } catch (e) { if (e.code !== "ENOENT") console.log("[kvs] " + f + ": " + e.message); }
  }
  return {};
}
let KVS = kvsLoad();
let __kvs_rev = 0;
let __kvs_handlers = [];
function kvsSave(){
  // Atomar schreiben: erst .tmp, alte Datei als .bak sichern, dann umbenennen.
  // Ein Abbruch mitten im Schreiben laesst so immer eine gueltige Datei zurueck.
  try {
    const tmp = KVS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(KVS, null, 2));
    try { fs.renameSync(KVS_FILE, KVS_FILE + ".bak"); } catch (e) { if (e.code !== "ENOENT") throw e; }
    fs.renameSync(tmp, KVS_FILE);
  } catch(e){ console.log("[kvs] save Fehler: "+e); }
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

// ---------------- Geraete ohne Akku (reine Wechselrichter) ----------------
// Surfers Controller wertet einen Report ohne "electricLevel" als Parse-Fehler -> das Geraet
// wuerde dauerhaft als gestoert/offline gelten. Meldet ein Geraet nie ein electricLevel (oder
// packNum 0), ergaenzen wir im Report electricLevel 100 und socLimit 1 ("voll": kein Laden,
// Entladen/Einspeisen bleibt moeglich). Textuell eingefuegt, weil Surfers Parser per
// Zeichenposition sucht. Akku-Geraete mit kurzem Teil-Report bleiben unveraendert.
const BATTERYLESS_AFTER_MS = parseInt(process.env.ZDMC_BATTERYLESS_AFTER_MS || "150000", 10);
const BAT_STATE = {};   // host -> { first: ts, levelSeen: bool }
function batterylessFix(u, body, code){
  try {
    if (code !== 200 || typeof body !== "string" || !/\/properties\/report$/.test(u.pathname)) return body;
    // Schluessel = Host + Pfad: Add-on-Geraete teilen sich 127.0.0.1:8090 und unterscheiden sich nur im Pfad (/<name>/properties/report)
    const key = u.host + u.pathname;
    const st = BAT_STATE[key] || (BAT_STATE[key] = { first: 0, levelSeen: false });
    if (body.indexOf('"electricLevel"') >= 0) { st.levelSeen = true; return body; }
    if (st.levelSeen) return body;                       // Akku-Geraet, nur Teil-Report
    const pm = /"properties"\s*:\s*\{/.exec(body);
    if (!pm) return body;
    const now = Date.now();
    if (!st.first) st.first = now;
    const noPack = /"packNum"\s*:\s*0\b/.test(body);
    if (!noPack && now - st.first < BATTERYLESS_AFTER_MS) return body;   // Erkennung laeuft noch
    const at = pm.index + pm[0].length;
    const rest = body.slice(at).replace(/^\s+/, "");
    let add = '"electricLevel":100';
    if (body.indexOf('"socLimit"') < 0) add += ',"socLimit":1';
    if (!st.logged) { st.logged = true; console.log("[shim] " + key + ": kein electricLevel - als Geraet ohne Akku (Wechselrichter) behandelt"); }
    return body.slice(0, at) + add + (rest[0] === "}" ? "" : ",") + body.slice(at);
  } catch (e) { return body; }
}

// ---------------- HTTP-Client (Shelly.call HTTP.Request/GET) ----------------
function httpPerform(method, url, headers, body, timeout, cb){
  if(typeof cb !== "function") cb = function(){};
  if(!url || typeof url!=="string"){ return cb(null,-105,"no url"); }
  let done = false, timer = null, req = null;
  function fail(code,msg){ if(done)return; done=true; clearTimeout(timer); if(req) req.destroy(); cb(null,code,msg); }
  let u;
  try { u = new URL(url); } catch(e){ return cb(null,-105,"bad url: "+url); }
  const opt = { hostname: u.hostname, port: u.port || (u.protocol==="https:"?443:80), path: u.pathname+u.search, method: method||"GET" };
  if (headers){ opt.headers = {}; for (const hk in headers){ opt.headers[hk] = headers[hk]; } }
  // Content-Length fuer POST-Requests explizit setzen (sonst 'Invalid content length')
  if (body && (method==="POST"||method==="PUT")){
    if(!opt.headers) opt.headers={};
    if(!("Content-Length" in opt.headers)) opt.headers["Content-Length"]=Buffer.byteLength(String(body));
  }
  req = (u.protocol==="https:"? require("https") : http).request(opt, function(res){
    if(done) return;
    let data="";
    res.on("data", d => data+=d);
    res.on("end", ()=>{ if(done) return; done=true; clearTimeout(timer); cb({code:res.statusCode, body:(opt.method==="GET" ? batterylessFix(u, data, res.statusCode) : data)},0,""); });
    res.on("error", e=>fail(-104,"net:"+e));
  });
  req.on("error", e=>fail(-104,"net:"+e));
  if(body) req.write(body);
  req.end();
  timer = setTimeout(()=>fail(-104,"http timeout"), (timeout||4)*1000);
}

// ---------------- Schedule (Astro-Digests des Watchdogs) ----------------
// Shelly-Schedules gibt es in Node nicht. Wir merken uns timespec + Script.Eval-Code
// und pruefen alle 20 s, ob Sonnenauf-/-untergang (+ Offset) erreicht ist; der Code
// laeuft dann im Script-Scope (__scriptEval aus runScript).
const SCHEDULES = [];
let SCHED_SEQ = 0;

function sunTimesLocal(date){
  const start = Date.UTC(date.getFullYear(), 0, 0);
  const n = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - start) / 86400000);
  const lat = parseFloat(process.env.ZDMC_LAT || "0") * Math.PI / 180;
  const lon = parseFloat(process.env.ZDMC_LON || "0");
  const gamma = 2 * Math.PI / 365 * (n - 1);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
                 - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
             - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
             - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  let x = Math.cos(90.833 * Math.PI / 180) / (Math.cos(lat) * Math.cos(decl)) - Math.tan(lat) * Math.tan(decl);
  if (x < -1) x = -1;
  if (x > 1) x = 1;
  const ha = Math.acos(x) * 180 / Math.PI;
  const riseUTC = 720 - 4 * (lon + ha) - eqtime;
  const setUTC = 720 - 4 * (lon - ha) - eqtime;
  const offMin = -date.getTimezoneOffset();
  return { rise: riseUTC + offMin, set: setUTC + offMin };
}

function schedTargetMin(timespec, date){
  const m = /^@(sunrise|sunset)([+-])(\d+)h(\d+)m/.exec(timespec || "");
  if (!m) return null;
  const st = sunTimesLocal(date);
  let base = (m[1] === "sunrise") ? st.rise : st.set;
  const off = (parseInt(m[3], 10) * 60 + parseInt(m[4], 10)) * (m[2] === "-" ? -1 : 1);
  let t = base + off;
  t = ((t % 1440) + 1440) % 1440;
  return t;
}

function schedDayOf(date){
  return Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 0)) / 86400000);
}

function schedCreate(params){
  const now = new Date();
  const spec = params.timespec || "";
  const tgt = schedTargetMin(spec, now);
  const mins = now.getHours() * 60 + now.getMinutes();
  // heute schon vorbei -> erst morgen (wie ein Shelly-Schedule, das beim Anlegen nicht sofort feuert)
  const lastDay = (tgt !== null && mins >= tgt) ? schedDayOf(now) : -1;
  const id = ++SCHED_SEQ;
  SCHEDULES.push({ id: id, enabled: params.enable !== false, timespec: spec, calls: params.calls || [], lastDay: lastDay });
  return id;
}
function schedDelete(id){
  for (let i = SCHEDULES.length - 1; i >= 0; i--) if (SCHEDULES[i].id === id) SCHEDULES.splice(i, 1);
}
function schedTick(){
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const day = schedDayOf(now);
  for (const sc of SCHEDULES){
    if (!sc.enabled) continue;
    const tgt = schedTargetMin(sc.timespec, now);
    if (tgt === null) continue;
    if (sc.lastDay !== day && mins >= tgt){
      sc.lastDay = day;
      for (const c of sc.calls){
        try {
          if (c && c.method === "Script.Eval" && c.params && typeof c.params.code === "string"){
            if (typeof globalThis.__scriptEval === "function") globalThis.__scriptEval(c.params.code);
            else console.log("[schedule] __scriptEval fehlt (Script nicht geladen?)");
          }
        } catch(e){ console.log("[schedule] eval Fehler: "+e); }
      }
    }
  }
}
const __schedTimer = setInterval(schedTick, 20000);
if (__schedTimer.unref) __schedTimer.unref();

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
    } else if (method==="Schedule.Create"){ cb({id: schedCreate(params)},0,""); }
    else if (method==="Schedule.Delete"){ schedDelete(params && params.id); cb({},0,""); }
    else if (method==="Schedule.List"){ cb({jobs: SCHEDULES.map(function(x){ return {id:x.id, timespec:x.timespec, enable:x.enabled, calls:x.calls}; })},0,""); }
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
const HTTPServer = { _eps:Object.create(null), registerEndpoint(name,h){ HTTPServer._eps[name]=h; } };

// ---------------- print/console ----------------
global.print = function(...a){ console.log(a.join(" ")); };
global.console = console;

module.exports = { Timer, Script, Shelly, HTTPServer, KVS, kvsSave, httpPerform,
                   _sched: { tick: schedTick, list: SCHEDULES }, _sun: sunTimesLocal };

// ---------------- CONFIG lädt (verbatim aus cfg-Datei) ----------------
function loadConfigFile(name){
  const p = path.join(CFG_DIR, name);
  if(!fs.existsSync(p)){ console.log("[cfg] fehlt: "+p); return null; }
  return fs.readFileSync(p, "utf8");
}

function runScript(code){
  // Im Kontext von Shelly/Timer/HTTPServer ausführen (unverändertes Surfers-Script)
  const epilog = "\n;try{ globalThis.__scriptEval = function(src){ return eval(src); }; }catch(e){}\n";
  const fn = new Function("Shelly","Timer","Script","HTTPServer","print", code + epilog);
  fn(Shelly, Timer, Script, HTTPServer, global.print);
}

module.exports.runScript = runScript;
module.exports.loadConfigFile = loadConfigFile;