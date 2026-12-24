# Session Office in a container — design notes

A way to run Session Office on Linux and Windows without porting it to each:
the sessions and the bridge run in one Linux container, in tmux windows, and
the person attaches to tmux from whatever terminal they use. The Mac edition
(iTerm2 + launchd) stays as it is. Written 2026-12-02; a first version is in
`install/container/`.

## Why a container, not a port per platform

What ties Session Office to macOS is the terminal: opening a tab for a new
session, closing it on 開除, opening one for a model switch, all through
AppleScript to iTerm2, plus launchd keeping the bridge running. A port per
platform means a Windows Terminal version, a Linux version, and so on.

In a container it is always Linux, and tmux does all of it:

| part | Mac | container |
|---|---|---|
| open a new session from the page | iTerm2 tab (AppleScript) | `tmux new-window` |
| 開除 closes the tab | close the iTerm2 session on that tty | `tmux kill-pane` |
| switch model | a new iTerm2 tab resumes the session | a new tmux window resumes it |
| which tab a session is in | its tty (`/dev/ttys012`) | its pane (`tmux:%5`) |
| bridge kept running | launchd + `bridge-watchdog.sh` | the container's restart policy + a loop in its entrypoint |
| settings hooks | `install.sh` | the entrypoint, the same `office-hook.sh` |

The mod picks the terminal in `openTab` / `closeTerminal` / `ownTty`:
`CLAUDE_OFFICE_TERMINAL` (`tmux` or `iterm`), otherwise tmux when the session
runs inside tmux, iTerm2 otherwise. The container sets `tmux`.

The page does not change: it is still the claude.ai artifact, and the bridge in
the container writes to it like the one on a Mac.

## Running it

```sh
install/container/run.sh <published page URL> <project folder> [more folders…]
docker exec -it session-office tmux attach
```

`install/setup.sh` runs this for you after its setup helper (README, *Install*).
On the first start `run.sh` copies this computer's Claude login into the
container once (`~/.claude/.credentials.json`, or the macOS keychain item
`Claude Code-credentials`): a copy, not a mount, because Claude Code replaces
the file when it refreshes the login; from then on each side refreshes its own.
Then it runs `office-setup` in your terminal for what is left: accepting
bypass permissions once, in the bridge's folder and mode (or the whole login
when this computer has none). Jira (site, email, API token; the token stays in
`~/.jira_api_token`, only you can read it) and the Codex login (a link and a
code, opened in any browser) are `office-setup jira` and `office-setup codex`.
The setup helper used to be a desk inside the container (2026-12-23); it could
only hand you commands to run on the computer, so it now runs on the computer,
before the container. Run `office-setup` again any time,
with no restart: `docker exec -it session-office office-setup` (or
`office-setup jira`, `codex`, `claude`); the bridge reads `config.json` again
when it changes. `Ctrl+b d` leaves an attached tmux running. The login and desk cards live in the `session-office-home` volume, so
later starts need none of that; `run.sh` alone starts again with the same folders.

### Same paths as on the host

The container runs with your own `HOME` path (`/Users/<you>` on a Mac, your WSL
home on Windows), and each project folder is mounted where it is on the host. So
what names a path works unchanged: the hooks in `settings.json`
(`bash /Users/<you>/.claude/hooks/…`), each project's memory, which Claude Code
keeps under `~/.claude/projects/<the project's path>/memory`, and a new session
opened from the page in any of the folders. From the host's `~/.claude`:

| what | how |
|---|---|
| `CLAUDE.md`, `skills`, `hooks`, `commands`, `agents`, `scripts`, `bin`, `statusline-command.sh`, and Codex's `~/.codex/{AGENTS.md,hooks,hooks.json,skills}` | read-only, or read-write with a line `~/.claude:rw` in `mounts` (to work on that setup from the container); a link (`skills` → elsewhere) is followed |
| `settings.json` | read-only at `/opt/host-claude`; the entrypoint copies it and adds the office hooks |
| `projects/` | read-write: memory is kept up to date both ways, and conversations land there as on the host |
| `office/` | not shared: the container's office is its own (in the volume) |

