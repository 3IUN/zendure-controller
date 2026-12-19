#!/usr/bin/env bash
# OTA-Update für den Zendure-Controller auf ESP32-S3
#   ./ota_update.sh [IP]
# kompiliert den Sketch und schickt ihn per espota (ArduinoOTA) auf den ESP.
# Passwort: ZDMC_OTA_PASSWORD (Umgebungsvariable)   Port: 3232
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"

IP="${1:-<ESP-IP>}"
OTA_PASSWORD="${ZDMC_OTA_PASSWORD:-}"
if [ -z "$OTA_PASSWORD" ] || [ ${#OTA_PASSWORD} -lt 16 ] || [ "$OTA_PASSWORD" = "CHANGE-ME-OTA-SECRET" ]; then
  echo "FEHLER: ZDMC_OTA_PASSWORD mit mindestens 16 Zeichen setzen." >&2
  exit 2
fi
if [[ "$OTA_PASSWORD" == *'"'* ]] || [[ "$OTA_PASSWORD" == *'\'* ]] || [[ "$OTA_PASSWORD" =~ [[:space:]] ]]; then
  echo "FEHLER: ZDMC_OTA_PASSWORD darf keine Anführungszeichen, Backslashes oder Leerzeichen enthalten." >&2
  exit 2
fi
KVS_TOKEN="${ZDMC_KVS_TOKEN:-}"
if [ -z "$KVS_TOKEN" ] || [ ${#KVS_TOKEN} -lt 16 ]; then
  echo "FEHLER: ZDMC_KVS_TOKEN mit mindestens 16 Zeichen setzen." >&2
  exit 2
fi
if [[ "$KVS_TOKEN" == *'"'* ]] || [[ "$KVS_TOKEN" == *'\'* ]] || [[ "$KVS_TOKEN" =~ [[:space:]] ]]; then
  echo "FEHLER: ZDMC_KVS_TOKEN darf keine Anführungszeichen, Backslashes oder Leerzeichen enthalten." >&2
  exit 2
fi
FQBN="esp32:esp32:esp32s3:CDCOnBoot=cdc"
ESPOTA="$HOME/.arduino15/packages/esp32/hardware/esp32/4.0.0/tools/espota.py"

echo "==> Kompiliere Sketch ($FQBN)"
arduino-cli compile --fqbn "$FQBN" \
  --build-property "compiler.cpp.extra_flags=-DZDMC_OTA_PASSWORD=\"${OTA_PASSWORD}\" -DZDMC_KVS_TOKEN=\"${KVS_TOKEN}\"" \
  zendure_controller_arduino

BIN="$(ls -t "$HOME"/.cache/arduino/sketches/*/zendure_controller_arduino.ino.bin | head -1)"
echo "==> OTA-Upload: $BIN -> $IP:3232"
python3 "$ESPOTA" -i "$IP" -p 3232 -a "$OTA_PASSWORD" -f "$BIN"

echo "==> Fertig. Prüfe: curl http://$IP/script/1/status_api"
