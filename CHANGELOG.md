# Changelog

What changed in each release of Session Office. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Changes not yet released are kept
under **Unreleased**.

## [Unreleased]

### Added

- A desk that has waited on you for 30 minutes with nothing running goes to
  sleep: its process ends (the tab closes), its row stays on the page as 休眠,
  and an instruction from the page or a teammate's SendMessage wakes it: the
  bridge resumes the same conversation in a new tab (`claude --resume`), so
  nothing is handed over by hand. A lead sleeps only when no member of its
  team is awake. A message sent to a sleeping desk is queued and handed to it
  once it is up; a desk that fails to wake twice says so on its row. Tests:
  install/test-sleep.mjs.

### Changed

- A reply's `## 要你決定` no longer brings back an item as it was asked: the
  session is told to look each open item up first (its MR, ticket, job, a
  teammate's result, its own later work), drop one settled meanwhile and
  rewrite one whose situation changed, before carrying it over.

- The work list's groups (by status and by parent) all start folded, with
  the count in the title; a group you open or close stays as you left it,
  as before. Only 完成 started folded until now.
- A step that cannot be undone, such as a merge, no longer waits for the
  user's own 允許 when the user's own rules or settings permit that kind of
  step for good, the lead's dispatch quotes that permission and the member's
  session shows no prompt for it. Deleting, a command auto mode blocks and
  any step that does prompt still wait for the user.

### Fixed

- Each update of the mod made every desk's next turn carry the role rules and
  the report format in full again (about 20k characters), into a conversation
  that still held them: what a desk was already shown lived only in memory.
  It is kept in the store now, so only a compaction or a /clear sends them
  again.
- A member whose last turn messaged its lead was still reported to the lead
  as stopped without reporting, when its task stayed at 進行中 while it
  waited for the next step; such a member is no longer reported.

- A machine or container restart cleared every desk that was awake, conversations
  and all (2026-12-30: a lead and its members, gone from the page overnight).
  A desk last seen before the boot now goes to sleep instead, so the next
  instruction or message resumes it; one dismissed before stays gone. A wake
  whose tab closes again at once (a conversation cut off mid-call needs a first
  message to resume) is retried right away with one. Tests: install/test-sleep.mjs.
- A member waiting hours on its own background work (an MR or ticket watch)
  had its lead told it was quiet every 15 minutes: each round the member
  retitled its task, which started the count over. One wait past two hours
  is now told once.
- A member at work was reported quiet to its lead after 10 minutes without
  a report, though members report only when done, stuck or needing a
  decision, and the lead's question then interrupted it. A tool call now
  counts as a sign of work: the lead is told only after 10 minutes with no
  tool call either. The page's count of this check starts over from the fix.

- A permission answered on the page that Claude Code did not take (the
  terminal dialog stayed open) left the desk as 權限已處理 for a day, with the
  page's instructions queued behind it. Now, 30 seconds after the page's
  answer with the call still not settled, the desk's tmux pane is looked at:
  if the dialog is still on the screen, the request goes back on the desk for
  the terminal only (no 允許／拒絕 on the page), with the reason, until the
  call settles; a call that is simply running long is left alone. Without a
  tmux pane the time alone decides. Tests: install/test-perm-handled.mjs.
- Selecting text in a desk's window (to copy a line on a phone) was dropped
  every few seconds by the sync rebuilding the window's sections; the rebuild
  now waits until the selection is gone.

- After 允許 on the page (or an answer in the terminal) the desk went back to
  work but kept the 「等你確認權限」 notice as its report until the turn
  ended, so the page went on showing the permission card; the last real
  report now comes back as soon as the permission is handled.
- A lead opened on a sub-ticket of the work list had its members counted
  under the parent by the bridge, so the bridge's own check of the member
  limit saw none of them; a team is now the project its members were hired
  with, as it is, so two sub-tickets of one parent keep a limit each.
- Rule 8 of the lead's instructions had a sentence spliced into the middle
  of another ("…without the page. When that item is a merge … is expected's
  note saying it was passed on"); the two sentences are whole again.
- A hire turned down (the member limit, an untrusted folder, no name) still
  counted as work given out, so a lead that then did the work itself in a
  long reply was not reminded to give it out.
- The task tool said 「已更新」 for an update of a task number the list does
  not have. It now says the number is not on the desk's copy of the list and
  names the numbers it has; the update still goes to the bridge (the copy can
  be seconds behind), which drops it without writing when the list has no
  such number.
- A desk's row the page had just written to (a read mark, an ack, an
  instruction, a permission answer) refused the bridge's write of that tick
  as version_mismatch, and the desk stayed a tick behind; the bridge now
  reads the row back and writes once more. A write the database took
  without naming a version (nothing changed) no longer counts as failed, and
  the bridge's heartbeat goes out every tick, not every other one, so a long
  tick no longer shows the bridge as down for a moment. Tests:
  install/test-desk-write.mjs.
- Two calls of one turn that both asked for permission (two delete_artifact
  calls, 2026-12-25) shared one request file, and any call returning in that
  turn (a shell command) marked the dialog settled: the page showed one
  prompt, said 權限已處理 when the shell command returned, and the second
  dialog waited unseen in the terminal for days with the desk at 工作中. Now
  only the call that asked settles its dialog (also when it is refused), and
  the second prompt waits its turn in the hook, then asks on the page anew.
  Tests: install/test-perm-asks.mjs, install/test-perm-queue.mjs.
- On a phone the 設定 and 新開 session windows could not be closed: a phone
  hides a window's × and uses a ‹ 回清單 button at the bottom, which these
  two did not have. They have it now, and their long forms scroll inside
  the window instead of pushing the buttons off the screen. The 設定 tile in the phone's row of
  characters is gone; ⚙ next to the language switch opens the same window.
- The lead's rules contradicted themselves on a step a member's auto mode
  refused: rule 8 said the page shows it on the lead's desk with 允許重跑,
  rule 9 still sent the user to the member's terminal tab. Rule 9 now says
  the same as rule 8, and the READMEs say where such a step can be allowed
  (the lead's desk for a member, the desk's own words for a single desk).
- A lead could go over its member limit, or open two desks of one name, by
  hiring several in one turn: hire counted only the desks already up. Hires
  not on a desk yet now count, and the bridge checks again before it opens
  one. A hire that does not come up (the clone or the tab failed, or no desk
  appeared within 10 minutes) is now told to the lead, and the events panel
  shows it in red with the reason.

### Security

- An attachment id from the page that is not a plain id (`../x`) is skipped;
  it became part of a file path, so it could write outside the office folder.
- The page loads DOMPurify 3.5.2 (was 3.0.9, older than the 3.1.3 fixes for
  sanitizer bypasses), and both scripts from the CDN carry an `integrity` hash.
- A permission card on the page says when a command is cut short (past 600
  characters) and shows a file's whole path, not only its name.
- The watchdog and `check.sh` know the bridge by `CLAUDE_OFFICE_BRIDGE=1` in
  its environment (or the pid in `bridge.json`), not by
  `--dangerously-skip-permissions`: a session of your own started with that flag
  was ended as a stuck bridge, and with no `bridge.json` yet it kept the watchdog
  from opening one.
- The README says that whoever can write to the page's data can run work on
  your Mac.

### Changed

- **The Jira column is now a work list.** The page's right-hand column shows what you
  work on (tickets, or items of your own) with a status (待做, 進行中, 等人, 完成), a
  parent, links between items (相關, 後續／前置, 擋住／被擋) and a note. Sessions keep it
  with the office `work` tool (add, update, link, unlink, remove, import); you add a card
  in the column's box, change a status, tick one done, or remove one; an unfolded card
  shows its note, its Jira state and its relations, each a jump to that card; 依母單 nests
  sub-items under their parent. A card done for 7 days leaves the column (the file keeps
  it). Jira is optional and no longer polled: `work import` fetches the tickets a session
  names (or refreshes the Jira cards already listed), keeping what a person wrote, and
  `work inbox` lists your open Jira tickets (`jira.jql`) not on the list yet, adding none,
  for when you ask a session what is new on Jira without opening it (an office
  without Jira has neither action in the tool); the
  installer no longer asks for Jira (`install.sh --jira`, `office-setup jira` still
  connect it, for ticket links and imports). A team's desks are grouped by a card's
  parent now, which Jira's parent field did before, so a team without Jira can set it.
  Data: `~/.claude/office/work/work.json`, the page's `work/list` and `workEdits` (an edit applied is
  deleted; a refused one stays, marked failed with the reason).
