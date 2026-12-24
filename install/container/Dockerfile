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
COPY office-setup.sh /usr/local/bin/office-setup
# answers `security find-generic-password` from ~/.config/session-office/secrets (read at each call) and the keychain
# items run.sh hands over on a Mac (~/.config/session-office/keychain)
COPY security.py /usr/local/bin/security
# scheduled jobs from ~/.config/session-office/crontab
COPY office-cron.py /usr/local/bin/office-cron
COPY tmux.conf /etc/tmux.conf
RUN chmod +x /usr/local/bin/office-entrypoint /usr/local/bin/office-setup /usr/local/bin/security /usr/local/bin/office-cron

# the optional tools picked in <config folder>/tools (run.sh passes them; the list and what each needs in tools.sh)
ARG TOOLS=""
# where playwright keeps its browsers: one place every user reads, not root's cache
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
COPY tools.sh /tmp/tools.sh
RUN TOOLS="$TOOLS" bash /tmp/tools.sh && rm /tmp/tools.sh

# the node image's own non-root user; its home is a volume (login, ~/.claude, desk cards)
# HOME is the host user's own path (run.sh passes it), so paths in their rules, hooks and memory hold here too;
# made here, owned by node, so the volume mounted on it starts writable
ARG HOST_HOME=/home/node
# your own commands, from ~/.claude/bin when you have one (run.sh mounts it)
ENV PATH=$HOST_HOME/.claude/bin:$PATH
# your user and group ids on a Linux host (run.sh passes them), so mounted files read as yours; -o: a Mac's group 20
# or a taken id is fine
ARG HOST_UID=1000
ARG HOST_GID=1000
RUN if [ "$HOST_UID" != 1000 ] || [ "$HOST_GID" != 1000 ]; then groupmod -o -g "$HOST_GID" node && usermod -o -u "$HOST_UID" -g "$HOST_GID" node && chown -R node:node /home/node; fi
RUN mkdir -p "$HOST_HOME/.claude" "$HOST_HOME/SessionOffice" && chown -R node:node "$HOST_HOME"
# and the user's home in /etc/passwd too: ssh (and anything else that asks the system, not $HOME) looked in
# /home/node/.ssh and found neither the mounted keys nor known_hosts (2026-12-14: git fetch "Host key verification failed")
RUN usermod -d "$HOST_HOME" node
USER node
# updates come with a new image (CLAUDE_CODE_VERSION), not from inside a running one
# UTF-8, or tmux shows Chinese window names and text as underscores
ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    CLAUDE_OFFICE_TERMINAL=tmux \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_PLUGIN_DIRS=/opt/session-office/mod \
    PLAYWRIGHT_MCP_SANDBOX=false
# playwright-cli's Chrome: its sandbox cannot start in a container (setuid sandbox: failed to move to new namespaces),
# and the container is the box around it (2026-12-24, found by the checkup desk)

ENTRYPOINT ["/usr/local/bin/office-entrypoint"]
