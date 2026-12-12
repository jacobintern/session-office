#!/bin/sh
# Builds the Session Office image and starts it.
#   run.sh <published page URL> [project folder]   first start (the folder is mounted at /work)
#   run.sh                                          later starts (keeps the login and desk cards)
# A file you ask a session for lands in your hand-off folder, ~/SessionOffice/交件 (OFFICE_OUTBOX to change it),
# mounted at /outbox, as on a Mac.
# Then: docker exec -it session-office tmux attach
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
name=${OFFICE_CONTAINER:-session-office}
outbox=${OFFICE_OUTBOX:-$HOME/SessionOffice/交件}
mkdir -p "$outbox"
# the host's time zone, so times on the page and in the logs match the clock (the image defaults to UTC)
tz=${TZ:-$(readlink /etc/localtime 2>/dev/null | sed -n 's|.*/zoneinfo/||p')}
tz=${tz:-$(cat /etc/timezone 2>/dev/null)}
case $outbox in "$HOME"/*) shown="~${outbox#"$HOME"}" ;; *) shown=$outbox ;; esac
docker build -t session-office --build-arg CLAUDE_CODE_VERSION="${CLAUDE_CODE_VERSION:-latest}" "$here"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --restart unless-stopped \
  -e OFFICE_URL="${1:-}" \
  -v "$name-home:/home/node" \
  -v "$repo:/opt/session-office" \
  -v "${2:-$PWD}:/work" \
  -v "$outbox:/outbox" \
  -e CLAUDE_OFFICE_OUTBOX=/outbox \
  -e TZ="${tz:-UTC}" \
  -e CLAUDE_OFFICE_OUTBOX_HOST="$shown" \
  session-office
echo "Started $name. Attach with: docker exec -it $name tmux attach"