- **A work secretary**, at the desk after the usage analyst's (問 Codex row on a phone): her
  panel shows where the list stands (cards by status, who each 等人 card waits on), and
  with Jira, the open tickets of yours not on the list yet, checked once when the panel
  opens (再查一次 asks again; nothing on a schedule), each with an import button, the not
  started ones by default (a filter by stage shows the rest: in progress, or from status 400
  on, done and only followed, when the workflow numbers its statuses); ask her
  about the list and she answers from the page the way the analyst does, on the usage of
  whoever opens the page. Without Jira the panel has the list's state and the questions,
  and one line saying Jira would add the new tickets. Data: `work/inbox`.
- Install in three steps: install Claude Code, run
  `git clone … && cd session-office && install/setup.sh`, open the page.
  `install/setup.sh` logs you in to Claude Code, draws default characters, and
  opens a setup helper session on your computer that publishes the page and
  asks the edition (mac, container, linux), folders and tools; after `/exit` it
  runs that edition's installer in the same terminal, where you type anything
  it asks (bypass permissions, Jira's token). The setup helper desk inside the
  container is gone: it could not reach the computer, so all it could do was
  hand you commands.
- The container takes this computer's Claude login on its first start (a copy
  of `~/.claude/.credentials.json`, or the macOS keychain's): no second login.
  `office-setup` then asks only what is left of the bridge's questions,
  trusting its folder and (if not accepted yet) bypass permissions, and starts
  the bridge again afterwards.
- The page's getting-started steps follow the new install, and go once the
  office is installed (bridge up, settings saved): the floor then says only
  that no session has come in yet. The page credits its characters as its
  own or made from Pipoya's pack.
- `install/install.sh` takes the page URL from `OFFICE_URL`.
- A desk whose permission you answered on the page goes back to its seat at
  once, instead of standing in front of you until the session picks the answer up;
- Desks sit in two columns of pods at most, spread over the floor with an aisle between them, and further pods go downwards; a wide screen used to put three or more pods side by side.

- The options under 要你決定 can be tapped: a tap writes "1. a" into the reply
  box in place (tap again to take it out), 全照建議 picks every recommended
  option, and the box shows what goes out, so you can still add a note after
  it. Typed shortcuts are spelled out on send: "aba" is one letter per question
  in order, "照建議" takes the recommended ones. What the desk gets, and what
  goes on to members, is the same "1. a 2. b" as before.
- A hand-over no longer looks like two leads: in the minute or two before the
  old lead leaves, the new one was told to stand down and ask you which desk to
  keep. A lead handed over to the other is now the same lead, as a continued
  conversation is.
- A desk that reports while earlier reports of its sit unread is told so, and
  writes the new one whole, to stand in for them: where things stand now, without
  the figures a later finding overturned or the same wait told again. A reply
  that points back instead ("same as the last one", 同上一則) is sent back once
  by the Stop hook to be written whole. The page shows that newest report in full
  and folds the earlier unread ones into one line under it, each to open for its
  own words; their to-do changes merge into the to-do
  block (an item listed again keeps only its latest line), and opening the window
  reads them all.
- Unread reports are no longer dropped after five: the bridge keeps the older
  ones you have not read (up to 30) on the page until you read them.
- A lead's desk shows its members' permission dialogs too, with 允許 / 拒絕:
  pressing there answers the member's own dialog, so you no longer open each
  member's desk. A lead now tells you to press there. The README says how to
  turn commands auto mode blocks into such dialogs (`ask` rules: auto mode asks
  before its own check, tried with a force push it would block).

- On a large window the lead and member context notices start at 300k tokens
  instead of 80% / 60%: every call re-reads the whole conversation, so a desk at
  600k cost twice as much a call as one at 300k. Smaller windows keep the
  percentages.
- A lead whose conversation passes 80% of its window (was 70%) hands over by
  itself instead of asking the user to compact it or open a new lead: it brings
  its handoff file up to date and calls the new `handover` tool. The bridge
  opens a lead of the same name that carries on with the approved plan (the
  page's new-lead window would have it plan again and wait for approval); once
  in, it takes over the old lead's to-do file and marks the old lead's roster
  taken over. The old lead leaves by itself once its turn is over and its inbox
  is empty (a resume of it leaves again). Members keep reporting to the same
  name, and while both desks are there the office's notices go to the newer. Before, the user opened
  the new lead, told it to carry on and closed the old one by hand, and the old
  lead's to-dos vanished from the page with its desk.

- A lead hiring a member for work the dispatch names an issue key for (ABC-123)
  must put that key in the member's name; the hire is turned down with an
  example name otherwise. Work with no issue key names freely. On the page
  「查證 3」 and 「實作 QA2」 did not say who worked on what.
- A member adding the task its lead gave it moments earlier (within 2 minutes,
  before touching any other task, with a title sharing a few characters)
  updates the lead's task instead of adding a twin. One team's last 80 tasks
  held 32 twins, each marked 「與 #N 重複」 by hand.
- To-do files of desks gone for a week (no desk, no file touched in 7 days) are
  removed by the bridge.
- The English tutor's word of the day shows its pronunciation in KK phonetic
  symbols, as Taiwanese dictionaries print them (`ˋ` before the stressed
  syllable), beside the word and in the list of earlier words. Words picked
  before this have none.
- The bridge reads `config.json` again when it changes, so `install.sh --jira`
  (and, in the container, `office-setup`) applies without restarting the
  bridge.
- Works on Claude Code versions without the ArtifactData tool (gone by
  2.1.346, replaced by the claude-artifacts server's `db_get`, `db_list`,
  `db_query` and `db_write`): the bridge uses whichever the session has,
  through one adapter that hands back the old tool's shape, so the rest of the
  mod is unchanged. A list is read in pages and checked against the count
  each page reports, so an answer cut short fails the tick instead of making
  the bridge delete desks it did not see; a document too large for a list is
  read on its own. `install/test-db-adapter.mjs` checks it against answers
  taken from 2.1.346.
- One page, one bridge: a second bridge on the same page (the Mac and a
  container, or two computers with the same `officeUrl`) used to delete the
  other's desks every tick and open a requested session twice. Now a bridge
  that finds another one's heartbeat on the page, under a minute old, stands
  by instead of syncing, and the page shows a banner naming both computers;
  it takes over once the other's heartbeat has not moved for a minute
  (judged on its own clock, so computers whose clocks disagree still agree).
  Of two started together, the first keeps going; a bridge checks twice
  before its first sync, and keeps its start time across a mod reload. The
  bridge keeps its id in `~/.claude/office/bridge-id` (a second bridge on the
  same computer is told apart by its session); `CLAUDE_OFFICE_HOST` names
  the computer on the banner (default: `hostname -s`).
  `install/test-bridge-clash.mjs` checks it. Known gap: two bridges started
  within the same second can still both sync one round before one stands
  by (the desks it drops come back the next round).
- Sessions no longer send you to a file on their computer unless you asked
  for one: you read replies on the page, often on a phone, and in the
  container edition your computer cannot see their files at all. What you
  need goes in the reply, a long document is published as an Artifact and
  linked, and a file you asked for goes in one hand-off folder,
  `~/SessionOffice/交件` (`CLAUDE_OFFICE_OUTBOX`, and
  `CLAUDE_OFFICE_OUTBOX_HOST` for the path your computer sees), listed as
  〔等你・電腦〕. A reply that still names a file elsewhere is told so at the
  desk's next prompt (`localFile` in the events log, counted with the format
  slips on the page). `install/test-local-file.mjs` checks which paths count.
- Sessions no longer put text on the clipboard: what you are to paste comes
  in a code block, and every code block in a report has a 複製 button, on a
  phone too.
- A desk's project board now opens folded; click its heading to read
  the cards.
- Sessions now reply in the page's language: pressing the 中 / EN switch
  tells every desk, from its next turn, to write in Traditional Chinese or
  English, progress lines included, and its headings follow. Until the
  switch is pressed, `language` in `config.json` decides as before.
- A lead's reply that passes on a member's finished work (done, passed,
  merged) now comes over as 等你回覆, like a turn you started, instead of
  resting as 已回覆 <member>. Progress messages and the office's own notices
  still leave the desk at rest.
- A lead's member limit can be changed while the project runs: the lead's
  desk on the page has a 成員上限 picker (1–5). The lead's next hire follows it,
  and no turn starts.
- The decisions section (`## 要你決定`) now holds only choices the user must
  make (between options, an approval). A plain question for a fact or the
  state of things goes in the last sentence of the reply's body, and sources
  and links sit in the body next to what they back, not as a list at the end:
  a question like "which printer model?" read as a pending decision, and a
  closing source list showed up in the decisions block.
- The project board keeps only the lead's status card (and the user's): members
  keep their progress in their tasks and can no longer post, no card wakes
  anyone, and a desk's prompt carries only those cards. Members' cards repeated
  their reports, 15 of 18 wakes ended having done nothing, and re-sending the
  board took about 11% of a lead's context growth.
