# Zendure-Controller — ESP32 (Arduino)

> Verwendet die Shelly Multi Device Suite von surfer1264 (MIT-Lizenz)<br>
> Repository: https://github.com/surfer1264/Zendure-Stuff<br>
> Doku: https://surfer1264.github.io/Zendure-Stuff/

C++-Port der Zendure-Regelung (Multi-Device, **beliebig viele Geräte**) für
**ESP32-S3** und **ESP32-C3** (beide getestet). Ersetzt den Shelly-Controller
und ist kompatibel mit dem Surfer-Dashboard/Proxy.

## Was er macht

- pollt den Netzsaldo von einem Netzmessgerät (Shelly 3EM **oder** beliebiger HTTP-JSON-Zähler)
- pollt alle SolarFlow-Geräte (`/properties/report`)
- rechnet die Regelung (Setpoint, Hysterese, Dämpfung/Jump, Single/Spread,
  Sticky-Device, Water-Fill, Bypass-Korrektur, Richtungs-Cooldown,
  Standby-smartMode, Idle-Skip, KVS-Overrides)
- **Dry-Run** (Standard): schreibt nie ans Gerät (nur `[DRYRUN]`-Log);
  mit `FORCE_DRY_RUN = false` schreibt der Regler echt (s. „Dry-Run“)
- **SoC-Sync**: schreibt `socSet` (maxSoc) und `minSoc` an die Geräte, hält
  `gridReverse` dynamisch (alle voll → 2, wieder Luft → 1) und synct
  minSoc/gridOffMode/inputLimit nach KVS-Änderungen
- WebServer auf Port 80 mit den Endpunkten des Surfer-Dashboards
- **Watchdog** (Port von `zendash_watch_mini.js`): Offline-Alarm, Akku voll,
  Temperatur, Heizung an, Zellspannung + Entladesperre, `lastFull` /
  „seit N Tagen nicht voll“, Morgen-/Abend-Digest, Benachrichtigungen
  (WhatsApp/Signal/Webhook) — s. „Watchdog & Benachrichtigungen“

## Dry-Run

Der Sketch ist standardmäßig im **Dry-Run**: er rechnet und loggt nur
(`[DRYRUN] ...`), schickt aber keine Schreibbefehle an die Geräte.

Ausschalten: im Sketch

```cpp
static const bool FORCE_DRY_RUN = true;   // -> false
```

auf `false` setzen, neu bauen und flashen (`ota_update.sh <IP>`). Dann schreibt
`applyOutputs()` pro Gerät `acMode`, `outputLimit`, `inputLimit`, `smartMode`
über `sendProps()` → `POST http://<ip>/properties/write` — aber nur, wenn der neue
Sollwert außerhalb der Hysterese liegt bzw. sich `acMode`/`smartMode` geändert
haben (wie in `controller.js`).

**Wichtig:** Nur **eine** Regelung scharf haben — wenn noch eine andere Regelung
läuft (z. B. Pi-Variante, HEMS, Shelly-Controller, …), diese vorher stoppen.
Sonst schreiben zwei Regler gegeneinander. Nach dem Umschalten im Log prüfen,
dass keine `[DRYRUN]`-Zeilen mehr kommen.

## Watchdog & Benachrichtigungen

Port von `zendash_watch_mini.js`:

- **Offline-Alarm** — Gerät `offlineAlarmMin` (10) min nicht erreichbar → ❌; wieder da → ✅
- **Akku voll** — SoC ≥ `vollSchwelle` (99 %) → 🔋; unter `entladeReset` (90 %) wieder scharf
- **Temperatur** — `hyperTmp` über `tempWarn` (45 °C) → 🔥; unter `tempReset` (30 °C) wieder scharf
- **Heizung** — `heatState == 1` → ♨️; nach 30 min aus wieder scharf
- **Zellspannung** — Pack-`minVol` unter `minVoltWarn` (2,9 V) → ⚠️ + Entladesperre
  (`zdmc_dev<i>_dischargeAllowed = 0` in KVS); über `minVoltReset` (3,1 V) wieder frei
- **lastFull / „nicht voll“** — bei 100 % Datum `zdmc_dev<i>_lastFull` in KVS;
  seit `notFullDays` (20) Tagen nicht voll → ⚠️
- **Morgen-/Abend-Digest** — bei Sonnenauf-/untergang (aus `LOC_LAT`/`LOC_LON`, NTP)
  eine Statuszeile pro Gerät; morgens zusätzlich die „nicht voll“-Prüfung

Schwellwerte stehen im Sketch in `struct WdCfg g_wd`.

