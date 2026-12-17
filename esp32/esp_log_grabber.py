#!/usr/bin/env python3
"""esp_log_grabber.py — holt das /log des ESP32-Controllers (Arduino) und
schreibt neue Zeilen mit Zeitstempel + [Script 1]-Praefix in die Tageslogdatei
(stat/shelly_debug_YYMMDD.log) — kompatibel zu analyse.py/bericht.py.

Der ESP liefert einen 60-Zeilen-Ringpuffer unter http://<ESP-IP>/log.
Mit ?since=<seq> gibt es nur neuere Zeilen; der Header X-Log-Seq traegt die
aktuelle Sequenznummer.
"""
import os
import sys
import time
import datetime
import urllib.request

ESP_IP = os.environ.get("ESP_IP", "192.168.1.50")
BASE = "http://%s" % ESP_IP
LOG_DIR = os.environ.get("LOG_DIR", "/opt/zendure/stat")
POLL_S = 1.0


def log_filename():
    return os.path.join(LOG_DIR, "shelly_debug_" + datetime.datetime.now().strftime("%y%m%d") + ".log")


def ts():
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def fetch(since):
    url = "%s/log?since=%d" % (BASE, since)
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            body = r.read().decode("utf-8", "replace")
            seq = int(r.headers.get("X-Log-Seq", "0"))
            return body, seq
    except Exception:
        return None, None


def main():
    os.makedirs(LOG_DIR, exist_ok=True)
    # Beim Start den Rueckstand ueberspringen (keine alten Zeilen mit falschem
    # Zeitstempel schreiben): erst aktuelle Sequenz holen.
    _, seq0 = fetch(2 ** 31)
    last = seq0 if seq0 is not None else 0
    print("[esp_log_grabber] ESP %s -> %s (start seq %d)" % (ESP_IP, log_filename(), last), flush=True)
    while True:
        body, seq = fetch(last)
        if body is None:
            time.sleep(2.0)
            continue
        if seq is not None and seq < last:
            # ESP wurde neu gestartet -> Sequenz faengt wieder bei 1 an
            last = 0
            continue
        if body:
            with open(log_filename(), "a", encoding="utf-8") as f:
                for line in body.splitlines():
                    if not line.strip():
                        continue
                    out = "[%s] [Script 1] %s\n" % (ts(), line)
                    f.write(out)
                    sys.stdout.write(out)
                f.flush()
            sys.stdout.flush()
        if seq is not None:
            last = seq
        time.sleep(POLL_S)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n[esp_log_grabber] beendet")
        sys.exit(0)