- The report format rides along in full only on a conversation's first
  prompt, after a compaction or /clear, and when its text changes; other
  prompts carry one line pointing back to it. It had been sent with every
  prompt, a lead's members' reports included, and filled a lead's context.
- Members message their lead only when the dispatch is done, when they are
  stuck, or when they need a decision; steps, progress and acknowledgements
  go in their task, since each message wakes the lead for a full turn.
- A lead hears when a member has stopped for five minutes with its task
  still 進行中 (not 卡住, 待驗收 or 完成) and no background work running
  (`memberStopped` in the events log, counted as off-plan on the page).
- A member waiting on its own background work (an AI review, a pipeline, an
  MR watch) is no longer reported to its lead as quiet, unless one wait runs
  past two hours: the notices sent the lead over and back with no news.
- A lead that gets a member's report while it and the user are mid-talk opens
  its reply by saying so, and that what they were on still stands.
- Replies put their to-do changes under a `## 待處理` heading, before
  `## 要你決定`, and the page shows them as a block of their own between
  the report and the decisions. A desk's bubble shows its to-do changes
  when it has no decisions and something on the list changed.
  Under this reply's changes the block lists everything still on the
  desk's list: the bridge copies each desk's to-do file to the page (the
  `todos` collection), since a reply names only what changed.
- A lead woken by a member's report, with no questions for you, waits up to
  3 minutes for the other members still at work before it calls you over (its desk shows
  等成員回報：…), so a report that the next member's message would undo
  comes once; 99 of 109 such wakes came within 3 minutes. A turn you
  started is answered right away, and a lead passes on what you asked for
  as soon as a member brings it. A member waiting on you, one whose session
  stopped answering, or one only waiting on its background work for over
  15 minutes does not hold it. A reply written as a report while the
  desk's own background work still runs is sent back once by the Stop hook
  (office-hook.sh; tests: `install/test-hold-hook.py`).
