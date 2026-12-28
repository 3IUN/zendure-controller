#!/usr/bin/env bash
# Gesamtpruefung (ohne Hardware): Syntax, identische Kopien pi/termux/windows, Node-Tests, Shell-Syntax.
#   ./tests/check_all.sh            (ESP32-Compile-Matrix separat: esp32/tests/compile_matrix.sh)
set -u
cd "$(dirname "$0")/.."
fail=0
ok(){ echo "OK   $*"; }
bad(){ echo "FAIL $*"; fail=1; }

for f in pi/main.js pi/diagnose.js pi/shelly_shim.js pi/src/controller.js pi/src/zendash_watch_mini.js; do
  node --check "$f" 2>/dev/null && ok "node --check $f" || bad "node --check $f"
done
for f in main.js diagnose.js shelly_shim.js src/controller.js src/zendash_watch_mini.js codehash.py; do
  for d in termux windows; do
    cmp -s "pi/$f" "$d/$f" && ok "$d/$f == pi/$f" || bad "$d/$f weicht von pi/$f ab (Kopien synchron halten)"
  done
done
node esp32/tools/gen_bug_page.js --check && ok "esp32/bug_page.h aktuell" || bad "esp32/bug_page.h veraltet (node esp32/tools/gen_bug_page.js)"
bash -n pi/update.sh && ok "bash -n pi/update.sh" || bad "pi/update.sh Syntax"
for t in schedule_test shim_test diagnose_test main_test; do
  (cd pi && node "tests/$t.js" >/tmp/zdmc_$t.log 2>&1) && ok "pi/tests/$t.js" || { bad "pi/tests/$t.js"; tail -5 /tmp/zdmc_$t.log; }
done
exit $fail
