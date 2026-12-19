# Zendure-Controller — ESP32 / Raspberry Pi / Windows / Termux

> **Dieses Projekt basiert vollständig auf den Scripts von surfer1264:**
> [https://github.com/surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff)
> (MIT-Lizenz) — die Regel-/Watchdog-Logik (`controller.js`,
> `zendash_watch_mini.js`) stammt von dort. Hier sind nur die
> Plattform-Anbindungen (ESP32/Arduino bzw. Pi/Node) und die Anleitungen dazu.

Regelung für Zendure-SolarFlow-Speicher (Multi-Device, **beliebig viele Geräte**):
liest den Netzsaldo von einem Netzmessgerät (z. B. Shelly 3EM **oder** beliebiger
Zähler per HTTP-JSON — es muss keine Shelly sein), pollt die Speicher und
verteilt Lade-/Entladeleistung (Setpoint, Hysterese, Dämpfung, Water-Fill)
über die Geräte-API.

**Varianten, gleiche Logik — man braucht EINE davon** (die andere nicht
installieren):

| Variante | Ordner | Plattform |
|---|---|---|
| ESP32 (Arduino/C++) | [`esp32/`](esp32/README.md) | ESP32-S3, ESP32-C3 |
| Raspberry Pi (Node.js) | [`pi/`](pi/ANLEITUNG.md) | Raspberry Pi, systemd |
| Windows (Node.js) | [`windows/`](windows/README.md) | Windows, Node.js + PowerShell |
| Termux (Node.js + Python-Suite) | [`termux/`](termux/README.md) | Android/Termux |

**Fertige ZIP-Pakete:** je Variante ein eigenes Release mit allen Dateien →
[Releases](https://github.com/3IUN/zendure-controller/releases)

Alle Varianten stellen die **Surfer-Dashboard/Proxy-kompatiblen Endpunkte**
bereit:

- `GET  /script/1/config_api`
- `GET  /script/1/status_api`
- `POST /script/1/kvs_set_api?data=<json>&by=dash`
- `GET  /rpc/Sys.GetConfig`, `/rpc/Shelly.GetStatus`, `/status`


## Netzsaldo / Smartmeter — nicht nur Shelly

Der Netzsaldo kommt aus der konfigurierten Grid-Quelle:

- **Shelly Pro 3EM** (`gridSource: "remote"`): `/rpc/EM.GetStatus`, Feld `total_act_power`
- **Shelly-EM-Komponente** (`gridSource: "local"`) — nur Pi/Shelly
- **Beliebiger Zähler per HTTP-JSON** (`gridSource: "http_json"`): `gridSourceUrl`,
  `gridSourceField` (Feldname, auch verschachtelter Pfad), `gridSourceInvert`
  → funktioniert mit jedem Gerät/Skript, das eine JSON-Antwort mit einer
  Leistungszahl liefert (z. B. **D0-Leser**, **EcoTracker**, Tasmota, PowerFox,
  eigenes Skript). Vorzeichen ggf. mit `gridSourceInvert` umdrehen.

Beim ESP (Arduino): `GRID_JSON_URL` setzen (leer = Shelly-3EM-Modus),
`GRID_JSON_FIELD`, `GRID_JSON_INVERT`.

## Sicherheit: Dry-Run

Beide Varianten starten im **Dry-Run**: Der Regler rechnet komplett durch
(Netzsaldo lesen, Geräte lesen, Regelsignal und Verteilung berechnen), schickt
aber **keine** Schreibbefehle an die Geräte — er loggt nur, was er tun würde
(`[DRYRUN] ...`).

**Ausschalten (scharf schalten):**

- **ESP32 (Arduino):** im Sketch `static const bool FORCE_DRY_RUN = true;`
  auf `false` setzen, neu bauen + flashen (`ota_update.sh <IP>`).
- **Pi / Windows / Termux (Node):** `dryRun: false` pro Gerät in `cfg/ctrl.js`;
  danach `./update.sh` bzw. den Dienst/Prozess neu starten.

**Wichtig:** Immer nur **eine** Regelung scharf haben. Läuft noch eine andere
Regelung (z. B. Pi-Variante, HEMS, Shelly-Controller, …), diese vorher stoppen —
sonst schreiben zwei Regler gegeneinander. Nach dem Umschalten im Log prüfen:
keine `[DRYRUN]`-Zeilen mehr, Schreibbefehle werden quittiert.

Alle Beispiel-Konfigurationen enthalten **Platzhalter** (`<SOLARFLOW-1-IP>`,
`<SMARTMETER-IP>`, `<PHONE>`, …) — vor dem Start die eigenen Werte eintragen.

## Kompatibilität mit den Surfer-Tools

**Funktioniert:**

- **Dashboard** (zendure_proxy + Dashboard) — liest `config_api`/`status_api`, schreibt `kvs_set_api`
- **Zeitplan** (`zeitplan.py`)
- **ts_bridge** (ThingSpeak / ThingsBoard)
- **Auswertung** (`analyse.py` / `bericht.py`) — braucht eine Logdatei; dafür den
  passenden Log-Grabber verwenden (Pi: `pi_log_grabber.py`, ESP32: `esp_log_grabber.py`)
- **Multi-Configurator** — bei den **Node-Varianten** (Pi/Windows/Termux; die
  Script-API `Script.*` ist in `main.js` als Emulation eingebaut: der
  Configurator liest/ändert die CONFIG im Script)
- **Surfers Auto-Update** (`auto_update.py --ctrl <ip> --zdw <ip>`) — bei den
  **Node-Varianten** (nutzt denselben Configurator-Helfer + die Script-API-Emulation)

**Nicht kompatibel (Shelly-spezifisch):**

- **`shelly_log_grabber.py`** von Surfer — verbindet sich per WebSocket auf eine
  Shelly (`/debug/log`); mit Pi/ESP nicht nutzbar → die o. g. Grabber nutzen
- **Script-Poller** (`Script.GetStatus`) — nur für Shelly-Geräte
- **Multi-Configurator** — beim ESP nicht vorhanden (kein JS-Script)
- **Surfers Auto-Updater** (JS von GitHub) — beim ESP nicht nutzbar → `ota_update.sh` (Pi-Variante: siehe oben)

## Sicherheitskonfiguration

Für alle Node-Varianten muss `ZDMC_RPC_TOKEN` gesetzt sein. Schreibzugriffe auf
`/rpc` und `kvs_set_api` benötigen dann `Authorization: Bearer <token>` oder
`X-ZDMC-Token: <token>`. Der Dienst bindet standardmäßig nur auf `127.0.0.1`;
für LAN-Zugriff ausdrücklich `ZDMC_BIND_HOST=0.0.0.0` setzen.

Script-Uploads bleiben standardmäßig deaktiviert. Nur wenn der Configurator
Upload-Funktionen braucht, zusätzlich `ZDMC_ALLOW_SCRIPT_UPLOAD=true` setzen.

Beim ESP32 müssen OTA und KVS separat abgesichert werden:

- OTA: `ZDMC_OTA_PASSWORD` beim Aufruf von `ota_update.sh` mit mindestens
  16 Zeichen setzen.
- KVS: `ZDMC_KVS_TOKEN` per Build-Macro setzen oder an alle KVS-Schreibaufrufe
  als `Authorization: Bearer <token>`/`token=<token>` übergeben.
- Benachrichtigungen: HTTPS wird nur mit einem konfigurierten
  `NOTIFY_CA_CERT`-PEM gesendet.

## Lizenz

MIT — siehe `LICENSE`.
Teile der Regel-/Watchdog-Logik stammen aus
[surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT).