- A report with questions for you no longer waits for the desk's own
  background work, and one without waits 10 minutes at most; a `sleep`
  timer the session set itself does not count as background work (a
  lead's five questions sat behind `sleep 11700` for hours).

- A lead's to-do file holds only what you must do (〔等你〕, 〔等你・電腦〕); the
  team's work and its progress live on the task list. A 〔我〕 item in a
  lead's file is pointed out the next turn, to move it to its task
  (`install/test-todo.mjs`).

### Fixed
- Page: the new-session window closed as soon as it sent, so a request the bridge refused (a folder not mounted in the container) was seen only as a small line in the sidebar. The window now offers only mounted folders, refuses an unmounted one before sending, and stays open until the bridge says opened or why not.
- Page: a decision list with a question answered in words (a date, with no (a)/(b) options) between option questions left every option untappable; the page now counts such a question in its place and leaves only it without options to tap.

- `install/container/run.sh` run again to update Claude Code kept the old version: `latest` was the same build
  argument as before, so Docker reused the cached layer. It now looks the latest version number up on npm (with
  the image's node when this computer has none) and builds with that; the README says the rebuild ends every
  session in the container.
- A desk whose turn ended as the mod reloaded (every deploy) stayed 工作中 on the page, over 等你回覆 and
  its new report: the fresh copy of the mod had read the desk before the turn ended, and the old copy, finding
  itself replaced, wrote nothing. The old copy now leaves its last state in `last/<id>.json`, and the fresh copy
  takes over the newer of that and the desk file a moment after it takes the desk (`late` in the load event).
- A desk that said 工作中 while nothing ran (2026-12-24: one for two hours, through two more reloads, until a
  new instruction opened a turn) now goes back to idle on its own after 10 minutes with no turn step, as
  `/office pause` does for a desk with no turn; the activity says 狀態已校正, the event is `stateHeal`. A desk
  waiting on a permission or question, background work, a held report, an instruction on its way or a model
  switch is left alone, and a step that comes later puts it back to 工作中. `install/test-stuck-working.mjs`.
- A session's effort left the page each time the mod reloaded (every deploy) and came back only at its next
  request, so an idle desk showed none. A reload now keeps it; across a resume it keeps the session's default,
  not a level picked on the page for the old process.
- A desk whose session had ended stayed on the page after the container restarted: process ids start over there,
  and `kill -0` took the old id for alive when it now named another process or a thread. A pid now counts only
  when it is a process that started before the desk; an /exit from the page no longer ends such an unrelated process.
- `install/container/security.py` is executable: linked as `security` on a Linux
  host, as `run.sh` says to, it failed with "Permission denied".
- Container edition: a picture or file pasted on the page reached the session as a path with nothing there. The
  bridge decoded it with macOS's `base64 -D -o`, which Linux refuses; it now decodes with `base64 -d`, and says so
  when that fails.
- Container edition: after the login the bridge waited for the login session's `/exit`, which nothing asked for;
  it restarts once bypass mode is accepted. The setup helper comes back after a container restart until it says
  it is done, and a bridge restart no longer opens a second one. The first-run steps sit as a card above the
  office instead of covering it, and the settings say only the folders `run.sh` mounts can be picked.
- Container, first start: the bridge is restarted after the login only once office-setup is over. It used to restart as soon as the credentials were written, before Claude Code asked about bypass mode, so the new bridge asked again and waited there. The login session office-setup opens no longer takes a desk (`CLAUDE_OFFICE_OFF=1`), so it does not tick the page's first-session step.

- The office moved to another computer or a container keeps its to-dos: the first bridge on a computer with no to-do files writes every desk's to-do file back from the page's copy (a computer that has any is left as it is, since a file gone there was removed on purpose). Before, a session there saw none of its desk's to-dos, and a lead taking over or a conversation carried on copied nothing.

- A member's allow is asked in one place: the lead's desk. A step the
  member's auto mode refused (no dialog to press) is now shown there too, under
  成員等你允許, with 允許重跑 (sends the member your allow to run it again) and
  不用; the lead no longer lists members' permission prompts or blocks as its
  own questions, so the same allow is not asked twice. When the lead's choice has a member merge (or run another step that asks each time), the option now says the member will still ask once and that 成員等你允許 on the lead's desk is where to allow it.

- Less work under each key: theme colours are read once a second instead of
  on every draw, the answer picks follow the typing once it pauses, and a
  growing text box is not measured again while the text still fits.
- A reply with no 要你決定 heading showed its last line as a decision when the line merely held a ? ("wait for the A? fix"): without the heading, a closing paragraph now counts only with a full-width ？ or a line that ends in ?.
- Pictures attached to a reply no longer stay in the box after it is sent when the modal was closed or another desk opened while they uploaded (they were then sent again). The send now keeps the desk it started on, and the button reads 傳送中… meanwhile.
- A step auto mode's classifier blocked left no trace on the page: the session got the block and the person saw nothing to act on. The turn's report now says which steps were blocked and how to let one through (press allow in that session's terminal, or say so in that desk in your own words), above its 待處理 and 要你決定. A mod cannot turn such a block into a prompt: the engine's own security plugin overrules it.
- A desk could show as at work long after it answered: a mod reload just as it
  took an instruction from the page dropped the delivery mark from its desk
  file, and the bridge's merging update left the page's row at "sent". The
  bridge now clears the mark there.

- A conversation moved to the background keeps its desk: Claude Code's daemon
  resumes it in a new session, which used to come up as a second desk while the
  first stayed behind with no session, and the page's instructions to it were
  lost. The daemon's spares no longer take the office role of the session that
  started the daemon (a spare came up as a second lead and answered the members
  too). Two live leads of one project are each told at every turn, and the newer
  one stops acting on members until you keep one. A session the daemon runs
  is ended with `claude stop`, not a signal the daemon answers by restarting
  it, when it is dismissed or switches model (tests:
  `install/test-continuation.mjs`).
- `deploy-mod.sh` runs `claude plugin validate` first and deploys nothing when
  the engine would refuse the mod: a mod that parses but breaks an engine rule
  (a `$.env.get` with a computed name) was copied live, and every session kept
  the old one without a word.

- A member's own task about the same ticket is no longer merged into the task
  its lead just gave it: the issue key alone made the two titles look alike, and
  the member's title was lost.
- `SHA-256`, `UTF-8`, `AES-256` and the like are no issue keys: a hire whose
  dispatch named one was refused a name without it.
- A hand-over whose tab opened but whose fresh lead never took over (claude
  ended at start) is marked failed after 10 minutes, and the old lead is told to
  carry on; before, it waited for a takeover that never came.

- The English tutor no longer loses what you asked when a request fails: the
  question stays with the reason under it, paragraphs that did not come back say
  why instead of 翻譯中… for good (also when Claude is not reachable from the
  page), and a new translation keeps the earlier questions on screen, above a
  divider saying the tutor no longer remembers them. On a phone, results seemed
  to vanish.
- A lead waiting on its members (its report held) no longer shows 暫停 on the
  page: nothing is running then, and pausing dropped the held report.
- A user's message that quotes the office's `<session-office-context>` tag
  (a pasted transcript) is no longer cut off there; only the block the office
  appends at the very end is taken as the office's.
- A reply like "a 1 b" is no longer read as an answer to item 1: a bare
  "1 a" counts as an item number only in a reply that opens with one
  (`install/test-answers.mjs`).
- A teammate's message that reaches a desk through the office no longer shows
  as a raw `<cross-session-message …>` tag on the task line, and when it lands
  while the desk is still mid-turn, that turn's report keeps its own task
  instead of being filed under the new message.
- A turn that ends saying it waits on its own background work is no longer
  counted as an unread report: such lines piled up unseen while the desk sat
  at work, then showed all at once beside the real report. Once the hold's
  cap lets it go, it counts as unread again.
- The off-plan count on the page counts each check from its last fix, so
  alarms already known to be false (a member waiting on its own MR watch
  taken for quiet) no longer sit in it for a week.
- A builder marking its task 完成 again, when it already was, no longer
  tells the lead a second time or counts again as off-plan.
- The office's notices to a lead (a member's context running full, a quiet
  member, a builder verifying its own work) are no longer answered: the turn
  they start got the teammate rule "send your answer back with SendMessage",
  which went to the session with the nearest name. Such a turn now gets its
  own rule, and a SendMessage to "Session Office" in it is refused.
- The page's full to-do list and off-the-rules counts are updated after
  their first write: the bridge wrote over them without the document's
  version, which the database refuses, so the page kept the first copy.
- A `## 要你決定` heading inside a code block (a reply quoting the format
  or showing a mock-up) is no longer taken for open questions; the last
  heading outside code blocks counts, in the mod and on the page.
- A lead is told about a quiet member once per step, also when the mod
  reloads in between; before, each reload told it again.
- The to-do check finds the list by its label at the start of a line, so a
  reply that only mentions the word 待處理 inside a sentence is not read
  as a list that miscounts.
- A member back from a background wait (an MR watch, a test run) is no longer
  reported quiet the moment it starts on the result: the wait counts as news
  until it ends. A desk whose time went back no longer tells the lead twice
  within a minute.
- The to-do check pairs an item whose opening was reworded by an issue key the
  two lines share, when that key names one item on each side.
- Members follow a new lead. When a project's lead leaves and another session
  leads it under a different name, the members kept pointing at the old name:
  context and quiet warnings never reached the new lead, it could not dismiss
  them, and hire hit the member limit. A member whose lead has been gone for 5
  minutes now moves to the one lead its project has, saves that to its desk and
  roster, and is told the new name at its next turn.
- A reload no longer puts back the lead and member limit a session was
  opened with: what it saved to its roster since (a new lead it followed, a
  limit changed on the page) wins over `CLAUDE_OFFICE_LEAD` / `CLAUDE_OFFICE_CAP`.

### Added

- A tool check: the bridge checks Codex (logged in?) and Jira (site, email and
  token there?) when it starts and every 10 minutes; the page's Settings shows
  each as working or what to do, and `office-setup check` (also at the end of
  the first start) prints the same.
- Log in to Codex from the page: Settings has a button while Codex is not
  logged in; the bridge starts `codex login --device-auth` and shows its link
  and one-time code, so a phone can finish it, no terminal needed.
- A desk's window shows its newest report alone, with that report's own to-do
  changes: the desk digests the reports you have not read into it before it
  walks over, and an earlier one may say what a later one overturned. Their own
  words stay in the history below (no more "earlier reports" line, and no
  stale to-do lines merged back from them).
- Resumed sessions keep their desks: the dead-desk check measures a desk's pid
  against when that process loaded the mod, not when the desk first started
  (a session resumed in a new process was taken for a reused pid and removed).
- Container edition: `~/.claude/scripts` and Codex's `AGENTS.md`, `hooks`,
  `hooks.json` and `skills` come in too; a line `~/.claude:rw` in `mounts`
  makes that setup read-write, for working on it from the container.
- Container edition, from the first install's feedback: the project folders'
  parent folders are the user's (a repository can be cloned beside them); git
  uses glab's and gh's logins, and with no private key in ~/.ssh git@ addresses
  go over HTTPS (a file of the office's own, not ~/.gitconfig);
  `run.sh --add <folder>` adds folders instead of replacing the list, and says
  how many sessions a restart ends; run.sh notes a folder that is not a git
  repository and where `docker compose` bind mounts work; the checkup checks
  each folder's repository and branch, and git's reach; the setup helper
  suggests mounting the folder that holds the repositories.
- Container edition: playwright-cli's Chrome starts (PLAYWRIGHT_MCP_SANDBOX=false:
  its sandbox cannot start in a container).
- A checkup desk: Settings has a 健檢 button that opens a session to check this
  computer (`office-setup check`, each tool in `tools` installed and logged in,
  each `mounts` path readable) and, when the config folder has a `checks.md`,
  every check it lists; it reports a ✓/✗ table, prints no secret and changes
  nothing.
- Jira's site and email can be set in the page's Settings, for people setting
  up for the first time; the bridge writes them into config.json and takes the
  email back off the page. The API token never goes through the page: it is
  saved on the computer, and the tool check says what to run when it is not.
- Container edition: a folder `run.sh` did not mount is refused with a reason
  that says so, in Settings (the page, and the bridge drops it), for a new
  session and for a Codex question; Settings lists the mounted folders.
- `install/setup.sh` builds Pipoya's characters from a pack in `~/Downloads`
  when there is one, and the setup helper copies them from another Session
  Office page of yours, or offers the pack, so the nicer ones are there from
  the start.
- Default character sprites (`page/default-chars`, drawn by `install/default-sprites.mjs`), plain pixel
  people under this repository's license, so an office works without
  Pipoya's pack; `install/build-sprites.mjs` still makes Pipoya's.

- Container edition: common tools by name, in `~/.config/session-office/tools` (`codex gh glab uv kubectl docker
  playwright dotnet ssh`), asked on the first start and built into the image; `docker` brings the host's Docker
  socket with it. A Dockerfile of your own is left for anything else.
- Container edition: your own commands in `~/.claude/bin` come in read-only and are on PATH, as rules and hooks
  that call them expect.
- `install/linux/install.sh`: the office straight on Linux or in WSL, with no container. The sessions run in tmux
  windows on the machine and see all of it; cron keeps the bridge running, and the first run opens Claude Code for
  the login. The setup helper opens only in the container, whose steps it gives.
- Container, first start: a setup helper. Once the bridge is up on a new office, it opens a desk, 設定小幫手 / Setup helper, that takes you through the rest of the setup on the page, one part at a time: the folders (and which are mounted), Codex (its link and code on the page), Jira (site and email on the page, the token only in a terminal), your rules, skills and memory from another computer, and the passwords skills read. `office-setup` on the first start now asks only for the Claude login (`office-setup jira` / `codex` still work).

- Getting started on the empty office floor: until the first session sits down, the page lists the steps (download, start with `run.sh` or `install.sh`, the Claude login, the feature setup, the first session), and ticks each one itself as the bridge comes up, the setup is saved and a desk appears. The header says the bridge is not connected yet, not that it is down, until it first connects.

- First-run setup on the page: on the first visit it asks which optional
  features to use (Codex secretary, English tutor, usage analyst, the city,
  folders for new sessions, the default reply language until the 中 / EN
  switch is pressed), and ⚙ in the
  header opens it again. The bridge copies the choices into `config.json`
  within a minute. `install.sh` now asks only for the page's URL and, if
  wanted, the Jira account (`--jira` sets it later); the token goes to
  `~/.jira_api_token` and never reaches the page. A config set up by hand
  (no `setupAt`) is not asked again, nor overwritten by a setup left on the page.
- 允許 on the page is now 永遠允許 when the prompt offers "don't ask again" rules: they are saved with the allow, as the terminal's option would, and the desk lists them before you press. Only rules and folders are kept, never a change of mode; a prompt that offers none (an ask rule such as a merge, or auto mode's block) is still allowed once.
- 重試 on a permission prompt left past the page's 10 minutes: the desk ends that round (the terminal prompt goes with it) and asks the session to run the step again, so a new prompt comes back to the page. Before, a missed prompt could only be answered in the terminal.
- The English tutor has a word of the day: a word engineers in Taiwan often
  misuse, with meaning, an example and the usual mistake. Her name tag flags it
  until you open her that day. Past words stay in the page's `words` collection
  and new picks are checked against them on the page, so the request does not
  grow over time.
- Each of the user's to-dos (〔等你〕, 〔等你・電腦〕) on the page has a ✓ to
  tick it done, when the user or anyone else has taken care of it. The desk is
  not woken: at the next turn it runs (the user's message, a member's report,
  an office notice), it is told which items were ticked and drops them with a
  "✓ done" line. A tick can be undone until then, and ticked items leave the
  "At the computer" list on the overview.
- Next to that ✓, a 💬 starts the reply box with which to-do it is about, for
  telling the desk something about it or asking it. Each to-do in the desk's
  full list carries a short tag (待1, 待2…); the box holds only the tag, and
  the page adds the item itself when the reply is sent.
- Before listing a to-do whose state can be looked up (an MR merged, a
  ticket's status, a job), a desk now looks it up and drops it as done if it
  is.
- A lead now hears when a member has gone quiet: busy, or waiting on a
  background job, with no report, card or task change for 10 minutes (and
  again at 60). The bridge drops a note in the lead's inbox once its own
  turn is over, saying how long and which background job it waits on, so
  a member stuck on a command no longer goes unnoticed until the user asks
  (`memberQuiet` in the events log).
- The project overview on the page shows the plan as a checklist (every
  task, ticked once 完成, with its state and owner) and, when the office
  caught any desk of the project against its rules in the last 7 days, a
  red "⚠ off-plan" count with what was caught: a lead doing the work itself
  or answering at length without dispatching, a member gone quiet, a
  builder trying to verify its own work. A to-do list out of step is a
  slip in the reply's format, not work off the plan, so it is counted
  apart and not in red. The bridge
  sums these from the events log into a `deviations` document per project.
- When the member that built a task marks it 完成 itself, its lead is told
  (once it is free) to have another member verify it and to set the task
  back to 待驗收 until then (`selfVerify` in the events log).

### Changed

- Text boxes on the page grow with what you type, up to 40% of the
  window, then scroll; they shrink back once sent.
- A member sent to look something up (查證) starts with one read-only
  `codex exec` on the question, then checks what Codex says against the
  sources itself, and reports both: what Codex found and what it confirmed
  or overturned.
- A lead that hears from one of its members now answers the user, not the
  member: the turn tells it to open with what the member reported, then the
  work still out, from the task list (each member's open tasks, who has
  reported since the user last spoke, who it is still waiting on), so
  reports arriving one by one add up. Before, a member's message gave the
  lead the "answer the teammate" instructions meant for peers.

### Fixed

- An answer reaches the member when the lead put `→ <desk>` at the end of the options rather than the question line: the page passes it on (to the desk on the option picked, or the one all options share) and the lead is told when it did not.
- A look-up member's Codex run now closes its stdin (`< /dev/null`); without it Codex waited on stdin forever and the member sat "waiting in the background" for hours.

## [0.4.0] - 2026-12-03

### Added

- The to-do list at the end of a reply lists only what changed. The full list
  lives in `~/.claude/office/todos/<desk>.md`, which the desk keeps and is shown
  each prompt; an item leaves it only with a `✓ 做完：` or `〔不做〕` line in
  the same reply, and the reply ends with 「其餘 N 條沒變」. At turn end the mod
  checks both against the file and tells the desk at its next prompt when an
  item went without a line or N does not add up (`todoDrift` in the events
  log). Waits on someone outside are listed once, with who will report back;
  answers you already gave are not repeated as 〔不做〕. Items are matched on
  their words with spaces and punctuation left out, one line to one item, so two
  items that open alike stay two, and a reply that shortens an item still
  counts it. The file as the turn found it is kept on disk too: a reload in the
  middle of a turn, or a second prompt sent before it ends, no longer lets an
  item go unnoticed. `install/test-todo.mjs` checks the matching.
- A session whose turn Opus 5.5's safeguards stopped (the model halts and waits
  for you at the terminal to retry or let the older model take over) no longer
  shows 思考中 on the page: the bridge reads the transcript and, once the
  session has sat on that notice past 90 seconds with no output, marks the desk
  ⚠ 安全機制攔下，等你處理 and says what to do. It clears on its own once the
  session carries on.
- A lead that ran five or more commands, edits or file reads itself in one turn
  (office files aside) is told at its next prompt to give that work to a member
  (`leadHandsOn` in the events log). A lead that answered you with a long reply
  (over 1500 characters) without hiring or messaging anyone is told the same
  (`leadSoloReply`): an analysis, a review or a scope it works out alone runs
  no commands, yet you still wait for its turn to end while members sit idle.
- The lead rules name the lead's own tools (the office tools, messages, its
  handoff file and board card) and give everything else to members; the rules
  that had the lead look things up, post replies, change statuses and take
  stock itself now have a member do it. Working out a scope, analysing and
  reviewing are a member's too, and so is the look before the plan (a 查證
  member, the one hire allowed before you approve). When you approve work or
  ask for an analysis, the lead's turn only gives it out and answers in a line
  or two, so it is free for your next request.
