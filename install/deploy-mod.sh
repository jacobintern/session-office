#!/bin/zsh
# Puts mod/ live for a CLAUDE_CODE_PLUGIN_DIRS setup. Running sessions load the mod
# from ~/.claude/office/live-mod, not from this repository, so saving a file here
# reloads nobody; this script checks the mod parses, then copies it over, and every
# running session reloads once.
set -euo pipefail
repo="${0:A:h:h}"
live="${OFFICE_LIVE_MOD:-$HOME/.claude/office/live-mod}"

# a mod that does not parse leaves every new session, the bridge too, with no mod
npx --yes esbuild@0.24.0 "$repo/mod/hooks/register.tsx" --loader:.tsx=tsx --format=esm >/dev/null
# and one the engine refuses (a $.env.get with a computed name, say) parses fine but is never loaded: every session
# keeps the old mod and nothing says so (2026-12-21); the engine's own check reads it as the engine will
if command -v claude >/dev/null; then
  if ! out=$(claude plugin validate "$repo/mod" 2>&1); then
    print -r -- "$out" | grep -E '❯|✘' >&2
    echo "the engine would not load this mod: nothing deployed" >&2
    exit 1
  fi
fi

mkdir -p "$live"
rsync -a --delete "$repo/mod/" "$live/"
echo "mod is live at $live ($(git -C "$repo" rev-parse --short HEAD)$(git -C "$repo" diff --quiet -- mod || echo ', with uncommitted changes'))"
