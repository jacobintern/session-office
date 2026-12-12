# Session Office in a container: Claude Code sessions run in tmux windows inside it,
# so the same setup works on Linux, on Windows (Docker Desktop or WSL) and on a Mac.
# Build and run with install/container/run.sh; see docs/container.md.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends tmux zsh git python3 jq ca-certificates curl procps less \
 && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=latest
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

COPY entrypoint.sh /usr/local/bin/office-entrypoint
COPY tmux.conf /etc/tmux.conf
RUN chmod +x /usr/local/bin/office-entrypoint

# the node image's own non-root user; its home is a volume (login, ~/.claude, desk cards)
# HOME is the host user's own path (run.sh passes it), so paths in their rules, hooks and memory hold here too;
# made here, owned by node, so the volume mounted on it starts writable
ARG HOST_HOME=/home/node
RUN mkdir -p "$HOST_HOME/.claude" "$HOST_HOME/SessionOffice" && chown -R node:node "$HOST_HOME"
USER node
# updates come with a new image (CLAUDE_CODE_VERSION), not from inside a running one
# UTF-8, or tmux shows Chinese window names and text as underscores
ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    CLAUDE_OFFICE_TERMINAL=tmux \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_PLUGIN_DIRS=/opt/session-office/mod

ENTRYPOINT ["/usr/local/bin/office-entrypoint"]
