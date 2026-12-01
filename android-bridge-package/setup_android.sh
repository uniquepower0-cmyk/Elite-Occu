#!/data/data/com.termux/files/usr/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="$HOME/bridge"

echo "=========================================="
echo " Elite Hospital Android Bridge Installer"
echo "=========================================="

echo "[1/5] Updating Termux & installing prebuilt packages..."
pkg update -y
pkg install -y tur-repo ca-certificates
pkg install -y python tmux openssh python-numpy python-pandas python-cryptography

echo "[2/5] Installing Python dependencies (openpyxl, requests-ntlm, tzdata, certifi)..."
pip install --no-deps requests-ntlm
pip install -U requests urllib3 openpyxl schedule pyspnego tzdata certifi

echo "[3/5] Installing bridge files into $TARGET_DIR..."
mkdir -p "$TARGET_DIR"
cp "$SCRIPT_DIR/sync_powerbi_relational.py" "$TARGET_DIR/"
cp "$SCRIPT_DIR/run_bridge.sh" "$TARGET_DIR/"
if [ -f "$SCRIPT_DIR/.env" ]; then
  cp "$SCRIPT_DIR/.env" "$TARGET_DIR/.env"
elif [ -f "$SCRIPT_DIR/env.txt" ]; then
  cp "$SCRIPT_DIR/env.txt" "$TARGET_DIR/.env"
fi
chmod +x "$TARGET_DIR/run_bridge.sh"

echo "[4/5] Configuring Termux:Boot auto-start on phone reboot..."
mkdir -p "$HOME/.termux/boot"
cat <<'BOOTEOF' > "$HOME/.termux/boot/start-bridge.sh"
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
sshd 2>/dev/null || true
sleep 15
tmux has-session -t bridge 2>/dev/null || tmux new-session -d -s bridge "$HOME/bridge/run_bridge.sh"
BOOTEOF
chmod +x "$HOME/.termux/boot/start-bridge.sh"

echo "[5/5] Running sanity check (imports + Cairo timezone + SSL)..."
python -c "import pandas, openpyxl, requests, requests_ntlm, schedule, zoneinfo, certifi; print('Imports OK | TZ:', zoneinfo.ZoneInfo('Africa/Cairo'))"

echo ""
echo "Setup complete! Testing one sync cycle now..."
cd "$TARGET_DIR"
./run_bridge.sh --once

echo ""
echo "Starting 24/7 background bridge in tmux session 'bridge'..."
tmux kill-session -t bridge 2>/dev/null || true
tmux new-session -d -s bridge "$TARGET_DIR/run_bridge.sh"

echo "=========================================="
echo " ALL DONE! Bridge is running 24/7."
echo " View live logs:  tail -f ~/bridge.log"
echo " Check status:    tmux ls"
echo "=========================================="
