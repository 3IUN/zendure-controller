# Surfer-Suite + Controller auf Termux (Android) — ohne Shelly

> Verwendet die Shelly Multi Device Suite von surfer1264 (MIT-Lizenz)<br>
> Repository: https://github.com/surfer1264/Zendure-Stuff<br>
> Doku: https://surfer1264.github.io/Zendure-Stuff/

Alles auf dem Handy in Termux: die **Python-Seite** der Surfer-Suite
(`zendure_proxy.py` Dashboard/Proxy Port 8000, `shelly_log_grabber.py` Logger,
`stat/auswertung/analyse.py` Tagesauswertung, `zeitplan.py`, `ts_bridge.py`)
**und** die beiden Shelly-Scripts als **Node-Prozess** (`controller.js` +
`zendash_watch_mini.js` mit `shelly_shim.js` + `main.js` — dieselbe Node-Variante
wie auf dem Pi, nur ohne systemd).

> Basiert auf den Scripts von surfer1264:
> [https://github.com/surfer1264/Zendure-Stuff](https://github.com/surfer1264/Zendure-Stuff) (MIT)

**Wichtig:** Controller = **nur ein** Regler. Wer Termux als Controller nutzt,
schaltet die Scripts auf den Shellys (oder wo sie sonst liefen) ab.

---

## 1. Termux einrichten

Termux **von F-Droid** installieren (nicht Play Store):
https://f-droid.org/de/packages/com.termux/

```bash
pkg update && pkg upgrade -y
```

**TUR-Repo** (das normale Repo liefert auf arm64 kein lauffähiges python/pandas):

```bash
mkdir -p $PREFIX/etc/apt/sources.list.d
cat > $PREFIX/etc/apt/sources.list.d/tur.sources <<'EOF'
Components: tur tur-on-device tur-continuous
Signed-By: /data/data/com.termux/files/usr/etc/apt/trusted.gpg.d/tur.gpg
Suites: tur-packages
Types: deb
URIs: https://tur.kcubeterm.com
EOF
pkg update
```

**Pakete** (Python-Seite + Node + Tools):

```bash
pkg install -y python python-numpy python-pandas nodejs git tmux cronie openssh nano clang
python3 -c "import pandas, numpy; print('OK')" && node --version
```

**Storage** (nur nötig, wenn die Suite auf `/sdcard` zugreifen soll):

```bash
termux-setup-storage
```

## 2. Dateien holen

```bash
# 1) Node-Controller: dieser Ordner ist bereits das Controller-Verzeichnis
cp -r . ~/zendure-controller

# 2) Python-Seite der Suite (von Surfer)
git clone --depth 1 https://github.com/surfer1264/Zendure-Stuff.git /tmp/zs
mkdir -p ~/zendure && cp -r /tmp/zs/shelly_script/. ~/zendure/
```

Verzeichnis `~/zendure-controller` (die beiden JS sind drin):

```
~/zendure-controller/
  main.js, shelly_shim.js
  src/controller.js, src/zendash_watch_mini.js   ← die beiden Shelly-Scripts (MIT)
  cfg/ctrl.example.js, cfg/zdw.example.js
  codehash.py
  tmux_start.sh
```

## 3. Configs (vor dem ersten Start)

Die echten Configs sind **nicht** enthalten (enthalten eigene IPs/Passwörter).
Wer umzieht, nimmt seine vorhandenen `ctrl.js`/`zdw.js` mit; wer neu anfängt,
kopiert die Beispiele:

```bash
cd ~/zendure-controller
cp cfg/ctrl.example.js cfg/ctrl.js
cp cfg/zdw.example.js  cfg/zdw.js
```

Dann in beiden Dateien die Platzhalter ersetzen (`<SOLARFLOW-1-IP>`,
`<SMARTMETER-IP>`, …). Die `devices`-Liste kann beliebig viele (1 bis n)
Speicher haben. Netzmessung ist frei wählbar (`gridSource`:
`remote` = Shelly 3EM per `/rpc/EM.GetStatus` + `gridSourceIp`,
`local` = EM-Komponente auf demselben Gerät, `http_json` = beliebiger Zähler
mit `gridSourceUrl`, `gridSourceField`, `gridSourceInvert`).

## 4. Start

```bash
cp ~/zendure-controller/tmux_start.sh ~/tmux_start.sh && chmod +x ~/tmux_start.sh
~/tmux_start.sh
tmux ls        # ctrl, dashboard, poller, analyse
```

Oder von Hand (ein Terminal):

```bash
cd ~/zendure-controller
ZDMC_PORT=8080 node main.js
```

**Port 80 geht in Termux ohne root nicht** → `ZDMC_PORT=8080` (Standard in
`tmux_start.sh`). Anderer Suite-Pfad: `ZENDURE_BASE=/pfad ~/tmux_start.sh`,
anderer Controller-Pfad: `CTRL_DIR=/pfad ~/tmux_start.sh`.

Standort (für Sonnenzeit im Zeitplan, `Sys.GetConfig.location`) kommt aus
`ZDMC_LAT` / `ZDMC_LON` (Standard 0,0): `ZDMC_LAT=52.5 ZDMC_LON=13.4 node main.js`.

## 5. Proxy/Configurator auf Termux zeigen lassen

Der Proxy baut `http://{shelly_ip}/script/{shelly_script_id}/...` — mit Port
in der IP funktioniert das:

```bash
echo '{"shelly_ip": "127.0.0.1:8080", "shelly_script_id": 1}' > ~/zendure/zendash_watch_API_ZenSDK/zendure_proxy_config.json
```

Configurator: `cd ~/zendure/Multiconfigurator/local_helper && python3 zendure_local_helper.py`
(Standard-Port 8787). Die Script-API (`/script/1/config_api`, `/script/1/status_api`,
`/script/1/kvs_set_api`, `/rpc/*`, `/status`) liefert der Node-Prozess genauso
wie ein Shelly.

## 6. Tests

```bash
curl http://127.0.0.1:8080/script/1/status_api
curl http://127.0.0.1:8080/rpc/Sys.GetConfig
curl http://127.0.0.1:8080/status
curl -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8000/     # Dashboard
```

## 7. Cron (tägliche Auswertung) + Aliase

```bash
crontab -e
```
```
0 1 * * * python3 ~/zendure/stat/auswertung/analyse.py >> ~/analyse.log 2>&1
```

Cron-Daemon (`~/cronstart.sh`, einmal anlegen):
```bash
printf '#!/data/data/com.termux/files/usr/bin/bash\ncrond\n' > ~/cronstart.sh
chmod +x ~/cronstart.sh && ~/cronstart.sh
# und in ~/.bashrc: pgrep -x crond >/dev/null || crond
```

Aliase in `~/.bashrc`:

```bash
alias tls='tmux ls'
alias tctrl='tmux attach -t ctrl'
alias tdash='tmux attach -t dashboard'
alias tpol='tmux attach -t poller'
alias tana='tmux attach -t analyse'
```

## 8. Dauerbetrieb

```bash
termux-wake-lock
```

Und in Android: Einstellungen → Apps → Termux → Akku → **nicht optimieren**,
damit Android den Prozess nicht einschläfert. (Der Node-Controller und der
Proxy laufen in tmux-Sessions; nach einem Handy-Neustart `~/tmux_start.sh`
neu starten.)

## 9. Aktualisieren

- **Scripts (die beiden JS):** Surfer-Update holen und in `src/` legen, danach
  Session `ctrl` neu starten (`tmux kill-session -t ctrl && ~/tmux_start.sh`).
  Bei laufendem Node-Prozess nimmt der neue Dateien erst nach Neustart an.
- **Suite:** wie in Surfer-Repo beschrieben (Configurator/Dashboard).

---

## Neu aufsetzen oder umziehen?

**Neu:** Schritte 1–8 der Reihe nach; Configs aus den Beispielen anlegen.
Nichts wird von irgendwo „gezogen“.

**Umzug** (z. B. von einem Pi, einem anderen Handy oder von Shelly-Scripts):
nimm die vorhandenen Config/State-Dateien mit und passe **nur die Pfade** an:
`cfg/ctrl.js`, `cfg/zdw.js`, `kvs.json`, `zendure_proxy_config.json`,
`zendure_schedule_config.json` sowie `env`-Dateien mit Zugangsdaten
(InfluxDB / Tokens). Alte Pfade wie `/home/...` oder `/opt/...` → `~/zendure`
bzw. `~/zendure-controller`. Den alten Regler danach abschalten.
