# Zendure-Controller — Windows (Node.js)

Die **Node-Variante** (wie `pi/`) läuft auch nativ auf Windows. Der ESP32-Sketch
ist Firmware und nicht Teil dieser Variante.

## Voraussetzungen

- **Node.js** (≥ 18) — `node` im PATH
- **Python 3** — `python` im PATH (für den Update-Hash `codehash.py` und den
  Configurator-Helfer)
- Optional: **NSSM** (Windows-Dienst) — https://nssm.cc

## Ordner anlegen

Alles aus dem Repo in einen Ordner kopieren, z. B. `C:\zendure-controller\`:

```
C:\zendure-controller\
  main.js, shelly_shim.js, codehash.py        (aus pi/)
  run.ps1, install-service.ps1, update.ps1,
  configurator.ps1                            (aus windows/)
  src\controller.js, src\zendash_watch_mini.js   (Surfer-Scripts, s. u.)
  cfg\ctrl.js, cfg\zdw.js                        (aus pi\cfg\*.example.js)
```

- `cfg\ctrl.example.js` → `cfg\ctrl.js` und `cfg\zdw.example.js` → `cfg\zdw.js`
  kopieren und die **Platzhalter** (`<SOLARFLOW-1-IP>`, `<SMARTMETER-IP>`, …)
  ersetzen.
- `src\controller.js` + `src\zendash_watch_mini.js` kommen von Surfer
  (`surfer1264/Zendure-Stuff`) — entweder aus dessen Repo holen oder
  `update.ps1` einmal laufen lassen (lädt sie aus dem Manifest).

## Start (Test)

```powershell
cd C:\zendure-controller
.\run.ps1 -Port 8080
```

→ http://127.0.0.1:8080/script/1/status_api

Port 80 geht auf Windows meist auch ohne Admin; falls belegt (IIS/HTTP.sys)
einfach 8080 nehmen.

## Als Dienst (Autostart)

Als Admin-PowerShell:

```powershell
.\install-service.ps1 -Port 8080
```

Das braucht **NSSM**. Ohne NSSM schlägt das Skript die Aufgabenplanung vor:

```
schtasks /create /tn ZendureController /tr "cmd /c cd /d C:\zendure-controller && set ZDMC_PORT=8080 && node main.js" /sc onstart /ru SYSTEM
```

## Firewall / Proxy

```powershell
New-NetFirewallRule -DisplayName "Zendure-Controller" -Direction Inbound -LocalPort 8080 -Protocol TCP -Action Allow
```

Im Surfer-Proxy (`zendure_proxy_config.json`): `shelly_ip` = IP des
Windows-Rechners, `shelly_script_id` = 1.

## Update

```powershell
.\update.ps1 -Check     # nur anzeigen
.\update.ps1            # holt Controller + Watchdog von Surfer, prüft Hash, ersetzt, startet Dienst neu
```

Holt `controller.js` und `zendash_watch_mini.js` aus dem Surfer-Manifest
(`.../manifest/versions.json`), prüft die Prüfsumme über `python codehash.py`
und ersetzt die Dateien in `src\`.

## Configurator

Der Multi-Configurator (Surfer) läuft mit Python 3 auch auf Windows:
`zendure_local_helper.py` + HTML aus
`surfer1264/Zendure-Stuff` (`shelly_script/Multiconfigurator/…`) holen und
starten:

```powershell
.\configurator.ps1 -Helper C:\zendure-configurator\zendure_local_helper.py
```

→ öffnet http://127.0.0.1:8787 (Host im Configurator: `127.0.0.1`).
Die Node-Variante beantwortet die Script-API (`POST /rpc` → `Script.*`) —
der Configurator liest/ändert die CONFIG also direkt.

## Auto-Update (Surfer)

Surfers `auto_update.py` (liegt im Configurator-Ordner:
`local_helper/auto_update.py`) läuft auch auf Windows — es nutzt denselben
Helfer + die Script-API. Beide Scripte liegen in **einem** Prozess, deshalb für
`--ctrl` und `--zdw` dieselbe IP (`127.0.0.1`):

```powershell
# Helfer muss laufen (configurator.ps1 in einem anderen Fenster)
python auto_update.py --ctrl 127.0.0.1 --zdw 127.0.0.1 --pruefen
python auto_update.py --ctrl 127.0.0.1 --zdw 127.0.0.1 --immer --fremde behalten
```

Der Upload wird übernommen (Dateien schreiben + Dienst-Neustart nach ~12 s).
Hinweis: `--suite` (Update der lokalen Configurator-Installation selbst) ist auf
die Linux-Installation ausgelegt; der Script-Upload (`--ctrl`/`--zdw`) läuft
auch auf Windows.
