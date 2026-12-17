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