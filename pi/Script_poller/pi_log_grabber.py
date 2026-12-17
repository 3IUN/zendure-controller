#!/usr/bin/env python3
"""pi_log_grabber.py — Ersatz fuer shelly_log_grabber auf dem Pi-Dienst.
Die Debug-Logs des Reglers/Watchdogs laufen jetzt unter dem systemd-Dienst
zendure-controller-pi (journald) statt auf der Shelly. Dieser Grabber streamt
deren Journal-Ausgabe in dieselbe Log-Datei wie vorher (stat/shelly_debug.log).
"""
import subprocess, sys, time, os, datetime

LOG_FILE = "/opt/zendure/stat/shelly_debug.log"


def log_filename():
    """Taeglich rotierende Logdatei: shelly_debug_YYMMDD.log (wie der alte
    shelly_log_grabber mit daily_log_rotation). analyse.py erwartet Tagesdateien
    nach Muster shelly_debug_*.log — ohne Rotation findet der Bericht keine
    abgeschlossenen Tage."""
    return os.path.join(
        os.path.dirname(LOG_FILE),
        "shelly_debug_" + datetime.datetime.now().strftime("%y%m%d") + ".log"
    )

def _open_current():
    return open(log_filename(), "a", encoding="utf-8")

def ts():
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")

def main():
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
    print(f"[pi_log_grabber] streamt journald (zendure-controller-pi) -> {log_filename()}")
    # Journal ab jetzt folgen (-f), nur die Dienstzeilen
    proc = subprocess.Popen(
        ["journalctl", "-u", "zendure-controller-pi", "-f", "-o", "cat", "--no-pager"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1
    )
    f = _open_current()
    try:
        for line in proc.stdout:
            line = line.rstrip("\n")
            if not line.strip():
                continue
            # Tageswechsel: alte Datei schliessen, neue Taegliche oeffnen
            if os.path.basename(f.name) != os.path.basename(log_filename()):
                f.close()
                f = _open_current()
            out = f"[{ts()}] [Script 1] {line}\n"
            f.write(out)
            f.flush()
            # auch auf stdout spiegeln
            sys.stdout.write(out); sys.stdout.flush()
    finally:
        f.close()

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n[pi_log_grabber] beendet")
        sys.exit(0)