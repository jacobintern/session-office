#!/bin/bash
# Builds the Session Office image and starts it, with the same paths as on this computer, so sessions in it work the
# way they do here: HOME is yours, your project folders sit where they are here, your Claude Code rules, skills, hooks
# and settings come in read-only from ~/.claude, and the projects' memory read-write.
#   run.sh <published page URL> [project folder ...]   first start (default: the current folder)
#   run.sh [project folder ...]                          later starts (keeps the login and desk cards; folders as last time)
#   run.sh <another page URL> [folder ...]             a later start on another page (same login and desk cards)
#   run.sh --add <folder ...>                          a later start with these folders added to last time's
# A file you ask a session for lands in ~/SessionOffice/交件 (OFFICE_OUTBOX to change it), as on a Mac.
# Your own additions stay on this computer, in ~/.config/session-office (OFFICE_CONFIG_DIR to change it), never in
# this repo; examples in install/container/examples:
#   Dockerfile  built FROM session-office: the tools your sessions use (gh, glab, codex, a database client…)
#   mounts      their logins: one file or folder per line (~ allowed, # starts a comment), mounted at the same path,
#               read-only, or read-write with :rw at the end of the line (a CLI that refreshes its own token);
#               /var/run/docker.sock gives the sessions this computer's Docker (tests that run docker compose)
#   env         KEY=value lines handed to the container (docker --env-file)
#   keychain    keychain items the sessions read with `security find-generic-password` (as skills do), one
#               "service account" per line: read from the macOS keychain on each start and handed over as variables,
#               never written to a file; the container's own `security` command answers from them
#   env.sh      a script run on each start whose KEY=value lines are handed over the same way, for a login kept
#               only in the macOS keychain (security find-generic-password -w …): it never lands in a file, though
#               docker inspect shows it, as it shows every container variable; one variable per line, so a value
#               cannot hold a line break (as in docker --env-file)
#   secrets/    passwords and tokens the sessions read with `security find-generic-password`, on a Linux host (no
#               keychain there): saved with `security add-generic-password -s <service> -a <account> -w` on this
#               computer (link install/container/security.py as `security`), read at every call, so a change applies
#               at once
#   crontab     scheduled jobs run in the container (office-cron: five fields and a command), read every minute
#   tools       optional tools built into the image, words on one or more lines: codex gh glab uv kubectl docker
#               playwright dotnet ssh (what each is: tools.sh); asked on the first start when the file is not there
# Then: docker exec -it session-office tmux attach
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
name=${OFFICE_CONTAINER:-session-office}
real() { python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"; }

url='' add=''
case ${1:-} in https://*) url=$1; shift ;; esac
# --add: the folders join last time's instead of replacing them (2026-12-24: a run with new folders dropped the old)
[ "${1:-}" = --add ] && { add=1; shift; [ $# -gt 0 ] || { echo "run.sh --add <folder ...>: name the folders to add." >&2; exit 2; }; }
conf=${OFFICE_CONFIG_DIR:-$HOME/.config/session-office}
# the folders, remembered for later starts
list="$conf/$name.folders"
mkdir -p "$conf"
if [ -n "$add" ]; then
  for f in "$@"; do r=$(real "$f"); grep -qxF "$r" "$list" 2>/dev/null || echo "$r" >> "$list"; done
elif [ $# -gt 0 ]; then for f in "$@"; do real "$f"; done > "$list"
elif [ ! -s "$list" ]; then real "$PWD" > "$list"; fi
folders=()
while IFS= read -r f; do [ -n "$f" ] && folders+=("$f"); done < "$list"

# the container's own name, for the commands office-setup and setup.sh give (docker exec -it <name> …)
args=(-e HOME="$HOME" -e OFFICE_CONTAINER_NAME="$name" -w "${folders[0]}" -v "$name-home:$HOME" -v "$repo:/opt/session-office")
for f in "${folders[@]}"; do args+=(-v "$f:$f"); done
# ~/.claude/projects read-write: each project's memory is kept there under its path, which is the same path here, so
# sessions find and update the memory they have on this computer (their conversations land there too, as on this computer)
mkdir -p "$HOME/.claude/projects"
args+=(-v "$HOME/.claude/projects:$HOME/.claude/projects")
# your rules, skills, hooks, commands, scripts and own commands in ~/.claude/bin (on PATH in the container), and
# Codex's AGENTS.md, hooks and skills, read-only (a link such as ~/.claude/skills is followed to what it points at);
# read-write when mounts has the line ~/.claude:rw, for working on that setup from the container's sessions
# (2026-12-24: the setup kept in a git repository and developed in the container, as on a Mac)
setup_mode=ro
if [ -f "$conf/mounts" ] && grep -qE '^[[:space:]]*(~|\$HOME)/\.claude:rw[[:space:]]*(#.*)?$' "$conf/mounts"; then setup_mode=rw; fi
for p in CLAUDE.md skills hooks commands agents scripts bin statusline-command.sh; do
  if [ -e "$HOME/.claude/$p" ]; then args+=(-v "$(real "$HOME/.claude/$p"):$HOME/.claude/$p:$setup_mode"); fi
done
for p in AGENTS.md hooks hooks.json skills; do
  if [ -e "$HOME/.codex/$p" ]; then args+=(-v "$(real "$HOME/.codex/$p"):$HOME/.codex/$p:$setup_mode"); fi
done
# settings.json: the entrypoint starts from yours and adds the office hooks
if [ -f "$HOME/.claude/settings.json" ]; then args+=(-v "$HOME/.claude/settings.json:/opt/host-claude/settings.json:ro"); fi
outbox=${OFFICE_OUTBOX:-$HOME/SessionOffice/交件}
mkdir -p "$outbox"
args+=(-v "$outbox:$outbox" -e CLAUDE_OFFICE_OUTBOX="$outbox")
# the host's time zone, so times on the page and in the logs match the clock (the image defaults to UTC)
tz=${TZ:-$(readlink /etc/localtime 2>/dev/null | sed -n 's|.*/zoneinfo/||p')}
tz=${tz:-$(cat /etc/timezone 2>/dev/null)}
# the name a second bridge on the same page is shown by (the container's own hostname is a random id)
args+=(-e CLAUDE_OFFICE_HOST="$name@$(hostname -s)")
args+=(-e GIT_CONFIG_SYSTEM="$HOME/.claude/office/gitconfig")
args+=(-e TZ="${tz:-UTC}" -e OFFICE_FOLDERS="$(printf '%s\n' "${folders[@]}")")
if [ -n "$url" ]; then args+=(-e OFFICE_URL="$url"); fi
# The folders above a mount in the home volume (~/.config for ~/.config/gh) are made by Docker as root, and then
# nothing in the container can write there (2026-12-14: mkdir ~/.config/othertool refused). They are made first,
# owned by the container's user, by a throwaway container just before the start.
inside=("$outbox")
docker_sock=''
# the optional tools (tools.sh): asked once, on a first start at a terminal, and kept in the tools file
all_tools='codex gh glab uv kubectl docker playwright dotnet ssh'
if [ ! -f "$conf/tools" ] && [ -t 0 ]; then
  mkdir -p "$conf"
  echo "Tools to build into the image (you can change $conf/tools later and run this again):"
  echo "  codex  gh  glab  uv  kubectl  docker  playwright  dotnet  ssh"
  echo "  (docker also hands the sessions this computer's Docker, which is as much as root on it)"
  read -r -p "Type the ones you want, separated by spaces (Enter for none): " picked
  printf '# optional tools built into the image (see install/container/tools.sh)\n%s\n' "$picked" > "$conf/tools"
fi
tools=''
if [ -f "$conf/tools" ]; then tools=$(sed 's/#.*//' "$conf/tools" | tr -s ' \t\n' ' ' | sed 's/^ //; s/ $//'); fi
for t in $tools; do
  case " $all_tools " in *" $t "*) ;; *) echo "tools: unknown tool '$t' in $conf/tools (known: $all_tools)" >&2; exit 1 ;; esac
done
# docker needs this computer's Docker socket too
case " $tools " in *" docker "*) docker_sock=1 ;; esac
# your tools' logins, at the same paths as here (a path that is not there is skipped, and said so)
if [ -f "$conf/mounts" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%%#*}
    line=$(printf '%s' "$line" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    if [ -z "$line" ]; then continue; fi
    mode=ro
    case $line in *:rw) mode=rw; line=${line%:rw} ;; esac
    p=${line/#\~/$HOME}
    case $p in /*) ;; *) echo "mounts: skipped $line (use ~ or a full path)" >&2; continue ;; esac
    # ~/.claude:rw is no mount of its own: it makes the Claude Code and Codex setup above read-write
    if [ "$p" = "$HOME/.claude" ]; then continue; fi
    # the Docker socket: by its own path (Docker Desktop maps that one, not the file a Mac links it to), and the
    # container's user joins the group that owns it there (root on Docker Desktop), so docker and compose work
    if [ "$p" = /var/run/docker.sock ]; then docker_sock=1; continue; fi
    if [ -e "$p" ]; then args+=(-v "$(real "$p"):$p:$mode"); inside+=("$p"); else echo "mounts: skipped $line (not found)" >&2; fi
  done < "$conf/mounts"
fi
if [ -f "$conf/env" ]; then args+=(--env-file "$conf/env"); fi
# this folder itself, read-only at the same path: the container's `security` reads secrets/ at every call and
# office-cron reads crontab every minute, so a password or a job changed here applies with no restart
args+=(-v "$(real "$conf"):$conf:ro" -e OFFICE_CONFIG_DIR="$conf")
inside+=("$conf")
# the project folders too: Docker makes a missing parent (~/projects) as root, and a session then cannot clone a new
# repository beside the folder (2026-12-24, the first install's feedback; the same as ~/.config on 12-14)
for f in "${folders[@]}"; do inside+=("$f"); done
# (~/.local/bin is on PATH only in a login shell: a run over plain ssh would not see the link there)
if [ "$(uname -s)" != Darwin ] && ! command -v security >/dev/null && [ ! -x "$HOME/.local/bin/security" ]; then
  echo "secrets: to keep passwords and tokens for the sessions, link the same security command here:" >&2
  echo "  mkdir -p ~/.local/bin && ln -s $here/security.py ~/.local/bin/security" >&2
  echo "  then: security add-generic-password -s <service> -a <account> -w   (see docs/container-edition.md)" >&2
fi
if [ -f "$conf/keychain" ]; then
  # the macOS keychain only: on a Linux host, items are kept in secrets/ (security add-generic-password there)
  if [ "$(uname -s)" = Darwin ] && command -v security >/dev/null; then
    # "service<Tab>account" (either may hold spaces), or "service account" with the last word the account
    while IFS= read -r line || [ -n "$line" ]; do
      case $line in '' | \#*) continue ;; esac
      tab=$(printf '\t')
      case $line in
        *"$tab"*) svc=${line%%"$tab"*}; acct=${line#*"$tab"} ;;
        *' '*) svc=${line% *}; acct=${line##* } ;;
        *) svc=$line; acct='' ;;
      esac
      # the secret exactly: security adds one newline, and $(...) would take any more the secret ends with
      if secret=$(security find-generic-password -s "$svc" ${acct:+-a "$acct"} -w 2>/dev/null; r=$?; printf x; exit $r); then
        secret=${secret%x}; secret=${secret%$'\n'}
        args+=(-e "OFFICE_KC_$(printf '%s\037%s' "$svc" "$acct" | od -An -tx1 | tr -d ' \n')=$secret")
      else
        echo "keychain: $svc${acct:+ ($acct)} is not in the keychain, left out" >&2
      fi
    done < "$conf/keychain"
  else
    echo "keychain: no macOS keychain here, the list is left out: keep the items in $conf/secrets instead (security add-generic-password)" >&2
  fi
fi
if [ -x "$conf/env.sh" ]; then
  if out=$("$conf/env.sh"); then
    while IFS= read -r line; do
      case $line in [A-Za-z_]*=*) args+=(-e "$line") ;; esac
    done <<< "$out"
  else
    echo "env.sh failed (exit $?): its variables are left out" >&2
  fi
fi

# On Linux (and WSL) the container's user takes your user and group ids, so it can read your mounted keys (a 0600
# ~/.ssh/id_*) and what it writes in your projects is yours. Not on a Mac: Docker Desktop maps file owners itself,
# and a changed id would lock the container out of a home volume it already wrote as 1000.
ids=()
if [ "$(uname -s)" = Linux ]; then ids=(--build-arg HOST_UID="$(id -u)" --build-arg HOST_GID="$(id -g)"); fi
# The Claude Code version goes in as a build argument, so `latest` is the same argument every time and Docker's cache
# keeps the layer it built the first time: a rebuild to update stayed on the old version and said nothing
# (2026-12-24). So `latest` is resolved to a number here, with npm, or without one on this computer, with the image's
# node; the word itself only when neither answers (offline), with a warning.
version=${CLAUDE_CODE_VERSION:-latest}
if [ "$version" = latest ]; then
  if command -v npm >/dev/null; then resolved=$(npm view @anthropic-ai/claude-code version 2>/dev/null)
  else resolved=$(docker run --rm node:22-bookworm-slim npm view @anthropic-ai/claude-code version 2>/dev/null); fi
  case $resolved in
    [0-9]*.[0-9]*.[0-9]*) version=$resolved ;;
    *) echo "could not look up the latest Claude Code version: building with the cached one (CLAUDE_CODE_VERSION=<number> to pick one)" >&2 ;;
  esac
fi
echo "Claude Code $version"
docker build -t session-office --build-arg CLAUDE_CODE_VERSION="$version" --build-arg HOST_HOME="$HOME" --build-arg TOOLS="$tools" "${ids[@]}" "$here"
image=session-office
if [ -f "$conf/Dockerfile" ]; then
  image="$name-local"
  docker build -t "$image" -f "$conf/Dockerfile" "$conf"
fi
# the Docker socket (in mounts): its group is read in the image just built
# (rootless Docker on Linux keeps it where DOCKER_HOST says; inside, it is /var/run/docker.sock either way)
if [ -n "$docker_sock" ]; then
  sock=/var/run/docker.sock
  case ${DOCKER_HOST:-} in unix://*) sock=${DOCKER_HOST#unix://} ;; esac
  if gid=$(docker run --rm -v "$sock:/var/run/docker.sock" --entrypoint stat "$image" -c %g /var/run/docker.sock 2>/dev/null); then
    args+=(-v "$sock:/var/run/docker.sock" --group-add "$gid")
  else echo "mounts: skipped the Docker socket ($sock is not there)" >&2; fi
fi
parents=()
for p in "${inside[@]}"; do
  d=$(dirname "$p")
  while [ "${d#"$HOME"/}" != "$d" ]; do parents+=("$d"); d=$(dirname "$d"); done
done
if [ ${#parents[@]} -gt 0 ]; then
  docker run --rm -u root -v "$name-home:$HOME" --entrypoint sh "$image" -c 'for d; do mkdir -p "$d" && chown node:node "$d"; done' sh "${parents[@]}"
fi
# restarting ends every session in the container: say how many first
n=$(docker exec "$name" tmux list-windows -t office -F '#{window_name}' 2>/dev/null | grep -cvx bridge || true)
[ "${n:-0}" -gt 0 ] && echo "Restarting $name: its $n open session(s) end (the bridge comes back by itself)."
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --restart unless-stopped "${args[@]}" "$image"
echo "Started $name with ${#folders[@]} folder(s): ${folders[*]}"
# a folder that is not a git repository (and holds none) cannot be compared with its remote: an old copy goes unnoticed
# (2026-12-24: 83 tests failed on a 12-08 copy before anyone saw it was not a clone)
for f in "${folders[@]}"; do
  [ -d "$f/.git" ] && continue
  ls -d "$f"/*/.git >/dev/null 2>&1 || echo "  note: $f is not a git repository: nothing to tell how old its code is."
done
echo "  docker compose with bind mounts (- .:/app) works only inside these folders: this computer's Docker sees nothing else."
ready=''
for _ in $(seq 1 60); do if docker exec "$name" test -f "$HOME/.claude/office/config.json" 2>/dev/null; then ready=1; break; fi; sleep 1; done
# This computer's Claude login, copied in once when the container has none, so there is no second login: from
# ~/.claude/.credentials.json (Linux, WSL) or the macOS keychain. A copy, not a mount: Claude Code replaces the file
# when it refreshes the login, which a file mounted on its own does not survive. From then on each side refreshes its
# own (2026-12-24: a copy into a new container was logged in and answered).
if [ -n "$ready" ] && ! docker exec "$name" test -s "$HOME/.claude/.credentials.json" 2>/dev/null; then
  login=''
  if [ -s "$HOME/.claude/.credentials.json" ]; then login=$(cat "$HOME/.claude/.credentials.json")
  elif command -v security >/dev/null && [ "$(uname -s)" = Darwin ]; then login=$(security find-generic-password -s 'Claude Code-credentials' -w 2>/dev/null || true); fi
  if [ -n "$login" ]; then
    printf '%s' "$login" | docker exec -i "$name" sh -c 'umask 077; mkdir -p "$HOME/.claude" && cat > "$HOME/.claude/.credentials.json"' \
      && echo "Claude login: this computer's, copied into the container."
    # the login screens it skips also cleared Claude Code's first-run screens (theme, notes), which would otherwise
    # hold the bridge, a session nobody watches; the bypass-permissions question stays the person's (office-setup)
    docker exec "$name" node -e 'const f = process.env.HOME + "/.claude.json", fs = require("fs"); let c = {}; try { c = JSON.parse(fs.readFileSync(f, "utf8")) } catch {} if (!c.hasCompletedOnboarding) { c.hasCompletedOnboarding = true; c.theme = c.theme || "dark"; fs.writeFileSync(f, JSON.stringify(c, null, 2), { mode: 0o600 }) }' || true
  fi
  login=''
fi
# the first start: what is left of the login (the bypass-permissions question, or the whole login when this
# computer has none), here in this terminal (office-setup, which Jira and Codex use too, any time, with no restart)
if [ -t 0 ] && [ -t 1 ]; then
  if [ -z "$ready" ]; then echo "The container is not ready yet: run office-setup (below) once it is."
  elif ! docker exec "$name" test -f "$HOME/.claude/office/setup-ran" 2>/dev/null; then
    docker exec -it "$name" office-setup || echo "office-setup did not finish: run it again (below)."
  fi
fi
echo "Attach with: docker exec -it $name tmux attach"
echo "Logins and Jira, any time: docker exec -it $name office-setup"
