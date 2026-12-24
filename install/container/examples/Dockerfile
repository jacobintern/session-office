# Your own additions to the Session Office image: copy to ~/.config/session-office/Dockerfile and keep what you use.
# run.sh builds it on top of the session-office image, every start (cached, so only a change rebuilds).
# The common tools (codex, gh, glab, uv, kubectl, docker, playwright, dotnet, ssh) need no Dockerfile: list them in
# ~/.config/session-office/tools (example: tools next to this file). This file is for anything else.
FROM session-office
USER root

# /bin/sh as bash, as on a Mac: scripts run with `sh` that use bash's [[ ]], ** or $RANDOM (Debian's sh, dash, stops at them)
RUN ln -sf bash /bin/sh

# a database client, for example PostgreSQL's psql
# RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*

USER node