**Meldungen** (Standard: **aus**) — `NOTIFY_ENABLED = true` setzen und dann:
- `NOTIFY_TYP = "WHATSAPP"` oder `"SIGNAL"`: CallMeBot `NOTIFY_PHONE` + `NOTIFY_APIKEY`
- `NOTIFY_TYP = "WEBHOOK"`: POST `{"message":"…"}` an `NOTIFY_WEBHOOK_URL` (z. B. HA-Webhook)

Zeit kommt per NTP (`configTzTime`, Europe/Berlin) — ohne WLAN bleiben `lastFull`
und Digest einfach aus. Alle Meldungen landen zusätzlich im `/log` (`[Meldung] …`).

## Tests (Compile-Matrix)

`tests/compile_matrix.sh` baut den Sketch fuer NDEV = 1, 2, 3 (ESP32-S3) und einmal
fuer den C3 — faengt Fehler wie feste 3er-Array-Initialisierer ab:
```bash
./tests/compile_matrix.sh
```

## Getestete Boards

- **ESP32-S3** (4 MB Flash): Standard-Schema, ~90 % Flash
- **ESP32-C3**: läuft ebenfalls. Mit dem Default-Partitionsschema ist der Sketch
  bei ~98 % Flash — deshalb `PartitionScheme=min_spiffs` verwenden
  (1.9 MB APP mit OTA → ~65 %):
  `--fqbn "esp32:esp32:esp32c3:CDCOnBoot=cdc,PartitionScheme=min_spiffs"`

## Voraussetzungen

- ESP32-S3- oder ESP32-C3-Board (4 MB Flash; PSRAM nicht nötig)
- Ein Netzmessgerät: **Shelly 3EM oder** beliebiger Zähler mit HTTP-JSON-Antwort (s. u.)
- arduino-cli + ESP32-Core ≥ 3.x/4.x + Bibliothek **ArduinoJson**
- USB-Verbindung zum Flashen (danach OTA möglich)
- Optional für den Logger (`esp_log_grabber.py`): ein Linux-Rechner im Netz
  (z. B. ein Pi) — **der ESP selbst braucht keinen Pi**

```bash
arduino-cli config add board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli core update-index
arduino-cli core install esp32:esp32
arduino-cli lib install ArduinoJson
```

## Einrichten

Im Sketch `zendure_controller_arduino/zendure_controller_arduino.ino`:

| Feld | Beschreibung |
|---|---|
| `WIFI_SSID` / `WIFI_PASS` | eigenes WLAN |
| `g_dev[].ip` | IPs der SolarFlow-Speicher — **beliebig viele** Einträge (Array `g_dev[]`; `NDEV` wird automatisch berechnet) |
| `GRID_IP` / `GRID_EM_ID` | Netzmessgerät (Shelly-3EM-Modus); alternativ `GRID_JSON_*` (s. u.) |
| `g_dev[].label` | frei wählbare Namen für Log/Status |
| `ArduinoOTA.setPassword(...)` | OTA-Passwort (ändern!) |
| `LOC_LAT` / `LOC_LON` | Standort (Grad) für Sonnenzeiten im Zeitplan (z. B. 52.52 / 13.405) |

Alle IPs/Passwörter sind als **Platzhalter** vorgegeben und müssen angepasst werden.

## Bauen & flashen (USB)

```bash
cd zendure_controller_arduino
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc" .
arduino-cli upload  --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc" -p /dev/ttyACM0 .
```

- `CDCOnBoot=cdc` → Serial/Log über USB-CDC.
- Port: `/dev/ttyACM0` bei nativem USB des S3, sonst `/dev/ttyUSB0` (UART-Bridge).
- Für den C3: `--fqbn "esp32:esp32:esp32c3:CDCOnBoot=cdc,PartitionScheme=min_spiffs"` (siehe „Getestete Boards“).

## Prüfen

Der ESP holt sich per DHCP eine IP. Danach:

```
http://<ESP-IP>/script/1/status_api
http://<ESP-IP>/script/1/config_api
http://<ESP-IP>/log
```

`status_api` liefert `{grid:{power,online}, hubs:[{soc,power,acMode,...}]}`,
`config_api` die aktuelle Config, `/log` den Log-Ringpuffer (letzte ~60 Zeilen).

## OTA-Update (ohne Kabel)

Der Sketch bringt **ArduinoOTA** mit (Hostname `zendure-controller`, Port 3232).
Einbmal per USB geflasht, danach:

```bash
./ota_update.sh <ESP-IP>      # baut + schickt das .bin per espota
```

