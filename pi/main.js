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