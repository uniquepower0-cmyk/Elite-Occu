#!/usr/bin/env bash
# 24/7 Self-Healing Launcher for Hospital Occupancy Python Bridge (Android Termux / Linux / macOS)
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_FILE="${BRIDGE_LOG_FILE:-$HOME/bridge.log}"
PYTHON_BIN="${PYTHON_BIN:-python}"

if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  PYTHON_BIN="python3"
fi

# Keep Android CPU awake when screen turns off (Termux)
if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
fi

cd "$SCRIPT_DIR" || exit 1

# Convenience: if Android transferred .env.txt or env.txt instead of .env, copy it to .env
if [ ! -f "$SCRIPT_DIR/.env" ]; then
  if [ -f "$SCRIPT_DIR/.env.txt" ]; then
    cp "$SCRIPT_DIR/.env.txt" "$SCRIPT_DIR/.env"
  elif [ -f "$SCRIPT_DIR/env.txt" ]; then
    cp "$SCRIPT_DIR/env.txt" "$SCRIPT_DIR/.env"
  fi
fi

# If invoked with --once, run a single forced sync cycle directly in the foreground
if [ "${1:-}" = "--once" ]; then
  exec "$PYTHON_BIN" -u "$SCRIPT_DIR/sync_powerbi_relational.py" --once --force
fi

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bridge watchdog started in $SCRIPT_DIR (log: $LOG_FILE)" | tee -a "$LOG_FILE"

while true; do
  # Rotate log if > 5 MB so phone storage never fills up
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
    mv "$LOG_FILE" "${LOG_FILE}.old"
  fi

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting sync_powerbi_relational.py..." >> "$LOG_FILE"
  "$PYTHON_BIN" -u "$SCRIPT_DIR/sync_powerbi_relational.py" >> "$LOG_FILE" 2>&1
  EXIT_CODE=$?
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bridge exited (code=$EXIT_CODE). Restarting in 15s..." >> "$LOG_FILE"
  sleep 15
done
