# Zendure-Controller – Nulleinspeisung für SolarFlow auf ESP32, Raspberry Pi, Windows und Termux

<p align="center"><img src="docs/controller-flow.svg" alt="Regler: Netzmessung, Regler und SolarFlow-Geräte als bewegter Ablauf" width="720"></p>

> **Dieses Projekt basiert vollständig auf den Scripts von surfer1264.** Die Regel-/Watchdog-Logik
> (`controller.js`, `zendash_watch_mini.js`) stammt von dort, hier sind nur die Plattform-Anbindungen
> (ESP32/Arduino bzw. Pi/Node) und die Anleitungen dazu.
>
> Verwendet die Shelly Multi Device Suite von surfer1264 (MIT-Lizenz)<br>
> Repository: https://github.com/surfer1264/Zendure-Stuff<br>
> Doku: https://surfer1264.github.io/Zendure-Stuff/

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


## Hilfe & Bug melden

Alle Varianten (ESP32, Pi, Windows, Termux) haben die Seite **`/bug`**, z. B. `http://<IP-des-Controllers>/bug` (bei gesetztem Token `…/bug?token=<token>`):

1. Kurz beschreiben, was passiert ist (und was du erwartet hast), Log-Umfang wählen.
2. Einen der Knöpfe klicken – der Bericht wird dabei automatisch erstellt: **Auf GitHub melden** (Bericht als .txt speichern, kopieren und das Bug-Formular mit vorausgefüllten Feldern öffnen), **Bericht als .txt speichern**, **Bericht kopieren** oder **Nur Log herunterladen**.
3. Im GitHub-Formular steht eine gekürzte Vorschau; sie wird mit dem vollen Bericht ersetzt (Strg+A, Strg+V) oder die .txt-Datei wird in das Feld gezogen.

Der Bericht (`/diagnose`, Parameter `mode=issues|all`, `n=Zeilen`, `section=log`, `download=1`) enthält Version, Variante, System, Konfiguration und einen Log-Ausschnitt. Passwörter, Tokens und URLs sind geschwärzt, IP-Adressen anonymisiert (IP-1, IP-2, …), Seriennummern gekürzt. Bitte vor dem Posten kurz durchsehen.

Die Node-Varianten zeigen beim Start Version und – falls aus einem Git-Klon gestartet – Branch und Commit; steht der Klon nicht auf `main`, erscheint eine Warnung (neue Versionen gibt es nur auf `main` bzw. als Release).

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

## Sicherheit (optional)

Die Node-Varianten sind standardmaessig offen wie bisher (Surfer-Suite kompatibel).
Optional per Umgebungsvariable (z. B. in `/etc/zendure-controller-pi.env`):

- `ZDMC_RPC_TOKEN=<token>` — dann verlangen `POST /rpc` und `kvs_set_api` den Token
  (`Authorization: Bearer <token>`, `X-ZDMC-Token: <token>` oder `?token=<token>`).
- `ZDMC_ALLOW_SCRIPT_UPLOAD=false` — sperrt `Script.PutCode` / `Script.Start`
  (Configurator / Auto-Update brauchen das).
- `ZDMC_BIND_HOST=127.0.0.1` — nur lokal lauschen (Standard `0.0.0.0`).
- `ZDMC_LAT` / `ZDMC_LON` — Standort fuer Sonnenzeiten (Schedule-Emulation).

ESP32 (Build-Optionen per `-D…`; `ota_update.sh` setzt sie aus der Umgebung):
- `ZDMC_OTA_PASSWORD` — OTA-Passwort (Standard `zendure-ota`)
- `ZDMC_KVS_TOKEN` (>= 16 Zeichen) — dann verlangt `kvs_set_api` den Token
- `NOTIFY_CA_CERT` — optionaler PEM der CA fuer HTTPS-Benachrichtigungen (leer = wie bisher ohne Pruefung)
- `kvs_set_api` prueft Keys (Allowlist `zdmc_*`) und Wertebereiche (z. B. minSoc 0..100, inputLimit 0..10000)

Alle Pruefungen sind so gebaut, dass die Surfer-Suite ohne Anpassung weiter funktioniert
(kein Token gesetzt = wie bisher).

## Geräte ohne Akku (reine Wechselrichter)

Surfers Controller braucht im Report ein `electricLevel`. Meldet ein Gerät nie eines (oder `packNum: 0`),
ergänzt der Node-Shim (Pi/Termux/Windows) `electricLevel: 100` und `socLimit: 1` ("voll": kein Laden, Einspeisen
möglich), damit das Gerät nicht als gestört/offline gilt. Die Erkennung dauert ca. 150 s (`ZDMC_BATTERYLESS_AFTER_MS`);
Akku-Geräte mit kurzem Teil-Report bleiben unverändert. Der ESP32-Sketch verhält sich genauso.

## Tests

```bash
./tests/check_all.sh                 # Syntax, identische Kopien pi/termux/windows, Node-Tests (ohne Hardware)
esp32/tests/compile_matrix.sh        # ESP32-Sketch: NDEV=1/2/3 (S3) + C3 (braucht arduino-cli)
```

`pi/`, `termux/` und `windows/` teilen sich `main.js`, `shelly_shim.js` und `src/` -
Änderungen immer in `pi/` machen und in die anderen Ordner kopieren (`check_all.sh` meldet Abweichungen).

## Lizenz

MIT — siehe `LICENSE`.
Teile der Regel-/Watchdog-Logik stammen aus
[surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT).
