# Session Office on Windows — design notes

Not built, and not tested on Windows. These notes list what ties Session Office
to macOS today, what each part would need on Windows, and the order to build
it in. Written 2026-12-01 against the code of that date.

## What already works anywhere

Claude Code runs on Windows, and the `office` mod runs inside Claude Code. So
most of Session Office does not depend on the operating system:

- desk cards, reports, open questions and background work;
- instructions from the page (each session reads its inbox file);
- the page and its database (a claude.ai artifact).

## What ties it to macOS

| part | today | on Windows | |
|---|---|---|---|
| open a new session from the page | AppleScript makes iTerm2 open a tab and type the command (`openTab`, the new-session handler) | `wt.exe new-tab -d <folder> <command>` (Windows Terminal) | straightforward |
| the command typed into that tab | POSIX shell: `cd … && VAR=… claude …`, `TAB_EXIT`, `shellQuote` | PowerShell: `$env:VAR=…; claude …`, its own quoting | straightforward |
| which tab a session runs in | `ps -o tty= -p $PPID` gives its tty (`ownTty`) | no tty; keep the pid only | straightforward |
| 開除 closes the tab | AppleScript finds the iTerm2 session with that tty and closes it (`closeTerminal`) | Windows Terminal cannot close a tab from outside. The session ends with `/exit`, and the tab closes only if it was started to exit with its command | reduced |
| switch model | AppleScript opens a tab that waits for the old process (`kill -0`), then resumes with the new model | the tab opening works as above; the wait loop needs a PowerShell version (`Wait-Process`) | to check |
| permission hook | `install/office-hook.sh`, run by `/bin/zsh` from `settings.json` | a PowerShell version, or the same script under Git Bash if Claude Code runs hooks there | to check |
| bridge kept running | launchd starts `bridge-watchdog.sh`, which opens the bridge in an iTerm2 tab | Task Scheduler at logon, or the person opens the bridge tab by hand | to check |
| install and check | `install/install.sh`, `install/check.sh` (bash) | PowerShell versions | straightforward |

## Shape

Put the terminal behind one small interface in the mod, chosen by
`process.platform`:

- `openTab(cwd, env, command)`: iTerm2 on macOS, Windows Terminal on Windows;
- `ownTerminal()`: the tty on macOS, `null` on Windows;
- `closeTab(terminal, pid)`: closes the tab on macOS, does nothing on Windows (the session's own `/exit` ends it);
- `quote` / `envPrefix`: POSIX or PowerShell.

The four call sites that run `osascript` today go through this interface
instead. Features the platform cannot do stay visible on the page but say why
they are off, instead of failing.

WSL counts as Linux: no iTerm2 and no launchd either, so it would need a third
implementation of the same interface (for example `tmux` or the desktop's
terminal).

## Open questions

1. Under native Windows, which shell does Claude Code use to run a `command` hook? If it is Git Bash, `office-hook.sh` may work unchanged apart from its `/bin/zsh` path.
2. Can a Windows Terminal tab started with `wt.exe` be made to close when its `claude` process ends, so 開除 still clears it?
3. Does `$.process.run` in the mod engine resolve `wt.exe` and `powershell.exe` on `PATH` the same way it resolves `osascript`?
4. Who tests it: each step needs a Windows machine with Claude Code and Windows Terminal.

## Steps, if built

1. **Terminal interface on macOS only**: move the existing AppleScript calls behind the interface, with no change in behavior. Check it with `install/test-office.py`.
2. **Windows, core**: install script, permission hook, opening sessions from the page. Closing tabs and switching models are shown as off.
3. **Windows, the rest**: model switch, bridge kept running, closing tabs if question 2 has an answer.
