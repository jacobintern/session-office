#!/bin/bash
# Sets up the logins and the Jira connection of a running Session Office container, any time, with no restart:
#   docker exec -it <container> office-setup          all three, in order
#   docker exec -it <container> office-setup jira     only Jira (or codex, or claude)
# run.sh runs it once on the first start. The bridge reads config.json again when it changes, so a new Jira
# connection or Codex on/off reaches the page within a minute; logins apply to the next session that starts.
set -u
office="$HOME/.claude/office"
config="$office/config.json"
token_file="$HOME/.jira_api_token"

ask() { local reply; read -r -p "$1 " reply; printf '%s' "$reply"; }
yes_no() { case $(ask "$1 [y/N]") in [yY]*) return 0 ;; *) return 1 ;; esac; }
# config.json: one field set from JSON (node is in the image)
set_config() {
  node -e 'const fs = require("fs"); const [f, k, v] = process.argv.slice(1); const c = JSON.parse(fs.readFileSync(f, "utf8")); c[k] = JSON.parse(v); fs.writeFileSync(f + ".tmp", JSON.stringify(c, null, 2) + "\n"); fs.renameSync(f + ".tmp", f)' "$config" "$1" "$2"
}
get_config() { node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = c[process.argv[2]]; process.stdout.write(v == null ? "" : typeof v === "string" ? v : JSON.stringify(v))' "$config" "$1" 2>/dev/null; }

setup_claude() {
  echo "== Claude"
  if [ -s "$HOME/.claude/.credentials.json" ]; then echo "Logged in."; return; fi
  echo "Not logged in: the bridge and the sessions cannot start until you are."
  # in the bridge's folder and mode, so the folder trust and the bypass-permissions question are answered here too,
  # and the bridge starts with nothing left to ask
  local first; first=$(printf '%s\n' "${OFFICE_FOLDERS:-$HOME}" | head -1)
  if yes_no "Log in now? (Claude Code opens in $first: answer its questions, log in, then type /exit)"; then
    (cd "$first" && CLAUDE_OFFICE_OFF=1 claude --dangerously-skip-permissions)
    if [ -s "$HOME/.claude/.credentials.json" ]; then echo "Logged in; the bridge restarts on its own within a minute."
    else echo "Still not logged in: run office-setup claude again."; fi
  fi
}

setup_jira() {
  echo "== Jira (the page's list of your tickets; sessions read Jira with the token too)"
  local site email token
  site=$(get_config jira | node -e 'let s = ""; process.stdin.on("data", d => s += d).on("end", () => { try { process.stdout.write(JSON.parse(s).site || "") } catch {} })')
  if [ -n "$site" ]; then echo "Now: $site"; else echo "Now: not connected."; fi
  yes_no "Set it up (or change it)?" || return 0
  site=$(ask "Jira site (e.g. https://yourcompany.atlassian.net, empty to disconnect):")
  if [ -z "$site" ]; then set_config jira null && echo "Jira disconnected."; return; fi
  site=${site%/}
  email=$(ask "Jira account email:")
  if [ -e "$token_file" ] && [ ! -w "$token_file" ]; then
    # mounted read-only from your computer (mounts): it is changed there, not here
    echo "The API token comes from $token_file on your computer (read-only here): kept as it is."
  else
    read -r -s -p "Jira API token (input hidden; empty keeps the current one): " token; echo
    if [ -n "$token" ]; then
      # a read-only mount can show write permission: the write itself tells
      if ( umask 077; printf '%s' "$token" > "$token_file" ) 2>/dev/null && chmod 600 "$token_file"; then
        echo "Token saved in $token_file (only you can read it)."
      else
        echo "Could not write $token_file (mounted read-only from your computer?): change it there. Jira is left as it was."
        return 1
      fi
    fi
  fi
  [ -s "$token_file" ] || echo "No token yet: Jira stays empty on the page until $token_file holds one."
  set_config jira "$(node -e 'process.stdout.write(JSON.stringify({ site: process.argv[1], email: process.argv[2] }))' "$site" "$email")"
  echo "Jira set: $site as $email. The page shows it within a minute."
}

setup_codex() {
  echo "== Codex (the page's Codex secretary and asking Codex from the page)"
  if ! command -v codex >/dev/null; then
    echo "The Codex CLI is not in this image: add it in your own Dockerfile (see install/container/examples) to use it."
    set_config codex false; return
  fi
  if codex login status >/dev/null 2>&1; then
    echo "Logged in ($(codex login status 2>&1 | head -1))."
    if [ "$(get_config codex)" = false ] && yes_no "Codex is off for this office: turn it on?"; then set_config codex true; echo "Codex on."; fi
    return
  fi
  echo "Not logged in."
  if yes_no "Log in now? (a link and a code: open the link in any browser, on a phone too, and enter the code)"; then
    codex login --device-auth
    if codex login status >/dev/null 2>&1; then set_config codex true; echo "Codex logged in and on."; return; fi
  fi
  set_config codex false; echo "Codex is off for this office: run office-setup codex to set it up later."
}

[ -f "$config" ] || { echo "No $config yet: is this the Session Office container, and has it finished starting?"; exit 1; }
case ${1:-all} in
  claude) setup_claude ;;
  jira) setup_jira ;;
  codex) setup_codex ;;
  # the first start: only the login here; the rest (folders, Codex, Jira, rules and skills from another computer) is
  # done on the page with the setup helper, a desk the bridge opens once it is up (2026-12-23)
  all) setup_claude
    echo
    echo "The rest of the setup (folders, Codex, Jira, your rules and skills from another computer) is done on the page:"
    echo "once the bridge is up, a desk called 設定小幫手 / Setup helper walks in. Open it and answer its questions."
    echo "Any time later: office-setup jira, office-setup codex, office-setup claude" ;;
  *) echo "Usage: office-setup [claude|jira|codex]"; exit 2 ;;
esac
touch "$office/setup-ran"
