# Session Office

[中文說明](README.zh-TW.md)

![Every Claude Code session is a colleague at a desk; one walks over to report while a kaiju breathes at the skyline](docs/office.gif)

A pixel-art office for your Claude Code sessions. Every running session sits at
a desk; when it finishes a turn it walks over to your desk to report. From the
page you can reply, acknowledge, `/clear`, `/compact`, rename it,
end it, or open a new session. For bigger work, open a project: a lead plans it,
hires member sessions and brings back only what is stuck and what you must decide.

What changed in each release: [CHANGELOG.md](CHANGELOG.md).

## How it works

```
session ─(office mod)→ ~/.claude/office/desks/<id>.json
                                   │
              bridge session (one, in its own iTerm2 tab)
                                   │ ArtifactData
                                   ▼
                    Session Office page (a claude.ai artifact)
```

- **mod/** — a Claude Code mod. Every session writes its desk card to a local
  file; work sessions never call a tool, so they stay in whatever permission
  mode you use.
- **The bridge** — one session started with `CLAUDE_OFFICE_BRIDGE=1` copies the
  desk cards into the page's database and brings instructions from the page
  back as files. It runs with `--dangerously-skip-permissions` (the
  artifact-data consent cannot be pre-approved otherwise), so **never type work
  into the bridge tab**. The light in the page's header shows when it last
  synced, and turns red when it is down; when it is your own network that is
  down, it says so instead, and the page reconnects by itself. The bridge does
  what the page's database asks (open a session in a folder, pass an
  instruction on, answer a permission dialog) without asking who wrote it:
  **anyone who can write to the page's data can run work on your Mac**, so
  never give anyone else write access to the page.
- **Sleep** — a desk that has waited on you for 30 minutes with nothing running
  goes to sleep: its process ends and its tab closes, while its row stays on
  the page as 休眠 with the conversation kept. An instruction from the page or a
  teammate's SendMessage wakes it: the bridge resumes the same conversation in
  a new tab (`claude --resume <id>`), so nothing is handed over by hand. A lead
  sleeps only when none of its members is awake; a message to a sleeping desk is
  queued and handed to it once it is up.
- **page/** — the artifact page itself.
- **install/** — the watchdog that keeps the bridge running, its LaunchAgent, and
  `office-hook.sh`: two hooks the installer adds to `~/.claude/settings.json`
  (a backup is kept next to it) that tell the page when a session waits on a
  permission dialog, and what background work is still running when a turn
  ends; a mod's own hook on those events can be cut off by other plugins.
  A member's permission dialog also shows on its lead's desk, so you can allow
  it there. A command auto mode blocks has no dialog to press: a member's
  shows on its lead's desk with 允許重跑, a single desk's can only be allowed
  by answering that desk in your own words. To approve such commands from the
  page, add them as `ask` rules in your settings (for example
  `"permissions": {"ask": ["Bash(gh pr merge:*)"]}`): auto mode then asks
  before its own check, as a dialog the page can answer.

## User manual

A picture-led manual in Traditional Chinese: <https://jacobintern.github.io/session-office/manual/>
(GitHub Pages; the source is [docs/manual/](docs/manual/), and a push to main
updates it within minutes).

## Token cost

About US$2 a month (estimated): syncing and desk cards run in the mod without
any model turn; what costs tokens is the report-format note added to each
prompt (~350 tokens), and in project teams the role rules, sent once per
session.
See [docs/token-cost.md](docs/token-cost.md).

## Before you start

| | needed | paid? | check |
|---|---|---|---|
| macOS + [iTerm2](https://iterm2.com), or Docker | yes | free | the bridge runs in an iTerm2 tab, kept alive by launchd; with Docker (Linux, Windows, or a Mac) see *Container edition* instead |
| A claude.ai plan with Claude Code: Pro, Max, Ultra, Team or Enterprise | yes | **paid** — the Free plan has no Claude Code, no artifact database (`db`), and cannot publish from Claude Code | `claude --version` (tested on 2.1.311) |
| node | mac and linux editions | free | `node -v` (the container edition needs none on the computer) |
| Jira Cloud API token | no | your own Jira account | to link the work list's tickets to Jira and import tickets from it |
| Codex CLI | no | your own ChatGPT plan with Codex | for the Codex secretary |

Running it costs under US$1 a month on your plan (see *Token cost*); the
English tutor runs on the usage of whoever opens the page, never yours.

`install/install.sh --check` checks all of this (and the bridge) and prints the
fix for anything that fails.

## Install

Three steps, on the computer the office runs on (macOS, Linux, or Windows in WSL):

1. Install [Claude Code](https://claude.com/claude-code), and Docker if you want the container edition.
2. Run:

   ```sh
   git clone https://github.com/jacobintern/session-office.git && cd session-office && install/setup.sh
   ```

   It logs you in to Claude Code if you are not, copies default characters into
   `page/chars/` (see *Sprites* for Pipoya's nicer ones), and opens a Claude
   Code session, the setup helper (`install/setup-helper.md`), which publishes
   your page and asks which edition, which folders and which tools you want.
   When it says it is done, type `/exit`: the same terminal then runs the
   installer for that edition, and anything it asks (accepting bypass
   permissions, Jira's token) you type there, never through the helper.
3. Open the page it prints. Settings opens on the first visit; then start a
   `claude` session in one of your folders and it walks in.

The editions:

| edition | the sessions run in | they see | installer |
|---|---|---|---|
| `mac` | iTerm2 tabs, kept alive by launchd | everything on the Mac | `install/install.sh` |
| `container` | tmux windows in one Linux container | only the folders you list | `install/container/run.sh` (*Container edition*) |
| `linux` | tmux windows on the machine (Linux or WSL) | everything on the machine | `install/linux/install.sh` (*Straight on Linux or WSL*) |

`install/setup.sh` again picks up where it stopped (the answers are kept in
`~/.config/session-office/setup-plan`; delete it to be asked again). Each
installer also runs on its own, as below.

### The Mac installer by hand

1. Install the mod:

   ```sh
   claude plugin marketplace add jacobintern/session-office
   claude plugin install office@session-office
   ```

2. Publish your own copy of the page. Everyone needs their own: the page's
   database holds your sessions. In a Claude Code session started in this
   folder, paste:

   > Publish `page/session-office.html` as a new artifact with the `db`,
   > `user` and `sample` capabilities, and publish every file in `page/chars/` alongside it
   > at `chars/<file name>`. Give me the artifact's URL.

3. Run the installer. It asks for the page's URL (or takes `OFFICE_URL`).
   Jira is optional and set later with `--jira` (the Jira email and token stay
   on your computer):

   ```sh
   ./install/install.sh          # --no-launchd to skip the LaunchAgent, --jira to set Jira later, --uninstall to remove it
   ```

4. Wait for the bridge (nothing to start by hand). Within a minute the watchdog opens an iTerm2 tab running
   the bridge. The first time, macOS and Claude Code ask three things; the
   bridge stays down until all three are answered:
   - macOS: allow the watchdog to control iTerm2 (Automation);
   - Claude Code: accept `--dangerously-skip-permissions`;
   - Claude Code: trust the bridge's folder (`bridgeCwd`).

   From then on the watchdog keeps the bridge up without you: it launches iTerm2 when it is not
   running (after a reboot), and replaces a bridge that has not synced for 3 minutes (stuck on a dialog).

5. Check: `./install/install.sh --check` in a shell, or `/office doctor` in any
   session.

## Container edition

The same office in one Linux container, for Linux, Windows (Docker Desktop or
WSL), or a Mac where you would rather box the sessions in. No iTerm2: the
sessions run in tmux windows inside the container, and closing your terminal
leaves them running. Design notes and the details:
[docs/container-edition.md](docs/container-edition.md).

1. Publish your copy of the page (*Install*, step 3), or use the one you have.
2. Start it with your project folders:

   ```sh
   install/container/run.sh <published page URL> ~/projects [more folders…]
   ```

   It runs with your own `HOME` path and mounts each folder where it is on
   your computer, with your rules, skills, hooks and settings from `~/.claude`
   (read-only) and the projects' memory, so sessions in it work as they do
   outside. On the first start it copies this computer's Claude login into the
   container (from `~/.claude/.credentials.json`, or the macOS keychain), so
   there is no second login, and runs `office-setup` in your terminal for what
   is left: accepting bypass permissions once (or the whole login when this
   computer has none).
3. From then on:

   | to | run |
   |---|---|
   | start it again (same folders, same logins) | `install/container/run.sh` |
   | change the logins or Jira, with no restart | `docker exec -it session-office office-setup` (or `… office-setup jira`) |
   | look inside | `docker exec -it session-office tmux attach`: click a window's name, `Ctrl+b d` leaves |
   | update Claude Code or the image | `install/container/run.sh` again (it rebuilds with the latest Claude Code, looked up on npm; `CLAUDE_CODE_VERSION=<number>` picks a version). It replaces the container, so every session in it ends: resume each with `claude --resume <id>` |

4. Your own tools and logins stay on your computer, in
   `~/.config/session-office`, never in this repository (examples in
   `install/container/examples`):

   | file | for |
   |---|---|
   | `tools` | common tools built into the image, by name: `codex gh glab uv kubectl docker playwright dotnet ssh` (asked on the first start; `docker` also hands over this computer's Docker socket) |
   | `Dockerfile` | anything else your sessions use (a database client…), built `FROM session-office` |
   | `mounts` | the files and folders their logins live in, mounted at the same path; `~/.claude:rw` makes your Claude Code and Codex setup read-write (read-only otherwise); `/var/run/docker.sock` for tests that run `docker compose`. That is this computer's Docker: a bind mount (`- .:/app`) works only inside the project folders, the one place both see; elsewhere it mounts an empty folder without an error |
   | `env` | variables |
   | `env.sh` | a script whose `KEY=value` lines become variables on each start: a login kept only in the macOS keychain |
   | `keychain` | keychain items skills read with `security find-generic-password`; the container answers them the same way |

One page, one bridge: if a Mac bridge and a container (or two computers) sync
the same page, the one that started later stands by and the page says so. To
use both, publish a second page for one of them.

## Straight on Linux or WSL

The office with no container: the sessions run in tmux windows on the machine
itself and see all of it (your files, tools, logins), as on a Mac. Use it on a
Linux machine, or in WSL on Windows, when you do not want the sessions boxed in;
the container edition above keeps them apart from the machine instead.

1. Install Claude Code, Node.js, tmux 3.2 or later and zsh
   (`sudo apt install tmux zsh`), and cron if the bridge should come back on
   its own (on WSL, `sudo service cron start` or systemd on in `/etc/wsl.conf`).
2. Publish your copy of the page (*Install*, step 3), then:

   ```sh
   install/linux/install.sh <published page URL> ~/projects [more folders…]
   ```

   It writes `~/.claude/office/config.json`, adds the office's hooks to
   `~/.claude/settings.json` (backup next to it), puts the mod live in
   `~/.claude/office/live-mod`, and has cron start the bridge every minute it is
   not running. On the first run it opens Claude Code for the login: accept
   bypass permissions mode, then `/exit`.
3. From then on: `tmux attach -t office` to see the sessions; the same command
   with no arguments puts a new version of the mod live; `--uninstall` takes it
   all off again (config and desk cards stay).

## Updating

After `git pull`, each part updates on its own:

| what changed | how to update |
|---|---|
| `mod/` (the office mod) | `claude plugin update office@session-office`, then restart your sessions and the bridge tab (close it; the watchdog reopens one within a minute). With `CLAUDE_CODE_PLUGIN_DIRS`, point it at a copy rather than this repository's `mod/` (saving a file there reloads every running session, half-done edits included): `./install/deploy-mod.sh` copies `mod/` to `~/.claude/office/live-mod` once it parses, and the sessions reload |
| `page/` (the page) | in a session started in this folder, ask it to publish `page/session-office.html` to your existing URL (`officeUrl`); the database and the sprites stay |
| `install/` (watchdog, hook) | run `./install/install.sh` again; an existing `config.json` is kept |

## Commands

| | |
|---|---|
| `/office` | the page's link, this session's desk, and whether the setup checks pass |
| `/office doctor` | checks the config, this session's desk card, the bridge, and whether this mod's hooks ran (a plugin of a higher tier can skip them) |
| `/office name <text>` | the desk's nameplate (empty clears it); the session title follows (it runs `/rename`, and `/rename` in turn sets the nameplate). You can also type it in the page's reply box, or ask the session to rename itself |
| `/office project <text>` | the project / topic this desk belongs to (empty goes back to the branch ticket or the repo); sessions of one project share a board. Only a project team's desks show the project line, its ✎ and the board on the page |
| `/office status` | the bridge's last round |
| `/office bridge` / `/office bridge off` | make this session the bridge, or stop |

Every session runs the same checks 15 seconds after it starts and shows a
one-line notice only when one fails.

## Configuration — `~/.claude/office/config.json`

The page's Settings (⚙) writes the optional features here for you; you can still edit the file by hand and restart the bridge tab.

| key | meaning |
|---|---|
| `officeUrl` | your published page |
| `bridgeCwd` | the folder the bridge session runs in |
| `jira` | `null`, or `{ "site", "email", "tokenFile"? }` — with it, ticket keys on the work list link to Jira, and a session's `work import` fetches the named tickets (the token is read from `tokenFile`, default `~/.jira_api_token`, and passed to curl on stdin, never on argv); without it the list works the same, with plain keys. `jql` (default: your open tickets) is what `work inbox` lists, the tickets not on the list yet; nothing is fetched by query on a schedule |
| `codex` | `false` hides the Codex secretary and its questions |
| `tutor` | `false` hides the English tutor |
| `analyst` | `false` hides the usage analyst |
| `city` | `{ "lat", "lng" }` for sunrise and sunset outside the window |
| `newSessionDirs` | folders offered when opening a new session from the page |
| `sleepAfterMin` | minutes a desk waits on you before it sleeps (default 30); `0` turns sleeping off |
| `language` | `"zh-TW"` (default) or `"en"`: the language sessions reply in, and their headings (`## 要你決定` / `## Decisions for you`), until someone presses the page's 中 / EN switch. From then on the switch decides, for every desk. The page itself follows the browser's language until the switch is pressed |

Only `jira.site`, `codex`, `tutor`, `analyst`, `city` and `newSessionDirs` reach the page (as
`meta/config`); the Jira email and token stay on your machine.

## Sprites

`install/setup.sh` copies a default set of plain pixel people from
`page/default-chars/` into `page/chars/` (drawn by
`install/default-sprites.mjs`): they are this repository's own, under its
license.

For nicer ones, use Pipoya's free pack, **PIPOYA FREE RPG Character Sprites
32x32** (https://pipoya.itch.io/pipoya-free-rpg-character-sprites-32x32). Its
license allows use and editing but not redistribution, so those images are not
in this repository: download the pack, run
`node install/build-sprites.mjs <the zip>` (it overwrites `page/chars/`: you,
the Codex secretary, and four character pools), and publish those files to
your page again at `chars/<file name>`.

## English tutor

The teacher at her own desk below your office translates what you paste,
paragraph by paragraph, original beside translation: Chinese into English, and
anything else into Traditional Chinese. Ask her about a translation, or how to
say something, with “Ask”. She asks Claude from the page itself (the `sample`
capability, on your own claude.ai usage), so she works without the bridge; the
first time, claude.ai asks you to allow it.

She also has a word of the day: an English word engineers in Taiwan often
misuse, with its meaning, an example from that kind of work, and the usual
mistake. Her name tag says so until you open her that day; the first open of the
day picks it, one short call. Past words are kept in the `words` collection, and
the page checks new picks against them itself, so the request never carries that
history and stays the same size however long you use it.

## Usage analyst

Click yourself to see what is left of your 5-hour and weekly limits and when
each resets. The analyst at the desk next to the tutor's goes further: from the
bridge's usage history (`meta/usage`, a reading a minute, kept 8 days) she
forecasts when each limit runs out at the recent rate, lists the live sessions
by cost, and answers questions about it, asking Claude the same way the tutor does.

## Work secretary

The secretary at the desk after the analyst's keeps an eye on the work list.
Her panel shows where the list stands (cards by status, who each waiting card
waits on) and, with Jira connected, your open tickets that are not on the list
yet, checked once when the panel opens (再查一次 asks again; nothing runs on a
schedule), each with an import button. Ask her about the list (“what is left
under PROJ-42”, “what waits on someone”) and she answers from the page the way
the analyst does. Without Jira she shows the list's state and takes questions.

## Asking Codex

Click the Codex secretary (on a phone, 問 Codex above the list) to ask Codex a
question about a folder. The page writes it to `codexAsks`; the bridge runs
`codex exec` read-only in that folder in the background (no terminal tab opens)
and writes the answer back. A follow-up in the same folder resumes the same Codex
thread until you press 新對話. One question runs at a time, for up to 10 minutes;
停止 ends it. Answers are cleared after three days.

## Project teams

Pick 專案 (project) in the page's 新開 form, give a goal, limits, a folder and a
member limit (3 by default), and you get a **lead** session:

- The lead plans first (tasks, scope, order, what it decides itself) and hires
  no one until you approve the plan. It then opens **members** with its `hire`
  tool and gives each a dispatch: a role (build, verify, look up), the scope and
  when it is done. Whoever built something never verifies it.
- You talk only to the lead. A question a member leaves in its own report is
  forwarded to the lead. An item the lead ends with `→ <member desk>` sends your
  answer straight into that member's session, as your own words.
- Each project has a task list (the `task` tool) and a row in the overview above
  the roster: how far it is, where it is stuck, the questions waiting on you,
  and the to-dos only you can do at the computer.
- The lead keeps its decisions and members' proven findings in the project's
  handoff file (`~/.claude/office/handoffs/<project>.md`). When its own
  conversation passes 300k tokens (or 80% of a smaller window) it brings that file up to date and hands
  the team to a fresh lead of the same name by itself (the `handover` tool): the
  new lead carries on with the approved plan, takes over the to-do list and
  closes the old one. When a member's passes 300k tokens (or 60%), the lead has the member hand
  over the same way.
- 收尾 (wrap up) in the overview asks the lead to take stock, hand off what is
  left, run a retrospective and dismiss the members.

## Report format

The mod adds a note to every prompt asking the model to end its answer with a
`## 要你決定` (decisions for you) section when it needs your input: one numbered
question per item, its options as (a) (b) (c), the recommended one marked
（建議）. The page shows that section as its own block. Answer by number
(`1. a 2. b`); a lone question takes a bare letter. Questions you have not
answered stay open item by item until you do, and a report you have not seen is
kept above the newest one until you open it. Things only you can do at the
computer are listed as to-dos tagged 〔等你・電腦〕 instead.

## License

MIT for the code in this repository, the default character sprites included.
Sprites you build from Pipoya's pack are Pipoya's and follow Pipoya's own terms.
