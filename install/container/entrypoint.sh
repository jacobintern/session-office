#!/bin/zsh
# Starts Session Office inside the container: the settings hooks, then a tmux server
# whose first window is the bridge, and keeps a bridge window open from then on.
# The repository is mounted at /opt/session-office (run.sh).
set -u
repo=/opt/session-office
office="$HOME/.claude/office"
mkdir -p "$office/desks" "$office/inbox" "$office/hook"
cp "$repo/install/office-hook.sh" "$office/office-hook.sh"

# the project folders run.sh mounted, at the paths they have on the host (OFFICE_FOLDERS, one per line)
folders=(${(f)${OFFICE_FOLDERS:-$PWD}})
first=$folders[1]
# config.json: the page this office syncs to, from OFFICE_URL (needed on the first start, and moves it on a later one); the folders new sessions are offered
# and the bridge starts in follow what run.sh mounted, at every start (the page cannot offer a folder not mounted)
if [ ! -f "$office/config.json" ]; then
  [ -n "${OFFICE_URL:-}" ] || { echo "Set OFFICE_URL (the published page) on the first start."; exit 1; }
  # setupAt null: the page opens its setup on the first visit (Codex on only when your own Dockerfile added its CLI)
  print -r -- "{\"officeUrl\": \"$OFFICE_URL\", \"jira\": null, \"codex\": $(command -v codex >/dev/null && echo true || echo false), \"setupAt\": null}" > "$office/config.json"
fi
node -e '
const fs = require("fs"), [file, ...dirs] = process.argv.slice(1)
const c = JSON.parse(fs.readFileSync(file, "utf8"))
c.bridgeCwd = dirs[0]; c.newSessionDirs = dirs
// a page URL given again (run.sh <URL> on a later start) moves the office to that page
if (process.env.OFFICE_URL) c.officeUrl = process.env.OFFICE_URL
fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n")
' "$office/config.json" "${folders[@]}"

# settings.json: the host's (run.sh mounts it read-only at /opt/host-claude), with the same office hooks install.sh adds
# on a Mac; without it, the container's own
node - "$HOME/.claude/settings.json" "$office/office-hook.sh" /opt/host-claude/settings.json <<'JS'
const fs = require('fs')
const [file, script, host] = process.argv.slice(2)
let s = {}
try { s = JSON.parse(fs.readFileSync(fs.existsSync(host) ? host : file, 'utf8')) } catch {}
s.hooks = s.hooks || {}
const ours = h => typeof h.command === 'string' && h.command.includes('office-hook.sh')
for (const ev of ['PermissionRequest', 'Stop']) {
  s.hooks[ev] = (s.hooks[ev] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h)) })).filter(g => g.hooks.length)
  s.hooks[ev].push({ hooks: [{ type: 'command', command: `/bin/zsh "${script}" ${ev === 'Stop' ? 'stop' : 'permission'}`, timeout: ev === 'Stop' ? 5 : 610 }] })
}
fs.mkdirSync(require('path').dirname(file), { recursive: true })
fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n')
JS

# scheduled jobs (~/.config/session-office/crontab on the host, read every minute)
office-cron >>"$office/cron.log" 2>&1 &

# git through glab's and gh's logins (2026-12-24, the first install's feedback: glab was logged in, git clone still asked
# for a password, and submodules with git@ addresses failed): for each host they are logged in to, git asks them for
# the password, and with no private key in ~/.ssh a git@host: address goes over HTTPS instead. Kept in a file of the
# office's own (GIT_CONFIG_SYSTEM), never in your ~/.gitconfig; written again every minute, for a login made later.
# (run.sh sets it for the whole container, docker exec shells too)
export GIT_CONFIG_SYSTEM="${GIT_CONFIG_SYSTEM:-$office/gitconfig}"
git_logins() {
  local out='' h key=''
  local keys=("$HOME"/.ssh/id_*(N)); (( $#keys )) && key=1
  if command -v glab >/dev/null && [ -f "$HOME/.config/glab-cli/config.yml" ]; then
    for h in $(awk '/^hosts:/ {on=1; next} on && /^[^ ]/ {on=0} on && /^    [^ #][^ ]*:$/ {sub(/^ +/, ""); sub(/:$/, ""); print}' "$HOME/.config/glab-cli/config.yml"); do
      out+="[credential \"https://$h\"]\n\thelper = !glab auth git-credential\n"
      [ -n "$key" ] || out+="[url \"https://$h/\"]\n\tinsteadOf = git@$h:\n\tinsteadOf = ssh://git@$h/\n"
    done
  fi
  if command -v gh >/dev/null && [ -f "$HOME/.config/gh/hosts.yml" ]; then
    for h in $(awk '/^[^ #][^ ]*:$/ {sub(/:$/, ""); print}' "$HOME/.config/gh/hosts.yml"); do
      out+="[credential \"https://$h\"]\n\thelper = !gh auth git-credential\n"
      [ -n "$key" ] || out+="[url \"https://$h/\"]\n\tinsteadOf = git@$h:\n\tinsteadOf = ssh://git@$h/\n"
    done
  fi
  local now; now=$(print -n -- "$out")
  [ "$now" = "$(cat "$GIT_CONFIG_SYSTEM" 2>/dev/null)" ] || print -rn -- "$now" > "$GIT_CONFIG_SYSTEM"
}
git_logins

bridge="cd ${(q)first} && CLAUDE_OFFICE_BRIDGE=1 claude --dangerously-skip-permissions"
tmux new-session -d -s office -n bridge "$bridge"
# a bridge started with no login yet waits on Claude Code's first-run screens (theme, login) and stays there after
# office-setup logs in elsewhere (2026-12-16, on a new Linux host): it is started again once the login is there
[ -f "$HOME/.claude/.credentials.json" ] || touch "$office/bridge-before-login"
echo "Session Office is up. Attach with: docker exec -it <container> tmux attach"
# a light watchdog: the bridge window comes back if it was closed or the bridge ended
# A bridge started before the first login (the marker above, or bridge.json saying it has no artifact tools) is
# started again once, after the login.
while sleep 60; do
  git_logins
  tmux has-session -t office 2>/dev/null || tmux new-session -d -s office -n bridge "$bridge"
  # once the login is done and bypass mode accepted: the login writes the credentials before Claude Code asks about
  # bypass mode, so a bridge started then asks it again and waits there; the answer lands in settings.json, or
  # office-setup has ended. Not waiting for the login session's /exit: people left it open and the page said the
  # bridge was not connected (2026-12-23, on a new Linux host)
  if [ -f "$HOME/.claude/.credentials.json" ] && { grep -q '"skipDangerousModePermissionPrompt": *true' "$HOME/.claude/settings.json" 2>/dev/null || ! pgrep -f /usr/local/bin/office-setup >/dev/null; } && { [ -f "$office/bridge-before-login" ] || grep -q 'ArtifactData' "$office/bridge.json" 2>/dev/null; }; then
    rm -f "$office/bridge.json" "$office/bridge-before-login"
    tmux kill-window -t office:bridge 2>/dev/null
    tmux has-session -t office 2>/dev/null || tmux new-session -d -s office -n bridge "$bridge"
  fi
  tmux list-windows -t office -F '#W' | grep -qx bridge || tmux new-window -d -t office -n bridge "$bridge"
  pgrep -f /usr/local/bin/office-cron >/dev/null || { office-cron >>"$office/cron.log" 2>&1 & }
done
