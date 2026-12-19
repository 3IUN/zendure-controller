#!/data/data/com.termux/files/usr/bin/bash
# Startet die Surfer-Suite + den Node-Controller in tmux-Sessions (idempotent).
#
#   ZENDURE_BASE=/pfad/zur/suite      (Standard: ~/zendure)      -> Python-Seite
#   CTRL_DIR=/pfad/zum/controller     (Standard: ~/zendure-controller) -> Node
#   ZDMC_PORT=8080                    (Port 80 geht in Termux ohne root nicht)
#
#   ctrl      -> node main.js (Controller + Watchdog + /script/1/*-API)
#   dashboard -> zendure_proxy.py (Port 8000, dauerhaft)
#   poller    -> shelly_log_grabber.py (Dauer-Poller)
#   analyse   -> analyse.py (Einmal-Lauf, danach Shell offen)

ZENDURE_BASE="${ZENDURE_BASE:-$HOME/zendure}"
CTRL_DIR="${CTRL_DIR:-$HOME/zendure-controller}"
PORT="${ZDMC_PORT:-8080}"

PROXY="$ZENDURE_BASE/zendash_watch_API_ZenSDK/zendure_proxy.py"
POLLER="$ZENDURE_BASE/Script_poller/shelly_log_grabber.py"
ANALYSE="$ZENDURE_BASE/stat/auswertung/analyse.py"

PY=$(command -v python3 || command -v python)
NODE=$(command -v node)

# Controller + Watchdog (Node)
if [ -n "$NODE" ] && [ -f "$CTRL_DIR/main.js" ]; then
  tmux has-session -t ctrl 2>/dev/null || \
    tmux new -d -s ctrl "bash -c 'cd $CTRL_DIR && ZDMC_PORT=$PORT ZDMC_RPC_TOKEN=\${ZDMC_RPC_TOKEN:-} ZDMC_BIND_HOST=\${ZDMC_BIND_HOST:-127.0.0.1} node main.js; exec bash'"
else
  echo "ctrl übersprungen (node oder $CTRL_DIR/main.js fehlt)"
fi

# Suite (Python)
if [ -n "$PY" ] && [ -f "$PROXY" ]; then
  tmux has-session -t dashboard 2>/dev/null || \
    tmux new -d -s dashboard "$PY $PROXY"
  tmux has-session -t poller 2>/dev/null || \
    tmux new -d -s poller "$PY $POLLER"
  tmux has-session -t analyse 2>/dev/null || \
    tmux new -d -s analyse "bash -c '$PY $ANALYSE; exec bash'"
else
  echo "Suite übersprungen (python3 oder $PROXY fehlt)"
fi

tmux ls
