// Führt die Scripte von surfer1264/Zendure-Stuff aus (MIT): Copyright (c) 2025-2026 Jörg Ihlefeld,
// https://github.com/surfer1264/Zendure-Stuff, https://surfer1264.github.io/Zendure-Stuff/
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
const crypto = require("crypto");

// Log-Ringpuffer (fuer den Diagnosebericht /diagnose): spiegelt console.log/warn/error, ohne die Ausgabe zu veraendern.
const LOGBUF = [];
const LOGMAX = 800;
function _pushLog(args){
  try {
    const util = require("util");
    const ts = new Date(); const p = (n) => ("0"+n).slice(-2);
    const line = "["+ts.getFullYear()+"-"+p(ts.getMonth()+1)+"-"+p(ts.getDate())+" "+p(ts.getHours())+":"+p(ts.getMinutes())+":"+p(ts.getSeconds())+"] " +
      Array.prototype.map.call(args, (a) => typeof a === "string" ? a : util.inspect(a)).join(" ");
    LOGBUF.push(line);
    if(LOGBUF.length > LOGMAX) LOGBUF.shift();
  } catch(e){ /* Logging darf nie stoeren */ }
}
["log","warn","error"].forEach((k) => { const orig = console[k].bind(console); console[k] = function(){ _pushLog(arguments); orig.apply(null, arguments); }; });

// Ein Fehler in einem Script (z. B. Timer-Callback) darf den Dienst NICHT killen.
process.on("uncaughtException", function(err){
  console.error("[main] uncaughtException (Script-Fehler, Dienst läuft weiter): " + (err && err.stack ? err.stack.split("\n").slice(0,4).join(" | ") : err));
});
process.on("unhandledRejection", function(err){
  console.error("[main] unhandledRejection: " + err);
});

const shim = require("./shelly_shim.js");
const { Shelly, Timer, Script, HTTPServer, KVS, kvsSave, runScript, loadConfigFile } = shim;

const diag = require("./diagnose.js");
const VERSION = "0.2.0";   // Release der Node-Varianten (Pi/Termux/Windows)
const VARIANT = process.platform === "win32" ? "Windows (Node)" : ((process.env.TERMUX_VERSION || /com\.termux/.test(process.env.HOME || "")) ? "Termux" : "Raspberry Pi / Linux");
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

// ---------- Zusatz-Geraete aus cfg/mqtt_devices.json (Zendure MQTT Add-on) ----------
// Die Datei wird vom Add-on geschrieben; hier werden die Eintraege an CONFIG.devices
// angehaengt (bestehende Geraete/IPs bleiben unveraendert).
function loadMqttDevices(){
  try {
    const p = path.join(CFG_DIR, "mqtt_devices.json");
    if(!fs.existsSync(p)) return [];
    const a = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(a) ? a : [];
  } catch(e){ console.log("[main] mqtt_devices.json unlesbar: "+e); return []; }
}

function mergeMqttDevices(cfgText, jsFile){
  const extra = loadMqttDevices();
  if(!extra.length) return cfgText;
  let obj;
  try { obj = new Function(cfgText + "\nreturn (typeof CONFIG !== 'undefined') ? CONFIG : null;")(); }
  catch(e){ console.log("[main] mqtt_devices: CONFIG nicht auswertbar: "+e); return cfgText; }
  if(!obj || !Array.isArray(obj.devices)) return cfgText;
  const have = {};
  for (const d of obj.devices) if (d && d.ip) have[String(d.ip)] = true;
  let n = 0;
  for (const m of extra) {
    if(!m || !m.ip || have[String(m.ip)]) continue;
    const d = Object.assign({
      label: String(m.ip), minSoc: 10, maxSoc: 100,
      dischargeAllowed: true, reverse: true,
      maxInputPower: 1200, maxOutput: 1200, inputLimit: 0
    }, m);
    delete d.name;
    obj.devices.push(d);
    have[String(d.ip)] = true;
    n++;
  }
  if(!n) return cfgText;
  console.log("[main] "+n+" MQTT-Geraet(e) aus mqtt_devices.json in "+path.basename(jsFile)+" gemerged");
  return "let CONFIG = " + JSON.stringify(obj, null, 1) + ";";
}

