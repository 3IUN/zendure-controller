#!/usr/bin/env bash
# OTA-Update für den Zendure-Controller auf ESP32 (Standard: S3; C3 per ZDMC_FQBN)
#   ./ota_update.sh [IP]
# kompiliert den Sketch und schickt ihn per espota (ArduinoOTA) auf den ESP.
# Port: 3232  (Standard-IP: <ESP-IP>)
# Passwort: ZDMC_OTA_PASSWORD (Standard: zendure-ota)
# Optional: ZDMC_KVS_TOKEN (>=16 Zeichen) -> kvs_set_api verlangt Token
#           ZDMC_FQBN (z. B. esp32:esp32:esp32c3:CDCOnBoot=cdc,PartitionScheme=min_spiffs)
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"

IP="${1:-<ESP-IP>}"
FQBN="${ZDMC_FQBN:-esp32:esp32:esp32s3:CDCOnBoot=cdc}"
OTA_PASSWORD="${ZDMC_OTA_PASSWORD:-zendure-ota}"
KVS_TOKEN="${ZDMC_KVS_TOKEN:-}"
ESPOTA="$HOME/.arduino15/packages/esp32/hardware/esp32/4.0.0/tools/espota.py"

EXTRA_FLAGS="-DZDMC_OTA_PASSWORD=\"${OTA_PASSWORD}\""
if [ -n "$KVS_TOKEN" ]; then
  EXTRA_FLAGS="${EXTRA_FLAGS} -DZDMC_KVS_TOKEN=\"${KVS_TOKEN}\""
  echo "==> KVS-Token gesetzt (kvs_set_api verlangt Token)"
fi

# Leerzeichen/Anfuehrungszeichen/Backslash wuerden die -D-Flags zerlegen
for val in "$OTA_PASSWORD" "$KVS_TOKEN"; do
  case "$val" in
    *[\"\ \\]*)
      echo "FEHLER: Passwort/Token darf keine Leerzeichen, Anfuehrungszeichen oder Backslashes enthalten." >&2
      exit 2 ;;
  esac
done

echo "==> Kompiliere Sketch ($FQBN)"
arduino-cli compile --fqbn "$FQBN" \
  --build-property "compiler.cpp.extra_flags=${EXTRA_FLAGS}" \
  zendure_controller_arduino

BIN="$(ls -t "$HOME"/.cache/arduino/sketches/*/zendure_controller_arduino.ino.bin | head -1)"
echo "==> OTA-Upload: $BIN -> $IP:3232"
python3 "$ESPOTA" -i "$IP" -p 3232 -a "$OTA_PASSWORD" -f "$BIN"

echo "==> Fertig. Prüfe: curl http://$IP/script/1/status_api"
