#!/bin/sh
# Builds the Session Office image and starts it.
#   run.sh <published page URL> [project folder]   first start (the folder is mounted at /work)
#   run.sh                                          later starts (keeps the login and desk cards)
# Then: docker exec -it session-office tmux attach
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
name=${OFFICE_CONTAINER:-session-office}
docker build -t session-office --build-arg CLAUDE_CODE_VERSION="${CLAUDE_CODE_VERSION:-latest}" "$here"
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --restart unless-stopped \
  -e OFFICE_URL="${1:-}" \
  -v "$name-home:/home/node" \
  -v "$repo:/opt/session-office" \
  -v "${2:-$PWD}:/work" \
  session-office
echo "Started $name. Attach with: docker exec -it $name tmux attach"