- **Container edition (first version).** `install/container/` runs the bridge
  and the sessions in one Linux container, in tmux windows, for Linux and
  Windows: `run.sh <page URL> <project folders…>`, then
  `docker exec -it session-office tmux attach`. It runs with your own `HOME`
  path and mounts each folder where it is on the host, with your rules, skills,
  hooks and settings from `~/.claude` (read-only) and the projects' memory
  (read-write), so sessions in it behave as they do on the host. The mod opens, closes and
  switches tabs through tmux there (`CLAUDE_OFFICE_TERMINAL`, or a session
  started inside tmux) and through iTerm2 otherwise. Your own tools and their
  logins stay on your computer, in `~/.config/session-office`: a `Dockerfile`
  built `FROM session-office` (gh, glab, Codex…), a `mounts` list of the files
  and folders holding their logins (same path, read-only or `:rw`), an `env`
  file, and an `env.sh` run on each start for a login kept only in the macOS
  keychain (handed over as a variable, never written to a file); examples in
  `install/container/examples`. A `keychain` list (`service account` per
  line) hands keychain items over the same way, and the container's own
  `security` command answers `security find-generic-password` from them, so
  skills that read a token from the keychain work unchanged.
  On a Linux host, which has no keychain, the same `security` command (link
  `install/container/security.py` on the host) keeps passwords and tokens in
  `~/.config/session-office/secrets` with `security add-generic-password`;
  the container reads them at every call, so a changed password applies with
  no restart. A `crontab` there runs scheduled jobs in the container
  (`office-cron`, read every minute), such as a daily site log-in.
  `/var/run/docker.sock` in `mounts` gives the
  sessions this computer's Docker for tests that run docker compose, and the
  example `Dockerfile` makes `/bin/sh` bash, as on a Mac. The container's user
  has your home path in `/etc/passwd` too, so ssh finds `~/.ssh`. `office-setup`
  (run by `run.sh` on the first start, and any time after with
  `docker exec -it <container> office-setup`) sets up the Claude and Codex
  logins and Jira in the running container; the page's setup names it
  instead of `install.sh --jira`. The bridge reads `config.json` again when it
  changes, so none of it needs a restart. Design notes:
  `docs/container-edition.md`.
