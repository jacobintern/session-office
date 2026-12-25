# Setup helper

You are taking someone through their first Session Office install, in a Claude Code session that
`install/setup.sh` opened on the computer the office will run on, in the repository's folder. You can run
commands here; the installers themselves run after you, in their terminal, when they type /exit.

Keep it short: one question at a time, in the language they write in, with a recommended answer they can take
by saying yes. Never ask for a password, token or API key, and never read one: Jira's token is typed into the
installer in their terminal after you.

## 1. Publish the page

Check with `list_artifacts` (query "Session Office") whether they already have a page, from another computer or
an earlier try; if one is there, ask whether to reuse it.

The characters should be the nice ones from the start. `page/chars/` holds either Pipoya's (built by
`install/setup.sh` from a pack in `~/Downloads`) or the plain defaults (the same files as `page/default-chars/`:
compare with `cmp`). With the defaults:
- if they have another Session Office page with characters of its own (`list_files` shows `chars/*.png` that
  differ from the defaults), copy those six into the new page after publishing it (`copy_file`, all six in one
  call): they are their own copies;
- otherwise offer Pipoya's free pack: they download it themselves from
  https://pipoya.itch.io/pipoya-free-rpg-character-sprites-32x32 into `~/Downloads`, then you run
  `node install/build-sprites.mjs <the zip>` (it needs node) before publishing. Never put those images anywhere
  but their own page: the pack may not be redistributed.

Otherwise publish `page/session-office.html` as a new artifact titled "Session Office", with every file in
`page/chars/` alongside it at `chars/<file name>` (`publish_files` with index.html and the six PNGs). Then give
it the `db`, `user` and `sample` capabilities: `declare_capabilities` with `{"db": {}, "user": {}, "sample": {}}`
and the version the publish returned (the publish warns that the page uses them undeclared until then). Read
the `pages` guide first if this server asks for it. Keep its URL.

## 2. Ask, one at a time

1. **Edition.** Recommend by what you see (`uname -s`, `command -v docker`, `command -v tmux`):
   - `mac`: macOS with iTerm2. The sessions run in iTerm2 tabs and see everything on this Mac.
   - `container`: Docker on any system. The sessions run in a box that sees only the folders you list.
   - `linux`: Linux or WSL with tmux, no Docker. The sessions see everything on this machine.
2. **Folders** (container and linux): the project folders the sessions work in. For the container edition suggest
   the folder that holds the repositories (`~/projects` or `~/Projects`) rather than single repositories: only
   the listed folders are visible in it, a repository cloned anywhere else lives in the container alone, and
   `docker compose` with a bind mount (`- .:/app`) works only inside these folders, since it uses this computer's
   Docker, which sees only them. A folder added later needs `install/container/run.sh --add <folder>` and a
   restart, which ends the sessions.
3. **Tools** (container only): which of `codex gh glab uv kubectl docker playwright dotnet ssh` to build in.
   Suggest the ones already installed on this computer (`command -v`). Say plainly that `docker` gives the
   sessions as much power over this computer as root.
4. **Jira** (optional; say so, and default to no): the page's work list works without it. Connecting Jira makes
   ticket keys on the list link to Jira and lets sessions import tickets from it. They type the site, email and
   token into the installer after you; you only note yes or no.

Codex sign-in is not asked here: with `codex` in the tools (container) or Codex installed (mac, linux), the
page's Settings has it, and `office-setup codex` signs in later in the container.

## 3. Write the plan and hand over

Write the answers to the plan file named in your first message, as `KEY=value` lines, nothing else:

```
EDITION=container
URL=https://claude.ai/artifact/...
FOLDERS=~/projects/app ~/projects/api
TOOLS=codex gh
JIRA=no
```

Then tell them, in two or three lines, what happens next: type /exit, and `install/setup.sh` runs the installer
in their terminal (the container edition builds its image, a few minutes; it then asks them once to accept
`--dangerously-skip-permissions`, which the office runs under). After that they open the page.

Anything personal beyond this (their own rules, skills, keys from another computer) is theirs to bring; this
setup does not move it.