## KVS (Konfiguration zur Laufzeit)

Die KVS-Keys (`zdmc_setpoint`, `zdmc_dev0_minSoc`, `zdmc_dev0_dischargeAllowed`, …)
liegen als JSON-Blob im NVS (Preferences) und werden über
`/script/1/kvs_set_api?data=<json>&by=dash` gesetzt.
Sie überstehen einen Neustart.


## Netzsaldo / Smartmeter — nicht nur Shelly

- **Shelly 3EM**: `GRID_IP` setzen (Modus `remote`, `/rpc/EM.GetStatus`).
  Es muss keine Shelly sein — siehe nächster Punkt.
- **Beliebiger Zähler per HTTP-JSON** (D0-Leser, EcoTracker, Tasmota, PowerFox,
  eigenes Skript …): `GRID_JSON_URL` setzen (z. B. `http://192.168.1.50/api`),
  `GRID_JSON_FIELD` = Feldname in der JSON-Antwort (Punkt-Pfad erlaubt,
  z. B. `"meter.power"`), `GRID_JSON_INVERT` = Vorzeichen umdrehen.
  Ist `GRID_JSON_URL` gefüllt, wird der 3EM-Modus nicht benutzt.

## Kompatibilität mit den Surfer-Tools

**Funktioniert mit den ESP-Endpunkten:**

- **Dashboard** (zendure_proxy + Dashboard) — `shelly_ip` im Proxy auf die ESP-IP setzen
  (`shelly_script_id`: beliebig, z. B. 1)
- **Zeitplan** (`zeitplan.py`)
- **ts_bridge** (ThingSpeak / ThingsBoard)
- **Auswertung** (`analyse.py` / `bericht.py`) — über `esp_log_grabber.py` (s. u.)

**Nicht kompatibel (Shelly-spezifisch):**

- **`shelly_log_grabber.py`** von Surfer — verbindet sich per WebSocket auf eine
  Shelly (`/debug/log`); für den ESP nicht nutzbar → `esp_log_grabber.py`
- **Script-Poller** (`Script.GetStatus`) — nur für Shelly-Geräte
- **Multi-Configurator** — braucht Shelly-Script-RPC (`Script.*`); der ESP hat kein JS-Script
- **Surfers Auto-Updater** (JS von GitHub) — passt nicht → `ota_update.sh`

## Logger (Auswertung / Bericht)

Der ESP liefert nur einen **60-Zeilen-Ringpuffer** unter `/log` (im RAM, nach
Reboot weg). Für Auswertung/Bericht (`analyse.py`, `bericht.py`) braucht es eine
Tagesdatei `stat/shelly_debug_YYMMDD.log` im Format, das `analyse.py` erwartet.

Dafür gibt es `esp_log_grabber.py` (läuft auf dem Pi): es pollt
`http://<ESP-IP>/log?since=<seq>` und schreibt neue Zeilen mit Zeitstempel +
`[Script 1]`-Präfix in die Tagesdatei (Rotation bei Tageswechsel).

Der Sketch unterstützt das: `/log?since=N` liefert nur Zeilen mit Sequenz > N,
der Header `X-Log-Seq` trägt die aktuelle Sequenznummer. (Und die
Geräte-Logzeile enthält das Feld `gridR` wie im Pi-Format, damit die
Analyse-Regex passt.)

**Dateien:** `esp_log_grabber.py`, `zendure-esp-log-grabber.service`

```bash
# auf dem Pi (dieser Ordner = ESP-Paket)
sudo cp esp_log_grabber.py /opt/zendure/Script_poller/esp_log_grabber.py
sudo cp zendure-esp-log-grabber.service /etc/systemd/system/
#   -> in der Unit ESP_IP anpassen (Environment=ESP_IP=<ESP-IP>)
sudo systemctl daemon-reload
sudo systemctl enable --now zendure-esp-log-grabber
journalctl -u zendure-esp-log-grabber -f
```

**Wichtig:** Nicht gleichzeitig einen anderen Logger in dieselbe Logdatei
schreiben lassen — sonst mischen sich Zeilen verschiedener Quellen in der
Auswertung.

## Bekannte Grenzen

- Der **Multi-Configurator** (Shelly-Script-RPC `Script.*`) funktioniert nicht —
  der ESP hat kein JS-Script. Konfiguration läuft über `kvs_set_api`/Dashboard
  oder direkt im Sketch.
- Surfers **Auto-Updater** (JS von GitHub) greift nicht → `ota_update.sh`
  ist der eigene Updater.

## Lizenz

MIT — Teile der Logik stammen aus
[surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT).