- `install/deploy-mod.sh` puts `mod/` live at `~/.claude/office/live-mod` for a
  `CLAUDE_CODE_PLUGIN_DIRS` setup, so editing the repository no longer reloads
  every running session on each save.
- `install/test-office.py` runs a desk of a test office through answers, pause,
  reloads and background work, and checks its desk file.
- `CLAUDE_OFFICE_DIR` runs a second, separate office (its own desks, config and
  page) for testing the mod without touching the one in use.
- **Context warnings for teams.** A lead whose conversation passes 30% of its
  window is told to bring its handoff file up to date and ask you whether to
  compact it or open a fresh lead. When a member's passes 60%, its lead is told
  to have it write a handoff, dismiss it, then hire a fresh member (dismissing
  first, since a team at its member limit cannot hire). Each 10-point step warns
  once.
- **Handoff drift reminder.** A lead whose handoff file grows dated headings
  (a log, not what is true now), or whose team still has handoff files of
  members no longer on it, is told once per finding to rewrite or clear them.
- **稍後處理.** On a desk with open questions, the 收到 button becomes 稍後處理.
  The desk goes back to its seat with a 📌 on its nameplate, in the roster and
  in the overview, and its questions stay open. It queues again when it
  reports something new.

### Changed

- A lead is told about its own conversation's size from 70% of its window
  (was 30%).
- When the page sends an answer straight to a member, the note the lead gets
  says it arrives within about half a minute, so the lead does not relay it
  again when the member has not got it yet.
- The READMEs, the manual and `docs/token-cost.md` cover project teams, the
  report window's parts, reads and 稍後處理, answering decisions, and the
  current token estimate (about US$2 a month).
- A desk with questions you have not answered comes to your desk only once it
  has stopped working. While it handles a member's report, its questions can
  still change, so it waits at its seat.
- A lead's and a member's role rules are sent once, not with every prompt.
  They are sent again after a compaction, a `/clear`, or when the rules
  change, so they no longer pile up in the conversation.