function loadAndInject(jsFile, cfgFile){
  const js = fs.readFileSync(jsFile,"utf8");
  let cfg = loadConfigFile(cfgFile);
  if(!cfg){ console.log("[main] keine CONFIG: "+cfgFile+" (lauf ohne Injektion)"); return js; }
  cfg = mergeMqttDevices(cfg.trim(), jsFile);
  const out = replaceConfigBlock(js, cfg);
  console.log("[main] "+path.basename(jsFile)+" geladen mit CONFIG aus "+path.basename(cfgFile));
  return out;
}

// ---------- Load & Runner: eigene IIFE-Scopes pro Script ----------
let CTRL, WATCH;
function loadScripts(){
  CTRL = loadAndInject(CTRL_JS, "ctrl.js");
  WATCH = loadAndInject(WATCH_JS, "zdw.js");
  // Virtuelle Script-API: Code = injizierte Fassung (mit cfg/*.js), damit der
  // Configurator die echten aktuellen CONFIG-Werte sieht.
  try { for (const s of VSCRIPTS) { if (s.id === 1) s.code = CTRL; else if (s.id === 2) s.code = WATCH; } } catch(e){}
  // Controller zuerst (ruft printBanner + startet Regel-Takt via Timer)
  runScript("(function(){\n"+CTRL+"\n}).call(this);");
  // Watchdog (registriert config_api/status_api/kvs_set_api)
  runScript("(function(){\n"+WATCH+"\n}).call(this);");
  console.log("[main] beide Scripts gestartet.");
}

// ---------- HTTP-Server ----------
const PORT = parseInt(process.env.ZDMC_PORT||"80",10);
const BIND_HOST_CFG = String(process.env.ZDMC_BIND_HOST || "0.0.0.0");
// Sicherheit ist OPT-IN:
//   ZDMC_RPC_TOKEN gesetzt  -> /rpc + kvs_set_api verlangen den Token (Bearer / X-ZDMC-Token / ?token=)
//   ZDMC_ALLOW_SCRIPT_UPLOAD=false -> Script.PutCode/Script.Start sperren
//   ZDMC_BIND_HOST (Standard 0.0.0.0)
const RPC_TOKEN = String(process.env.ZDMC_RPC_TOKEN || "").trim();
const RPC_UPLOADS_BLOCKED = ["false","0"].includes(String(process.env.ZDMC_ALLOW_SCRIPT_UPLOAD || "").toLowerCase());
// Standort fuer Sonnenzeit im Zeitplan (Sys.GetConfig.location): ZDMC_LAT / ZDMC_LON
const LOCATION = { lat: parseFloat(process.env.ZDMC_LAT||"0"), lon: parseFloat(process.env.ZDMC_LON||"0") };
function jsonHeaders(){ return [["Content-Type","application/json"],["Access-Control-Allow-Origin","*"]]; }

function safeTokenMatch(actual){
  if(!RPC_TOKEN || !actual) return false;
  const a=Buffer.from(String(actual)); const b=Buffer.from(RPC_TOKEN);
  return a.length===b.length && crypto.timingSafeEqual(a,b);
}
function authorized(req, body){
  if(!RPC_TOKEN) return true;   // kein Token konfiguriert -> wie bisher offen (Surfer-Suite kompatibel)
  const auth=String(req.headers["authorization"]||"");
  const bearer=auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  let queryToken="";
  if(req && req.url){ try { queryToken=new URL(req.url,"http://localhost").searchParams.get("token")||""; } catch(e){} }
  return safeTokenMatch(bearer) || safeTokenMatch(req.headers["x-zdmc-token"]) ||
         safeTokenMatch(queryToken) || safeTokenMatch(body && body.auth) ||
         safeTokenMatch(body && body.params && (body.params.token || body.params.auth));
}
function rpcForbidden(t){ t.code=401; t.headers=jsonHeaders(); t.body=JSON.stringify({error:"unauthorized"}); t.send(); }

