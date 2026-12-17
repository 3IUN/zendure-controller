# Zendure-Controller — ESP32 (Arduino)

> Basiert auf den Scripts von surfer1264:
> [https://github.com/surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT)

C++-Port der Zendure-Regelung (Multi-Device) für **ESP32-S3** (getestet)
bzw. **ESP32-C3** (kompiliert, 93 % Flash). Ersetzt den Shelly-Controller
und ist kompatibel mit dem Surfer-Dashboard/Proxy.

## Was er macht

- pollt den Netzsaldo vom Shelly Pro 3EM (`/rpc/EM.GetStatus`)
- pollt alle SolarFlow-Geräte (`/properties/report`)
- rechnet die Regelung (Setpoint, Hysterese, Dämpfung/Jump, Single/Spread,
  Sticky-Device, Water-Fill, Bypass-Korrektur, Richtungs-Cooldown,
  Standby-smartMode, Idle-Skip, KVS-Overrides)
- **Dry-Run**: schreibt nie ans Gerät (nur `[DRYRUN]`-Log)
- WebServer auf Port 80 mit den Endpunkten des Surfer-Dashboards

## Getestete Boards

- **ESP32-S3** (4 MB Flash): Standard-Schema, ~90 % Flash
- **ESP32-C3**: läuft ebenfalls. Mit dem Default-Partitionsschema ist der Sketch
  bei ~98 % Flash — deshalb `PartitionScheme=min_spiffs` verwenden
  (1.9 MB APP mit OTA → ~65 %):
  `--fqbn "esp32:esp32:esp32c3:CDCOnBoot=cdc,PartitionScheme=min_spiffs"`

## Voraussetzungen

- ESP32-S3-Board (4 MB Flash; PSRAM nicht nötig)
- arduino-cli + ESP32-Core ≥ 3.x/4.x + Bibliothek **ArduinoJson**
- USB-Verbindung zum Flashen (danach OTA möglich)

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
| `g_dev[].ip` | IPs der SolarFlow-Speicher (3 Stück) |
| `GRID_IP` | IP Smartmeter (Shelly Pro 3EM) |
| `g_dev[].label` | frei wählbare Namen für Log/Status |
| `ArduinoOTA.setPassword(...)` | OTA-Passwort (ändern!) |

Alle IPs/Passwörter sind als **Platzhalter** vorgegeben und müssen angepasst werden.

## Bauen & flashen (USB)

```bash
cd esp32
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc" zendure_controller_arduino
arduino-cli upload  --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc" -p /dev/ttyACM0 zendure_controller_arduino
```

- `CDCOnBoot=cdc` → Serial/Log über USB-CDC.
- Port: `/dev/ttyACM0` bei nativem USB des S3, sonst `/dev/ttyUSB0` (UART-Bridge).
- Für den C3: `--fqbn esp32:esp32:esp32c3:CDCOnBoot=cdc`.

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

- **Shelly Pro 3EM** (Standard): `GRID_IP` setzen (Modus `remote`, `/rpc/EM.GetStatus`).
- **Beliebiger Zähler per HTTP-JSON** (D0-Leser, EcoTracker, Tasmota, PowerFox,
  eigenes Skript …): `GRID_JSON_URL` setzen (z. B. `http://192.168.1.50/api`),
  `GRID_JSON_FIELD` = Feldname in der JSON-Antwort (Punkt-Pfad erlaubt,
  z. B. `"meter.power"`), `GRID_JSON_INVERT` = Vorzeichen umdrehen.
  Ist `GRID_JSON_URL` gefüllt, wird der 3EM-Modus nicht benutzt.

## Kompatibilität mit den Surfer-Tools

Die Endpunkte sind kompatibel mit Surfers Werkzeugen — Das **Dashboard**
(zendure_proxy), der **Zeitplan**, die **Logger** (Log-Grabber, Script-Poller,
`stat/auswertung`) und **ts_bridge** funktionieren damit wie mit dem Shelly/Pi.
Im Proxy (`zendure_proxy_config.json`) dazu `shelly_ip` auf die ESP-IP setzen
(`shelly_script_id`: beliebig, z. B. 1).

## Logger (Auswertung / Bericht)

Der ESP liefert nur einen **60-Zeilen-Ringpuffer** unter `/log` (im RAM, nach
Reboot weg). Für Auswertung/Bericht (`analyse.py`, `bericht.py`) braucht es eine
Tagesdatei `stat/shelly_debug_YYMMDD.log` im gleichen Format wie bei der
Pi-Variante.

Dafür gibt es `esp_log_grabber.py` (läuft auf dem Pi): es pollt
`http://<ESP-IP>/log?since=<seq>` und schreibt neue Zeilen mit Zeitstempel +
`[Script 1]`-Präfix in die Tagesdatei (Rotation bei Tageswechsel).

Der Sketch unterstützt das: `/log?since=N` liefert nur Zeilen mit Sequenz > N,
der Header `X-Log-Seq` trägt die aktuelle Sequenznummer. (Und die
Geräte-Logzeile enthält das Feld `gridR` wie im Pi-Format, damit die
Analyse-Regex passt.)

**Dateien:** `esp_log_grabber.py`, `zendure-esp-log-grabber.service`

```bash
# auf dem Pi
sudo cp esp32/esp_log_grabber.py /opt/zendure/Script_poller/esp_log_grabber.py
sudo cp esp32/zendure-esp-log-grabber.service /etc/systemd/system/
#   -> in der Unit ESP_IP anpassen (Environment=ESP_IP=<ESP-IP>)
sudo systemctl daemon-reload
sudo systemctl enable --now zendure-esp-log-grabber
journalctl -u zendure-esp-log-grabber -f
```

**Wichtig:** Nicht gleichzeitig mit `pi_log_grabber.py` (Pi-Variante) in
dieselbe Logdatei schreiben — sonst mischen sich Pi- und ESP-Zeilen in der
Auswertung. Also den Pi-Logger stoppen, wenn der ESP der aktive Regler ist.

## Bekannte Grenzen

- Der **Multi-Configurator** (Shelly-Script-RPC `Script.*`) funktioniert nicht —
  der ESP hat kein JS-Script. Konfiguration läuft über `kvs_set_api`/Dashboard
  oder direkt im Sketch.
- Surfers **Auto-Updater** (JS von GitHub) greift nicht → `ota_update.sh`
  ist der eigene Updater.
- `gridSource` ist auf `remote` (3EM) festgelegt.

## Lizenz

MIT — Teile der Logik stammen aus
[surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT).
