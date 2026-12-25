#!/bin/zsh
# Sets up the local side of Session Office on macOS:
#   ~/.claude/office/            desk cards, inbox, config.json (from the example)
#   bridge-watchdog.sh           keeps one bridge session running in iTerm2
#   a LaunchAgent                runs the watchdog at login and every minute
#   office-hook.sh               settings hooks in ~/.claude/settings.json: permission
#                                dialogs on the page, background work after a turn
# Usage: install.sh [--no-launchd] | --jira | --uninstall | --check
# The optional features are chosen on the page (it opens its setup on the first visit); this asks only for the
# page's URL and, with --jira or when asked, the Jira account, which never goes to the page.
set -e
here=${0:A:h}
office="$HOME/.claude/office"
label="dev.session-office.bridge"
plist="$HOME/Library/LaunchAgents/$label.plist"
settings="$HOME/.claude/settings.json"

# adds (add) or removes (remove) office-hook.sh in settings.json, keeping every other hook
settings_hooks() {
  command -v node >/dev/null || { echo "warning: node not found; add the office-hook.sh hooks to $settings by hand (README)."; return 0; }
  node - "$1" "$settings" "$office/office-hook.sh" <<'JS'
const fs = require('fs')
const [mode, file, script] = process.argv.slice(2)
let s = {}
try { s = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { if (fs.existsSync(file)) { console.error(`${file} is not valid JSON; left it alone.`); process.exit(0) } }
s.hooks = s.hooks || {}
const ours = h => typeof h.command === 'string' && h.command.includes('office-hook.sh')
for (const ev of ['UserPromptSubmit', 'PermissionRequest', 'Stop']) {
  s.hooks[ev] = (s.hooks[ev] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h)) })).filter(g => g.hooks.length)
  // UserPromptSubmit only to remove the title hook of an older version
  if (mode === 'add' && ev === 'PermissionRequest') s.hooks[ev].push({ hooks: [{ type: 'command', command: `/bin/zsh "${script}" permission`, timeout: 610 }] })
  if (mode === 'add' && ev === 'Stop') s.hooks[ev].push({ hooks: [{ type: 'command', command: `/bin/zsh "${script}" stop`, timeout: 5 }] })
  if (!s.hooks[ev].length) delete s.hooks[ev]
}
if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak-session-office')
fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n')
console.log(mode === 'add' ? `Added the Session Office hooks to ${file} (backup: ${file}.bak-session-office).` : `Removed the Session Office hooks from ${file}.`)
JS
}

[ "$1" = "--check" ] && exec /bin/zsh "$here/check.sh"

if [ "$1" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  rm -f "$plist" "$office/bridge-watchdog.sh"
  settings_hooks remove
  rm -f "$office/office-hook.sh"
  echo "Removed the LaunchAgent and watchdog. $office (config, desk cards) is left in place."
  exit 0
fi

[ "$(uname)" = "Darwin" ] || { echo "Session Office's bridge needs macOS (iTerm2 + launchd)."; exit 1; }
command -v claude >/dev/null || echo "warning: 'claude' is not on PATH; the bridge tab will fail to start."
[ -d /Applications/iTerm.app ] || echo "warning: iTerm2 not found in /Applications; the watchdog opens the bridge there."

# asks for the Jira site, email and API token: the token goes to ~/.jira_api_token (mode 600), the rest to config.json
ask_jira() {
  local site email token
  read -r "site?Jira site (e.g. https://yourteam.atlassian.net; empty to skip): " || return 0
  [ -n "$site" ] || { echo "No Jira."; return 0; }
  read -r "email?Jira account email: " || true
  read -rs "token?Jira API token (not shown): " || true; echo
  [ -n "$email" ] && [ -n "$token" ] || { echo "Email or token missing; Jira left as it was."; return 0; }
  ( umask 077; print -rn -- "$token" > "$HOME/.jira_api_token" )
  node - "$office/config.json" "${site%/}" "$email" <<'JS'
const fs = require('fs'), [file, site, email] = process.argv.slice(2)
const c = JSON.parse(fs.readFileSync(file, 'utf8')); c.jira = { site, email }
fs.writeFileSync(file, JSON.stringify(c, null, 2) + '\n')
JS
  echo "Jira set: $site as $email (token in ~/.jira_api_token)."
}

mkdir -p "$office/desks" "$office/inbox" "$office/hook"
if [ "$1" = "--jira" ]; then
  [ -f "$office/config.json" ] || { echo "Run install.sh first."; exit 1; }
  ask_jira; exit 0
fi
if [ ! -f "$office/config.json" ]; then
  command -v node >/dev/null || { echo "install.sh needs node to write $office/config.json; install Node.js and run it again."; exit 1; }
  url=${OFFICE_URL:-}
  if [ -z "$url" ] && [ -t 0 ]; then
    echo "Paste the URL of the page you published (README, step 3), or leave it empty to fill in later:"
    read -r "url?Page URL: " || true
  fi
  # setupAt null: the page opens its setup on the first visit, to pick the optional features
  node -e 'const [f, url] = process.argv.slice(1); require("fs").writeFileSync(f, JSON.stringify({ officeUrl: url, bridgeCwd: "~", jira: null, newSessionDirs: ["~"], setupAt: null }, null, 2) + "\n")' "$office/config.json" "${url:-https://claude.ai/artifact/<your-artifact-id>}"
  chmod 600 "$office/config.json"
  echo "Wrote $office/config.json."
  [ -n "$url" ] || echo "Set officeUrl in it once the page is published."
  # Jira is not asked here: the page's work list needs none; `install.sh --jira` connects it for ticket links and imports
  echo "The optional features (Codex, tutor, analyst, city, folders) are chosen on the page: it asks on your first visit."
  echo "To link the work list's tickets to Jira and import tickets from it: install/install.sh --jira"
else
  echo "Kept the existing $office/config.json."
fi

cp "$here/bridge-watchdog.sh" "$office/bridge-watchdog.sh"
chmod +x "$office/bridge-watchdog.sh"
cp "$here/office-hook.sh" "$office/office-hook.sh"
chmod +x "$office/office-hook.sh"
settings_hooks add

check() { echo; echo "Checking the setup (run install.sh --check again any time):"; echo "(On a first install the Bridge checks fail until the watchdog has opened the bridge tab and you have answered its prompts — README, step 5.)"; /bin/zsh "$here/check.sh" || true; }
[ "$1" = "--no-launchd" ] && { echo "Skipped the LaunchAgent (--no-launchd)."; check; exit 0; }
mkdir -p "${plist:h}"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>$office/bridge-watchdog.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$office/bridge-watchdog.log</string>
  <key>StandardErrorPath</key><string>$office/bridge-watchdog.log</string>
</dict>
</plist>
PLIST
# an older setup's LaunchAgent (any other plist running the watchdog) would open a second bridge
for old in "$HOME/Library/LaunchAgents/"*.plist(N); do
  [ "$old" = "$plist" ] && continue
  grep -q bridge-watchdog "$old" 2>/dev/null || continue
  launchctl bootout "gui/$(id -u)/${${old:t}%.plist}" 2>/dev/null || true
  mkdir -p "$HOME/.Trash" && mv "$old" "$HOME/.Trash/"
  echo "Removed the older LaunchAgent ${old:t} (moved to the Trash)."
done
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "LaunchAgent $label loaded; the watchdog opens a bridge tab within a minute."
check