- New lead rules, drawn from what users corrected:
  - Look for a way out that does not need the user at the computer.
  - Do the work yourself before handing the user a message to pass on.
  - Give a fix outside the plan to no one until the user has chosen it.
  - Lead a risk with how bad it is and how likely.
  - Check what a fix does to the other tickets shipping with it.
  - List every MR, including others' under the same parent ticket.
  - Before asking to merge, show that the code review and the verification
    are done.
  - A one-letter answer a member relays is not a decision to change code;
    the lead asks again at its own desk.
- Leads write their decisions and members' proven findings into the project's
  handoff file as they go, and keep the ones still in force on their board card
  with a pointer to the file, so a new member or a session back from a
  compaction finds them.
- Lead rules: anything a person must do by hand is the last resort, after the
  agents have tried to do it themselves. The rule on relayed one-letter answers
  is gone, since every question is asked at the lead's desk.
- Lead rules: keeping to scope is the lead's own call (leave it out, note it as
  a to-do). The rule that a fix outside the plan waits for the user moved to
  the user's own instructions.
- Lead rules: a choice outside the tickets goes to the user only when the ticket
  is itself an improvement or staying in scope leaves it open. A Jira status
  change needs the user's approval unless their own rules have the lead move
  tickets itself, after checking the conditions with evidence.
- Lead rules: once options are put to the user, no one carries any of them out
  until the user answers; meanwhile the team looks up what helps the decision.
- Lead rules: evidence says what was observed and what is inferred, and a check
  with nothing to look at is not a pass; results of a check are kept where the
  user tracks the work; a risk says who restores it and how to undo it; findings
  are passed on with their figures; standing permissions are recorded with the
  user's words and quoted in dispatches; before anything goes out, every piece,
  its destination, order and who can carry it out are listed.
- Members carry out a decision the lead relays without asking it again.
- Lead and member rules no longer assume software work: tickets, MRs, repos,
  pipelines and `glab` became the work's record, pieces going out, the tracker
  and automated checks; git clones stay, as a case for work kept in a repo.
- The report format adds the to-do tags (〔等你〕〔我〕〔不做〕) beside 〔等你・電腦〕.
- Lead rules tidied: evidence means what was run and what came out; the handoff
  file holds what is true now, not a log, and a member's handoff is deleted once
  read; how to find the other MRs under a parent ticket; pushes and MRs to open
  are marked `→ <member>`; sentences the tools or other rules already cover are gone.
- Lead rule 8 is shorter: sentences that only described what the page does
  on its own were dropped.

### Fixed

- A page instruction now carries the office's context (the report format, the
  open questions, the lead's rules and reminders, the to-do file) in a marked
  block after your words. The engine skips a mod's own hooks for a prompt the
  mod submitted, so page instructions never reached the office's
  `prompt.submit` hook and went without any of it; only prompts typed in the
  terminal and teammates' messages had it.
- A session waiting on a background job (a poller, a subagent) that a
  teammate's message interrupts no longer drops to idle: it answered the
  teammate and the desk lost its 等背景 label while the job kept running
  underneath, so the page looked as if it had stalled. The after-turn
  background check now also runs when such a turn ends at the teammate's desk,
  so the desk stays 等背景 until the job lands and wakes it.
- What a lead tells you after a member reports (the figures it found, what
  was done) counts as a report you have not read, instead of being filed as a
  reply to the member that you never see; the lead still does not walk over
  unless it asks you something.
- Lead rules: each option says what happens if it is picked and how it
  differs from the others; a question only someone else can answer names who
  and is not put to you; a decided point is not listed as open. While the
  project waits on a review, a merge or someone's reply, a member keeps a
  background watch on it, and the lead checks before calling it still waiting.
- A number inside your answer is no longer taken for a question number:
  "29. b … 現在都到 29 號了" answers item 29 with all of it, instead of
  passing "號了，…" to the member as the answer. A number needs ".", "、" or
  ")" after it, or a space and an option letter ("1 a"). With one question
  left, "1. a" answers it whatever its number.
- A lead's questions start again from 1 in every new decisions list, instead
  of counting on from earlier lists (one team had reached 29).
- An answer to a question a member carries out ("→ <desk>") no longer gets
  lost when the page cannot pass it on (say the reply's item number does not
  match): the lead is told the member has not got it and relays it itself,
  instead of trusting that the page sent it.
- Taipei 101 in the window looks like itself: its eight sections flare outward
  going up instead of narrowing like a stack of lanterns, and it stands on a
  tapered podium instead of a flat slab.
- The report format keeps the to-do list from growing without end: standing rules
  stay out of it, a wait on something that may never happen is listed once, and
  what a session can do now it does before wrapping up.
- The page's usage no longer jumps back to an old reading after a mod reload: a
  desk keeps the limits it last saw with their time, where the reload stamped an
  idle desk's old numbers as new. The usage history drops, once, the readings
  that were lower than one already seen in the same window.
- A roster row with tags keeps its name readable: the tags and the seat line wrap
  under it instead of squeezing it to one character a line.
- An answer sent from the page settles the questions it answers even when the
  mod reloads as the turn begins. The desk no longer shows them as unanswered
  under the report that came after.
- An effort picked on the page is for that session only again: it rides each
  request instead of running `/effort`, which saved it as the default for new
  sessions (a plugin may no longer write `settings.json` to put that back) and
  left the desk at 執行 /effort.
- Outside auto mode a question (AskUserQuestion) shows its options on the page,
  not 允許／拒絕, and answering it there lets the permission hook stop waiting.
- After `/clear` or `/resume` a reload no longer runs the last page instruction a
  second time: the desk is read back by its process when the session id changed.
- A member's question left in its own reply reaches its lead even when a board
  card wakes the member right after; it is kept apart from the report.
- A decisions section ends at the 待處理 list after it, so （沒有） followed by
  that list clears the open questions instead of showing the list as one.
- 英文小老師 puts the text back in the box when a translation fails.
- 請它交接 no longer names a command that may not exist.
- The English roster says "1 session".
- A reload right after a desk changed state no longer drops that change from
  the event log: a desk save now waits for the log lines still being written.
- 允許／拒絕 on the page turn into 「到 terminal 按」 once the request is over 10
  minutes old: the settings hook stops waiting for the page then, and a press
  did nothing. A 允許／拒絕 that does not reach the database now says so, in
  the desk's window and on the phone card, instead of failing silently. The
  desk also keeps saying 等你確認權限 after those 10 minutes, while the dialog
  is still open in its terminal; it used to go back to 等你回覆 as if nothing
  were waiting.
- A desk waiting on background work says which: the earliest task's description,
  how long it has waited and how many more (「⏳ 已等 3 分 ＋1・Wait up to 10
  minutes for …」), on one line under its name in the roster, cut with an
  ellipsis. A background command's start time is taken when it is started.
- A desk no longer walks over and straight back when a message reached it after
  its turn's last request (a teammate's message, a page instruction, a prompt
  typed in the terminal): that message starts the next turn, so the report is
  kept as unread and the desk stays at work. Other reports come over at once.
  A `turn` event records who started each turn (`by`).
- A reply like 「按照建議修改」 or 「都照建議」 settles every open question, so the
  page no longer asks them again.
- A team member whose turn a lead started no longer walks over to you when the
  mod reloads in the middle of that turn: who started the turn is kept on the desk.
