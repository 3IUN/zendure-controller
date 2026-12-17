#!/usr/bin/env bash
# OTA-Update für den Zendure-Controller auf ESP32-S3
#   ./ota_update.sh [IP]
# kompiliert den Sketch und schickt ihn per espota (ArduinoOTA) auf den ESP.
# Passwort: zendure-ota   Port: 3232   (Standard-IP: <ESP-IP>)
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"

IP="${1:-<ESP-IP>}"
FQBN="esp32:esp32:esp32s3:CDCOnBoot=cdc"
ESPOTA="$HOME/.arduino15/packages/esp32/hardware/esp32/4.0.0/tools/espota.py"

echo "==> Kompiliere Sketch ($FQBN)"
arduino-cli compile --fqbn "$FQBN" zendure_controller_arduino

BIN="$(ls -t "$HOME"/.cache/arduino/sketches/*/zendure_controller_arduino.ino.bin | head -1)"
echo "==> OTA-Upload: $BIN -> $IP:3232"
python3 "$ESPOTA" -i "$IP" -p 3232 -a zendure-ota -f "$BIN"

echo "==> Fertig. Prüfe: curl http://$IP/script/1/status_api"
