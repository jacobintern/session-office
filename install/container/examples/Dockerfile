# Your own additions to the Session Office image: copy to ~/.config/session-office/Dockerfile and keep what you use.
# run.sh builds it on top of the session-office image, every start (cached, so only a change rebuilds).
FROM session-office
USER root

# ssh, for git over ssh (your keys come in through mounts, ~/.ssh)
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client && rm -rf /var/lib/apt/lists/*

# Docker CLI and compose, for tests that run docker compose (the socket comes in through mounts: /var/run/docker.sock)
RUN install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo $VERSION_CODENAME) stable" > /etc/apt/sources.list.d/docker.list \
 && apt-get update && apt-get install -y --no-install-recommends docker-ce-cli docker-compose-plugin && rm -rf /var/lib/apt/lists/*

# /bin/sh as bash, as on a Mac: scripts run with `sh` that use bash's [[ ]], ** or $RANDOM (Debian's sh, dash, stops at them)
RUN ln -sf bash /bin/sh

# GitHub CLI, from its own apt repository (log in on the host: its login comes in through mounts, ~/.config/gh)
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh && rm -rf /var/lib/apt/lists/*

# Codex CLI: its login comes in through mounts (~/.codex:rw); turn Codex on in the page's settings
RUN npm install -g @openai/codex

# GitLab CLI: a .deb from its releases (put a version from https://gitlab.com/gitlab-org/cli/-/releases)
# ARG GLAB_VERSION=<version>
# RUN curl -fsSL -o /tmp/glab.deb "https://gitlab.com/gitlab-org/cli/-/releases/v${GLAB_VERSION}/downloads/glab_${GLAB_VERSION}_linux_$(dpkg --print-architecture).deb" \
#  && apt-get install -y /tmp/glab.deb && rm /tmp/glab.deb

# A browser for sessions that test web pages (large: about 500 MB)
# RUN npx -y playwright install --with-deps chromium

USER node
