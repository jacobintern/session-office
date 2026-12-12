#!/bin/bash
# Builds the Session Office image and starts it, with the same paths as on this computer, so sessions in it work the
# way they do here: HOME is yours, your project folders sit where they are here, your Claude Code rules, skills, hooks
# and settings come in read-only from ~/.claude, and the projects' memory read-write.
#   run.sh <published page URL> [project folder ...]   first start (default: the current folder)
#   run.sh [project folder ...]                          later starts (keeps the login and desk cards; folders as last time)
# A file you ask a session for lands in ~/SessionOffice/交件 (OFFICE_OUTBOX to change it), as on a Mac.
# Then: docker exec -it session-office tmux attach
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
name=${OFFICE_CONTAINER:-session-office}
real() { python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"; }

url=''
case ${1:-} in https://*) url=$1; shift ;; esac
# the folders, remembered for later starts
list="$HOME/.config/session-office/$name.folders"
mkdir -p "$(dirname "$list")"
if [ $# -gt 0 ]; then for f in "$@"; do real "$f"; done > "$list"
elif [ ! -s "$list" ]; then real "$PWD" > "$list"; fi
folders=()
while IFS= read -r f; do [ -n "$f" ] && folders+=("$f"); done < "$list"

args=(-e HOME="$HOME" -w "${folders[0]}" -v "$name-home:$HOME" -v "$repo:/opt/session-office")
for f in "${folders[@]}"; do args+=(-v "$f:$f"); done
# ~/.claude/projects read-write: each project's memory is kept there under its path, which is the same path here, so
# sessions find and update the memory they have on this computer (their conversations land there too, as on this computer)
mkdir -p "$HOME/.claude/projects"
args+=(-v "$HOME/.claude/projects:$HOME/.claude/projects")
# your rules, skills, hooks and commands, read-only (a link such as ~/.claude/skills is followed to what it points at)
for p in CLAUDE.md skills hooks commands agents statusline-command.sh; do
  if [ -e "$HOME/.claude/$p" ]; then args+=(-v "$(real "$HOME/.claude/$p"):$HOME/.claude/$p:ro"); fi
done
# settings.json: the entrypoint starts from yours and adds the office hooks
if [ -f "$HOME/.claude/settings.json" ]; then args+=(-v "$HOME/.claude/settings.json:/opt/host-claude/settings.json:ro"); fi
outbox=${OFFICE_OUTBOX:-$HOME/SessionOffice/交件}
mkdir -p "$outbox"
args+=(-v "$outbox:$outbox" -e CLAUDE_OFFICE_OUTBOX="$outbox")
# the host's time zone, so times on the page and in the logs match the clock (the image defaults to UTC)
tz=${TZ:-$(readlink /etc/localtime 2>/dev/null | sed -n 's|.*/zoneinfo/||p')}
tz=${tz:-$(cat /etc/timezone 2>/dev/null)}
args+=(-e TZ="${tz:-UTC}" -e OFFICE_FOLDERS="$(printf '%s\n' "${folders[@]}")")
if [ -n "$url" ]; then args+=(-e OFFICE_URL="$url"); fi

docker build -t session-office --build-arg CLAUDE_CODE_VERSION="${CLAUDE_CODE_VERSION:-latest}" --build-arg HOST_HOME="$HOME" "$here"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --restart unless-stopped "${args[@]}" session-office
echo "Started $name with ${#folders[@]} folder(s): ${folders[*]}"
echo "Attach with: docker exec -it $name tmux attach"