These are mounts, not copies: a skill or rule changed on the host is what the
next session in the container reads. Tools the hooks need go into the image
(`jq` is there; 2026-12-13 the host's seven hook test suites all pass in it).

### Your own tools and logins

The image has what Session Office needs and nothing of yours. What your sessions
use on top (gh, glab, Codex, a database client, a token file one of your skills
reads) you add in `~/.config/session-office` on your computer, never in this
repo; `run.sh` picks it up on each start (`OFFICE_CONFIG_DIR` moves the folder).
Copy what fits from `install/container/examples`:

| file | what it does |
|---|---|
| `tools` | the common tools built into the image, by name (`codex gh glab uv kubectl docker playwright dotnet ssh`, what each is in `install/container/tools.sh`); asked on the first start |
| `Dockerfile` | built `FROM session-office` after the base image: anything the `tools` list does not cover (a database client…) |
| `mounts` | the files and folders those tools keep their logins in, one per line (`~` allowed, `#` starts a comment), mounted at the same path: read-only, or read-write with `:rw` (a CLI that refreshes its own token, like `~/.codex`). A path that is not on your computer is skipped and said so |
| `env` | `KEY=value` lines handed to the container (`docker --env-file`) |
| `keychain` | keychain items the sessions read with `security find-generic-password` (as skills that use a CI token or a database password do), one `service account` per line (a Tab between them when either holds spaces; otherwise the last word is the account): read from the macOS keychain on each start and handed over as variables, never written to a file. The container's own `security` command answers `find-generic-password` from them the way macOS does (`-w` for the secret, the item's account and service without it, exit 44 when it is not there), so those skills work unchanged |
| `env.sh` | a script run on each start, whose `KEY=value` lines are handed over the same way: for a login kept only in the macOS keychain, read with `security find-generic-password -w`. Nothing lands in a file, though `docker inspect` shows it, as it shows every container variable. The example reads glab's token (stored as `go-keyring-base64:…`) into `GITLAB_TOKEN`; with `GITLAB_HOST` in `env`, glab in the container keeps its own config instead of the Mac's, which says to read the keychain |
| `secrets/` | on a Linux host, which has no keychain: the passwords and tokens the sessions read with `security find-generic-password`, in `secrets/items.json` (the folder 0700, the file 0600). Link `install/container/security.py` as `security` on the host's PATH and keep them with the commands you would use on a Mac: `security add-generic-password -s <service> -a <account> -w` (`-w` last: the password is asked twice, hidden), `-U` to change one, `delete-generic-password` to remove one. run.sh mounts this folder read-only in the container, whose `security` reads the file at every call, so a changed password applies at once, with no restart (a restart would end the sessions); writing there says to run the command on the host |
| `crontab` | scheduled jobs run in the container by `office-cron`: the usual five fields (minute hour day-of-month month day-of-week; `*`, numbers, ranges, steps, lists) and a command run with bash in your home folder, in the host's time zone. Read every minute, so a change applies with no restart; what jobs print goes to `~/.claude/office/cron.log`. For a scheduled site log-in, for example, with its password in `secrets/` |

So you log in to each tool once on your computer, as you do now, and the
sessions in the container use the same login. With the Codex CLI in your image,
a new office starts with Codex on. A login kept only in the macOS keychain comes
in through `env.sh` (2026-12-14: glab on a company GitLab this way).

Owners: the container's user has your home path in `/etc/passwd` as well as in
`HOME`, so ssh finds `~/.ssh` (it asks the system, not `HOME`). On a Mac, Docker
Desktop shows your files to the container's user as its own. On Linux (and WSL), `run.sh` builds the image with your user and group ids,
so the container can read a `0600` key under `~/.ssh` and what it writes in your
projects is yours. The folders above a mount inside the home volume
(`~/.config` for `~/.config/gh`) are made beforehand, owned by the container's
user, so other tools can still write next to it.