// ---------- Virtuelle Script-API (für den Multi-Configurator) ----------
// Der Configurator spricht Shelly-RPC: POST /rpc  {"id":1,"method":"Script.List","params":{...}}
// Wir halten zwei virtuelle Scripte (Controller + Watchdog) aus src/*.js und
// bedienen Script.List / GetCode / PutCode / Create / Delete / SetConfig /
// Start / Stop / GetStatus / GetConfig.
let VSCRIPTS = [
  { id: 1, name: "controller",    enable: true, running: true, code: null, srcFile: CTRL_JS },
  { id: 2, name: "zendash_watch", enable: true, running: true, code: null, srcFile: WATCH_JS }
];
let vNextId = 3;
let vRestartPending = false;
let vRestartTimer = null;

function vGetCode(s){
  if(typeof s.code === "string") return s.code;
  try { s.code = fs.readFileSync(s.srcFile, "utf8"); } catch(e){ s.code = ""; }
  return s.code;
}

// CONFIG-Block-Grenzen [start,end) im Code finden (für Upload → cfg schreiben)
function findConfigRange(code){
  const m = code.search(/\blet\s+CONFIG\s*=\s*\{/);
  if(m < 0) return null;
  const ob = code.indexOf("{", m);
  let depth = 1, i = ob + 1;
  while(i < code.length && depth > 0){
    const c = code[i];
    if(c === "\"" || c === "'"){ const q = c; i++; while(i < code.length && code[i] !== q){ if(code[i] === "\\") i++; i++; } }
    else if(c === "/" && code[i+1] === "/"){ const j = code.indexOf("\n", i); i = j < 0 ? code.length : j; continue; }
    else if(c === "/" && code[i+1] === "*"){ const j = code.indexOf("*/", i+2); i = j < 0 ? code.length : j + 2; continue; }
    else if(c === "{") depth++;
    else if(c === "}"){ depth--; if(depth === 0){ i++; if(code[i] === ";") i++; break; } }
    i++;
  }
  return [m, i];
}

// Nach einem Upload (Start eines Scripts mit Code): Dateien schreiben + Neustart
function vApplyUpload(s){
  const code = vGetCode(s);
  if(!code || code.length < 100) return;
  const isCtrl = code.indexOf("zdmc-controller") >= 0;
  const isWatch = code.indexOf("zdmc-zendash-watch") >= 0;
  if(!isCtrl && !isWatch) return;   // fremdes Script → nicht anwenden
  try {
    if(isCtrl){
      fs.writeFileSync(CTRL_JS, code, "utf8");
      const r = findConfigRange(code);
      if(r) fs.writeFileSync(path.join(CFG_DIR, "ctrl.js"), code.slice(r[0], r[1]) + "\n", "utf8");
      console.log("[main] Script-Upload: controller.js + cfg/ctrl.js übernommen");
    } else {
      fs.writeFileSync(WATCH_JS, code, "utf8");
      const r = findConfigRange(code);
      if(r) fs.writeFileSync(path.join(CFG_DIR, "zdw.js"), code.slice(r[0], r[1]) + "\n", "utf8");
      console.log("[main] Script-Upload: zendash_watch_mini.js + cfg/zdw.js übernommen");
    }
    // Neustart erst NACH dem Upload-Vorgang (der Configurator/auto_update ruft
    // danach noch GetStatus/List): Timer bei jedem neuen Upload zuruecksetzen.
    if(vRestartTimer) clearTimeout(vRestartTimer);
    vRestartTimer = setTimeout(() => { console.log("[main] Neustart nach Script-Upload"); process.exit(0); }, 12000);
    vRestartPending = true;
  } catch(e){ console.log("[main] Upload-Übernahme Fehler: " + e); }
}

function scriptApi(method, params){
  const find = (id) => VSCRIPTS.find(s => s.id === Number(id));
  if(method === "Script.List"){
    return { scripts: VSCRIPTS.map(s => ({ id: s.id, name: s.name, running: !!s.running, enable: !!s.enable })) };
  }
  if(method === "Script.GetStatus"){
    const s = find(params.id);
    return { id: params.id, running: !!(s && s.running), enable: !!(s && s.enable) };
  }
  if(method === "Script.GetConfig"){
    const s = find(params.id);
    return { id: params.id, name: s ? s.name : "", enable: !!(s && s.enable) };
  }
  if(method === "Script.GetCode"){
    const s = find(params.id);
    if(!s) throw new Error("no script with id " + params.id);
    const buf = Buffer.from(vGetCode(s), "utf8");
    const off = Math.max(0, params.offset | 0);
    const len = Math.max(0, params.len | 0);
    let end = Math.min(buf.length, off + len);
    // kein Multibyte-Zeichen zerschneiden
    while(end > off && end < buf.length && (buf[end] & 0xC0) === 0x80) end--;
    return { data: buf.slice(off, end).toString("utf8"), left: buf.length - end };
  }
  if(method === "Script.PutCode"){
    const s = find(params.id);
    if(!s) throw new Error("no script with id " + params.id);
    const chunk = String(params.code == null ? "" : params.code);
    if(params.append) s.code = vGetCode(s) + chunk; else s.code = chunk;
    return {};
  }
  if(method === "Script.SetConfig"){
    const s = find(params.id);
    if(s && params.config){
      if(typeof params.config.name === "string") s.name = params.config.name;
      if(typeof params.config.enable === "boolean") s.enable = params.config.enable;
    }
    return {};
  }
  if(method === "Script.Start"){
    const s = find(params.id);
    if(s){ s.running = true; vApplyUpload(s); }
    return {};
  }
  if(method === "Script.Stop"){
    const s = find(params.id); if(s) s.running = false; return {};
  }
  if(method === "Script.Create"){
    const id = vNextId++;
    VSCRIPTS.push({ id, name: String(params.name || ("script" + id)), enable: true, running: false, code: "", srcFile: null });
    return { id };
  }
  if(method === "Script.Delete"){
    VSCRIPTS = VSCRIPTS.filter(s => s.id !== Number(params.id));
    return {};
  }
  throw new Error("unknown method " + method);
}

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

  // GET /bug (Bug-melden-Seite) und /diagnose (Bericht, geschwaerzt)
  if(method==="GET" && diag.handle({ dir: DIR, cfgFile: path.join(CFG_DIR, "ctrl.js"), version: VERSION, variant: VARIANT, port: PORT, bind: BIND_HOST_CFG,
       rpcToken: RPC_TOKEN, getLogs: () => LOGBUF, authorized: (rq) => authorized(rq, null) }, req, res, pathP, query)) return;

  // POST /rpc — JSON-RPC wie Shelly (Multi-Configurator: Script.*-Methoden)
  if(method==="POST" && pathOnly==="/rpc"){
    let body = "";
    let tooBig = false;
    req.on("data", c => { if(tooBig) return; body += c; if(body.length > 4194304){ tooBig = true; body = ""; t.code=413; t.headers=jsonHeaders(); t.body=JSON.stringify({error:"payload too large"}); t.send(); } });
    req.on("end", () => {
      if(tooBig) return;
      let j; 
      try { j = JSON.parse(body || "{}"); } catch(e){ t.code=400; t.headers=jsonHeaders(); t.body=JSON.stringify({error:"invalid json"}); t.send(); return; }
      if(!authorized(req,j)){ rpcForbidden(t); return; }
      const rid = (j.id !== undefined ? j.id : 1);
      try {
        if(RPC_UPLOADS_BLOCKED && (String(j.method||"").startsWith("Script.PutCode") || String(j.method||"")==="Script.Start")){
          throw new Error("script upload disabled (ZDMC_ALLOW_SCRIPT_UPLOAD=false)");
        }
        const result = scriptApi(String(j.method || ""), j.params || {});
        t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({ id: rid, result: result }); t.send();
      } catch(err){
        t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({ id: rid, error: { code: -1, message: String(err && err.message || err) } }); t.send();
      }
    });
    return;
  }

  // RPC-/status-Pfade
  if(pathP==="/status"){ t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({apower:0,a_act_power:0,total_act_power:0}); t.send(); return; }
  if(rpcMethod==="Sys.GetConfig"){ t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({location:LOCATION}); t.send(); return; } // Standort aus ZDMC_LAT/ZDMC_LON (für Sonnenzeit im Zeitplan)
  if(rpcMethod==="Shelly.GetStatus"){ t.code=200; t.headers=jsonHeaders(); t.body=JSON.stringify({em:null,emdata:{total_act_power:0},switch:{apower:0},apower:0}); t.send(); return; }
  if(rpcMethod && rpcMethod.indexOf("Script.")===0){
    if(!authorized(req,null)){ rpcForbidden(t); return; }
    t.code=200; t.headers=jsonHeaders();
    if(rpcMethod==="Script.GetStatus"||rpcMethod==="Script.GetConfig") t.body=JSON.stringify({id:0,running:true,enable:true});
    else if(rpcMethod==="Script.List") t.body=JSON.stringify({scripts:[{id:1,name:"zendash_api_src"}]});
    else if(rpcMethod==="Script.GetCode") t.body=JSON.stringify({code:WATCH||""});
    else t.body=JSON.stringify({});
    t.send(); return;
  }

  // registrierter Endpoint (config_api/status_api/kvs_set_api vom Watchdog)
  const hdl = HTTPServer._eps[seg];
  if(typeof hdl !== "function"){ t.code=404; t.body=JSON.stringify({error:"unknown endpoint",path:pathP}); t.send(); return; }
  if(seg==="kvs_set_api"){
    const qs=new URLSearchParams(query);
    if(!authorized(req,{auth:qs.get("token")})){ rpcForbidden(t); return; }
  }
  try {
    // Senden NUR über t.send() (alle 3 Watchdog-Endpoints rufen es auf): so wird
    // auch die asynchrone config_api-Antwort (wartet auf KVS) korrekt ausgeliefert.
    // Sicherheitsnetz: Timeout nach 10 s sendet 500, falls ein Endpoint nie antwortet.
    let sent = false;
    const origSend = t.send.bind(t);
    t.send = function(){ if(sent) return; sent = true; clearTimeout(_fb); origSend(); };
    var _fb = setTimeout(()=>{ if(!sent){ sent = true; t.code=500; t.body=JSON.stringify({error:"timeout"}); origSend(); } }, 10000);
    hdl({method, url, query}, t);
  } catch(err){ console.log("[main] Endpoint-Fehler "+seg+": "+err); t.code=500; t.body=JSON.stringify({error:"internal"}); t.send(); }
}

