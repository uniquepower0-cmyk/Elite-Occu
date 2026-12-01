ELITE HOSPITAL ANDROID BRIDGE - QUICK COMMANDS
==============================================
1. View live logs:
   tail -f ~/bridge.log
   (Press Ctrl+C to exit log viewer; bridge keeps running.)

2. Check if bridge is running:
   tmux ls

3. Restart bridge:
   tmux kill-session -t bridge && tmux new-session -d -s bridge "$HOME/bridge/run_bridge.sh"

4. Stop bridge:
   tmux kill-session -t bridge

5. Run one manual sync in foreground:
   cd ~/bridge && ./run_bridge.sh --once
