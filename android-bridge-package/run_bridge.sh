#!/usr/bin/env bash
# 24/7 Self-Healing Launcher for Hospital Occupancy Python Bridge (Android Termux / Linux / macOS)
# Supports zero-downtime OTA self-update (exit code 42) with automatic .bak rollback if a new release crashes on boot.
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

OTA_MARKER="$SCRIPT_DIR/.ota_pending"
SCRIPT_PATH="$SCRIPT_DIR/sync_powerbi_relational.py"
BACKUP_PATH="${SCRIPT_PATH}.bak"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bridge watchdog started in $SCRIPT_DIR (log: $LOG_FILE)" | tee -a "$LOG_FILE"

while true; do
  # Rotate log if > 5 MB so phone storage never fills up
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
    mv "$LOG_FILE" "${LOG_FILE}.old"
  fi

  START_TS=$(date +%s)
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting sync_powerbi_relational.py..." >> "$LOG_FILE"
  "$PYTHON_BIN" -u "$SCRIPT_PATH" >> "$LOG_FILE" 2>&1
  EXIT_CODE=$?
  END_TS=$(date +%s)
  UPTIME=$((END_TS - START_TS))

  if [ "$EXIT_CODE" -eq 42 ]; then
    touch "$OTA_MARKER"
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] OTA update applied (exit=42). Restarting in 2s..." >> "$LOG_FILE"
    sleep 2
    continue
  fi

  # Remote .env change auto-rollback: restore previous .env if the bridge crashes right after a push
  ENV_MARKER="$SCRIPT_DIR/.env_pending"
  if [ -f "$ENV_MARKER" ]; then
    if [ "$UPTIME" -lt 30 ] && [ "$EXIT_CODE" -ne 0 ] && [ "$EXIT_CODE" -ne 42 ] && [ -f "$SCRIPT_DIR/.env.bak.1" ]; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] Env startup crash detected (${UPTIME}s, code=$EXIT_CODE). Restoring .env.bak.1!" >> "$LOG_FILE"
      cp "$SCRIPT_DIR/.env.bak.1" "$SCRIPT_DIR/.env"
      rm -f "$ENV_MARKER"
    elif [ "$EXIT_CODE" -ne 42 ]; then
      rm -f "$ENV_MARKER"
    fi
  fi

  if [ -f "$OTA_MARKER" ]; then
    if [ "$UPTIME" -lt 30 ] && [ "$EXIT_CODE" -ne 0 ] && [ -f "$BACKUP_PATH" ]; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] OTA startup crash detected (${UPTIME}s, code=$EXIT_CODE). Rolling back to .bak!" >> "$LOG_FILE"
      cp "$BACKUP_PATH" "$SCRIPT_PATH"
    fi
    rm -f "$OTA_MARKER"
  fi

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bridge exited (code=$EXIT_CODE, uptime=${UPTIME}s). Restarting in 15s..." >> "$LOG_FILE"
  sleep 15
done
