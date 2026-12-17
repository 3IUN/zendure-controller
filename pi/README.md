# Zendure-Controller — Raspberry Pi (Node.js)

> Basiert auf den Scripts von surfer1264:
> [https://github.com/surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT)

Pi-Variante: ein Node-Dienst (`zendure-controller-pi.service`) ersetzt die
beiden Shellys (Controller + Watchdog). Enthält den Surfer-Controller
(`src/controller.js`) und den Watchdog/HTTP-Teil (`src/zendash_watch_mini.js`)
unverändert, plus einen Shelly-API-Shim (`shelly_shim.js`) und `main.js`.

**Die vollständige Schritt-für-Schritt-Anleitung steht in
[`ANLEITUNG.md`](ANLEITUNG.md).**

Dieselbe Node-Variante läuft auch unter **Windows** → [`../windows/README.md`](../windows/README.md).

## Dateien

| Datei | Zweck |
|---|---|
| `main.js`, `shelly_shim.js` | Node-Dienst + Shelly-API-Shim |
| `src/controller.js`, `src/zendash_watch_mini.js` | Surfers Regel-/Watchdog-Logik (MIT) |
| `codehash.py` | sha256-noconfig-v1 (wie Surfer) |
| `update.sh` | Updater für alles (Surfer-Suite + Scripts) |
| `*.service`, `*.timer` | systemd-Units + täglicher Update-Timer |
| `cfg/ctrl.example.js`, `cfg/zdw.example.js` | Beispiel-Configs (Platzhalter!) |
| `Script_poller/pi_log_grabber.py` | Logger: streamt journald (`zendure-controller-pi`) in `stat/shelly_debug_YYMMDD.log` (eigene Pi-Ergänzung) |

## Configs

Die echten Configs sind **nicht** im Repo (enthalten eigene IPs/Passwörter).
Vor dem Start:

```bash
cp cfg/ctrl.example.js cfg/ctrl.js
cp cfg/zdw.example.js  cfg/zdw.js
# dann die Platzhalter (<SOLARFLOW-1-IP>, <SMARTMETER-IP>, <PHONE>, …) ersetzen
```

Zusätzlich wird eine `kvs.json` generiert (nicht ins Repo).

Die Beispiel-Config zeigt **3 Speicher** — die `devices`-Liste kann beliebig viele
(1 bis n) Einträge haben. Das Netzmessgerät ist ebenfalls frei wählbar
(`gridSource`: Shelly 3EM remote / lokal / beliebiger HTTP-JSON-Zähler).
