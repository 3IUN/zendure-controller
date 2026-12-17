# Zendure-Controller — ESP32 / Raspberry Pi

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

## Sicherheit

Beide Varianten starten im **dryRun** (bzw. `FORCE_DRY_RUN`): es wird nur
gerechnet/geloggt, nie an die Geräte geschrieben. Erst nach erfolgreicher
Validierung wird der Schreibmodus aktiviert.

Alle Beispiel-Konfigurationen enthalten **Platzhalter** (`<SOLARFLOW-1-IP>`,
`<SMARTMETER-IP>`, `<PHONE>`, …) — vor dem Start die eigenen Werte eintragen.

## Lizenz

MIT — siehe `LICENSE`.
Teile der Regel-/Watchdog-Logik stammen aus
[surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT).
