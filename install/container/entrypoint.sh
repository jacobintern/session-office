#!/bin/zsh
# Starts Session Office inside the container: the settings hooks, then a tmux server
# whose first window is the bridge, and keeps a bridge window open from then on.
# The repository is mounted at /opt/session-office (run.sh).
set -u
repo=/opt/session-office
office="$HOME/.claude/office"
mkdir -p "$office/desks" "$office/inbox" "$office/hook"
cp "$repo/install/office-hook.sh" "$office/office-hook.sh"

# config.json: the page this office syncs to, from OFFICE_URL on the first start
if [ ! -f "$office/config.json" ]; then
  [ -n "${OFFICE_URL:-}" ] || { echo "Set OFFICE_URL (the published page) on the first start."; exit 1; }
  # setupAt null: the page opens its setup on the first visit (Codex starts off: the image has no Codex CLI)
  print -r -- "{\"officeUrl\": \"$OFFICE_URL\", \"bridgeCwd\": \"/work\", \"jira\": null, \"codex\": false, \"newSessionDirs\": [\"/work\"], \"setupAt\": null}" > "$office/config.json"
fi

# the same settings hooks install.sh adds on a Mac
node - "$HOME/.claude/settings.json" "$office/office-hook.sh" <<'JS'
const fs = require('fs')
const [file, script] = process.argv.slice(2)
let s = {}
try { s = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
s.hooks = s.hooks || {}
const ours = h => typeof h.command === 'string' && h.command.includes('office-hook.sh')
for (const ev of ['PermissionRequest', 'Stop']) {
  s.hooks[ev] = (s.hooks[ev] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h)) })).filter(g => g.hooks.length)
  s.hooks[ev].push({ hooks: [{ type: 'command', command: `/bin/zsh "${script}" ${ev === 'Stop' ? 'stop' : 'permission'}`, timeout: ev === 'Stop' ? 5 : 610 }] })
}
fs.mkdirSync(require('path').dirname(file), { recursive: true })
fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n')
JS

bridge='cd /work && CLAUDE_OFFICE_BRIDGE=1 claude --dangerously-skip-permissions'
tmux new-session -d -s office -n bridge "$bridge"
echo "Session Office is up. Attach with: docker exec -it <container> tmux attach"
# a light watchdog: the bridge window comes back if it was closed or the bridge ended
# A bridge started before the first /login has no artifact tools (bridge.json says so): it is
# started again once, after the login.
while sleep 60; do
  tmux has-session -t office 2>/dev/null || tmux new-session -d -s office -n bridge "$bridge"
  if grep -q 'ArtifactData' "$office/bridge.json" 2>/dev/null && [ -f "$HOME/.claude/.credentials.json" ]; then
    rm -f "$office/bridge.json"
    tmux kill-window -t office:bridge 2>/dev/null
    tmux has-session -t office 2>/dev/null || tmux new-session -d -s office -n bridge "$bridge"
  fi
  tmux list-windows -t office -F '#W' | grep -qx bridge || tmux new-window -d -t office -n bridge "$bridge"
done
