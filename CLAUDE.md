# Session Office — code map for agents

A map, not a log: where things live and how data flows. Keep it under 60 lines;
lessons and history go to commit messages or `docs/`. Locate code by the
function names below (grep them), never by line number. Overview: `README.md`.

## Data flow

```
session (mod) → ~/.claude/office/desks/<id>.json → bridge (ArtifactData) → page
page → `desks` / `requests` docs → bridge → ~/.claude/office/inbox/<id>.json → session
```

| Doc (page reads it in the `onSnapshot` block) | Written by (register.tsx) | Rendered by (page) |
|---|---|---|
| `meta/config` | `loadConfig` | `applyConfig` |
| `work/list` (the work list; the page's edits come back as `workEdits`), `work/inbox` (the Jira tickets not on it, for the work secretary's panel) | `syncWork` (`applyWorkOp`, `mergeJira` for a Jira import, `fetchJiraIssue`; `work inbox` asks `fetchJiraQuery` in the session) | `renderWork`, `workCard` |
| `prefs/lang` (written by the page's 中 / EN switch) | `heartbeat` copies it to `lang.json`; `readUiLang`, `LANG_CONTEXT` | `LANG_CHOSEN` |
| `meta/codex`, `codexAsks` | `syncCodex`, `serveCodexAsks` | `drawCodex`, `openCodex`, `renderCodex` |
| `meta/usage`, `meta/bridge` | `recordUsage`, `heartbeat` | `analystText`, `judgeBridge` (header light) |
| `meta/events` | `syncEvents` (last 100 lines of `events.log`) | `drawGuard`, `renderEvents` |
| `desks` | `bridgeTick` (from desk files) | `renderRoster`, `draw`, `fillModal` |
| `requests` (kind `lead` opens a project lead) | `openRequestedSessions`, `openHires` | `openSpawn`, `applySpawnMode` |
| `tasks`, `boards/*` | `syncTasks`, `syncBoards` | `projectOverview`, `watchBoard` |

When a desk behaved oddly (a project that changed back, an instruction that
never ran, a state that flipped), read `~/.claude/office/events.log` first:
one JSON line per mod load, instruction, state or project change, failed
delivery, forward and context warning (`logEvent`), UTC, 7 days, this Mac only.

## mod/hooks/register.tsx (one file; `// ----` marks worker, bridge, hooks)

- **worker** — the desk card: `saveDesk`, `patch`, `setProject`, `checkPermission`,
  `checkBackground`; page instructions: `takeInstruction`, `deliver`, `pause`, `switchModel`.
- **bridge** — `bridgeTick` is the loop; `putMeta` / `putDoc` (every page-database write: a document
  that exists takes a write only with its `if_version`, so a bare `set` lands once and never again),
  `assignSeats`, `runChecks`, `doctor`;
  teams: `forwardQuestions`, `warnMemberContext`, `openHires` (`teamTaken`, `tellHireFailures`).
- **hooks** — `prompt.submit` adds `REPORT_FORMAT`, the board, `LEAD_CONTEXT` /
  `MEMBER_CONTEXT` (once, as `roleShown` tracks), `handoffDrift`, `leadHandsOn`, `OPEN_QUESTIONS_CONTEXT`
  (`questionsLeft`); `turn.complete` sets the report, `asked` and `history`.

## page/session-office.html (one file: HTML, CSS, then one script)

- **Strings** — `I18N` has a `zh` and an `en` table; add every key to both (`tt`).
- **Canvas** — `layout`, `tick`, `draw`, `drawDesk`, `drawActor`, `nameTag`, `syncActors` (queue).
- **Desk modal** — `fillModal`, `splitDecide` / `openDecide` (the `## 要你決定` and `## 待處理` blocks;
  a reply's headings count at a line start and outside code blocks, the mod reads them the same way),
  `renderUnread` / `markRead` (reads), `routeAnswers` (`→ desk`), `send`, `instruct`.
- **Colors** — text on a bubble or `.report` stays dark in the dark theme too: a block inside one takes
  `--bubble` / `--bubble-fg` / `--bubble-muted`, not `--panel` / `--muted`. Look at both themes.
- **Side panels** — `renderRoster`, `projectOverview`, `openSpawn`, `openTutor`, `openAnalyst`, `bossCard`.

## Testing in a separate office

A second office keeps test desks off the page in use: its own folder with a
`config.json` whose `officeUrl` is another published copy of the page. Start its
bridge and desks with `CLAUDE_OFFICE_DIR=<folder> OFFICE_HOOK_DIR=<folder>/hook
CLAUDE_CODE_PLUGIN_DIRS=<repo>/mod` (the bridge also `CLAUDE_OFFICE_BRIDGE=1`), in a
folder already trusted. The watchdog takes a claude process for the live bridge by
`CLAUDE_OFFICE_BRIDGE=1` in its environment, unless its `CLAUDE_OFFICE_DIR` names
another folder, so a test bridge keeps that variable set. These sessions load the
repository's `mod/`, so a save here reloads them, and only them.
`install/test-office.py` drives one idle desk of a test office through the flows that
break most often (answers, pause, reloads, background work) and checks its desk file.

## Shipping a change

How each part goes live: README → Updating. Sessions load the mod from
`~/.claude/office/live-mod`, so saving here reloads nobody; `install/deploy-mod.sh`
checks it parses and copies `mod/` there, and every running session reloads once.
So the load path must be safe to run again, and a value read from the process
environment must not override what the desk saved since (`tsc` is not the engine's
check; a mod that does not parse leaves new sessions, the bridge too, with none). Then
confirm the bridge took it: its tick count in `~/.claude/office/bridge.json`
starts again from 1, within a minute. Check the page by screenshots: it runs in a
cross-origin frame. Several sessions work here: `git add` only your own hunks.
A reload lands between turns, right after `turn.complete` (sometimes after a tool
call inside a turn). The new copy starts with empty module memory, so what a turn
still needs goes on the desk (`turnOf`), and a bridge's "already told" marks go in a
file (`quiet-told.json`, `ctx-warned.json`), or a deploy tells everyone again. A child process the old copy started is
killed, so a hook's last write must finish before the hook returns and must not go
through `$.process.run`. The old copy's timers may keep firing, so `saveDesk`
stops a copy that a newer one replaced. Before deploying a change to the load path or
to desk writes, run `install/test-office.py`; its S5 is a reload right as a turn ends.
A change a user would notice adds a line under `## [Unreleased]` in `CHANGELOG.md`
in the same commit; a release renames it to the version, tags `vX.Y.Z`, and
`gh release create` takes that section as its notes.
