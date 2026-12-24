#!/usr/bin/env bash
# The whole first install, in this terminal, on the computer the office runs on (macOS, Linux, or WSL):
#
#   git clone https://github.com/jacobintern/session-office.git && cd session-office && install/setup.sh
#
# 1. Checks Claude Code is installed, and logs you in to it here if you are not.
# 2. Copies the default characters (page/default-chars, drawn by install/default-sprites.mjs) into page/chars when
#    there are none (install/build-sprites.mjs makes nicer ones from Pipoya's pack).
# 3. Opens a Claude Code session, the setup helper, which publishes your page and asks which edition, folders and
#    tools you want (install/setup-helper.md). It writes the answers to $conf/setup-plan and you type /exit.
# 4. Runs the installer that plan names, here, where anything it asks (the bypass-permissions question, Jira's
#    token) is typed by you and never passes through the helper.
# Run it again any time: a plan already written skips step 3 (delete $conf/setup-plan to be asked again).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
conf=${OFFICE_CONFIG_DIR:-$HOME/.config/session-office}
plan="$conf/setup-plan"
say() { printf '\n== %s\n' "$*"; }

say "Claude Code"
if ! command -v claude >/dev/null; then
  echo "Claude Code is not installed. Install it (https://claude.com/claude-code), open a new terminal, and run this again."
  exit 1
fi
claude --version
if ! claude auth status >/dev/null 2>&1; then
  echo "Not logged in: log in now (a browser opens; on a computer with no browser, follow the link it prints)."
  claude auth login
  claude auth status >/dev/null 2>&1 || { echo "Still not logged in: run this again once you are."; exit 1; }
fi
echo "Logged in."

say "Characters"
# Pipoya's pack makes the nicer ones but may not be shipped here: built from your own download when there is one
# (2026-12-24: the user wanted them there from the start, not offered later)
pack=$(ls -t "$HOME"/Downloads/*[Pp][Ii][Pp][Oo][Yy][Aa]*.zip 2>/dev/null | head -1 || true)
if ls "$repo/page/chars/"*.png >/dev/null 2>&1; then echo "page/chars has characters already: kept."
elif [ -n "$pack" ] && command -v node >/dev/null && node "$here/build-sprites.mjs" "$pack" "$repo/page/chars"; then
  echo "Built the characters from Pipoya's pack ($pack)."
else
  mkdir -p "$repo/page/chars" && cp "$repo/page/default-chars/"*.png "$repo/page/chars/"
  echo "The default characters are in page/chars; the setup helper can bring in nicer ones."
fi

mkdir -p "$conf"
if [ ! -s "$plan" ]; then
  say "Setup helper"
  echo "A Claude Code session opens to publish your page and ask a few questions."
  echo "When it says it is done, type /exit and this script carries on."
  read -r -p "Press Enter to open it. " _ || true
  (cd "$repo" && CLAUDE_OFFICE_OFF=1 OFFICE_CONFIG_DIR="$conf" claude "Read install/setup-helper.md and take me through the setup as it says. The plan file is $plan.")
  [ -s "$plan" ] || { echo "No plan was written to $plan: run install/setup.sh again to pick up where it stopped."; exit 1; }
fi

# the plan: KEY=value lines the helper wrote (EDITION, URL, FOLDERS, TOOLS, JIRA)
EDITION='' URL='' FOLDERS='' TOOLS='' JIRA=''
while IFS='=' read -r k v; do
  case $k in EDITION|URL|FOLDERS|TOOLS|JIRA) printf -v "$k" '%s' "$v" ;; esac
done < "$plan"
case $URL in https://claude.ai/*) ;; *) echo "The plan has no page URL (URL=https://claude.ai/...): fix $plan or delete it and run this again."; exit 1 ;; esac
read -r -a folders <<< "$FOLDERS"
for i in "${!folders[@]}"; do folders[$i]=${folders[$i]/#\~/$HOME}; done

say "Installing: $EDITION"
case $EDITION in
  container)
    command -v docker >/dev/null || { echo "Docker is not installed: install it and run this again (the plan is kept)."; exit 1; }
    [ -n "$TOOLS" ] && [ ! -e "$conf/tools" ] && printf '%s\n' "$TOOLS" > "$conf/tools"
    [ -e "$conf/tools" ] || : > "$conf/tools"
    OFFICE_CONFIG_DIR="$conf" "$here/container/run.sh" "$URL" ${folders[@]+"${folders[@]}"}
    [ "$JIRA" = yes ] && docker exec -it "${OFFICE_CONTAINER:-session-office}" office-setup jira ;;
  mac)
    command -v node >/dev/null || { echo "Node.js is needed (https://nodejs.org): install it and run this again (the plan is kept)."; exit 1; }
    OFFICE_URL="$URL" "$here/install.sh"
    [ "$JIRA" = yes ] && "$here/install.sh" --jira ;;
  linux)
    command -v node >/dev/null || { echo "Node.js is needed (https://nodejs.org): install it and run this again (the plan is kept)."; exit 1; }
    zsh "$here/linux/install.sh" "$URL" ${folders[@]+"${folders[@]}"} ;;
  *) echo "The plan's EDITION is '$EDITION': container, mac or linux. Fix $plan and run this again."; exit 1 ;;
esac

say "Done"
echo "Open your page: $URL"
echo "Its Settings open on the first visit; then start a claude session in one of your folders and it walks in."
