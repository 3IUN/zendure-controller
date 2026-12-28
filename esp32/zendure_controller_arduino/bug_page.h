// Automatisch erzeugt von esp32/tools/gen_bug_page.js aus pi/diagnose.js - nicht von Hand aendern.
static const char BUG_PAGE[] PROGMEM = R"HTMLPAGE(<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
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
    const t='### Was ist passiert?\n'+what+'\n\n### Was habe ich erwartet?\n'+($('expect').value.trim()||'-')+'\n\n### Nachstellen / Hintergrund\n'+($('steps').value.trim()||'-')+'\n\n'+diag;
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
  let ll=[];if(iL>0)ll=d.slice(iL).split('\n').filter((l,i)=>i>1&&l!=='```');
  const note='\n\n_(gekürzt – vollständigen Bericht ergänzen)_';let keep=Math.min(ll.length,40);
  for(;;){const b=head+(keep?'\n\n#### Log (letzte '+keep+' Zeilen)\n```\n'+ll.slice(-keep).join('\n')+'\n```':'')+note;if(encodeURIComponent(b).length<=budget||keep===0)return b;keep=Math.floor(keep*0.7);}
}
async function gh(){
  const w=window.open('','_blank');const t=await build();if(!t){if(w)w.close();return;}
  let copied=false;try{await copyText(t);copied=true;}catch(e){}
  save(fname(),t);
  const what=$('what').value.trim(),enc=encodeURIComponent;
  const parts=['template=bug_report.yml','title='+enc('[Bug] '+what.split('\n')[0].slice(0,80)),'version='+enc((INFO&&INFO.version)||''),'what='+enc(what)];
  if(INFO&&INFO.variant)parts.push('variant='+enc(INFO.variant));
  const ex=$('expect').value.trim();if(ex)parts.push('expected='+enc(ex));
  const st=$('steps').value.trim();if(st)parts.push('steps='+enc(st));
  const base='https://github.com/'+((INFO&&INFO.repo)||'3IUN/zendure-controller')+'/issues/new?'+parts.join('&');
  const diag=t.slice(t.indexOf('### Diagnose'));const budget=7400-base.length-12;
  const url=base+(budget>600?'&diagnose='+enc(shortDiag(diag,budget)):'');
  if(w){try{w.opener=null}catch(e){}w.location.href=url;}else window.open(url,'_blank','noopener');
  $('msg').className='msg ok';$('msg').textContent='GitHub ist geöffnet, die Felder sind vorausgefüllt. Der volle Bericht wurde als Textdatei gespeichert'+(copied?' und kopiert':'')+': im Feld „Diagnose“ mit Strg+A, Strg+V ersetzen (oder die .txt-Datei in das Feld ziehen), dann „Submit“.';
}
</script></body></html>)HTMLPAGE";
