#!/usr/bin/env zsh
# Session Office straight on Linux or WSL, with no container: the sessions run in tmux windows on this machine and
# see everything you see here (your files, your tools, your logins). The container edition (install/container/run.sh)
# keeps them apart from this machine instead.
#   install/linux/install.sh <page URL> [project folder ...]   first install; later runs change the page or folders
#   install/linux/install.sh                                   puts a new version of the mod live
#   install/linux/install.sh --uninstall
# Needs claude, tmux 3.2 or later, node and zsh (sudo apt install tmux zsh; Node.js and Claude Code
# from their own install pages).
[ -n "$ZSH_VERSION" ] || exec zsh "$0" "$@"
set -e
repo=${0:A:h:h:h}
office="$HOME/.claude/office"
settings="$HOME/.claude/settings.json"
mark='# session-office watchdog'

# adds (add) or removes (remove) office-hook.sh in settings.json, keeping every other hook
settings_hooks() {
  node - "$1" "$settings" "$office/office-hook.sh" <<'JS'
const fs = require('fs')
const [mode, file, script] = process.argv.slice(2)
let s = {}
try { s = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { if (fs.existsSync(file)) { console.error(`${file} is not valid JSON; left it alone.`); process.exit(0) } }
s.hooks = s.hooks || {}
const ours = h => typeof h.command === 'string' && h.command.includes('office-hook.sh')
for (const ev of ['PermissionRequest', 'Stop']) {
  s.hooks[ev] = (s.hooks[ev] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h)) })).filter(g => g.hooks.length)
  if (mode === 'add') s.hooks[ev].push({ hooks: [{ type: 'command', command: `/bin/zsh "${script}" ${ev === 'Stop' ? 'stop' : 'permission'}`, timeout: ev === 'Stop' ? 5 : 610 }] })
  if (!s.hooks[ev].length) delete s.hooks[ev]
}
fs.mkdirSync(require('path').dirname(file), { recursive: true })
if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak-session-office')
fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n')
JS
}

if [ "${1:-}" = "--uninstall" ]; then
  if command -v crontab >/dev/null; then crontab -l 2>/dev/null | grep -vF "$mark" | crontab - || true; fi
  tmux kill-session -t office 2>/dev/null || true
  settings_hooks remove
  rm -f "$office/office-hook.sh" "$office/linux-watchdog.sh" "$office/linux.env"
  echo "Removed the watchdog, the office's tmux session and its hooks. $office (config, desk cards) is left in place."
  exit 0
fi

missing=()
for c in claude tmux node; do command -v $c >/dev/null || missing+=$c; done
[ ${#missing} -eq 0 ] || { echo "Missing: ${missing[*]}. Install them and run this again (tmux: sudo apt install tmux)."; exit 1; }
tv=$(tmux -V | grep -oE '[0-9]+\.[0-9]+' | head -1)
[ "$(printf '%s\n' 3.2 "$tv" | sort -V | head -1)" = 3.2 ] || { echo "tmux $tv is too old: 3.2 or later is needed (the office's windows get the mod through tmux new-window -e)."; exit 1; }

url=${1:-}
[ $# -gt 0 ] && shift
folders=()
for f in "$@"; do [ -d "$f" ] || { echo "Not a folder: $f"; exit 1; }; folders+=${f:A}; done
mkdir -p "$office/desks" "$office/inbox" "$office/hook"
if [ ! -f "$office/config.json" ]; then
  [ -n "$url" ] || { echo "First install: give the URL of the page you published (README, step 3): install.sh <page URL> [project folder ...]"; exit 1; }
  [ ${#folders} -gt 0 ] || folders=($HOME)
  # setupAt null: the page opens its setup on the first visit
  node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ officeUrl: process.argv[2], jira: null, codex: process.argv[3] === "1", setupAt: null }, null, 2) + "\n")' \
    "$office/config.json" "$url" "$(command -v codex >/dev/null && echo 1 || echo 0)"
  chmod 600 "$office/config.json"
fi
# the page and folders given this time; none given keeps the ones set before
node -e '
const fs = require("fs"), [file, url, ...dirs] = process.argv.slice(1)
const c = JSON.parse(fs.readFileSync(file, "utf8"))
if (url) c.officeUrl = url
if (dirs.length) { c.bridgeCwd = dirs[0]; c.newSessionDirs = dirs }
fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n")
' "$office/config.json" "$url" "${folders[@]}"

cp "$repo/install/office-hook.sh" "$office/office-hook.sh"
cp "$repo/install/linux/watchdog.sh" "$office/linux-watchdog.sh"
chmod +x "$office/office-hook.sh" "$office/linux-watchdog.sh"
settings_hooks add
# the mod from a copy, not from this repository: saving a file here would reload every session, half-done edits too
if ! out=$(claude plugin validate "$repo/mod" 2>&1); then print -r -- "$out" | grep -E '❯|✘' >&2; echo "The mod would not load; nothing installed." >&2; exit 1; fi
rm -rf "$office/live-mod.new" && cp -R "$repo/mod" "$office/live-mod.new" && rm -rf "$office/live-mod" && mv "$office/live-mod.new" "$office/live-mod"
print -r -- "export PATH=${(q)PATH}" > "$office/linux.env"
if command -v crontab >/dev/null; then
  ( crontab -l 2>/dev/null | grep -vF "$mark"; echo "* * * * * /usr/bin/env zsh $office/linux-watchdog.sh >>$office/bridge-watchdog.log 2>&1 $mark" ) | crontab -
  pgrep -x cron >/dev/null || pgrep -x crond >/dev/null || echo "warning: cron is not running, so nothing brings the bridge back. On WSL: sudo service cron start (or turn systemd on in /etc/wsl.conf)."
else
  echo "warning: no cron here (sudo apt install cron), so nothing brings the bridge back if it ends: run $office/linux-watchdog.sh again then."
fi

# the first login, and bypass mode accepted once: the bridge cannot answer either for itself
if [ ! -f "$HOME/.claude/.credentials.json" ] || ! grep -q '"skipDangerousModePermissionPrompt": *true' "$settings" 2>/dev/null; then
  first=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).bridgeCwd || process.env.HOME)' "$office/config.json")
  if [ -t 0 ] && [ -t 1 ]; then
    echo "Claude Code opens now: log in, accept bypass permissions mode when it asks, then type /exit."
    (cd "$first" && CLAUDE_OFFICE_OFF=1 claude --dangerously-skip-permissions) || true
  else
    echo "Not logged in yet. In a terminal, run: cd ${(q)first} && CLAUDE_OFFICE_OFF=1 claude --dangerously-skip-permissions"
    echo "(log in, accept bypass permissions mode, /exit), then: tmux kill-window -t office:bridge, and the watchdog starts it again."
  fi
fi
tmux kill-window -t office:bridge 2>/dev/null || true
zsh "$office/linux-watchdog.sh"
echo "Session Office is up. Open the page; to see the sessions here: tmux attach -t office"
