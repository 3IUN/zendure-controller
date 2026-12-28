/* diagnose.js — Diagnosebericht + "Bug melden"-Seite fuer den Zendure-Controller (Node-Varianten).
 * Bericht (Markdown): Version/Variante, Git-Branch (nur im Klon), System, Konfiguration (ohne Geheimnisse),
 * Log-Ausschnitt. Passwoerter/Tokens/URLs werden geschwaerzt, IPs und Seriennummern anonymisiert.
 * Routen (in main.js eingebunden): GET /bug (Seite), GET /diagnose (Text; mode=issues|all, n, section=log, download=1). */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const REPO = "3IUN/zendure-controller";
const MAIN_BRANCH = "main";
const STARTED = Date.now();

function git(dir, args) {
  try {
    return cp.execFileSync("git", ["-c", "safe.directory=*"].concat(args), { cwd: dir, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) { return ""; }
}

/** Stand des laufenden Codes: Git-Klon (Branch/Commit) oder Release-Zip. */
function buildSource(dir) {
  if (fs.existsSync(path.join(dir, ".git")) || fs.existsSync(path.join(dir, "..", ".git"))) {
    const branch = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch) {
      return { source: "git", branch: branch, commit: git(dir, ["rev-parse", "--short", "HEAD"]), date: git(dir, ["log", "-1", "--format=%cs"]),
               dirty: git(dir, ["status", "--porcelain", "--untracked-files=no"]) !== "" };
    }
  }
  return { source: "release", branch: "", commit: "", date: "", dirty: false };
}

function branchWarning(b) {
  if (b && b.source === "git" && b.branch && b.branch !== MAIN_BRANCH && b.branch !== "HEAD") {
    return "Dieser Stand stammt vom Git-Branch '" + b.branch + "', nicht von '" + MAIN_BRANCH + "'. Neue Versionen erscheinen nur auf '" + MAIN_BRANCH + "' bzw. als Release.";
  }
  return "";
}

const SECRET_KEY = /pass|token|secret|key|auth|phone|webhook|apikey|url|host/i;

/** Konfiguration ohne Geheimnisse: Werte geheimer Felder und URLs werden durch "<gesetzt>" ersetzt (IPs anonymisiert redact()). */
function sanitizeConfig(cfg) {
  function walk(o, key) {
    if (Array.isArray(o)) return o.map(function (x) { return walk(x, key); });
    if (o && typeof o === "object") {
      const r = {};
      Object.keys(o).forEach(function (k) { r[k] = walk(o[k], k); });
      return r;
    }
    if (typeof o === "string" && o && SECRET_KEY.test(key)) return "<gesetzt>";
    return o;
  }
  return walk(cfg, "");
}

function readConfig(cfgFile) {
  try {
    const txt = fs.readFileSync(cfgFile, "utf8");
    return new Function(txt + "\nreturn (typeof CONFIG !== 'undefined') ? CONFIG : null;")();
  } catch (e) { return null; }
}

/** Text anonymisieren: bekannte Geheimnisse, IPv4-Adressen (fortlaufend nummeriert), lange Seriennummern, Home-Pfad. */
function redact(text, secrets) {
  let t = String(text);
  (secrets || []).filter(function (s) { return s && String(s).length >= 4; }).sort(function (a, b) { return String(b).length - String(a).length; })
    .forEach(function (s) { t = t.split(String(s)).join("***"); });
  const ips = {};
  let n = 0;
  t = t.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, function (m) {
    if (m === "0.0.0.0" || m === "127.0.0.1") return m;
    if (!ips[m]) ips[m] = "IP-" + (++n);
    return ips[m];
  });
  t = t.replace(/([?&](?:token|auth|key|apikey|password)=)[^&\s"']+/gi, "$1***");
  t = t.replace(/\b([A-Z0-9]{3})[A-Z0-9]{8,}([A-Z0-9]{4})\b/g, function (m, a, b) { return /^[A-Z]{3,}$/.test(m) ? m : "***" + b; });
  try { const home = os.homedir(); if (home && home.length > 3) t = t.split(home).join("~"); } catch (e) { /* egal */ }
  return t;
}

const INTERESTING = /fehler|error|warn|exception|timeout|offline|nicht erreichbar|getrennt|refused|abgelehnt|fehlgeschlagen|uncaught|unhandled|dryrun|neustart|beendet|unauthorized|403|401|500|502|503/i;

function logExcerpt(lines, mode, n) {
  let ls = lines.slice();
  if (mode === "issues") {
    const keep = {};
    ls.forEach(function (l, i) { if (INTERESTING.test(l)) { keep[i] = true; if (i > 0) keep[i - 1] = true; } });
    ls = ls.filter(function (l, i) { return keep[i]; });
  }
  const cap = Math.max(10, Math.min(parseInt(n, 10) || 300, 3000));
  return ls.slice(-cap);
}

function fmtUp(s) { return Math.floor(s / 86400) + "d " + ("0" + Math.floor((s % 86400) / 3600)).slice(-2) + "h " + ("0" + Math.floor((s % 3600) / 60)).slice(-2) + "m"; }

function buildReport(ctx, q) {
  const mode = q.mode === "all" ? "all" : "issues";
  const b = buildSource(ctx.dir);
  const cfg = readConfig(ctx.cfgFile);
  const secrets = [ctx.rpcToken];
  const o = [];
  o.push("### Diagnose Zendure-Controller (" + ctx.variant + ")", "");
  o.push("- Version: `" + ctx.version + "`");
  o.push("- Stand: " + (b.source === "git" ? "Git-Branch `" + b.branch + "`, Commit `" + b.commit + "` (" + b.date + ")" + (b.dirty ? ", lokal geaendert" : "") : "Release-Archiv (kein Git)"));
  const w = branchWarning(b);
  if (w) o.push("- **WARNUNG:** " + w);
  o.push("- System: " + os.platform() + " " + os.release() + " (" + os.arch() + "), Node " + process.versions.node);
  o.push("- Laeuft seit: " + new Date(STARTED).toLocaleString("de-DE") + " (" + fmtUp(Math.round((Date.now() - STARTED) / 1000)) + ")");
  o.push("- HTTP: Port " + ctx.port + ", Bind " + ctx.bind + ", RPC-Token " + (ctx.rpcToken ? "an" : "aus"));
  if (cfg) {
    const devs = cfg.devices || [];
    o.push("- Geraete: " + devs.length + ", dryRun: " + devs.map(function (d) { return d.dryRun ? "an" : "AUS"; }).join("/") +
           ", Netzquelle: " + (cfg.gridSource || "?"));
    o.push("", "#### Konfiguration (Geheimnisse und URLs als <gesetzt>, IPs anonymisiert)", "```json", JSON.stringify(sanitizeConfig(cfg), null, 1), "```");
  } else {
    o.push("- Konfiguration: nicht lesbar (" + path.basename(ctx.cfgFile) + ")");
  }
  const lines = logExcerpt(ctx.getLogs(), mode, q.n);
  o.push("", "#### Log (" + (mode === "issues" ? "nur Auffaelliges" : "letzte Zeilen") + ", " + lines.length + " Zeilen)", "```", lines.length ? lines.join("\n") : "(keine passenden Zeilen)", "```");
  return redact(o.join("\n"), secrets) + "\n";
}

function buildLogOnly(ctx, q) {
  const mode = q.mode === "all" ? "all" : "issues";
  return redact(logExcerpt(ctx.getLogs(), mode, q.n).join("\n") + "\n", [ctx.rpcToken]);
}

const BUG_HTML = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Zendure-Controller – Bug melden</title>
<style>
:root{color-scheme:dark;--bg:#0e1116;--card:#171c24;--line:#2a3340;--fg:#e6edf3;--mut:#8b98a8;--ok:#3fb950;--bad:#f85149;--warn:#e3b341;--acc:#58a6ff}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:22px 16px 60px}
.card{background:linear-gradient(180deg,rgba(227,179,65,.10),var(--card) 70%);border:1px solid rgba(227,179,65,.55);border-radius:14px;padding:18px}
h1{font-size:20px;margin:0 0 6px}p{color:var(--mut);margin:6px 0 12px}
label{display:block;color:var(--mut);font-size:13px;margin:10px 0 4px}
textarea,select{width:100%;box-sizing:border-box;background:#0d151d;border:1px solid var(--line);color:var(--fg);padding:8px 10px;border-radius:8px;font:inherit}
select{width:auto;min-width:260px}
button{background:var(--acc);border:0;color:#08131f;font-weight:600;padding:9px 14px;border-radius:8px;cursor:pointer;margin:8px 6px 0 0}
button.sec{background:#2b3b4d;color:var(--fg)}
.msg{font-size:13px;color:var(--mut);margin-top:8px}.ok{color:var(--ok)}.err{color:var(--bad)}.warn{color:var(--warn)}
#out{display:none;min-height:170px;font:12px ui-monospace,monospace;margin-top:10px}
</style></head><body><div class="wrap"><div class="card">
<h1>🐞 Hilfe &amp; Bug melden</h1>
<p>Erzeugt einen Bericht mit Version, Variante, System, Konfiguration und Log-Ausschnitt. Passwörter, Tokens und URLs sind geschwärzt, IPs anonymisiert. Er wird beim Klick auf einen der Knöpfe automatisch erstellt. Bitte vor dem Posten kurz durchsehen.</p>
<div id="warn" class="warn"></div>
<label>Was ist passiert? <span style="color:var(--bad)">*</span></label><textarea id="what" rows="3" placeholder="z. B. Gerät bleibt offline / Sollwert wird nicht erreicht"></textarea>
<label>Was hast du erwartet?</label><textarea id="expect" rows="2"></textarea>
<label>Wie kann man es nachstellen? (optional)</label><textarea id="steps" rows="2" placeholder="Seit wann, was wurde zuletzt geändert oder aktualisiert?"></textarea>
<label>Log-Umfang</label>
<select id="log"><option value="issues|300">nur Auffälliges (Fehler/Warnungen)</option><option value="all|300">letzte 300 Zeilen</option><option value="all|800">letzte 800 Zeilen</option></select>
<div><button onclick="gh()">Auf GitHub melden</button><button class="sec" onclick="dl()">Bericht als .txt speichern</button><button class="sec" onclick="cp()">Bericht kopieren</button><button class="sec" onclick="lg()">Nur Log herunterladen</button></div>
<div id="msg" class="msg"></div><textarea id="out" readonly></textarea>
</div></div>
<script>
const $=(i)=>document.getElementById(i);
const TOK=new URLSearchParams(location.search).get('token')||'';
let INFO=null;
function qs(extra){const [m,n]=$('log').value.split('|');return 'mode='+m+'&n='+n+(TOK?'&token='+encodeURIComponent(TOK):'')+(extra||'');}
fetch('/diagnose?section=info'+(TOK?'&token='+encodeURIComponent(TOK):'')).then(r=>r.json()).then(j=>{INFO=j;if(j.branchWarning)$('warn').textContent='⚠ '+j.branchWarning;}).catch(()=>{});
async function build(){
  const what=$('what').value.trim();
  if(!what){$('msg').className='msg err';$('msg').textContent='Bitte kurz beschreiben, was passiert ist.';$('what').focus();return null;}
  try{
    const r=await fetch('/diagnose?'+qs());if(!r.ok)throw new Error('HTTP '+r.status);const diag=await r.text();
    const t='### Was ist passiert?\\n'+what+'\\n\\n### Was habe ich erwartet?\\n'+($('expect').value.trim()||'-')+'\\n\\n### Nachstellen / Hintergrund\\n'+($('steps').value.trim()||'-')+'\\n\\n'+diag;
    const o=$('out');o.value=t;o.style.display='block';$('msg').className='msg ok';$('msg').textContent='Bericht erstellt (unten zur Kontrolle).';return t;
  }catch(e){$('msg').className='msg err';$('msg').textContent='Fehler: '+e.message;return null;}
}
function copyText(t){
  if(navigator.clipboard&&window.isSecureContext)return navigator.clipboard.writeText(t);
  return new Promise((res,rej)=>{const a=document.createElement('textarea');a.value=t;a.style.position='fixed';a.style.opacity='0';document.body.appendChild(a);a.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}document.body.removeChild(a);ok?res():rej(new Error('Kopieren nicht möglich – Text im Feld markieren und Strg+C'));});
}
function save(name,t){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([t],{type:'text/plain;charset=utf-8'}));a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove();},500);}
function fname(){const d=new Date(),p=n=>String(n).padStart(2,'0');return 'zendure-controller-bugreport-'+d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'-'+p(d.getHours())+p(d.getMinutes())+'.txt';}
async function cp(){const t=await build();if(!t)return;try{await copyText(t);$('msg').className='msg ok';$('msg').textContent='✔ In die Zwischenablage kopiert.';}catch(e){$('msg').className='msg err';$('msg').textContent=e.message;$('out').select();}}
async function dl(){const t=await build();if(!t)return;save(fname(),t);$('msg').className='msg ok';$('msg').textContent='✔ Bericht als Textdatei gespeichert (Downloads).';}
function lg(){window.location='/diagnose?section=log&download=1&'+qs();}
function shortDiag(d,budget){
  if(encodeURIComponent(d).length<=budget)return d;
  const iC=d.indexOf('#### Konfiguration'),iL=d.indexOf('#### Log');
  const head=(iC>0?d.slice(0,iC):d.slice(0,iL>0?iL:d.length)).trimEnd();
  let ll=[];if(iL>0)ll=d.slice(iL).split('\\n').filter((l,i)=>i>1&&l!=='\`\`\`');
  const note='\\n\\n_(gekürzt – vollständigen Bericht ergänzen)_';let keep=Math.min(ll.length,40);
  for(;;){const b=head+(keep?'\\n\\n#### Log (letzte '+keep+' Zeilen)\\n\`\`\`\\n'+ll.slice(-keep).join('\\n')+'\\n\`\`\`':'')+note;if(encodeURIComponent(b).length<=budget||keep===0)return b;keep=Math.floor(keep*0.7);}
}
async function gh(){
  const w=window.open('','_blank');const t=await build();if(!t){if(w)w.close();return;}
  let copied=false;try{await copyText(t);copied=true;}catch(e){}
  save(fname(),t);
  const what=$('what').value.trim(),enc=encodeURIComponent;
  const parts=['template=bug_report.yml','title='+enc('[Bug] '+what.split('\\n')[0].slice(0,80)),'version='+enc((INFO&&INFO.version)||''),'what='+enc(what)];
  if(INFO&&INFO.variant)parts.push('variant='+enc(INFO.variant));
  const ex=$('expect').value.trim();if(ex)parts.push('expected='+enc(ex));
  const st=$('steps').value.trim();if(st)parts.push('steps='+enc(st));
  const base='https://github.com/'+((INFO&&INFO.repo)||'3IUN/zendure-controller')+'/issues/new?'+parts.join('&');
  const diag=t.slice(t.indexOf('### Diagnose'));const budget=7400-base.length-12;
  const url=base+(budget>600?'&diagnose='+enc(shortDiag(diag,budget)):'');
  if(w){try{w.opener=null}catch(e){}w.location.href=url;}else window.open(url,'_blank','noopener');
  $('msg').className='msg ok';$('msg').textContent='GitHub ist geöffnet, die Felder sind vorausgefüllt. Der volle Bericht wurde als Textdatei gespeichert'+(copied?' und kopiert':'')+': im Feld „Diagnose“ mit Strg+A, Strg+V ersetzen (oder die .txt-Datei in das Feld ziehen), dann „Submit“.';
}
</script></body></html>`;

/** Behandelt GET /bug und GET /diagnose. Liefert true, wenn die Anfrage bearbeitet wurde. */
function handle(ctx, req, res, pathP, query) {
  if (pathP !== "/bug" && pathP !== "/diagnose") return false;
  const q = {};
  String(query || "").split("&").forEach(function (kv) { if (!kv) return; const i = kv.indexOf("="); q[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = decodeURIComponent(i < 0 ? "" : kv.slice(i + 1).replace(/\+/g, " ")); });
  if (!ctx.authorized(req)) { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "unauthorized" })); return true; }
  if (pathP === "/bug") {
    const b = Buffer.from(BUG_HTML, "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": b.length, "Cache-Control": "no-store" });
    res.end(b);
    return true;
  }
  if (q.section === "info") {
    const b = buildSource(ctx.dir);
    const body = JSON.stringify({ ok: true, version: ctx.version, variant: ctx.variant, build: b, branchWarning: branchWarning(b), repo: REPO });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
    return true;
  }
  const onlyLog = q.section === "log";
  const text = onlyLog ? buildLogOnly(ctx, q) : buildReport(ctx, q);
  const d = new Date(), p = function (n) { return ("0" + n).slice(-2); };
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes());
  const h = { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" };
  if (q.download === "1") h["Content-Disposition"] = 'attachment; filename="zendure-controller-' + (onlyLog ? "log-" : "diagnose-") + stamp + (onlyLog ? ".txt" : ".md") + '"';
  res.writeHead(200, h);
  res.end(text);
  return true;
}

module.exports = { BUG_HTML, handle, buildSource, branchWarning, sanitizeConfig, redact, logExcerpt, buildReport, REPO };
