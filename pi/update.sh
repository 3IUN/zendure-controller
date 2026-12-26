#!/usr/bin/env bash
# update.sh — EIN Update-Kommando fuer ALLES (Pi-Setup):
#   1) Surfers Suite (Configurator/Dashboard/Poller/stat) — offizieller Surfer-Installer
#   2) Zendure-Scripts (Controller + Watchdog) — Manifest von Surfer-GitHub, in den Pi-Dienst
# Aufruf:  ./update.sh            (alles, fragt bei Suite nach)
#          ./update.sh --check    (nur anzeigen, nichts aendern)
set -e
cd "$(dirname "$0")"
SUITE_DIR="/opt/zendure"
AUTOUPDATE="$SUITE_DIR/Multiconfigurator/local_helper/auto_update.py"
HELPER_DEFAULT="http://127.0.0.1:8787"

echo "=============================================="
echo " Zendure Pi-Setup — komplette Aktualisierung"
echo "=============================================="

# ---------- 1) Suite (Surfer-Suite-Dateien: Configurator/Dashboard/Poller/stat) ----------
if [ -f "$AUTOUPDATE" ]; then
  echo ""
  echo "📦 Schritt 1/2: Surfer-Suite (Installation auf diesem Rechner) ..."
  if [ "$1" == "--check" ]; then
    python3 "$AUTOUPDATE" --nur suite --pruefen 2>&1 | grep -vE "Laedt|fertig|^$" || true   # grep ohne Treffer darf set -e nicht ausloesen
  else
    python3 "$AUTOUPDATE" --nur suite 2>&1 | tail -20
  fi
else
  echo "  (auto_update.py nicht gefunden - Suite-Teil uebersprungen)"
fi

# ---------- 2) Zendure-Scripts (Controller + Watchdog → Pi-Dienst) ----------
MANIFEST="https://raw.githubusercontent.com/surfer1264/Zendure-Stuff/manifest/versions.json"
SRC=src
declare -A FILES=( ["zdmc-controller"]="controller.js" ["zdmc-zendash-watch"]="zendash_watch_mini.js" )

echo ""
echo "🔄 Schritt 2/2: Zendure-Scripts (Manifest) → Pi-Dienst ..."
if [ "$1" == "--check" ]; then
  echo "  (--check: nur anzeigen, nichts aendern)"
fi
MAN=$(curl -fsSL --max-time 30 "$MANIFEST" 2>/dev/null) || { echo "  ⚠️  Manifest nicht erreichbar (offline?) - Scripts bleiben unveraendert."; exit 0; }

