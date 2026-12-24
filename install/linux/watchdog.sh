#!/usr/bin/env zsh
# Session Office straight on Linux or WSL: keeps the tmux session "office" with a bridge window. Run by cron every
# minute (install/linux/install.sh puts it in the crontab). The sessions the bridge opens are windows of the same
# tmux session, and get the mod from its environment.
office="$HOME/.claude/office"
[ -f "$office/config.json" ] || exit 0
# cron's PATH is short: the one install.sh saw, where claude and node were found
[ -f "$office/linux.env" ] && source "$office/linux.env"
cwd=$(node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log((c.bridgeCwd || "~").replace(/^~/, process.env.HOME))' "$office/config.json") || exit 1
bridge="cd ${(q)cwd} && CLAUDE_OFFICE_BRIDGE=1 claude --dangerously-skip-permissions"
envs=(-e CLAUDE_CODE_PLUGIN_DIRS="$office/live-mod" -e CLAUDE_OFFICE_TERMINAL=tmux)
if ! tmux has-session -t office 2>/dev/null; then
  tmux new-session -d -s office "${envs[@]}" -n bridge "$bridge" && echo "$(date '+%F %T') started the office and its bridge"
elif ! tmux list-windows -t office -F '#W' | grep -qx bridge; then
  tmux new-window -d -t office "${envs[@]}" -n bridge "$bridge" && echo "$(date '+%F %T') started the bridge"
fi
