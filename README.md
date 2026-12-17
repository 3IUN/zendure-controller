# Zendure-Controller — ESP32 / Raspberry Pi

> **Dieses Projekt basiert vollständig auf den Scripts von surfer1264:**
> [https://github.com/surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff)
> (MIT-Lizenz) — die Regel-/Watchdog-Logik (`controller.js`,
> `zendash_watch_mini.js`) stammt von dort. Hier sind nur die
> Plattform-Anbindungen (ESP32/Arduino bzw. Pi/Node) und die Anleitungen dazu.

Regelung für Zendure-SolarFlow-Speicher (Multi-Device): liest den Netzsaldo
(Shelly Pro 3EM), pollt die Speicher und verteilt Lade-/Entladeleistung
(Setpoint, Hysterese, Dämpfung, Water-Fill) über die Geräte-API.

Zwei Varianten, gleiche Logik:

| Variante | Ordner | Plattform |
|---|---|---|
| ESP32 (Arduino/C++) | [`esp32/`](esp32/README.md) | ESP32-S3 (auch C3 möglich) |
| Raspberry Pi (Node.js) | [`pi/`](pi/ANLEITUNG.md) | Raspberry Pi, systemd |

Beide Varianten stellen die **Surfer-Dashboard/Proxy-kompatiblen Endpunkte**
bereit:

- `GET  /script/1/config_api`
- `GET  /script/1/status_api`
- `POST /script/1/kvs_set_api?data=<json>&by=dash`
- `GET  /rpc/Sys.GetConfig`, `/rpc/Shelly.GetStatus`, `/status`


## Netzsaldo / Smartmeter — nicht nur Shelly

Der Netzsaldo kommt aus der konfigurierten Grid-Quelle:

- **Shelly Pro 3EM** (Standard, `gridSource: "remote"`): `/rpc/EM.GetStatus`, Feld `total_act_power`
- **Shelly-EM-Komponente** (`gridSource: "local"`) — nur Pi/Shelly
- **Beliebiger Zähler per HTTP-JSON** (`gridSource: "http_json"`): `gridSourceUrl`,
  `gridSourceField` (Feldname, auch verschachtelter Pfad), `gridSourceInvert`
  → funktioniert mit jedem Gerät/Skript, das eine JSON-Antwort mit einer
  Leistungszahl liefert (z. B. **D0-Leser**, **EcoTracker**, Tasmota, PowerFox,
  eigenes Skript). Vorzeichen ggf. mit `gridSourceInvert` umdrehen.

Beim ESP (Arduino): `GRID_JSON_URL` setzen (leer = Shelly-3EM-Modus),
`GRID_JSON_FIELD`, `GRID_JSON_INVERT`.

## Sicherheit

Beide Varianten starten im **dryRun** (bzw. `FORCE_DRY_RUN`): es wird nur
gerechnet/geloggt, nie an die Geräte geschrieben. Erst nach erfolgreicher
Validierung wird der Schreibmodus aktiviert.

Alle Beispiel-Konfigurationen enthalten **Platzhalter** (`<SOLARFLOW-1-IP>`,
`<SMARTMETER-IP>`, `<PHONE>`, …) — vor dem Start die eigenen Werte eintragen.

## Kompatibilität mit den Surfer-Tools

Die von beiden Varianten bereitgestellten Endpunkte sind **kompatibel mit
Surfers Werkzeugen** — Dashboard, Zeitplan und Logger funktionieren damit
weiter:

- **Dashboard** (zendure_proxy + zendure-dashboard) — liest `config_api`/`status_api`,
  schreibt `kvs_set_api` (im Proxy `shelly_ip` auf den Pi bzw. ESP zeigen)
- **Zeitplan** (`zeitplan.py`) — nutzt `kvs_set_api`/`config_api`
- **Logger / Auswertung** (Log-Grabber, Script-Poller, `stat/auswertung`)
- **ts_bridge** (ThingSpeak/ThingsBoard)

**Hinweis:** Der **Multi-Configurator** braucht die Shelly-Script-RPC
(`Script.*`) — das geht nur mit der **Pi-Variante** (bzw. dem ursprünglichen
Shelly). Die Arduino-Variante hat kein JS-Script; dort laufen Konfig-Änderungen
über `kvs_set_api` (Dashboard) oder direkt im Sketch.

## Lizenz

MIT — siehe `LICENSE`.
Teile der Regel-/Watchdog-Logik stammen aus
[surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT).
