#!/bin/bash
# The optional tools the image is built with: the words in TOOLS (run.sh passes the ones in <config folder>/tools).
# Run as root at build time. A word not known here stops the build, so a typo does not go unnoticed.
#   codex       the Codex CLI (its login: ~/.codex:rw in mounts, or `codex login` in the container)
#   gh          GitHub CLI (its login: ~/.config/gh in mounts)
#   glab        GitLab CLI (its login: ~/.config/glab-cli:rw in mounts)
#   uv          Python's uv (and uvx)
#   kubectl     Kubernetes CLI (your kubeconfig: ~/.kube in mounts)
#   docker      Docker CLI and compose; run.sh also mounts the host's Docker socket, which gives the sessions
#               the same power over the host as root
#   playwright  playwright-cli with a browser: Google Chrome on x86-64, Chromium on ARM (Chrome has no ARM build)
#   dotnet      the .NET SDK (current LTS)
#   ssh         an ssh client, for git over ssh (your keys: ~/.ssh in mounts)
set -euo pipefail
arch=$(dpkg --print-architecture)
has() { case " $TOOLS " in *" $1 "*) return 0 ;; esac; return 1; }
for t in $TOOLS; do
  case $t in codex|gh|glab|uv|kubectl|docker|playwright|dotnet|ssh) ;; *) echo "tools: unknown tool '$t'" >&2; exit 1 ;; esac
done
[ -n "${TOOLS// /}" ] || exit 0

pkgs=()
has ssh && pkgs+=(openssh-client)
has dotnet && pkgs+=(libicu72)
if has docker; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$arch signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  pkgs+=(docker-ce-cli docker-compose-plugin)
fi
if has gh; then
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$arch signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  pkgs+=(gh)
fi
if [ ${#pkgs[@]} -gt 0 ]; then apt-get update && apt-get install -y --no-install-recommends "${pkgs[@]}"; fi

has codex && npm install -g @openai/codex
if has glab; then
  v=$(curl -fsSL https://gitlab.com/api/v4/projects/gitlab-org%2Fcli/releases/permalink/latest | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"].lstrip("v"))')
  curl -fsSL -o /tmp/glab.deb "https://gitlab.com/gitlab-org/cli/-/releases/v$v/downloads/glab_${v}_linux_$arch.deb"
  apt-get install -y /tmp/glab.deb && rm /tmp/glab.deb
fi
has uv && curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh
if has kubectl; then
  curl -fsSL -o /usr/local/bin/kubectl "https://dl.k8s.io/release/$(curl -fsSL https://dl.k8s.io/release/stable.txt)/bin/linux/$arch/kubectl"
  chmod +x /usr/local/bin/kubectl
fi
if has dotnet; then
  curl -fsSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel LTS --install-dir /usr/share/dotnet
  ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet
fi
if has playwright; then
  npm install -g @playwright/cli
  browser=chrome; [ "$arch" = amd64 ] || browser=chromium
  (cd "$(npm root -g)/@playwright/cli" && npx -y playwright install --with-deps "$browser")
fi
rm -rf /var/lib/apt/lists/*
