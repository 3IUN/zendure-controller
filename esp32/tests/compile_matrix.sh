#!/usr/bin/env bash
# Compile-Matrix fuer den ESP-Sketch: NDEV = 1, 2, 3 (S3) + C3.
#   ./tests/compile_matrix.sh      (braucht arduino-cli + esp32-Core + ArduinoJson)
set -euo pipefail
cd "$(dirname "$0")/.."
SKETCH=zendure_controller_arduino
FQBN_S3="esp32:esp32:esp32s3:CDCOnBoot=cdc"
FQBN_C3="esp32:esp32:esp32c3:CDCOnBoot=cdc,PartitionScheme=min_spiffs"
fail=0
for n in 1 2 3; do
  tmp="$(mktemp -d)"
  cp -r "$SKETCH" "$tmp/"
  python3 - "$tmp/$SKETCH/$SKETCH.ino" "$n" <<'PY'
import re, sys
p, n = sys.argv[1], int(sys.argv[2])
s = open(p, encoding="utf-8").read()
m = re.search(r'static DevCfg g_dev\[\] = \{\n(.*?)\n\};', s, re.S)
lines = m.group(1).split("\n")[:n]
s = s[:m.start(1)] + "\n".join(lines) + s[m.end(1):]
open(p, "w", encoding="utf-8").write(s)
PY
  if (cd "$tmp" && arduino-cli compile --fqbn "$FQBN_S3" "$SKETCH" >/dev/null 2>&1); then
    echo "OK   S3  NDEV=$n"
  else
    echo "FAIL S3  NDEV=$n"; fail=1
  fi
  rm -rf "$tmp"
done
if arduino-cli compile --fqbn "$FQBN_C3" "$SKETCH" >/dev/null 2>&1; then
  echo "OK   C3  NDEV=3"
else
  echo "FAIL C3  NDEV=3"; fail=1
fi
exit $fail