## What a session can and cannot do in it

The container is where the sessions work, so their tools must be there:

- **Projects** are mounted at their own paths (see above). On Windows, keep
  them in the WSL file system; a mounted Windows drive is slow.
- **Files for you** go where they go on a Mac: unless you asked for a file, a
  session puts what you need in its reply or an Artifact link, and a file you
  asked for lands in `~/SessionOffice/交件` on your computer (`run.sh` mounts it
  at the same path; `OFFICE_OUTBOX` changes it). There is no clipboard in the
  container, nor on a Mac any more: text to paste comes in a code block with a
  複製 button on the page.
- **Tools** (git is there): the common ones by name in `tools` (gh, glab,
  Codex, uv, kubectl, docker, playwright, dotnet, ssh), anything else in your own
  `Dockerfile`; their logins come in through `mounts` or `env` (see above). The
  macOS keychain is not reachable.
- **Docker inside** (tests that run `docker compose`): `/var/run/docker.sock`
  in `mounts`, or `docker` in `tools`, gives the sessions this computer's Docker
  (`run.sh` adds the container's user to the socket's group), and `docker` in
  `tools` installs the CLI and compose. Since the paths are the host's, what a compose
  file mounts from the project resolves on the host too. The example `Dockerfile`
  makes `/bin/sh` bash, as on a Mac: scripts run with `sh` that use `[[ ]]`,
  `**` or `$RANDOM` stop under Debian's dash (2026-12-14: a .NET repo's
  `mr-test.sh` passed its 202 tests in the container, exit status as on the
  Mac).
- **Claude in Chrome** talks to the host's Chrome and does not reach in.
- **Codex** is on when `tools` has `codex` (and its login is in the container,
  or `mounts` brings `~/.codex:rw`); off otherwise.

So it suits Linux and Windows users, and anyone who wants their sessions
boxed in. A Mac user keeps the iTerm2 edition.

## Open questions

1. Does tmux's mouse mode make switching windows easy enough for someone who has never used tmux, or should the page show the key for each desk (`Ctrl+b 3`)?
2. ✅ Which tools go into the base image: only what Session Office needs; each person adds theirs in `~/.config/session-office/Dockerfile`, built `FROM` it (2026-12-14).
3. Can one image serve both Windows (Docker Desktop) and Linux hosts without changes to `run.sh`? A PowerShell `run.ps1` is likely needed.
4. Logins kept in the macOS keychain (a site's saved password for a scheduled log-in, a CI token, a jump host key) cannot be read in the container. Working as on a Mac needs a way to bring them in: a file only the user can read, mounted read-only, or environment variables from a secrets manager. A login kept in a file now comes in through `mounts`, and one kept only in the keychain through `env.sh`, read at each start (2026-12-14). On a Linux host they are kept in `secrets/`, read at every call, and a scheduled job (a site log-in) runs from `crontab` (2026-12-15).

## Steps

1. ✅ Terminal interface in the mod (`openTab`, `closeTerminal`, `ownTty`), Mac behavior unchanged.
2. ✅ `install/container/`: Dockerfile, entrypoint (hooks, tmux, bridge watchdog), `run.sh`.
3. ✅ Tested in a container on a Mac (2026-12-02, OrbStack): the bridge syncs desks to the page; a new session
   from the page opens a tmux window named after it; 開除 closes it; a permission dialog answered on the page
   (拒絕) reaches the hook. Found on the way and fixed: a bridge started before the first `/login` has no
   artifact tools until it starts again (the entrypoint now restarts it once); tmux needs a UTF-8 locale for
   Chinese names; auto-update cannot write inside the image, so it is off.
4. Ask someone on Windows to run it.

Note: an account whose organization turns on auto mode starts container sessions in it too, so most
commands run without a permission dialog; `--permission-mode default` brings the dialogs back.