- Only your card and the lead's wake a team's idle members; members updating
  their own cards no longer wake each other back and forth.
- A paused turn reports that it was paused, instead of showing the previous
  turn's report under the new task.
- A mod reloaded as a turn begins picks the turn up at its first step, so 暫停
  works and the desk shows it working.
- A copy of the mod that a reload replaced stops writing the desk; a desk file had
  been left with a run of NUL bytes by two writers at once.
- A report is on disk before the turn ends, so a mod reload right after it no
  longer puts the desk back to working.
- A session whose start stalls says where (a `load-stalled` event) and goes on
  logging its events, instead of logging nothing more.
- A reply of just an option letter ("a") to several questions is held back with a
  request for the item numbers, at every desk, not only for items bound for a member.
- Questions carried over to a later report keep the numbers you saw them by, so
  "2. a" still answers the same item.
- Answering a desk's questions no longer replaces its task line with the answer.
- A desk you just sent something to counts its working time from that moment, and
  shows no 📌 while it works on your reply.
- "Opened a new tab" under the list keeps its age current and goes away a minute
  after the tab opened.
- The manual says what the page does now: projects and boards are for project
  teams, and the new-session form has no topic field.
- A lead no longer gets woken to read your board card again after the mod
  reloads when the card has not changed.
- An idle desk keeps showing what it last did after the mod reloads, instead
  of 剛上線.
- A desk no longer walks out of the office and back, losing your 收到, when the
  bridge reads its desk file while the session is rewriting it (every mod
  reload rewrites them all).
- `hire` refuses a folder Claude Code has never trusted, which would leave the new
  member stuck at the trust prompt, and names the nearest trusted folder instead.
- While the mod reloads, a working desk no longer shows idle, and the office
  tools (`task`, `hire`, `dismiss`, `board`) wait for the desk instead of
  answering that the session has none.
- A member that gets your answer through the lead's desk (`→ <member>`) reports
  what came of it to the lead, not to you.
- Two answers routed to the same member now reach it as one message; the
  second used to overwrite the first before the member took it.
- A team survives a reboot: leads and members keep their role, lead and project
  in a roster (`~/.claude/office/team/`) that outlives the desk file, so a
  resumed session takes its place back. A member dismissed (or fired from the
  page) leaves again, tab and all, if it is resumed.
- The Codex panel's default folder is the first of `newSessionDirs` (or `~`),
  not a folder from the author's machine.
- A section headed like the decisions but not it ("## 要你決定的") is no longer
  taken for the decisions, which showed the real ones a second time.
- A reply to a lone question that does not open with one of its options ("a",
  "(b) 但…") is no longer passed on to the member as the answer, nor does it
  settle the question.
- A second report soon after the first no longer hides it. Reports you have not
  seen stay above the latest one, numbered and folded, and the roster shows 📨
  with their count. A report counts as read once its desk window has shown it
  to you; a folded one only once you unfold it. 收到, 稍後處理 or a reply count
  as reading them all. The desk window heads its parts 回報, 過程 and 要你決定.

## [0.3.0] - 2026-11-27

### Added

- **Project teams.** Open a project from the 新開 form and you get a lead. The lead
  plans first, and after you approve the plan it hires members with the `hire`
  tool (up to a cap). Each project gets a task list (the `task` tool) and an
  overview above the roster that shows how far it is, where it is stuck and what
  you need to decide. A 收尾 button asks the lead to wrap the project up.
- **Teams talk to you through the lead.**
  - A member's question that never reached its lead is forwarded to the lead.
  - The lead can pass your push or MR approval on to the member who does the work.
  - An item the lead marks `→ <member desk>` sends your answer straight into that
    member's session, as your own words.
- **Open questions are kept per item.** Answer by number ("1. a 3. b") and the
  page settles only those items. The rest stay on the lead's desk and in the
  overview, and the session is shown which are still open each turn.
- **〔等你・電腦〕 to-dos.** Things only you can do at the computer get their own
  "at the computer" block in the overview, apart from what you can answer on
  a phone.
- **Board wake-ups.** A new card on a project board, including one you post from
  the page, wakes the project's idle members to read it.
- **Event log and guard.** Each desk's loads, instructions, state and project
  changes are logged to `~/.claude/office/events.log` (kept 7 days). A guard at
  the entrance shows the recent events.
- **Ask Codex from the page.** The bridge answers with `codex exec`, read-only.
- **Usage.** Click yourself to see your 5-hour and weekly limits and when they
  reset. A usage analyst forecasts when they run out.
- **Phone layout.** On a phone the page becomes a to-do list, and the report
  window fills the screen.
- **Attachments.** Any file, or a paste over 2000 characters, goes to the
  session as an attachment. Replies and first tasks take up to 20000 characters.
- **Numbered decisions.** Decisions are numbered so you can answer "1. a 2. b".
  Each question sits on its own line, each option on its own sub-line, and the
  recommendation is marked （建議）.
- **Desks follow the session.** A desk follows the session's directory, and its
  project follows the branch, or a ticket key in the desk name.
- **Office details.**
  - Colleagues walk in from a corridor below the office.
  - A working desk shows typing dots.
  - The roster shows how long each session has been working or idle.
- **Install and reconnect.**
  - The page reconnects after a dropped link.
  - `/office doctor` reports skipped hooks.
  - The installer removes an older LaunchAgent.
  - An offline desk says why it is offline.

### Changed

- A lead and its members report only once their background work has landed.
- A member keeps waiting at your desk while a question you asked it is open.
- A long report keeps its head and its last 4000 characters, so the decisions at
  its end survive.
- The watchdog launches iTerm2 first. It restarts a bridge that stopped
  syncing or never synced.

### Fixed

- **Compaction.**
  - `/compact` sent from the page shows 壓縮對話中 until it finishes.
  - The health bar refills after a compaction, including when `session.compact`
    is bypassed.
- **Pause.** Pause shows as soon as an instruction is sent. Pressed before the
  round starts, it cancels the instruction.
- **Answers to members.** A bare answer ("a") to a single question now reaches
  the member. An answer that cannot reach its member is flagged instead of
  dropped.
- **Projects.** A project set from the page survives a mod reload.
- **Desks.** Desks stay put after the Mac sleeps.
- **Phone.** On a phone, the back control no longer sits on the host's own back
  button, and no window scrolls sideways.

## [0.2.0] - 2026-11-21

The first tagged release.

- **The office.** A pixel office on a claude.ai artifact, with one desk per
  Claude Code session, kept in sync by a mod and a background bridge.
- **Talk to sessions from the page.**
  - Send a session instructions, tracked until they reach the conversation.
  - Answer its questions.
  - Allow or deny its permission dialogs.
  - Pause a running round.
- **Model and effort.**
  - Switch a session's model, which resumes it under the same id.
  - Set effort per session.
  - Hand a session off to Codex.
- **Projects and boards.** Every desk gets a project, and each project has a
  board with one card per member. Teammates sort things out before they ask
  you.
- **Names.**
  - Sessions can rename themselves.
  - Page names match message names, and duplicate names are flagged.
- **Extras.**
  - An English tutor with paragraph-by-paragraph translation.
  - A Jira feed.
  - A kaiju outside the window.

[Unreleased]: https://github.com/jacobintern/session-office/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/jacobintern/session-office/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/jacobintern/session-office/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/jacobintern/session-office/releases/tag/v0.2.0