// ---------- Start ----------
{
  const _b = diag.buildSource(DIR);
  console.log("[main] Zendure-Controller " + VERSION + " (" + VARIANT + ")" + (_b.branch ? ", Branch " + _b.branch + " @ " + _b.commit : ""));
  if(diag.branchWarning(_b)) console.log("[main] WARNUNG: " + diag.branchWarning(_b));
}
loadScripts();
console.log("[main] HTTP-Dienst bereit auf Port "+PORT+" (config_api/status_api/kvs_set_api + /rpc/* + /status)");
const BIND_HOST=BIND_HOST_CFG;
const server = http.createServer(handle);
// Ohne diesen Handler wuerde der globale uncaughtException-Handler z. B. "Port belegt" schlucken:
// der Prozess liefe weiter, aber ohne HTTP-Server. Besser beenden -> systemd startet neu.
server.on("error", (e) => { console.error("[main] HTTP-Server Fehler: " + e.message + " - Beende (systemd startet neu)"); process.exit(1); });
server.listen(PORT, BIND_HOST);
console.log("[main] RPC-Auth: " + (RPC_TOKEN ? "AN (ZDMC_RPC_TOKEN gesetzt)" : "aus (kein ZDMC_RPC_TOKEN)") +
            " | Script-Upload: " + (RPC_UPLOADS_BLOCKED ? "gesperrt" : "erlaubt") + " | Bind: " + BIND_HOST);

process.on("SIGTERM", ()=>{ console.log("[main] beendet"); process.exit(0); });
process.on("SIGINT", ()=>{ console.log("[main] beendet"); process.exit(0); });