for typ in "${!FILES[@]}"; do
  ent=$(echo "$MAN" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d.get('scripts',{}).get('$typ',{})))")
  url=$(echo "$ent" | python3 -c "import sys,json;print(json.load(sys.stdin).get('url',''))")
  ver=$(echo "$ent" | python3 -c "import sys,json;print(json.load(sys.stdin).get('version','?'))")
  want=$(echo "$ent" | python3 -c "import sys,json;print(json.load(sys.stdin).get('codeHash','').split(':')[-1].lower())")
  if [ -z "$want" ] || [[ "$want" =~ [^a-f0-9] ]] || [ ${#want} -ne 64 ]; then
    echo "    ⚠️  keine gueltige SHA256-Pruefsumme im Manifest - Update zurueckgehalten"
    continue
  fi
  case "$url" in
    https://raw.githubusercontent.com/*) ;;
    *) echo "    ⚠️  unerlaubte Download-Domain - Update zurueckgehalten"; continue ;;
  esac
  out="$SRC/${FILES[$typ]}"
  echo "  $typ → $out (Version $ver)"
  [ -z "$url" ] && { echo "    ⚠️  keine URL - uebersprungen"; continue; }
  tmp="$out.tmp"
  curl -fsSL --max-time 60 -o "$tmp" "$url" || { echo "    ⚠️  Download fehlgeschlagen - uebersprungen"; continue; }
  have=$(python3 "$(dirname "$0")/codehash.py" "$tmp" 2>/dev/null | tr '[:upper:]' '[:lower:]')
  if [ -n "$want" ] && [ "$have" != "$want" ]; then
    echo "    ⚠️  Pruefsumme stimmt nicht - Update zurueckgehalten ($out)"
    rm -f "$tmp"; continue
  fi
  # Syntax pruefen, bevor die laufende Datei ersetzt wird (ein kaputter Download darf den Dienst nicht lahmlegen)
  if command -v node >/dev/null 2>&1 && ! node --check "$tmp" >/dev/null 2>&1; then
    echo "    ⚠️  Syntaxpruefung (node --check) fehlgeschlagen - Update zurueckgehalten ($out)"
    rm -f "$tmp"; continue
  fi
  if [ "$1" == "--check" ]; then
    echo "    ✓ wuerde uebernehmen ($(stat -c%s "$tmp") B, verifiziert)"
    rm -f "$tmp"
  else
    mv "$tmp" "$out"
    echo "    ✓ uebernommen ($(stat -c%s "$out") B)"
  fi
done

# ---------- 3) Dienst neu starten (nur bei echtem Update) ----------
# Der Neustart ist PFLICHT: Ohne ihn läuft der alte Node-Prozess mit den
# alten Scripts im Speicher weiter, obwohl die Dateien schon neu sind.
# OHNE sudo: Der Dienst läuft als User=sun, also gehört der Prozess sun und
# darf von sun gekillt werden. Restart=always im Service startet ihn dann
# automatisch mit den neuen Scripts neu. Kein polkit-Timeout, kein Root nötig.
# alten Scripts im Speicher weiter, obwohl die Dateien schon neu sind.
# OHNE sudo: Der Dienst läuft als User=sun, also gehört der Prozess sun und
# darf von sun gekillt werden. Restart=always im Service startet ihn dann
# automatisch mit den neuen Scripts neu. Kein polkit-Timeout, kein Root nötig.
#
# WICHTIG: Wir starten BEIDE Dienste neu — den Pi-Dienst (Controller+Watchdog)
# UND den Proxy (Dashboard/Zeitplan). Ein Python-Prozess (Proxy) nimmt neue
# .py-Dateien nicht nach; ohne Neustart liefe er mit altem Code weiter und der
# Standort/die neue Zeitplan-Seite würden nicht übernommen (24-h-Cache).
restart_service() {
  local SVC="$1"
  if systemctl is-active --quiet "$SVC" 2>/dev/null; then
    local OLD_PID NEW_PID i
    OLD_PID=$(systemctl show "$SVC" -p MainPID --value)
    echo "  [$SVC] alter PID: ${OLD_PID:-?}"
    if [ -n "$OLD_PID" ] && [ "$OLD_PID" != "0" ]; then
      # Prozess ist User sun -> kill ohne sudo; Restart=always uebernimmt
      kill "$OLD_PID" 2>/dev/null \
        && echo "  [$SVC] beende Prozess $OLD_PID (Restart=always startet neu)" \
        || echo "  [$SVC] ⚠️  kill fehlgeschlagen (PID $OLD_PID)"
    else
      echo "  [$SVC] ⚠️  keine aktive PID - Dienst wird nicht neu gestartet"
    fi
    # Verifizieren: warten bis neue PID aktiv ist (Restart=always)
    NEW_PID="$OLD_PID"
    for i in $(seq 1 15); do
      sleep 1
      NEW_PID=$(systemctl show "$SVC" -p MainPID --value)
      if [ -n "$NEW_PID" ] && [ "$NEW_PID" != "0" ] && [ "$NEW_PID" != "$OLD_PID" ]; then
        break
      fi
    done
    if [ -n "$NEW_PID" ] && [ "$NEW_PID" != "0" ] && [ "$NEW_PID" != "$OLD_PID" ]; then
      echo "  [$SVC] ✓ neu gestartet (PID $OLD_PID -> $NEW_PID)"
    else
      echo "  [$SVC] ⚠️  Neustart nicht bestaetigt (PID $NEW_PID) - Service-Status pruefen:"
      systemctl status "$SVC" --no-pager 2>&1 | head -8 || true
    fi
  else
    echo "  [$SVC] ⚠️  Dienst nicht aktiv - wird uebersprungen (einmalig installieren)"
  fi
}

if [ "$1" != "--check" ]; then
  echo ""
  echo "🔄 Starte Dienste neu (kein sudo noetig) ..."
  restart_service zendure-controller-pi
  restart_service zendure-proxy
else
  echo ""
  echo "(--check: kein Neustart)"
fi
echo ""
echo "Fertig."