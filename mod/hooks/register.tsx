import type { Register, EngineInterface } from 'claude-code'

// Session Office: every session keeps a desk card as a local file; one bridge
// session (CLAUDE_OFFICE_BRIDGE=1, or `/office bridge`) copies the files into
// the artifact's database and brings instructions typed on the page back as
// files. Workers never call a tool, so they run under auto mode untouched.
// Everything about the person running it lives in ~/.claude/office/config.json:
// { officeUrl, jira?: { site, email, jql?, tokenFile? }, codex?, tutor?, analyst?, city?: { lat, lng }, newSessionDirs?, language? }
type OfficeConfig = {
  officeUrl?: string
  jira?: { site: string; email: string; jql?: string; tokenFile?: string } | null
  codex?: boolean
  tutor?: boolean
  analyst?: boolean
  city?: { lat: number; lng: number }
  newSessionDirs?: string[]
  language?: 'zh-TW' | 'en'
  /** minutes a desk waits on the person before it sleeps (default 30); 0 turns sleeping off */
  sleepAfterMin?: number
  /** when the page's first-run setup was last applied; null: not yet (the page shows it). Absent: a config from before it, set up by hand. */
  setupAt?: number | null
}
let cfg: OfficeConfig = {}
let OFFICE_URL = ''
const COLLECTION = 'desks'
const TICK_MS = 5_000              // workers look for an instruction, the bridge syncs
const HEARTBEAT_EVERY = 12         // seenAt + branch refresh every 12th tick (60 s)
const ACTIVITY_WRITE_MIN_MS = 3_000
const STALE_MS = 30 * 60 * 1000    // a desk file this old is a dead session
// a desk waiting on the person this long (reporting or idle, nothing running) goes to sleep: its process ends, its
// seat and conversation stay, and an instruction or a teammate's message wakes it (2026-12-29, after the
// always-on agents article: a run that waits spends nothing)
const SLEEP_AFTER_MS = 30 * 60 * 1000
const WAKE_GRACE_MS = 3 * 60 * 1000   // a resumed tab that has not come up by then failed
const WAKE_TRIES = 2
const HISTORY_KEEP = 5
// a report the person has not read stays on the page past HISTORY_KEEP: the desk file keeps only the last few, so the
// bridge adds back the older unread ones from the page's row, by the read marks the page writes there (readAt, ackAt,
// readItems), at most UNREAD_KEEP (2026-12-21: six reports while away and the first one was gone unseen)
const UNREAD_KEEP = 30
type HistoryItem = NonNullable<Desk['history']>[number]
function keptUnread(row: Record<string, unknown> | undefined, own: HistoryItem[] | undefined): HistoryItem[] {
  const past = Array.isArray(row?.history) ? (row!.history as HistoryItem[]) : []
  if (!past.length) return []
  const mark = Math.max(Number(row?.readAt) || 0, Number(row?.ackAt) || 0)
  const read = new Set(Array.isArray(row?.readItems) ? (row!.readItems as unknown[]) : [])
  const mine = own ?? []
  // only what fell off the front of the desk's own list: newer ones the desk still has, or dropped on purpose, stay its call
  const oldest = mine.length ? Math.min(...mine.map(h => h.at)) : Infinity
  return past.filter(h => h && typeof h.at === 'number' && h.at < oldest && h.toYou !== false && h.at > mark && !read.has(h.at)).slice(-UNREAD_KEEP)
}
// the reports to the person a desk has on the page that the page has not marked read, by the same marks: the bridge
// puts them in a file the desk reads, so its next report stands in for them (unreadContext)
function unreadReports(row: Record<string, unknown> | undefined, history: HistoryItem[] | undefined): Array<{ at: number; task: string }> {
  const mark = Math.max(Number(row?.readAt) || 0, Number(row?.ackAt) || 0)
  const read = new Set(Array.isArray(row?.readItems) ? (row!.readItems as unknown[]) : [])
  return (history ?? []).filter(h => h && typeof h.at === 'number' && h.toYou !== false && h.at > mark && !read.has(h.at)).map(h => ({ at: h.at, task: h.task ?? '' }))
}

// sleeping: its process has ended to save a seat and context; the desk stays, and the bridge resumes the conversation
// (`claude --resume <id>`) when an instruction or a teammate's message comes for it
type DeskState = 'working' | 'reporting' | 'idle' | 'sleeping' | 'gone'
type Desk = {
  id: string
  label: string
  /** What the nameplate shows: `/office name <text>`, else the session's first prompt. */
  title: string
  cwd: string
  branch: string | null
  state: DeskState
  task: string
  activity: string
  report: string
  reportedAt: number | null
  /** The last HISTORY_KEEP finished turns, oldest first, so a report the next turn replaces can still be read. */
  history?: Array<{ at: number; task: string; report: string; toYou?: boolean }>
  /** Who started the running turn and whom it messaged, so a mod reload mid-turn still knows the turn is not the person's. */
  turnOf?: { from: string | null; toldLead: boolean; sentFor: string[] } | null
  startedAt: number
  /** When this process loaded the mod: a resumed session keeps its desk's startedAt but runs in a new process, which the
   *  dead-desk check measures against this (2026-12-24: four resumed desks were taken for pids reused and removed). */
  procAt?: number
  seenAt: number
  /** When `state` last changed, so the page can say how long a session has been working or idle. */
  stateAt?: number
  /** When the session (or one of its subagents) last called a tool: a member at work is not quiet without a report. */
  actedAt?: number
  /** The `instructionAt` of the last page instruction this session ran. */
  instructionDoneAt: number | null
  /** The session's own process id, so the bridge can tell a dead session from a quiet one and can end one that does not answer. */
  pid: number | null
  /** The desk this session carries on: its conversation was moved to the background and resumed here, so the old desk is retired. */
  continuedFrom?: string | null
  /** Started by the background daemon without carrying on any conversation (a spare): never the lead to keep. */
  strayFromDaemon?: boolean
  /** Run by the background daemon: a killed process is restarted there, so it is ended with `claude stop`. */
  daemon?: boolean
  /** Where the session runs: its tty (`/dev/ttys012`, an iTerm2 tab) or its tmux pane (`tmux:%5`), so 開除 can close it. */
  tty: string | null
  /** Set while the session waits on something only the person at the terminal can answer. */
  blocked: 'permission' | 'question' | 'dialog' | null
  /** Background work (subagents, shells, workflows) still running after the last turn: the colleague keeps working at its desk. */
  bg?: { n: number; kinds: string[]; first?: { desc: string; since: number } } | null   // first: the earliest one it waits on
  /** A lead's report held back while members it sent work to still work: what the desk turns to once they are all back. */
  held?: { at: number; final: Partial<Desk> } | null
  /** The main loop's model and effort as of its last request: the page shows them. */
  model?: string | null
  effort?: string | null
  /** A level picked on the page: sent with each of this process's main-loop requests (this session only). */
  effortPinned?: string | null
  /** A member's question for the person that it left in its own reply instead of telling its lead: the bridge hands it over. */
  pendingAsk?: { report: string; at: number } | null
  /** Whether the last page instruction (`at` = its `instructionAt`) reached the conversation: `sent` until its turn starts. */
  delivery?: { at: number; state: 'sent' | 'retried' | 'delivered' | 'failed'; reason?: string } | null
  /** The pending permission request (its settings hook's start, and the session id it runs under), so the page can answer it. */
  perm?: { at: number; sid: string; always?: boolean; terminal?: boolean } | null
  /** The page answered the permission request at `at` (`when`: the moment the desk went back to work): cleared once the call
   *  settles, and if it does not within PERM_TAKE_MS the request is raised again, for the terminal only. */
  permAnswered?: { at: number; when: number } | null
  /** The slash command from the page whose terminal dialog nobody has answered (`/model`, …). */
  dialog?: string | null
  /** A model switch from the page in progress: the session restarts under the same id with `to` as its model. */
  switching?: { to: string; at: number } | null
  /** When the session went to sleep (state 'sleeping'), and the bridge's attempt to wake it: when the tab was opened, and how many so far. */
  sleptAt?: number | null
  waking?: { at: number; tries: number; pane?: string | null } | null
  wakeTries?: number
  /** The project this desk belongs to: the name typed by the person, else the ticket key in the branch name, else the repo; none outside git. */
  project?: string | null
  projectBy?: 'manual' | 'ticket' | 'title' | 'repo' | null
  /** The name typed with `/office project` (or given to a new session from the page), kept across a resume; empty means automatic. */
  projectManual?: string | null
  /** The project rolled up to its parent ticket (the bridge fills it from Jira); the board is kept per root. */
  projectRoot?: string | null
  /** A project team: `lead` plans and gives out the work, `member` does what it is given; null for a session on its own. */
  role?: 'lead' | 'member' | null
  /** A member's lead (its name), and a lead's limit on members: both given when the session was opened. */
  lead?: string | null
  cap?: number | null
  /** Set when the last turn answered a teammate who came on its own (not one this session sent for): the desk does not call the person over. */
  relay?: string | null
  /** The last report that asked the person to decide, kept until the person next speaks to this session: a later report (a teammate's errand) does not bury it. */
  asked?: { report: string; at: number; left?: boolean } | null
  /** The steps auto mode refused in the last round that had any (they have no dialog): the lead's desk offers 允許重跑 for them. */
  autoBlocked?: { at: number; steps: string[] } | null
  /** The autoBlocked.at the page answered (允許重跑 or 不用). */
  autoBlockedFor?: number | null
  /** The bridge handed this member's unanswered question to its lead (the reportedAt it forwarded): the page stops showing it here. */
  forwardedAt?: number | null
  /** Leaving for good (a dismissed member resumed): the bridge closes its terminal tab with the desk. */
  closeTab?: boolean
  /** The questions of a pending AskUserQuestion, so the page can show the options and answer them. */
  ask: AskQuestion[] | null
  /** The context window's fill, as the status line shows it: the page draws it as the dog's health bar. */
  ctx?: { tokens: number | null; window: number; percent: number | null } | null
  /** What the session has cost so far, in USD. */
  cost?: number | null
  /** The account's rate-limit windows (five_hour, seven_day) as of `limitsAt`; shared by every session. */
  limits?: Array<{ kind: string; percentUsed: number; resetsAt?: string }> | null
  limitsAt?: number | null
}
type AskQuestion = { question: string; header: string; multiSelect: boolean; options: Array<{ label: string; description?: string }> }
type StoredDoc = { version?: number; data: Record<string, unknown> }

let home = ''
// where a file the user asked for goes, and how to name it to them: the container edition mounts a folder of their
// computer and sets both (CLAUDE_OFFICE_OUTBOX inside, CLAUDE_OFFICE_OUTBOX_HOST as their computer sees it)
let outbox = '', outboxShown = ''
// CLAUDE_OFFICE_DIR runs a second, separate office (its own desks, config and page) for
// testing the mod without touching the one in use; ~/.claude/office when not set
let officeDir = ''
let officeDirSet = false
// that office's store keys and the tabs it opens are kept apart from the one in use too
const storeKey = (k: string) => officeDirSet ? `${officeDir}:${k}` : k
let tabEnv = ''
// The terminal the office opens and closes tabs in (`openTab`, `closeTerminal`): iTerm2 through
// AppleScript, or tmux, where a container or a Linux machine runs its sessions. CLAUDE_OFFICE_TERMINAL
// picks one; otherwise a session started inside tmux uses tmux, and any other uses iTerm2.
let terminal: 'iterm' | 'tmux' = 'iterm'
let me: Desk | null = null
let isBridge = false
// When each hook this mod depends on last ran in this process: a plugin of a higher tier
// can `next.to` past the user tier, and the engine tells only the person, not the mod, so
// `/office doctor` compares these with what the transcript says happened.
const loadedAt = Date.now()
const hookSeen: Record<string, number> = {}
const seen = (name: string) => { hookSeen[name] = Date.now() }
let lastWriteAt = 0
let failureShown = false

const deskDir = () => `${officeDir}/desks`
const inboxDir = () => `${officeDir}/inbox`
const deskPath = (id: string) => `${deskDir()}/${id}.json`
// where a copy of the mod that finds itself replaced leaves its last state for the newer copy (not under desks/, whose
// every .json the bridge reads as a desk)
const lastPath = (id: string) => `${officeDir}/last/${id}.json`
/** Of the states a replaced copy left behind (its desk file, its last file), the one a fresh copy of the same process
 *  takes over: a final state (reporting, idle) newer than what it loaded. Pure, for install/test-late-state.mjs. */
function newerFinalState(mine: { pid: number | null; stateAt?: number }, candidates: Array<Partial<Desk> | null>): Partial<Desk> | null {
  let best: Partial<Desk> | null = null
  for (const c of candidates) {
    if (!c || c.pid !== mine.pid || (c.state !== 'reporting' && c.state !== 'idle')) continue
    if (typeof c.stateAt !== 'number' || c.stateAt <= (mine.stateAt ?? 0)) continue
    if (!best || c.stateAt > (best.stateAt ?? 0)) best = c
  }
  return best
}
// The team roster: who leads or serves which project, kept apart from the desk file, which the bridge removes when
// the process is gone (a reboot). A session resumed later takes its place back from here; a dismissed one leaves.
type Roster = { role: 'lead' | 'member'; lead: string | null; cap: number | null; project: string | null; dismissedAt?: number; takenBy?: string }
const teamPath = (id: string) => `${officeDir}/team/${id}.json`
async function readRoster($: EngineInterface, id: string): Promise<Roster | null> {
  try { return JSON.parse(await $.fs.read(teamPath(id))) as Roster } catch { return null }
}
async function writeRoster($: EngineInterface, id: string, r: Roster) {
  await $.process.run(['mkdir', '-p', dirname(teamPath(id))], { timeoutMs: 5000 }).catch(() => {})
  await $.fs.write(teamPath(id), JSON.stringify(r))
}
// A lead replaced by a new session under another name left its members pointing at a desk that is gone: every notice
// to the lead, dismiss and the members' own messages missed it (2026-12-09: two members at 87% and 75%, never told).
// The member moves itself to the one lead its project now has, once its old lead has been missing LEAD_GONE_MS: a desk
// file the bridge removed while the lead's process was briefly down (a reboot) comes back sooner than that.
const LEAD_GONE_MS = 5 * 60_000
let leadMissingSince = 0
let leadChanged: { from: string; to: string } | null = null
const projectOf = (d: Desk) => d.projectManual ?? rootOf(d.project) ?? null
async function followNewLead($: EngineInterface) {
  if (!me || me.role !== 'member' || !me.lead) return
  const project = projectOf(me)
  if (!project) return
  const desks: Desk[] = []
  try {
    for (const f of (await $.process.run(['ls', deskDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(x => x.endsWith('.json'))) {
      try { const d = JSON.parse(await $.fs.read(`${deskDir()}/${f}`)) as Desk; if (d.state !== 'gone' && d.id !== me.id) desks.push(d) } catch { /* half written */ }
    }
  } catch { return }
  if (desks.some(d => d.role === 'lead' && (d.title === me!.lead || d.label === me!.lead))) { leadMissingSince = 0; return }
  leadMissingSince ||= Date.now()
  if (Date.now() - leadMissingSince < LEAD_GONE_MS) return
  const leads = desks.filter(d => d.role === 'lead' && projectOf(d) === project && (d.title || d.label))
  if (leads.length !== 1) return
  const from = me.lead, to = (leads[0]!.title || leads[0]!.label)!
  me.lead = to
  leadChanged = { from, to }
  leadMissingSince = 0
  // the desk file first: a reload in between reads the lead back from it, and the bridge routes questions by it
  await saveDesk($)
  await writeRoster($, me.id, { role: 'member', lead: to, cap: me.cap ?? null, project })
  logEvent($, 'leadFollowed', { from, to })
}
// the page changes a lead's member limit while the project runs (2026-12-09: the user let a lead go over 3, and hire
// still held it to the limit it started with); kept in the roster so a resumed lead keeps it
async function setCap($: EngineInterface, value: string) {
  if (!me || me.role !== 'lead' || !/^[1-5]$/.test(value)) return
  me.cap = Number(value)
  await writeRoster($, me.id, { role: 'lead', lead: null, cap: me.cap, project: projectOf(me) })
  patch($, { cap: me.cap, activity: `成員上限改成 ${me.cap} 位` })
  logEvent($, 'cap', { cap: me.cap })
}
// a fresh lead opened by the handover tool (CLAUDE_OFFICE_TAKEOVER names the old lead's desk): it takes over the old
// lead's to-do file and marks the old lead's roster taken over. Done once: a reload finds the roster marked. The old lead
// sees the mark and leaves by itself once its turn is over (leaveIfTakenOver): an /exit written to its inbox could be
// overwritten by a page instruction, eaten by a question it waits on, or cut its last reply short.
async function takeOver($: EngineInterface, from: string) {
  if (!me || me.role !== 'lead' || !from || from === me.id) return
  const r = await readRoster($, from)
  if (!r || r.dismissedAt) return
  if (!(await $.fs.exists(todoPath(me.id)))) { try { await $.fs.write(todoPath(me.id), await $.fs.read(todoPath(from))) } catch { /* it had none */ } }
  await writeRoster($, from, { ...r, dismissedAt: Date.now(), takenBy: me.id })
  logEvent($, 'handoverDone', { from })
}
// the desks a live desk carries on (its continuedFrom), which the bridge retires
function retiredByContinuation(files: Map<string, Desk>, dead: Set<string>): string[] {
  const out: string[] = []
  for (const d of files.values()) {
    const from = d.continuedFrom
    if (!from || from === d.id || d.state === 'gone' || dead.has(d.id)) continue
    const old = files.get(from)
    if (old && old.state !== 'gone' && !dead.has(from)) out.push(from)
  }
  return out
}
// a conversation moved to the background: the new session takes the old desk's to-do file and inbox, and the old
// process stops writing its desk (continuedPath); the bridge retires the old desk once this one is on the page
async function carryOn($: EngineInterface, from: string) {
  if (!me || from === me.id) return
  await $.process.run(['mkdir', '-p', dirname(continuedPath(from))], { timeoutMs: 5000 }).catch(() => {})
  await $.fs.write(continuedPath(from), me.id).catch(() => {})
  if (!(await $.fs.exists(todoPath(me.id)))) { try { await $.fs.write(todoPath(me.id), await $.fs.read(todoPath(from))) } catch { /* it had none */ } }
  logEvent($, 'carriedOn', { from })
}
// the old lead, once a fresh lead took over: it leaves when its turn is over and nothing waits on it; a question or a
// prompt it still waits on half an hour later is for the new lead now
const TAKEN_OVER_WAIT_MS = 30 * 60_000
async function leaveIfTakenOver($: EngineInterface) {
  if (!me || me.role !== 'lead' || me.state === 'working' && !me.blocked) return
  const r = await readRoster($, me.id)
  if (!r?.takenBy || me.blocked && Date.now() - (r.dismissedAt ?? 0) < TAKEN_OVER_WAIT_MS) return
  // an instruction the page left in its inbox is run first (the turn it starts is waited out too)
  if (!me.blocked && (await inboxPending($, me.id, me.instructionDoneAt))) return
  await leaveOffice($, '已交棒給新組長，下線')
}
// with two desks of one name (a hand-over under way) notices go to the newer one: the older is on its way out
/** Whether a desk is due to sleep: waiting on the person (reporting or idle) for SLEEP_AFTER_MS with nothing running,
 *  no instruction pending for it, and, for a lead, no member of its team awake. Pure, for install/test-sleep.mjs. */
function sleepDue(d: Desk, pending: boolean, desks: Desk[], nowMs: number, afterMs = SLEEP_AFTER_MS): boolean {
  if (afterMs <= 0 || (d.state !== 'reporting' && d.state !== 'idle')) return false
  if (pending || d.blocked || d.bg?.n || d.held || d.switching || d.waking || d.daemon || typeof d.pid !== 'number') return false
  if (nowMs - (d.stateAt ?? d.reportedAt ?? d.seenAt) < afterMs) return false
  if (d.role === 'lead') {
    const names = new Set([d.title, d.label].filter(Boolean))
    if (desks.some(m => m.id !== d.id && m.role === 'member' && !!m.lead && names.has(m.lead) && m.state !== 'gone' && m.state !== 'sleeping')) return false
  }
  return true
}
/** The command that resumes a sleeping desk's conversation in a new tab, under the same id and the model it ran. */
// A conversation cut off mid-call (the machine restarted) resumes only with a first message (Claude Code: "No deferred
// tool marker found... Provide a prompt to continue"), so the second try brings one; the first is plain, which costs no turn.
const WAKE_PROMPT = '（Session Office 把這段對話接回來了：上一個動作可能沒做完，先確認做到哪再繼續。）'
function wakeCommand(d: { id: string; cwd: string; model?: string | null }, withPrompt = false): string {
  const model = typeof d.model === 'string' && /^[\w.[\]-]+$/.test(d.model) ? ` --model ${d.model}` : ''
  return `cd ${shellQuote(d.cwd)} && claude --resume ${d.id}${model}${withPrompt ? ` ${shellQuote(WAKE_PROMPT)}` : ''}${TAB_EXIT}`
}
// The machine (or the container) restarted: every desk's process went with it, and the bridge, back up, found them all
// dead and cleared them, conversations and all (2026-12-30: a lead and its members, gone from the page overnight). A desk
// last seen before this boot is put to sleep instead, so the next instruction or message wakes it as after any sleep.
// One dismissed before stays gone; one with no cwd cannot be resumed.
function rebootSleep(d: Desk, bootMs: number, dismissed: boolean): Partial<Desk> | null {
  if (d.state === 'gone' || d.state === 'sleeping' || d.daemon || dismissed || typeof d.cwd !== 'string' || !d.cwd) return null
  if (typeof d.pid !== 'number' || !(d.seenAt < bootMs)) return null
  return { state: 'sleeping', activity: '整台重啟時被中斷：有指令或訊息會自動醒來，接著這段對話', sleptAt: d.seenAt, waking: null, wakeTries: 0,
    pid: null, tty: null, blocked: null, perm: null, permAnswered: null, ask: null, dialog: null, bg: null }
}
const leadNamed = (desks: Desk[], name: string | null | undefined) => desks.filter(x => x.role === 'lead' && (x.title || x.label) === name).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
// Two live leads of one project both get the members' messages (sent by name) and both answer them, and the user
// answers both (2026-12-21). However it came about, each turn of either one is told; the newer one stands down until
// the user keeps one. A desk carried on by another (continuedFrom) is the same lead, not a second one; so is a lead
// handed over to the other (its roster's takenBy, from handover): the old one leaves on its own once its turn is over
// (leaveIfTakenOver), and until then the new one was told to stand down and ask which to keep (2026-12-21).
// handedTo: a desk id to its roster's takenBy.
function otherLeads(me: Desk, desks: Desk[], handedTo: Record<string, string | undefined> = {}): Desk[] {
  const project = projectOf(me)
  if (me.role !== 'lead' || !project) return []
  return desks.filter(d => d.id !== me.id && d.role === 'lead' && d.state !== 'gone' && projectOf(d) === project
    && d.id !== me.continuedFrom && d.continuedFrom !== me.id && handedTo[d.id] !== me.id && handedTo[me.id] !== d.id)
}
// a stray from the daemon stands down before any other; otherwise the newer one does
const leadStandsDown = (me: Desk, others: Desk[]) => others.some(d => !!me.strayFromDaemon !== !!d.strayFromDaemon ? !!me.strayFromDaemon
  : (d.startedAt ?? 0) < (me.startedAt ?? 0) || (d.startedAt ?? 0) === (me.startedAt ?? 0) && d.id < me.id)
const DUP_LEAD_CONTEXT = (others: Desk[], standDown: boolean) => `# Two leads on one project (Session Office)\nAnother session is also a lead of this project: ${others.map(d => `"${d.title || d.label}" (desk ${d.id.slice(0, 8)}, started ${new Date(d.startedAt).toLocaleTimeString('zh-TW', { hour12: false })})`).join(', ')}. Both of you get the members' messages, so both would answer them. ${standDown ? 'You are the newer one: do not act on member reports, send members anything or hire, until the user keeps one of you. ' : ''}Open your reply with this, and ask the user under \`## ${DECIDE_HEADING()}\` which desk to keep (the other is closed with 開除 on the page).`
const LEAD_CHANGED_CONTEXT = (c: { from: string; to: string }) => `# Your lead changed (Session Office)\n"${c.from}" has left; your lead is now "${c.to}". Send your reports and questions to "${c.to}" from now on.`
// the project board: the bridge writes each desk's copy here, posts from a session wait in posts/
const boardsDir = () => `${officeDir}/boards`
const boardFile = (id: string) => `${boardsDir()}/${id}.json`
const boardPostDir = () => `${boardsDir()}/posts`
const inboxPath = (id: string) => `${inboxDir()}/${id}.json`
// whether a desk's inbox still holds an instruction it has not run (no inbox: no)
async function inboxPending($: EngineInterface, id: string, doneAt: number | null | undefined): Promise<boolean> {
  try { return ((JSON.parse(await $.fs.read(inboxPath(id))) as { instructionAt?: number }).instructionAt ?? 0) > (doneAt ?? 0) } catch { return false }
}
// written and read by install/office-hook.sh, the settings hooks
const hookDir = () => `${officeDir}/hook`
// The event log: one JSON line per thing worth checking afterwards (the mod loading, an instruction taken,
// the state or project changing, a delivery failing). Every session appends to it; the bridge keeps 7 days.
const eventsPath = () => `${officeDir}/events.log`
let loadStep = ''         // how far session.start got, for the 'load-stalled' event
const LOAD_STALL_MS = 20_000
let eventsReady = false   // the load is logged once as a whole, not as each field it restores
// Every save of this file reloads the mod, and until the reload has rebuilt the desk (role and project included) a
// tool call would find none: the office tools wait for it, a few seconds at most.
async function deskLoaded($: EngineInterface): Promise<boolean> {
  for (let i = 0; i < 60 && !(me && eventsReady); i++) await new Promise<void>(r => { $.clock.after(250, () => r()) })
  return !!me
}
// The engine has no append, so a line goes through a child process; a reload kills the children of the
// copy it replaces, so saveDesk waits for the lines still being written (a turn's last lines were lost)
const pendingLogs = new Set<Promise<unknown>>()
function logEvent($: EngineInterface, ev: string, data: Record<string, unknown> = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), id: me?.id.slice(0, 8) ?? null, title: me?.title || me?.label || null, ev, ...data })
  const run = $.process.run(['sh', '-c', 'printf "%s\\n" "$1" >> "$2"', 'sh', line, eventsPath()], { timeoutMs: 5000 }).catch(() => {})
  pendingLogs.add(run)
  void run.finally(() => pendingLogs.delete(run))
}

// What a /clear leaves on the desk: the conversation's task, title and report go.
const CLEARED: Partial<Desk> = { state: 'idle', task: '', title: '', report: '', reportedAt: null, blocked: null, ask: null, ctx: null, relay: null, asked: null }
// A prompt the engine injected (a task notification, a system reminder, a
// local command's output) is not something the person asked for.
const isMetaPrompt = (text: string) => /^\s*</.test(text ?? '')

// A turn's answer on the desk card: up to REPORT_MAX characters; a longer one keeps its
// head and its last REPORT_TAIL, so the closing `## 要你決定` survives the cut.
const REPORT_MAX = 12000, REPORT_TAIL = 4000
const clipReport = (text: string) => text.length <= REPORT_MAX ? text
  : text.slice(0, REPORT_MAX - REPORT_TAIL) + '\n\n…（中間略）…\n\n' + text.slice(-REPORT_TAIL)

const firstLine = (text: string, max: number) => {
  const line = (text ?? '').split('\n').map(s => s.trim()).find(s => s.length > 0) ?? ''
  return line.length > max ? line.slice(0, max - 1) + '…' : line
}
const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p

function report($: EngineInterface, text: string) {
  $.ui.log(`office: ${text}`, { to: 'debug' })
  if (!failureShown) {
    failureShown = true
    $.ui.log(`office: ${text}`)
  }
}

async function branchOf($: EngineInterface, cwd: string) {
  try {
    const { exitCode, stdout } = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeoutMs: 5000 })
    return exitCode === 0 ? stdout.trim() || null : null
  } catch {
    return null
  }
}

// ---- worker: the desk card as a file ---------------------------------------

// Context fill, cost and the account's rate limits, read at each turn's end and on the heartbeat.
// The limits are what this session's last API call saw, so `limitsAt` moves only when a
// turn just ended (`fresh`) or the numbers changed; an idle session must not look current.
async function refreshUsage($: EngineInterface, fresh = false) {
  if (!me) return
  try {
    const u = await $.session.usage()
    const tokens = typeof u.context.tokens === 'number' ? u.context.tokens : null
    const percent = typeof u.context.percent === 'number' ? u.context.percent
      : tokens !== null && u.context.window > 0 ? Math.round(tokens / u.context.window * 100) : null
    // before the first turn of a resumed process the engine knows no context yet: keep the last fill (a model switch resumes)
    if (tokens === null && me.ctx && me.ctx.tokens !== null) me.ctx = { ...me.ctx, window: u.context.window }
    else me.ctx = { tokens, window: u.context.window, percent }
    me.cost = u.cost ? Math.round(u.cost.usd * 100) / 100 : null
    if (u.rateLimits.length) {
      const limits = u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, ...(r.resetsAt ? { resetsAt: r.resetsAt } : {}) }))
      if (fresh || JSON.stringify(limits) !== JSON.stringify(me.limits ?? null)) me.limitsAt = Date.now()
      me.limits = limits
    }
  } catch (error) {
    report($, `usage could not be read: ${String(error)}`)
  }
}

// This module's own copy. A desk file was found with a stretch of NUL bytes, which two writers at once leave
// behind: a copy of the mod that a reload replaced but whose timers still ran. The newest copy to start a desk
// says so in the store, and an older copy that sees it stops writing.
const INSTANCE = Math.random().toString(36).slice(2, 10)
const instanceKey = (id: string) => storeKey(`instance:${id}`)
async function saveDesk($: EngineInterface) {
  if (!me) return
  try {
    const owner = await $.store.get(instanceKey(me.id))
    if (owner !== undefined && owner !== INSTANCE) {
      // replaced: the newer copy keeps the desk. It loaded the desk before this state, which a turn that ended as the
      // mod reloaded reached in between (2026-12-24: three desks stayed 工作中 over 等你回覆), so the state goes to it
      // by a side file, which it reads a moment after it takes the desk
      try { await $.process.run(['mkdir', '-p', dirname(lastPath(me.id))], { timeoutMs: 5000 }); await $.fs.write(lastPath(me.id), JSON.stringify(me)) } catch { /* then the desk file is what it has */ }
      me = null; return
    }
  } catch { me = null; return }    // a copy whose engine handle is gone writes nothing more
  // its conversation was moved to the background and goes on at another desk: this process leaves the office quietly
  if (await $.fs.exists(continuedPath(me.id))) { logEvent($, 'continuedElsewhere', {}); me = null; return }
  me.seenAt = Date.now()
  try {
    // one plain write: a temp file moved into place took a child process, which a reload right after the
    // turn could kill before the move; the copy guard above keeps it to one writer, and the bridge keeps
    // a desk whose file it catches half-written
    await $.fs.write(deskPath(me.id), JSON.stringify(me))
  } catch (error) {
    report($, `desk file could not be written: ${String(error)}`)
  }
  await Promise.all([...pendingLogs])
}

// The project a desk belongs to, in this order: the name the person typed, the
// ticket key in the desk's name, the ticket key in the branch name (plain pattern,
// no Jira needed; the page rolls a child ticket up to its parent when Jira is
// configured), else the repo. The name goes before the branch: a checkout is shared,
// and a review session sits on whatever branch another session switched it to. A folder
// outside git gets none: its name (Documents, 桌面) is no project anyone meant.
const TICKET_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/
async function repoOf($: EngineInterface, cwd: string): Promise<string | null> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 5000 })
    return exitCode === 0 ? basename(stdout.trim()) || null : null
  } catch { return null }
}
async function setProject($: EngineInterface) {
  if (!me) return
  const manual = (me.projectManual ?? '').trim()
  const ticket = TICKET_RE.exec(me.branch ?? '')?.[1] ?? null
  // a session named after its ticket (/rename ABC-123)
  const titled = TICKET_RE.exec(me.title ?? '')?.[1] ?? null
  const repo = manual || ticket || titled ? null : await repoOf($, me.cwd)
  const p: Partial<Desk> = manual ? { project: manual, projectBy: 'manual' }
    : titled ? { project: titled, projectBy: 'title' }
    : ticket ? { project: ticket, projectBy: 'ticket' }
    : repo ? { project: repo, projectBy: 'repo' }
    : { project: null, projectBy: null }
  if (eventsReady && (p.project ?? null) !== (me.project ?? null)) logEvent($, 'project', { from: me.project ?? null, to: p.project, by: p.projectBy })
  patch($, p)
}
const projectText = () => !me ? '' : me.project
  ? `專案「${me.project}」（${me.projectBy === 'manual' ? '你指定的' : me.projectBy === 'ticket' ? '分支票號' : me.projectBy === 'title' ? '桌名票號' : 'repo'}）。`
  : '沒有專案：這個資料夾不在 git 裡，要跟別的 session 共用公佈欄就 `/office project <話題>` 指定一個。'

// The session's name as the engine last recorded it. A rename that took some other
// way than the command.run hook (the app's rename, one queued across a reload)
// still ends in the transcript, and the desk takes it from there.
let handingTitle: { title: string, at: number } | null = null   // a /rename the office queued (it waits for idle) and the engine has not run yet
async function sessionTitle($: EngineInterface): Promise<string> {
  if (!me || !/^[\w-]+$/.test(me.id)) return ''
  const ran = await $.process.run(['sh', '-c', `grep -h '"type":"custom-title"' "$HOME"/.claude/projects/*/${me.id}.jsonl | tail -1`], { timeoutMs: 5000 }).catch(() => null)
  try { return String(JSON.parse(ran?.stdout.trim() || '{}').customTitle ?? '').trim().slice(0, 60) } catch { return '' }
}

// turn.complete says only that an API error ended the turn; the engine's own words
// for it ("API Error: Your computer went to sleep mid-response…") are in the transcript
async function lastApiError($: EngineInterface): Promise<string> {
  if (!me || !/^[\w-]+$/.test(me.id)) return ''
  const ran = await $.process.run(['sh', '-c', `tail -n 40 "$HOME"/.claude/projects/*/${me.id}.jsonl | grep '"isApiErrorMessage":true' | tail -1`], { timeoutMs: 5000 }).catch(() => null)
  try {
    const content = JSON.parse(ran?.stdout.trim() || '{}').message?.content
    const text = Array.isArray(content) ? content.map((c: { text?: unknown }) => String(c.text ?? '')).join(' ') : String(content ?? '')
    return (text.replace(/^API Error:\s*/i, '').split('\n')[0] ?? '').trim().slice(0, 200)
  } catch { return '' }
}
const errorReport = (raw: string) => /went to sleep/i.test(raw)
  ? '_（這輪沒有文字回覆：電腦睡著，回覆中斷。傳「繼續」讓它接著做）_'
  : `_（這輪沒有文字回覆：API 錯誤${raw ? `：${raw}` : ''}）_`

// A turn Opus 5.5's safeguards stop sits in the transcript as a system row the desk
// never sees: `informational` ("…safeguards stopped the response… continuing once…")
// when a turn is cut, or `model_refusal_fallback` when the whole session drops to the
// older model. Neither fires a hook, so the desk still shows 思考中 while the session
// waits for the user at the terminal (edit+retry on 5.5, or let 4.8 take it). The
// bridge reads the tail: when a safeguard row is the newest thing with no assistant
// output after it and it has sat past SAFEGUARD_STUCK_MS, the session is stuck on the
// user. A turn that self-heals (output lands after the notice) clears on its own.
const SAFEGUARD_STUCK_MS = 90_000
const MODEL_LABEL: Record<string, string> = { 'claude-opus-4-8': 'Opus 4.8', 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5' }
async function safeguardStall($: EngineInterface, id: string): Promise<{ category: string; fallback: string; at: number } | null> {
  if (!/^[\w-]+$/.test(id)) return null
  const ran = await $.process.run(['sh', '-c', `tail -n 80 "$HOME"/.claude/projects/*/${id}.jsonl`], { timeoutMs: 5000 }).catch(() => null)
  if (!ran?.stdout) return null
  let guard: { category: string; fallback: string; at: number } | null = null
  let lastOutput = 0
  for (const line of ran.stdout.split('\n')) {
    if (!line.trim()) continue
    let r: { type?: string; subtype?: string; content?: unknown; timestamp?: string; apiRefusalCategory?: unknown; fallbackModel?: unknown; message?: { content?: unknown } }
    try { r = JSON.parse(line) } catch { continue }
    const ts = Date.parse(r.timestamp ?? '') || 0
    if (r.type === 'system' && (r.subtype === 'model_refusal_fallback' || (r.subtype === 'informational' && /safeguard/i.test(String(r.content ?? ''))))) {
      guard = { category: String(r.apiRefusalCategory ?? 'safeguard'), fallback: String(r.fallbackModel ?? ''), at: ts }
    } else if (r.type === 'assistant' && Array.isArray(r.message?.content) && r.message.content.some((c: { type?: string; text?: string }) => (c.type === 'text' && !!c.text?.trim()) || c.type === 'tool_use')) {
      if (ts > lastOutput) lastOutput = ts
    }
  }
  return guard && guard.at > lastOutput && Date.now() - guard.at > SAFEGUARD_STUCK_MS ? guard : null
}

function rename($: EngineInterface, title: string) {
  patch($, { title })
  void setProject($)
  if (title) void handTitle($, title)
}
// the session title follows the nameplate through the built-in /rename, which is
// what other sessions message it by; run from the clock, as a command cannot be
// run inside a hook the turn waits on (the rename tool's), and queued till idle
async function handTitle($: EngineInterface, title: string) {
  handingTitle = { title, at: Date.now() }
  $.clock.after(10, () => {
    $.command.run({ command: 'rename', args: title }).catch(error => report($, `/rename did not run: ${String(error)}`))
  })
}

// The terminal shows a permission dialog: the session stops until someone answers
// it there, so it walks to the office and says so. The settings hook leaves the
// request in a file; the tool.call hook clears the state once the call settles.
let permSeenAt = 0, permSettledAt = 0
// whether the request file's prompt is for this call: same tool and the same input (the hook's tool_input is the call's input)
function permAsks(req: { event?: { tool_name?: string; tool_input?: unknown } } | null, e: { tool: string } & Record<string, unknown>): boolean {
  const ev = req?.event
  if (!ev || ev.tool_name !== e.tool) return false
  const { tool: _t, ...input } = e
  const norm = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort()) : x)
  return norm(ev.tool_input ?? {}) === norm(input)
}
const PERM_WAIT_MS = 11 * 60_000 // the settings hook gives up on the page after 10 minutes
// a permission answered (on the page or in the terminal): back to work, and the permission notice the desk showed as its
// report goes too. It stayed as the report until the turn ended, so the page kept the 「等你確認權限」 card up after
// 允許 (2026-12-29: a desk still showed it minutes after 永遠允許 was pressed on the page and went through); the last real report comes back, as when stale.
const PERM_REPORT_RE = /^###\s*等你確認權限/
function permHandled(d: Pick<Desk, 'report' | 'history'>): Partial<Desk> {
  const back: Partial<Desk> = { state: 'working', activity: '權限已處理，繼續', blocked: null, perm: null, permAnswered: null }
  if (!PERM_REPORT_RE.test(d.report ?? '')) return back
  const last = d.history?.at(-1)
  return { ...back, report: last?.report ?? '', reportedAt: last?.at ?? null }
}
// The page's answer went through the settings hook, but Claude Code did not always take it: the dialog stayed open in
// the terminal, the call never settled, and the desk said 權限已處理 for a day while the page's instructions queued
// (2026-12-29, an answer 9 minutes 56 seconds in). So once the page has answered, the call has this long to settle;
// after that the request goes back on the desk, for the terminal only (no 允許／拒絕 on the page), until it settles.
const PERM_TAKE_MS = 30_000
// A call that runs long after 允許 (a test run, a build) is not a dialog left open, and the mod cannot tell the two apart
// by time: on a tmux desk the screen says. The permission dialog asks "Do you want to proceed?" (or "...make this
// edit", "...create") with a numbered Yes / No; only the last lines count, an earlier dialog in the scrollback is over.
const DIALOG_LINES = 40
function dialogOnScreen(screen: string): boolean {
  const tail = screen.split('\n').slice(-DIALOG_LINES).join('\n')
  return /Do you want to/.test(tail) && /(?:^|\s)\d\.\s+Yes\b/.test(tail) && /(?:^|\s)\d\.\s+No\b/.test(tail)
}
// `onScreen`: whether the desk's tmux pane still shows the dialog; null when there is no tmux pane to look at (the time alone decides)
function permUnsettled(d: Pick<Desk, 'blocked' | 'permAnswered' | 'history'>, settled: number, fileAt: number | null, what: string, nowMs: number, onScreen: boolean | null = null): Partial<Desk> | null {
  const a = d.permAnswered
  if (!a || d.blocked) return null
  if (a.at <= settled || fileAt !== a.at) return { permAnswered: null }   // settled, or the hook asks anew: nothing to raise
  if (nowMs - a.when < PERM_TAKE_MS) return null
  if (onScreen === false) return null                                     // the call is running: looked at again next round
  return { state: 'reporting', activity: '等你確認權限', blocked: 'permission', perm: { at: a.at, sid: '', terminal: true }, permAnswered: null, reportedAt: nowMs,
    report: `### 等你確認權限\n\n${what}\n\n_頁面的回答沒生效：它的 terminal 對話框還開著，請到它的 terminal 分頁回答。_` }
}
async function checkPermission($: EngineInterface) {
  if (!me) return
  const sid = await $.session.id()
  const path = `${hookDir()}/perm-${sid}.json`
  try {
    // A request is over once the call settled (the settled file outlives a mod reload,
    // which resets permSeenAt / permSettledAt). A request file older than the hook's wait
    // is not raised anew, so one left behind by an ended process does not come back.
    let settled = permSettledAt
    try { settled = Math.max(settled, Number(await $.fs.read(`${hookDir()}/settled-${sid}`)) || 0) } catch { /* none yet */ }
    const over = (at: number) => at <= settled || Date.now() - at > PERM_WAIT_MS
    // answered on the page: back to its desk to work, and it reports when the turn is done
    let answered = 0
    try { answered = Number(await $.fs.read(`${hookDir()}/answered-${sid}`)) || 0 } catch { /* none yet */ }
    if (me.blocked === 'permission' && me.perm && !me.perm.terminal && answered >= me.perm.at && !over(me.perm.at)) {
      patch($, { ...permHandled(me), permAnswered: { at: me.perm.at, when: Date.now() } })
    }
    if (me.permAnswered && !me.blocked) {
      let fileAt: number | null = null, what = ''
      try {
        const req = JSON.parse(await $.fs.read(path)) as { at?: number; event?: { tool_name?: string; tool_input?: Record<string, unknown> } }
        if (typeof req.at === 'number') fileAt = req.at
        what = describe({ tool: req.event?.tool_name ?? '', ...(req.event?.tool_input ?? {}) }) + permDetail(req.event?.tool_input)
      } catch { /* gone: raised anew by nothing */ }
      let onScreen: boolean | null = null
      if (fileAt === me.permAnswered.at && Date.now() - me.permAnswered.when >= PERM_TAKE_MS && typeof me.tty === 'string' && me.tty.startsWith('tmux:')) {
        try {
          const ran = await $.process.run(['tmux', 'capture-pane', '-p', '-t', me.tty.slice(5)], { timeoutMs: 5000 })
          if (ran.exitCode === 0) onScreen = dialogOnScreen(ran.stdout)
        } catch { /* no tmux here: the time decides */ }
      }
      const p = permUnsettled(me, settled, fileAt, what, Date.now(), onScreen)
      if (p) { if (p.blocked) logEvent($, 'perm-unsettled', { at: me.permAnswered.at }); patch($, { ...p, ...(p.perm ? { perm: { ...p.perm, sid } } : {}) }) }
    }
    // Only a settled call ends the wait. After 10 minutes the settings hook stops waiting
    // for the page, but the dialog stays open in the terminal, so the desk still says so
    // (the page then sends the person to the terminal instead of offering 允許／拒絕).
    if (me.blocked === 'permission' && (!me.perm || me.perm.at <= settled)) {
      // stale: put back the last real report instead of the permission notice
      const last = me.history?.at(-1)
      patch($, { state: last ? 'reporting' : 'idle', activity: last ? '等你回覆' : '閒置', blocked: null, perm: null, report: last?.report ?? '', reportedAt: last?.at ?? null })
    }
    if (!(await $.fs.exists(path))) return
    const { at, event: e } = JSON.parse(await $.fs.read(path)) as { at?: number; event?: { agent_id?: string; tool_name?: string; tool_input?: Record<string, unknown>; permission_suggestions?: unknown } }
    if (typeof at !== 'number' || at <= permSeenAt) return
    permSeenAt = at
    if (over(at) || answered >= at || !e || e.agent_id) return
    // a question's dialog is a permission request too (outside auto mode): its options are on the desk already,
    // and answering them is the answer, so it is not shown as 允許／拒絕 over them
    if (e.tool_name === 'AskUserQuestion') return
    const what = describe({ tool: e.tool_name ?? '', ...(e.tool_input ?? {}) })
    const detail = permDetail(e.tool_input)
    // 允許 on the page saves the prompt's "don't ask again" rules too (office-hook.sh): the notice says which
    const rules = alwaysRules(e.permission_suggestions)
    const always = rules.length ? `\n\n按「永遠允許」會同時存下：${rules.map(r => `\`${r}\``).join('、')}，以後同樣的不再問。` : ''
    patch($, { state: 'reporting', activity: '等你確認權限', blocked: 'permission', perm: { at, sid, ...(rules.length ? { always: true } : {}) }, reportedAt: Date.now(), report: `### 等你確認權限\n\n${what}${detail}${always}\n\n_在下面按${rules.length ? '永遠允許' : '允許'}或拒絕，或到它的 terminal 分頁回答。_` })
  } catch { /* half-written; next round */ }
}

// After a turn: background work still running means the colleague is waiting on
// it, not on you, so it stays at its desk as working, unless it asks you something.
const ANSWER_RE = /^\s*(\d{1,2}\s*[.、)]?\s*)?[(（]?[a-z][)）]?(?=$|[\s，,。.;；:：、])/i
const DECIDE_RE = /^#{1,3}\s*(要你決定|Decisions for you)\s*$/m
// a decisions section that only says nothing is left takes back the questions still open
// the section ends at the next heading, or at the 待處理 list that the person's format puts after it: read with it,
// a （沒有） was missed and the to-do list hung on the page as an open question
const DECIDE_END_RE = /^(#{1,4}\s|\**\s*(待處理|To-?dos?|Pending)\s*\**\s*[：:])/im
const NONE_LEFT_RE = /^[（(]?\s*(沒有|無|none)\s*[）)]?[。.]?$/i
// the decisions heading that counts: the last one outside code blocks (a reply that quotes the format in a code block, or
// shows a mock-up of a reply, is not asking; 2026-12-04 a preview's quoted heading was read as the open questions)
const unfenced = (t: string) => t.replace(/^```[\s\S]*?^```/gm, b => b.replace(/[^\n]/g, ' '))
function findDecide(report: string): RegExpExecArray | null {
  const g = new RegExp(DECIDE_RE.source, 'gm'), t = unfenced(report)
  let m: RegExpExecArray | null, last: RegExpExecArray | null = null
  while ((m = g.exec(t))) last = m
  return last
}
function decideSection(report: string): string | null {
  const m = findDecide(report)
  if (!m) return null
  const after = report.slice(m.index + m[0].length), end = after.search(DECIDE_END_RE)
  return (end < 0 ? after : after.slice(0, end)).trim()
}
// The numbered questions of a report's decisions the person's reply leaves open, as a decisions section of their own
// (null when none are): "1 a 2. b" answers items 1 and 2 and keeps 3; an answer opening with an option letter settles a lone question; a reply
// with no item number to a list of several answers none of them. The page reads replies the same way (routeAnswers).
const ALL_RECOMMENDED_RE = /^\s*(全部|都|全)?\s*(照|按照|案照|按|依|依照)\s*(你的)?\s*建議|^\s*(go with|take) (all )?(your|the) recommend/i
// An item number in a reply: one or two digits and ".", "、" or ")" (not "1.5"), or digits and a space before an option
// letter ("1 a"); a bare number in the text ("29 號了", "等 5 分鐘") is not one. The page reads numbers the same way (routeAnswers).
const ITEM_NUMBER_RE = /(?:^|\s)(\d{1,2})(?:\s*[.、)](?!\d)|\s+(?=[(（]?[a-z][)）]?(?:$|[\s，,。.;；:：、])))\s*\S/gi
const OPTION_FIRST_RE = /^\s*[(（]?[a-z][)）]?(?=$|[\s，,。.;；:：、])/i
const MISNUMBERED_RE = /^\s*\d{1,2}\s*[.、]\s*[(（]?[a-z][)）]?(?=$|[\s，,。.;；:：、])/i
// a bare "1 a" (no ".") is an item number only in a reply that opens with one: in "a 1 b" the 1 is part of the answer
const OPENS_NUMBERED_RE = /^\s*\d{1,2}(?:\s*[.、)](?!\d)|\s+[(（]?[a-z][)）]?(?:$|[\s，,。.;；:：、]))/i
const itemNumbers = (reply: string) => { const bare = OPENS_NUMBERED_RE.test(reply); return [...reply.matchAll(ITEM_NUMBER_RE)].filter(a => bare || /^\s*\d{1,2}\s*[.、)]/.test(a[0])).map(a => a[1]!) }
function questionsLeft(report: string, reply: string | null): string | null {
  const section = decideSection(report)
  if (!section || NONE_LEFT_RE.test(section)) return null
  const items: { n: string; text: string }[] = []
  for (const line of section.split('\n')) {
    const q = /^\s*(\d+)[.、)]\s*\S/.exec(line)
    if (q) items.push({ n: /\d+/.exec(line)![0], text: line })
    else if (items.length) items[items.length - 1]!.text += '\n' + line
  }
  if (!items.length) return reply === null ? `## ${DECIDE_HEADING()}\n\n${section}` : null
  // "按照建議修改", "都照建議": every item takes its recommended option
  if (reply !== null && ALL_RECOMMENDED_RE.test(reply)) return null
  const answered = new Set<string>()
  if (reply !== null) {
    for (const n of itemNumbers(reply)) answered.add(n)
    // a lone question takes an answer that opens with an option letter ("a", "(b) 但…", "a 但等 5 分鐘") or with another
    // number and a letter ("1. a" to item 27), as the page does (routeAnswers)
    if (items.length === 1 && (OPTION_FIRST_RE.test(reply) || MISNUMBERED_RE.test(reply))) { answered.clear(); answered.add(items[0]!.n) }
  }
  const left = items.filter(it => !answered.has(it.n))
  return left.length ? `## ${DECIDE_HEADING()}\n\n${left.map(it => it.text.trimEnd()).join('\n')}` : null
}
// The note the page adds to the lead's copy of a reply it also passed to a member (routedNote): without it, nothing went on
const ROUTED_NOTE_RE = /（頁面已把第 .+? 題的回覆直接送到「|\(The page sent the answer to item .+? straight to "/
// The open items a member carries out ("… → <desk>"), when the user's reply reached only the lead: a reply whose number
// did not match ("1. a" to item 27) was not passed on, and a lead that trusts rule 8 then relays nothing either
function unroutedItems(report: string, reply: string): string[] {
  if (ROUTED_NOTE_RE.test(reply) || !(ANSWER_RE.test(reply) || /(?:^|\s)\d{1,2}\s*[.、)]\s*\S/.test(reply))) return []
  const section = decideSection(report)
  if (!section) return []
  // the desk may end the numbered line or each of its options ("(a) … → <desk>（建議）")
  const items: { line: string; to: boolean }[] = []
  const ends = (l: string) => /→\s*[^→\s][^→，,。；;]*$/.test(l.replace(/\*\*/g, '').replace(/\s*(（建議）|\(recommended\))\s*$/i, ''))
  for (const l of section.split('\n')) {
    if (/^\s*\d+[.、)]\s*\S/.test(l)) items.push({ line: l.trim(), to: ends(l) })
    else if (items.length && /^\s*[-*+]?\s*[(（][a-z][)）]/i.test(l) && ends(l)) items[items.length - 1]!.to = true
  }
  return items.filter(it => it.to).map(it => it.line)
}
const UNROUTED_CONTEXT = (items: string[]) => `# This reply reached only your desk (Session Office)\nThe page passes an answer to a \`→ <desk>\` item straight to that member only when it adds a note saying so to the end of the reply, and this reply has no such note. If it answers any of these, the member has not got it: send it to the member yourself with SendMessage, saying which item it answers and quoting the user's words.\n\n${items.join('\n')}`
const OPEN_QUESTIONS_CONTEXT = (left: string) => `# Questions to the user still open (Session Office)\nThe user has not answered these yet, and the page keeps showing them until they do:\n\n${left}\n\nA \`## ${DECIDE_HEADING()}\` section in this turn's reply replaces this list on the page, so when you write one, first go over every item above as it stands now, not as it was asked: look up what it is about (the MR, the ticket, the job, a teammate's result, what you did since), drop one that is settled meanwhile (the user answered it at another desk, the MR merged, the question answered itself) with one line saying so in the body, and rewrite one whose situation changed with the options that are open now; never copy an earlier item over unchanged without that check (2026-12-30: options were brought back that no longer applied). Then carry over the items that still need the user (with their options and any \`→ <desk>\`) first, in the same order, then the new ones, and number the whole list from 1: the user answers by the numbers of the latest list, so never keep an old number or count on from an earlier list. With nothing new to ask, leave the heading out and do not repeat them: they stay on the page. When none of them needs the user any more, end with the heading and the single line （沒有）, which clears them.`
async function noteModel($: EngineInterface) {
  try { const model = await $.session.model(); if (me && model && model !== me.model) patch($, { model }) } catch { /* the next turn reports it */ }
}

// when each background command started, by its description: the Stop hook's list of what still runs has no start time
const bgStarted = new Map<string, number>()

async function checkBackground($: EngineInterface, turnAt: number) {
  // questions included: a report made while its own background work still runs is not the last word, so it
  // waits for that work to land (the notification's turn reports again) instead of calling the person over twice.
  // `idle` too: a turn a teammate's message interrupted answers that teammate and goes idle (the relay branch, with
  // bg cleared), so a background job it launched an earlier turn still runs under it — keep showing 等背景, not idle.
  if (!me || (me.state !== 'reporting' && me.state !== 'idle') || me.reportedAt !== turnAt || me.blocked) return
  // but questions for the person call them over now, and a report with none waits at most BG_HOLD_MAX_MS: a timer the
  // session set itself (sleep 11700 to start a test at 17:15) is not work coming back (2026-12-04: a lead's five
  // questions sat behind such a timer for hours)
  if (me.state === 'reporting' && me.asked?.at === turnAt) return
  const wasReporting = me.state === 'reporting'
  type Item = { kind: string; desc: string; since: number | null }
  let items: Item[] = []
  const agents: Item[] = []
  try { for (const a of await $.agent.list()) if (a.status === 'running' || a.status === 'pending') agents.push({ kind: 'subagent', desc: a.description || a.label || '', since: a.startTime || null }) } catch { /* none */ }
  items = agents
  try {
    const { at, event } = JSON.parse(await $.fs.read(`${hookDir()}/bg-${await $.session.id()}.json`)) as { at?: number; event?: { background_tasks?: Array<{ type?: string; status?: string; description?: string }> } }
    if (typeof at === 'number' && at >= turnAt - 10_000 && Array.isArray(event?.background_tasks)) {
      // publishing an artifact auto-arms a watch that stays for the whole session: not work being waited on
      const fromHook = event.background_tasks
        .filter(t => !t.status || /running|pending/i.test(t.status))
        .filter(t => !(t.type === 'monitor' && /^live updates for artifact\b/i.test(t.description ?? '')))
        .filter(t => !isTimer(t.description ?? ''))
        .map(t => ({ kind: t.type || 'task', desc: t.description ?? '', since: agents.find(a => a.desc && a.desc === t.description)?.since ?? bgStarted.get(t.description ?? '') ?? null }))
      // the hook lists subagents too: prefer its list when it has one
      if (fromHook.length) items = fromHook
    }
  } catch { /* no Stop hook installed, or nothing written */ }
  if (!items.length || !me || me.reportedAt !== turnAt) return
  const kinds = items.map(i => i.kind)
  // one started before this mod loaded has no start time: it counts from when the desk last said it waits on it, or this turn
  const prev = me.bg?.first
  for (const i of items) i.since ??= prev && prev.desc === i.desc ? prev.since : turnAt
  const first = items.reduce((a, b) => (b.since! < a.since! ? b : a))
  const NAMES: Record<string, string> = { subagent: '子代理', shell: '背景指令', workflow: 'workflow', monitor: '監看' }
  const named = [...new Set(kinds.map(k => NAMES[k] ?? k))]
  const activity = first.desc ? `等背景：${firstLine(first.desc, 80)}${items.length > 1 ? ` ＋${items.length - 1}` : ''}` : `等 ${kinds.length} 個背景工作（${named.join('、')}）`
  // the held turn is a "waiting for…" line, not a report: it is not counted unread (2026-12-08: four such lines piled
  // up unseen while the desk sat at work, then showed as 4 unread with the real report)
  const unread = (h: NonNullable<Desk['history']>[number]) => h.at === turnAt
  patch($, { state: 'working', activity, history: (me.history ?? []).map(h => (unread(h) ? { ...h, toYou: false } : h)), bg: { n: items.length, kinds: [...new Set(kinds)], ...(first.desc ? { first: { desc: firstLine(first.desc, 120), since: first.since! } } : {}) } })
  if (wasReporting) $.clock.after(BG_HOLD_MAX_MS, () => {
    // let go after the cap: it is the report after all, and unread again
    if (me && !runningTurn && me.reportedAt === turnAt && me.state === 'working' && me.bg) { patch($, { state: 'reporting', activity: '等你回覆', bg: null, history: (me.history ?? []).map(h => (h.at === turnAt ? (({ toYou: _t, ...rest }) => rest)(h) : h)) }); void saveDesk($) }
  })
}
const BG_HOLD_MAX_MS = 10 * 60_000
// a background command that only waits (sleep 600, time.sleep(600)) is a timer the session set, not work it waits on
const isTimer = (desc: string) => /(^|[;&|(]\s*)sleep\s+\d{3,}\b|time\.sleep\(\s*\d{3,}/.test(desc)

// A lead whose members are still at work holds its report: the person is called over once, when the work is all back,
// not at every member's report (2026-12-04: of 101 reports with questions a member's message woke again, 98 came
// within 5 minutes and 48 ended in a second list of questions). A member waiting on the person (a permission prompt,
// a question) or one whose session stopped answering does not hold it; the quiet-member notices cover one that hangs.
const MEMBER_HOLD_POLL_MS = 15_000
const MEMBER_STALE_MS = 3 * 60_000
const MEMBER_BG_HOLD_MS = 15 * 60_000
// held at most this long: 99 of 109 such wakes came within 3 minutes (median 18 s), and a member at something long
// (waiting on a review in the foreground) must not keep an answer you asked for from you (2026-12-04, a lead
// held the examples it was asked for behind a member waiting on an AI review)
const MEMBER_HOLD_MAX_MS = 3 * 60_000
async function busyMembers($: EngineInterface): Promise<string[]> {
  if (!me || me.role !== 'lead') return []
  const names = new Set([me.title, me.label].filter(Boolean))
  const busy: string[] = []
  for (const entry of await $.fs.list(deskDir()).catch(() => [])) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
    try {
      const d = JSON.parse(await $.fs.read(`${deskDir()}/${entry.name}`)) as Desk
      if (d.role !== 'member' || !d.lead || !names.has(d.lead) || d.blocked || d.asked || d.pendingAsk) continue
      if (d.state !== 'working' && !d.bg?.n) continue
      if (Date.now() - (d.seenAt ?? 0) > MEMBER_STALE_MS) continue
      // a member only waiting on its background work counts for a while: a watch on something outside the team
      // (a review, a pipeline) can run for hours, and the lead's report does not wait on that
      if (d.bg?.n && Date.now() - (d.bg.first?.since ?? d.stateAt ?? 0) > MEMBER_BG_HOLD_MS) continue
      busy.push(d.title || d.label || d.id.slice(0, 8))
    } catch { /* half written */ }
  }
  return busy
}
const membersActivity = (busy: string[]) => `等成員回報：${busy[0]}${busy.length > 1 ? ` ＋${busy.length - 1}` : ''}`
function watchMembers($: EngineInterface, at: number) {
  $.clock.after(MEMBER_HOLD_POLL_MS, async () => {
    if (!me?.held || me.held.at !== at || me.reportedAt !== at) return
    if (runningTurn) { watchMembers($, at); return }    // a member's report woke it: that turn ends with its own report
    const busy = Date.now() - at < MEMBER_HOLD_MAX_MS ? await busyMembers($) : []
    if (!me?.held || me.held.at !== at) return
    if (busy.length) {
      if (me.activity !== membersActivity(busy)) patch($, { activity: membersActivity(busy) })
      watchMembers($, at)
      return
    }
    releaseHeld($)
    await saveDesk($)
    void checkBackground($, at)
  })
}
function releaseHeld($: EngineInterface) {
  if (!me?.held) return
  const { at, final } = me.held
  // the held report is new to read now that it stands
  const history = (me.history ?? []).map(h => (h.at === at && final.history === undefined ? (({ toYou: _t, ...rest }) => rest)(h) : h))
  patch($, { ...final, history, held: null })
}

function patch($: EngineInterface, p: Partial<Desk>, options: { throttle?: boolean } = {}) {
  if (!me) return
  const nowMs = Date.now()
  if (p.state !== undefined && p.state !== me.state) {
    if (eventsReady) logEvent($, 'state', { from: me.state, to: p.state, activity: p.activity ?? me.activity ?? null })
    p = { ...p, stateAt: nowMs }
  }
  Object.assign(me, p)
  if (options.throttle && nowMs - lastWriteAt < ACTIVITY_WRITE_MIN_MS) return
  lastWriteAt = nowMs
  void saveDesk($)
}

// An instruction typed on the page arrives as inbox/<id>.json from the bridge.
// Hand it to the session once, as the person's own prompt.
// "開除" from the page: the desk goes offline (the bridge then drops it) and the
// session ends. The engine's own /exit is tried first; if it is not runnable
// from a plugin, the process ends itself (its pid is the parent of a child shell).
// This process's id: the parent of a child shell.
async function ownPid($: EngineInterface): Promise<number | null> {
  try {
    const out = (await $.process.run(['sh', '-c', 'echo $PPID'], { timeoutMs: 5000 })).stdout.trim()
    return /^\d+$/.test(out) ? Number(out) : null
  } catch { return null }
}

// Claude Code's background daemon is started by whichever session first needs it, and every session it runs later
// inherits that session's environment: its spares, and each conversation moved to the background (2026-12-21: a lead's
// CLAUDE_OFFICE_ROLE=lead reached a spare, which came up as a second "PROJ-100 組長", and the conversation moved to the
// background came up as a third desk while the first one stayed behind with no session). So the office variables are
// not read under the daemon, and a conversation it resumes there (--fork-session --resume <old>) keeps its old desk.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function daemonLaunch(commands: string[]): { daemon: boolean; forkOf: string | null } {
  const daemon = commands.some(c => /(^|\s)(--)?bg-(pty-host|spare)(\s|$)/.test(c))
  let forkOf: string | null = null
  for (const c of commands) {
    if (!/(^|\s)--fork-session(\s|$)/.test(c)) continue
    const m = /(?:^|\s)--resume[= ](?:'([^']+)'|"([^"]+)"|(\S+))/.exec(c)
    const arg = m ? (m[1] ?? m[2] ?? m[3] ?? '') : ''
    const id = (arg.split('/').pop() ?? '').replace(/\.jsonl$/, '')
    if (UUID_RE.test(id)) { forkOf = id; break }
  }
  return { daemon, forkOf: daemon ? forkOf : null }
}
// what a desk is, as to the daemon: decided when the session first comes up and kept by its own desk after that, since
// the daemon also restarts a background session it lost with a plain --resume (2026-12-21: a spare that was killed came
// back at once), which alone would mark a carried-on lead restarted that way a stray
function launchMarks(launch: { daemon: boolean; forkOf: string | null }, own: { strayFromDaemon?: boolean; continuedFrom?: string | null } | null): { strayFromDaemon: boolean; continuedFrom: string | null } {
  if (own && own.strayFromDaemon !== undefined) return { strayFromDaemon: own.strayFromDaemon, continuedFrom: launch.forkOf ?? own.continuedFrom ?? null }
  return { strayFromDaemon: launch.daemon && !launch.forkOf, continuedFrom: launch.forkOf ?? own?.continuedFrom ?? null }
}
// how a session is ended from outside: the daemon restarts a background session whose process was killed (2026-12-21),
// so one it runs is stopped through it, by the short id `claude agents` lists it under
function stopArgv(d: { id: string; pid: number | null; daemon?: boolean }): string[] | null {
  if (d.daemon) return ['claude', 'stop', d.id.slice(0, 8)]
  return typeof d.pid === 'number' ? ['kill', '-TERM', String(d.pid)] : null
}
async function endSession($: EngineInterface, d: { id: string; pid: number | null; daemon?: boolean }) {
  const argv = stopArgv(d)
  if (!argv) return
  const ran = await $.process.run(argv, { timeoutMs: 20_000 }).catch(() => null)
  // a stop the daemon refused (an older Claude Code, a session it no longer knows) falls back to the signal
  if (d.daemon && (!ran || ran.exitCode !== 0) && typeof d.pid === 'number') await $.process.run(['kill', '-TERM', String(d.pid)], { timeoutMs: 5000 })
}
// this process and its parents, nearest first, as ps prints them
async function ownLineage($: EngineInterface): Promise<string[]> {
  try {
    const out = (await $.process.run(['sh', '-c', 'p=$PPID; i=0; while [ "$i" -lt 4 ] && [ "${p:-0}" -gt 1 ]; do ps -o command= -p "$p"; p=$(ps -o ppid= -p "$p" | tr -d " "); i=$((i+1)); done'], { timeoutMs: 5000 })).stdout
    return out.split('\n').filter(Boolean)
  } catch { return [] }
}
// a desk whose conversation went on in another session: its own process stops writing it (saveDesk)
const continuedPath = (id: string) => `${officeDir}/continued/${id}`

async function ownTty($: EngineInterface): Promise<string | null> {
  const pane = ((await $.env.get('TMUX_PANE')) ?? '').trim()
  if (terminal === 'tmux') return /^%\d+$/.test(pane) ? `tmux:${pane}` : null
  try {
    const out = (await $.process.run(['sh', '-c', 'ps -o tty= -p $PPID'], { timeoutMs: 5000 })).stdout.trim()
    return /^tty\S+$/.test(out) ? `/dev/${out}` : null
  } catch { return null }
}

async function leaveOffice($: EngineInterface, activity = '被辦公室開除，下線') {
  const wasDaemon = !!me?.daemon   // read before the desk is let go below
  // a team session fired from the page stays gone if it is resumed later
  const r = me?.role ? await readRoster($, me.id) : null
  if (me && r && !r.dismissedAt) await writeRoster($, me.id, { ...r, dismissedAt: Date.now() })
  patch($, { state: 'gone', activity })
  await saveDesk($)
  if (me) await $.store.delete(instanceKey(me.id)).catch(() => {})
  if (me) await $.store.delete(shownKey(me.id)).catch(() => {})
  me = null
  try {
    await $.command.run({ command: 'exit', args: '' })
  } catch (error) {
    $.ui.log(`office: /exit failed (${String(error)}), ending the process instead`, { to: 'debug' })
    const pid = await ownPid($)
    if (pid) await endSession($, { id: await $.session.id(), pid, daemon: wasDaemon })
  }
}

// Waits for the office to answer an open question: the page sends either
// `/answer {"<question>": "<label>"}` or plain text, which answers every question.
async function waitForAnswer($: EngineInterface, ask: AskQuestion[], signal: AbortSignal, done: () => boolean): Promise<Record<string, string> | null> {
  while (!done() && !signal.aborted && me) {
    try {
      const path = inboxPath(me.id)
      if (await $.fs.exists(path)) {
        const inbox = JSON.parse(await $.fs.read(path)) as { instruction?: unknown; instructionAt?: unknown }
        const text = typeof inbox.instruction === 'string' ? inbox.instruction.trim() : ''
        const at = typeof inbox.instructionAt === 'number' ? inbox.instructionAt : 0
        if (text && at > (me.instructionDoneAt ?? 0)) {
          me.instructionDoneAt = at
          if (text.startsWith('/answer ')) {
            const parsed = JSON.parse(text.slice(8)) as Record<string, unknown>
            const out: Record<string, string> = {}
            for (const q of ask) if (typeof parsed[q.question] === 'string') out[q.question] = parsed[q.question] as string
            if (Object.keys(out).length) return out
          } else if (!text.startsWith('/')) {
            return Object.fromEntries(ask.map(q => [q.question, text]))
          }
        }
      }
    } catch { /* half-written inbox; next round */ }
    try { await $.clock.sleep(1000, { signal }) } catch { return null }
  }
  return null
}

async function takeInstruction($: EngineInterface) {
  // mid-switch the process is on its way out: the resumed one takes the instruction
  if (!me || me.blocked === 'question' || switching) return
  const path = inboxPath(me.id)
  try {
    if (!(await $.fs.exists(path))) return
    const inbox = JSON.parse(await $.fs.read(path)) as { instruction?: unknown; instructionAt?: unknown }
    const instruction = typeof inbox.instruction === 'string' ? inbox.instruction.trim() : ''
    const at = typeof inbox.instructionAt === 'number' ? inbox.instructionAt : 0
    if (!instruction || !at || at <= (me.instructionDoneAt ?? 0)) return
    me.instructionDoneAt = at
    logEvent($, 'instruction', { at, text: instruction.slice(0, 80) })
    if (instruction.startsWith('/')) {
      // a slash command from the page (`/clear`, `/compact`, …) runs as if typed
      const [name = '', ...rest] = instruction.slice(1).split(/\s+/)
      if (!name) return
      if (name === 'exit' || name === 'quit') { await leaveOffice($); return }
      // our own command: $.command.run skips the plugin that calls it, so /office
      // sent from the page reached no hook and the nameplate never changed
      if (name === 'office') {
        if (rest[0] === 'name') rename($, rest.slice(1).join(' ').trim().slice(0, 60))
        else if (rest[0] === 'pause') await pause($, rest[1] === 'queued')
        else if (rest[0] === 'retry') await retryPerm($)
        else if (rest[0] === 'model') await switchModel($, rest[1] ?? '')
        else if (rest[0] === 'project') { me.projectManual = rest.slice(1).join(' ').trim().slice(0, 60); await setProject($) }
        else if (rest[0] === 'cap') await setCap($, rest[1] ?? '')
        else if (rest[0] === 'sleep') await goSleep($)
        return
      }
      // a level picked on the page is for this session only; the engine's /effort also saves it as the default for
      // new sessions, and a plugin may not write settings.json to put that back, so it rides each request instead
      if (name === 'effort' && /^(low|medium|high|xhigh|max)$/.test(rest[0] ?? '')) {
        patch($, { effort: rest[0], effortPinned: rest[0], activity: `effort 改成 ${rest[0]}（只有這個 session）` })
        return
      }
      // $.command.run skips this plugin's own command.run hooks, so a /compact from the page shows itself and refills the bar here
      const beforeCompact = name === 'compact' && me.state !== 'working' ? { state: me.state } : null
      if (name === 'clear') patch($, { ...CLEARED, activity: '執行 /clear' })
      else if (name === 'compact') patch($, beforeCompact ? { state: 'working', activity: '壓縮對話中' } : { activity: '壓縮對話中' })
      else patch($, { activity: `執行 /${name}` })
      if (name === 'model') pageModelSwitchAt = Date.now()
      // a command that opens a dialog in the terminal resolves only when the dialog is answered there;
      // /compact and /clear open none, but wait behind a running turn and /compact takes a while itself
      const stuck = name === 'compact' || name === 'clear' ? { cancel() {} } : $.clock.after(DIALOG_WAIT_MS, () => { if (me && !me.blocked) patch($, { state: 'reporting', activity: '卡在 terminal 的對話框', blocked: 'dialog', dialog: `/${name}`, reportedAt: Date.now() }) })
      try { await $.command.run({ command: name, args: rest.join(' ') }) }
      finally {
        stuck.cancel()
        if (me?.blocked === 'dialog') patch($, { state: 'idle', activity: '對話框已處理', blocked: null, dialog: null })
      }
      // the command returns before the compaction is done: wait for the transcript to record it (or give up after a few minutes)
      if (name === 'compact' && me) void (async () => {
        const startedAt = Date.now()
        let done = false
        while (me && !done && Date.now() - startedAt < COMPACT_WAIT_MS) {
          await new Promise<void>(r => { $.clock.after(5000, () => r()) })
          done = (await lastCompactAt($)) > startedAt - 1000
        }
        if (!me) return
        if (done) estimateContextAfterCompaction($)
        if (me.activity === '壓縮對話中') patch($, { ...(beforeCompact ? { state: beforeCompact.state } : {}), activity: done ? '已壓縮對話' : '沒有壓縮（對話太短，或在 terminal 看原因）' })
      })()
      if (name === 'model') await noteModel($)
      return
    }
    const wokeBy = boardWakeOf(instruction)
    // an answer to its open questions ("1. a 2. b", "a") is not a new task: the task line keeps what it was asked to do
    const answer = !!me?.asked && !!me.task && ANSWER_RE.test(instruction)
    // the questions it answers are settled here too: a mod reloaded as the turn begins never sees turn.start, and the
    // desk kept showing them as unanswered under the report that came after
    const left = wokeBy === null && me?.asked ? questionsLeft(me.asked.report, instruction) : undefined
    const settled = left === undefined ? {} : { asked: left ? { report: left, at: Date.now(), left: true } : null }
    // a teammate's message reads as "<name>：<first line>", as turn.start writes it, never the raw tag; while a turn still
    // runs, turn.start sets it instead: that turn's report would otherwise be filed under this message (2026-12-08)
    const mate = teammateOf(instruction)
    const task = mate ? `${mate.name}：${firstLine(mate.body, 70)}` : firstLine(instruction, 80)
    patch($, wokeBy !== null ? { state: 'working', activity: `讀公佈欄：${wokeBy} 的新卡` } : { state: 'working', activity: '收到辦公室的指令', ...settled, ...(answer || runningTurn ? {} : { task }) })
    await deliver($, { at, text: instruction, tries: 0, sentAt: 0 })
  } catch (error) {
    report($, `instruction from the office could not be run: ${String(error)}`)
  }
}

// /model from the page: the engine asks "Switch model?" in the terminal when the
// prompt cache is warm; nobody is there to answer, so the switch the page asked
// for is allowed through the PreModelSwitch hook instead.
let pageModelSwitchAt = 0
const DIALOG_WAIT_MS = 10_000

// "暫停" on the page: ends the running turn the way Esc does, but without the
// interruption marker, so the next page instruction still gets in.
let runningTurn: string | null = null
// what reaches the session after a turn's last request went out (a teammate's message, a prompt typed in the
// terminal) is read by no request of that turn: the engine starts the next turn with it, so the report is not the
// desk's last word and it does not walk over to the person
let lastStepAt = 0
let lateInputAt = 0
const FOLLOW_UP_WAIT_MS = 5000              // the next turn that did not start by then is not coming
let turnFrom: string | null = null          // the teammate whose message started the running turn; null when the person did
const BOARD_WAKE_FROM = '公佈欄'            // turnFrom of a turn the bridge started for a new board card
// the words of a finished piece of work in a lead's reply; the to-do section is left out (its ✓ 做完 lines are bookkeeping)
const RESULT_RE = /做完|完成|驗完|查完|通過|已合併|\b(?:done|finished|completed|merged|passed)\b/i
const stripTodos = (reply: string) => { const heads = [...reply.matchAll(/^[ \t]*#{1,4}[ \t]*(?:待處理|To-?dos?\b)/gim)]; return heads.length ? reply.slice(0, heads[heads.length - 1]!.index!) : reply }
let toldLead = false                        // a member sent its lead a message in the running turn
let todoBefore: string[] | null = null      // the desk's to-do file when the person's prompt came in; null when the reply is not checked
let todoDrift = ''                          // where the last reply and the to-do file disagreed; told at the next prompt
let localFiles = ''                         // the files on this computer the last reply sent the user to; told at the next prompt
let handsOn: string[] = []                  // a lead's own Bash/Edit/Write/Read/Grep calls since its last prompt (office files aside)
let leadDispatched = false                  // the lead's running turn hired someone or sent a member a message
let leadSoloReply = 0                       // length of the lead's last long reply to the user that gave nothing out; told at its next prompt
// these live in memory, which a mod reload empties: the desk keeps a copy that the reload reads back
const turnNow = () => ({ from: turnFrom, toldLead, sentFor: [...sentFor] })
// background work landing: a task notification, or a subagent's hand-back (it comes in like a session message)
const NOTIFICATION_RE = /^\s*(?:Another Claude session sent a message:\s*)?(?:<task-notification>|<agent-message\b[^>]*>\s*\[Subagent hand-back\])/
const sentFor = new Set<string>()          // teammates this session messaged for the person: their replies are reported (kept until /clear)
let pausing = false

// A desk that says 工作中 while this copy of the mod sees nothing running: a reload that took the desk over as a turn
// ended (before last/<id>.json), or any cause not known yet (2026-12-24: PROJ-9 stayed 工作中 from 08:50 to 10:56,
// through two more reloads, until a new instruction opened a turn). After STUCK_MS with no step the desk goes idle,
// which /office pause also does for a desk with no turn. Nothing of a long single tool that started before the
// reload (a 10-minute Bash, a foreground subagent) reaches this copy, so the wait is long, and a step that does come
// later puts the desk back to 工作中 (turn.step). What makes the session wait on others is left alone: a permission
// or question, background work, a held report, an instruction on its way, a model switch.
const STUCK_MS = 10 * 60_000
type StuckView = {
  state: string; runningTurn: boolean; pendingInstruction: boolean; blocked: string | null
  bg: number; held: boolean; switching: boolean; delivery: string | null
  quietSince: number   // the latest of: this copy's load, its last step, the state's start
}
/** Whether the desk is stuck 工作中 with nothing running, by STUCK_MS of quiet. Pure, for install/test-stuck-working.mjs. */
function stuckWorking(v: StuckView, now: number): boolean {
  if (v.state !== 'working') return false
  if (v.runningTurn || v.pendingInstruction || v.blocked || v.bg > 0 || v.held || v.switching) return false
  if (v.delivery === 'sent' || v.delivery === 'retried') return false
  return now - v.quietSince >= STUCK_MS
}
async function healStuck($: EngineInterface) {
  if (!me) return
  const now = Date.now()
  const v: StuckView = {
    state: me.state, runningTurn: runningTurn !== null, pendingInstruction: pendingInstruction !== null, blocked: me.blocked,
    bg: me.bg?.n ?? 0, held: !!me.held, switching: !!me.switching, delivery: me.delivery?.state ?? null,
    quietSince: Math.max(loadedAt, lastStepAt, me.stateAt ?? 0),
  }
  if (!stuckWorking(v, now)) return
  logEvent($, 'stateHeal', { activity: me.activity ?? null, quietMs: now - v.quietSince, stateAt: me.stateAt ?? null })
  patch($, { state: 'idle', activity: '狀態已校正：沒有在跑的工作', delivery: null })
}

// A pause while no round runs: the instruction the page sent may still be on its way
// (then this pause took its slot in the inbox and it never arrives: cancelled), or already
// handed to the engine and about to start (then that round is ended as it starts).
let abortNextFor = 0
async function pause($: EngineInterface, queued = false) {
  if (!runningTurn) {
    if (pendingInstruction) { abortNextFor = pendingInstruction.at; patch($, { activity: '指令已送進去、還沒開始：一開始就停掉' }) }
    else patch($, { state: 'idle', activity: queued ? '排隊中的指令已取消' : '沒有在跑的工作，不用暫停', delivery: null })
    return
  }
  pausing = true
  try { await $.turn.abort({ turnId: runningTurn }) } catch (error) {
    pausing = false
    report($, `pause from the office failed: ${String(error)}`)
  }
}

// 重試 from the page: a permission prompt left past the page's 10 minutes can only be answered in the terminal, which
// stays up as long as nobody answers. The round is ended (the prompt goes with it) and the step asked again in a new
// one, whose prompt the page can answer for another 10 minutes (2026-12-22).
let retryStep: string | null = null
async function retryPerm($: EngineInterface) {
  if (!me || me.blocked !== 'permission' || !runningTurn) { patch($, { activity: '沒有等核准的步驟，不用重試' }); return }
  retryStep = permStepOf(me.report ?? '')
  patch($, { activity: '重試：先中斷等核准的這一輪' })
  try { await $.turn.abort({ turnId: runningTurn }) } catch (error) {
    retryStep = null
    report($, `retry from the office failed: ${String(error)}`)
  }
}

/** The rules a permission prompt offers as "don't ask again", as office-hook.sh keeps them (rules and folders, allow only). */
function alwaysRules(suggestions: unknown): string[] {
  if (!Array.isArray(suggestions)) return []
  const out: string[] = []
  for (const s of suggestions as Array<Record<string, unknown>>) {
    if (!s || typeof s !== 'object' || (s.behavior !== undefined && s.behavior !== 'allow')) continue
    if (s.type === 'addRules' && Array.isArray(s.rules)) for (const r of s.rules as Array<{ toolName?: string; ruleContent?: string }>) out.push(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : String(r.toolName))
    else if (s.type === 'addDirectories' && Array.isArray(s.directories)) for (const d of s.directories) out.push(`資料夾 ${String(d)}`)
  }
  return out
}

/** The step a permission notice on the desk is about, as the notice gives it. */
function permStepOf(report: string): string {
  return report.replace(/^###\s*等你確認權限\s*/, '').replace(/\n+_在下面按(永遠)?允許或拒絕[^\n]*_\s*$/, '').replace(/\n+按「永遠允許」會同時存下：[^\n]*$/, '').trim()
}

/** What the session is told after a 重試: run the step that waited, as it was, and nothing else again. */
function retryPrompt(step: string): string {
  return `剛才那一步等核准超過頁面的時限，使用者在頁面按了「重試」，上一輪因此被中斷。請把等核准的那一步原樣重跑一次（同一個工具、同樣的參數），其他已經做完的不要重做；核准提示會重新出現在頁面上。${step ? `\n\n那一步：\n${step}` : ''}`
}

// 換模型 from the page: switching mid-session makes the engine ask "Switch model?"
// in the terminal, which nobody is there to answer. So the session ends and a new
// tab resumes it under the same id with the model given at start, which asks nothing.
let switching = false
let sleeping = false
// The queue of teammates' messages for a desk that is asleep: its SendMessage found no process, so the sender's mod put
// the message here (sendToSleeping) and the bridge wakes the desk; the woken session hands them to itself (deliverWakeQueue).
type WakeQueue = { messages: Array<{ from: string; text: string; at: number }> }
const wakeDir = () => `${officeDir}/wake`
const wakePath = (id: string) => `${wakeDir()}/${id}.json`
async function readWakeQueue($: EngineInterface, id: string): Promise<WakeQueue> {
  try { const q = JSON.parse(await $.fs.read(wakePath(id))) as WakeQueue; return Array.isArray(q.messages) ? q : { messages: [] } } catch { return { messages: [] } }
}

// `/office sleep` from the bridge: the desk has waited on the person for SLEEP_AFTER_MS with nothing running. The
// process ends as a model switch does (session.end keeps the desk), the state says why, and the bridge closes the tab
// and later resumes the conversation under the same id.
async function goSleep($: EngineInterface) {
  if (!me || runningTurn || me.bg?.n || me.blocked || switching) return
  sleeping = true
  patch($, { state: 'sleeping', activity: '休眠：有指令或訊息會自動醒來，接著這段對話', sleptAt: Date.now(), waking: null, ask: null, dialog: null })
  await saveDesk($)
  logEvent($, 'sleep', {})
  try { await $.command.run({ command: 'exit', args: '' }) } catch {
    const pid = await ownPid($)
    if (pid) await endSession($, { id: me?.id ?? (await $.session.id()), pid, daemon: me?.daemon })
  }
}
// The messages queued while this desk slept, each as the teammate's own message (TEAMMATE_RE reads it as one, so the
// turn answers the sender by name), one prompt each, oldest first.
async function deliverWakeQueue($: EngineInterface) {
  if (!me) return
  const q = await readWakeQueue($, me.id)
  if (!q.messages.length) return
  await $.process.run(['rm', '-f', wakePath(me.id)], { timeoutMs: 5000 }).catch(() => {})
  for (const m of q.messages) {
    const text = `<cross-session-message from-name="${m.from.replace(/"/g, '')}">\n${m.text}\n</cross-session-message>\n（這則訊息是這桌休眠時送來的，Session Office 喚醒你後轉交；回覆用 SendMessage 送給「${m.from}」。）`
    await deliver($, { at: m.at, text, tries: 0, sentAt: 0 })
    await $.clock.sleep(1500).catch(() => {})
  }
}
// A SendMessage to a desk that is asleep: the engine would find no such session. The message goes to that desk's wake
// queue and the bridge wakes it; the sender is told so and goes on.
async function sendToSleeping($: EngineInterface, to: string, text: string): Promise<{ result: { success: boolean; message: string } } | null> {
  if (!me || !to || !text) return null
  for (const entry of await $.fs.list(deskDir()).catch(() => [])) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
    try {
      const d = JSON.parse(await $.fs.read(`${deskDir()}/${entry.name}`)) as Desk
      if (d.state !== 'sleeping' || !((d.title && d.title === to) || (!d.title && d.label === to))) continue
      await $.process.run(['mkdir', '-p', wakeDir()], { timeoutMs: 5000 }).catch(() => {})
      const q = await readWakeQueue($, d.id)
      q.messages.push({ from: me.title || me.label, text, at: Date.now() })
      await $.fs.write(wakePath(d.id), JSON.stringify(q))
      logEvent($, 'wake-queued', { to: d.id.slice(0, 8), toTitle: to })
      // the engine wants the tool's own shape back ({ success, message }); a bare string was "output is not an object"
      return { result: { success: true, message: `"${to}" is asleep (it waited long with nothing to do, so its process ended; its conversation is kept). Session Office is waking it now and will hand it your message as soon as it is up, in about half a minute; it answers you by SendMessage as usual. Go on with your other work; do not send the message again.` } }
    } catch { /* half written */ }
  }
  return null
}
const SWITCH_GRACE_MS = 90_000

async function switchModel($: EngineInterface, arg: string) {
  if (!me) return
  if (!/^[\w.[\]-]+$/.test(arg)) { report($, `model switch from the office refused: bad model "${arg}"`); return }
  const { id, cwd, pid } = me
  if (!pid) { report($, 'model switch from the office refused: own pid unknown'); return }
  if (runningTurn) {
    pausing = true
    try { await $.turn.abort({ turnId: runningTurn }) } catch { /* already ending */ }
    for (let i = 0; i < 20 && runningTurn; i++) await $.clock.sleep(250)
  }
  switching = true
  // not 'working': the page gives a switching desk its own look
  patch($, { state: 'idle', activity: `換成 ${arg} 中：用新模型接回這段對話`, switching: { to: arg, at: Date.now() }, blocked: null, ask: null, bg: null, dialog: null })
  await saveDesk($)
  // the new tab waits for this process to end before resuming, so two processes never hold the session;
  // `; exit` closes the tab however the session later ends (see TAB_EXIT)
  const command = `cd ${shellQuote(cwd)} && while kill -0 ${pid} 2>/dev/null; do sleep 0.3; done; claude --resume ${id} --model ${shellQuote(arg)}${TAB_EXIT}`
  const failed = await openTab($, command, me.title || me.label)
  if (failed) {
    switching = false
    patch($, { state: 'idle', activity: '換模型失敗：開不了新的 terminal 分頁', switching: null })
    report($, `model switch: could not open a tab: ${failed.slice(0, 200)}`)
    return
  }
  try { await $.command.run({ command: 'exit', args: '' }) } catch {
    await endSession($, { id: me?.id ?? (await $.session.id()), pid, daemon: me?.daemon })
  }
}

// A page instruction handed to the session is not yet in the conversation: the
// engine can refuse it (`drop`), and a prompt queued behind a running turn is
// thrown away when the person interrupts that turn. It counts as delivered once
// a turn starts with its text; otherwise it is sent once more, then marked failed.
let pendingInstruction: { at: number; text: string; tries: number; sentAt: number } | null = null
// The engine skips a mod's own hooks for what the mod's hook frame dispatched, so a page instruction sent with
// $.prompt.submit never reached this mod's prompt.submit hook and went without the office's context (the report
// format, open questions, the lead's rules, its reminders; found 2026-12-03). It carries that context itself, after
// the person's words in a marked block that turn.start cuts off before reading the text.
const OFFICE_CTX_OPEN = '\n\n<session-office-context>'
const OFFICE_CTX_CLOSE = '\n</session-office-context>'
// the block the office appends sits at the very end and opens with its own header line: the user's own text may quote
// the tag (a pasted transcript), which must neither be cut off nor taken for the office's block
const OFFICE_CTX_HEAD = `${OFFICE_CTX_OPEN}\n（Session Office 附上的規則與提醒，不是使用者寫的）`
const hasOfficeCtx = (text: string) => (text ?? '').trimEnd().endsWith(OFFICE_CTX_CLOSE.trim()) && (text ?? '').lastIndexOf(OFFICE_CTX_HEAD) >= 0
const ownWords = (text: string) => (hasOfficeCtx(text) ? text.slice(0, text.lastIndexOf(OFFICE_CTX_HEAD)) : text)
const DELIVERY_WAIT_MS = 15_000

async function deliver($: EngineInterface, p: { at: number; text: string; tries: number; sentAt: number }) {
  pendingInstruction = { ...p, tries: p.tries + 1, sentAt: Date.now() }
  patch($, { delivery: { at: p.at, state: p.tries ? 'retried' : 'sent' } })
  let reason = ''
  try {
    const context = await turnContext($, p.text, []).catch(() => [] as string[])
    const text = context.length ? `${p.text}${OFFICE_CTX_HEAD}\n${context.join('\n\n')}${OFFICE_CTX_CLOSE}` : p.text
    const r = await $.prompt.submit({ text, asUser: true })
    if (r.drop !== undefined) reason = r.drop || 'refused'
  } catch (error) { reason = String(error) }
  if (reason) report($, `instruction from the office did not enter: ${reason}`)
  if (reason && pendingInstruction?.at === p.at) {
    // after an interrupt the engine refuses outside prompts until someone types in the terminal, so a resend can't help
    const stopped = /session was stopped/i.test(reason)
    if (pendingInstruction.tries < 2 && !stopped) $.clock.after(3000, () => { if (pendingInstruction?.at === p.at) void deliver($, pendingInstruction) })
    else lost($, p.at, stopped ? STOPPED_REASON : firstLine(reason, 120))
  }
}

const STOPPED_REASON = '你在終端機中斷後，要先在它的 terminal 輸入一次，才收得到辦公室的指令'

function lost($: EngineInterface, at: number, reason: string) {
  pendingInstruction = null
  const p: Partial<Desk> = { delivery: { at, state: 'failed', reason } }
  logEvent($, 'delivery-failed', { at, reason })
  // taking the instruction marked the desk working; with nothing running it should not look busy
  if (me?.state === 'working' && me.activity === '收到辦公室的指令') Object.assign(p, { state: 'idle', activity: '指令沒送到' })
  patch($, p)
}

// Every tick: a sent instruction whose turn never started while the session sat
// idle (or after its running turn ended) was lost.
async function checkDelivery($: EngineInterface) {
  const p = pendingInstruction
  if (!p || !me || Date.now() - p.sentAt < DELIVERY_WAIT_MS) return
  if (me.state === 'working' && !me.bg) return        // still queued behind a running turn
  if (p.tries < 2) { await deliver($, p); return }
  lost($, p.at, '沒有進到對話（可能在終端機中斷時被清掉）')
}

// under the permission card: the command, saying when it is cut short, or the whole path of a file (a bare
// 「Write .zshrc」 did not tell the project's file from the one in the home folder)
const PERM_COMMAND_MAX = 600
function permDetail(input: Record<string, unknown> | undefined): string {
  const command = input?.command, file = input?.file_path ?? input?.notebook_path
  if (typeof command === 'string') {
    const more = command.length - PERM_COMMAND_MAX
    return '\n\n```\n' + command.slice(0, PERM_COMMAND_MAX) + '\n```' + (more > 0 ? `\n\n（後面還有 ${more} 字沒顯示，完整指令請到它的 terminal 分頁看）` : '')
  }
  return typeof file === 'string' && file ? `\n\n\`${tilde(file)}\`` : ''
}
function describe(e: { tool: string } & Record<string, unknown>) {
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  switch (e.tool) {
    case 'Bash': return `Bash：${firstLine(s(e.description) || s(e.command), 60)}`
    case 'Edit': case 'Write': case 'Read': case 'NotebookEdit': return `${e.tool} ${basename(s(e.file_path))}`
    case 'Grep': return `Grep ${s(e.pattern)}`
    case 'Glob': return `Glob ${s(e.pattern)}`
    case 'Agent': return `子代理：${firstLine(s(e.description), 50)}`
    case 'Skill': return `Skill ${s(e.skill)}`
    case 'WebFetch': case 'WebSearch': return `${e.tool} ${firstLine(s(e.url) || s(e.query), 50)}`
    default: return e.tool.startsWith('mcp__') ? e.tool.split('__').slice(1).join(' · ') : e.tool
  }
}

// ---- bridge: files <-> artifact database -------------------------------------

let toolReady = false
let busy = false
let lastTick = { at: 0, note: '還沒跑過' }
const sleepTold: Record<string, number> = {}   // when each desk was last told to sleep
let tickCount = 0
const synced: Record<string, string> = {}
const askSince: Record<string, number> = {}
const guardFlag: Record<string, { category: string; fallback: string; at: number }> = {}
const inboxWritten: Record<string, number> = {}
const permRelayed: Record<string, number> = {}

async function ensureTool($: EngineInterface) {
  if (toolReady) return true
  const names = async () => new Set((await $.tool.list()).map(t => t.name))
  // the bridge uses all four of the new tools: any one not loaded yet is searched for
  const NEW_TOOLS = ['get', 'list', 'query', 'write'].map(n => NEW_DB + n)
  const allNew = (h: Set<string>) => NEW_TOOLS.every(n => h.has(n))
  let have = await names()
  if (!have.has('ArtifactData') && !allNew(have)) {
    try {
      await $.tool.call({ tool: 'ToolSearch', query: 'select:ArtifactData', max_results: 1 })
      have = await names()
      if (!have.has('ArtifactData')) await $.tool.call({ tool: 'ToolSearch', query: `select:${NEW_TOOLS.filter(n => !have.has(n)).join(',')}`, max_results: 4 })
    } catch (error) {
      report($, `ToolSearch failed: ${String(error)}`)
      return false
    }
    have = await names()
  }
  dbTools = have.has('ArtifactData') ? 'old' : allNew(have) ? 'new' : ''
  toolReady = dbTools !== ''
  if (!toolReady) report($, 'neither the ArtifactData tool nor the claude-artifacts db tools are available in this session')
  return toolReady
}

// Claude Code dropped the ArtifactData tool (gone by 2.1.346, 2026-12) for the claude-artifacts MCP server's db_*
// tools. Every database call goes through adCall, which keeps ArtifactData's call shape and, on the new tools, hands
// back what the old tool printed: one {"id","version","data"} line per document, "version N" after a write, and an
// error as words with no version number in them (the new tools' refusal carries the document's "version", which
// wroteOk would take for a write that went through). So the callers, docsIn and wroteOk stay as they were.
const NEW_DB = 'mcp__claude-artifacts__db_'
let dbTools: 'old' | 'new' | '' = ''
type AdArgs = { action: string; url: string; collection: string; doc_id?: string; data?: Record<string, unknown>; if_version?: number; query?: { where?: unknown[][]; limit?: number } }
const UNTRUSTED_OPEN = /<untrusted-document-[0-9a-f]+>/
// the documents inside a db_ answer's untrusted-document tag (the summary before it, the reminder after it)
function insideTag(text: string): string {
  const open = UNTRUSTED_OPEN.exec(text)
  if (!open) return ''
  const rest = text.slice(open.index + open[0].length)
  const close = rest.indexOf(open[0].replace('<', '</'))
  return close < 0 ? rest : rest.slice(0, close)
}
function summaryOf(text: string): Record<string, unknown> {
  const open = UNTRUSTED_OPEN.exec(text)
  try { return JSON.parse((open ? text.slice(0, open.index) : text).trim()) as Record<string, unknown> } catch { return {} }
}
function errorWords(text: string): string | null {
  const e = (summaryOf(text) as { error?: { code?: string; message?: string } }).error
  if (e) return `error: ${e.code ?? ''} ${e.message ?? ''}`.replace(/\d+/g, '#')
  return null
}
async function adCall($: EngineInterface, a: AdArgs): Promise<unknown> {
  if (dbTools !== 'new') return $.tool.call({ tool: 'ArtifactData', ...a })
  const slug = a.url
  const run = async (tool: string, input: Record<string, unknown>) => textOf(await $.tool.call({ tool: NEW_DB + tool, slug, ...input }))
  try {
    if (a.action === 'get') {
      const path = `${a.collection}/${a.doc_id}`
      let text = await run('get', { path })
      const err = errorWords(text)
      if (err) return { text: err }
      const head = summaryOf(text) as { exists?: boolean; version?: number; nextCursor?: string }
      if (!head.exists) return { text: '' }
      // a document too large for one answer comes in parts, each answer naming the next
      let body = insideTag(text).trim()
      for (let cursor = head.nextCursor, n = 0; cursor && n < 50; n++) {
        text = await run('get', { path, cursor })
        body += insideTag(text).trim()
        cursor = (summaryOf(text) as { nextCursor?: string }).nextCursor
      }
      return { text: JSON.stringify({ id: a.doc_id, version: head.version, data: JSON.parse(body) }) }
    }
    if (a.action === 'list' || a.action === 'query') {
      // Read in pages of 50, and check each page's count against the documents that came back: an MCP answer can be
      // cut short (MAX_MCP_OUTPUT_TOKENS), and a desk missing from a short list would be deleted from the page. A
      // short page fails the whole read, so the tick writes and deletes nothing. A document too large for a list
      // (tooLarge, no data) is read on its own.
      const where = (a.query?.where ?? []).map(([field, op, value]) => ({ field, op, value }))
      const want = a.query?.limit ?? 100
      const lines: string[] = []
      for (let cursor: string | undefined, n = 0; n < 40; n++) {
        const text = await run(a.action, { collection: a.collection, limit: Math.min(50, want - lines.length), ...(where.length ? { where } : {}), ...(cursor ? { cursor } : {}) })
        const err = errorWords(text)
        if (err) return { text: err }
        const head = summaryOf(text) as { count?: number; nextCursor?: string }
        const docs = insideTag(text).split('\n').filter(l => l.startsWith('{'))
        if (typeof head.count === 'number' && docs.length !== head.count) return { text: `error: the ${a.action} answer was cut short (${docs.length} of ${head.count} documents)`.replace(/\d+/g, '#') }
        for (const line of docs) {
          const d = JSON.parse(line) as { id?: string; data?: unknown; tooLarge?: boolean }
          if (d.data === undefined && d.id) {
            const one = textOf(await adCall($, { action: 'get', url: a.url, collection: a.collection, doc_id: d.id }))
            if (!one.startsWith('{')) return { text: `error: could not read a large document in full: ${one.slice(0, 100)}`.replace(/\d+/g, '#') }
            lines.push(one)
          } else lines.push(line)
        }
        cursor = head.nextCursor || undefined
        if (!cursor || lines.length >= want) break
      }
      return { text: lines.join('\n') }
    }
    const op = a.action === 'set' ? 'set' : a.action === 'update' ? 'update' : 'delete'
    const text = await run('write', { ops: [{ op, path: `${a.collection}/${a.doc_id}`, ...(op !== 'delete' ? { data: a.data ?? {} } : {}), ...(a.if_version !== undefined ? { ifVersion: a.if_version } : {}) }] })
    const err = errorWords(text)
    if (err) return { text: err }
    const v = (summaryOf(text) as { results?: { version?: number }[] }).results?.[0]?.version
    return { text: typeof v === 'number' ? `version ${v}` : `${op} done` }
  } catch (error) {
    return { text: `error: ${String(error).replace(/\d+/g, '#')}` }
  }
}

// The tool's printed text, wherever the call result carries it.
function textOf(result: unknown): string {
  const r = result as { text?: unknown; result?: unknown } | null
  if (typeof r?.text === 'string') return r.text
  if (typeof r?.result === 'string') return r.result
  const content = (r?.result as { content?: unknown })?.content
  if (Array.isArray(content)) return content.map(c => (typeof c?.text === 'string' ? c.text : '')).join('\n')
  return JSON.stringify(result).replace(/\\n/g, '\n').replace(/\\"/g, '"')
}

// The tool prints each document as one JSON line; a refused write prints no version.
function docsIn(result: unknown): StoredDoc[] {
  const text = textOf(result)
  const out: StoredDoc[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line) as { id?: string; version?: number; data?: Record<string, unknown> }
      if (parsed && typeof parsed === 'object' && parsed.data && typeof parsed.id === 'string') out.push({ version: parsed.version, data: { ...parsed.data, id: parsed.id } })
    } catch { /* not a document line */ }
  }
  return out
}
// a write the database took: it names the new version, or (an update that changed nothing) only says it is done
const wroteOk = (result: unknown) => /"version"\s*:\s*\d+|version \d+|"(update|set) done"/.test(JSON.stringify(result))

// The page writes to a desk's row too (a read mark, an ack, an instruction, a permission answer). One landing between
// the tick's list and this write made the write version_mismatch, so the desk stayed a tick behind (2026-12-28, seen
// as desks not updating). The row is read again and the write sent once more with its version; the update merges, so
// what the page wrote stays. `build` makes the data from the row as read, for the unread items it keeps.
async function writeDesk($: EngineInterface, id: string, doc: StoredDoc | undefined, build: (row: Record<string, unknown> | undefined) => Record<string, unknown>): Promise<unknown> {
  const send = (d: StoredDoc | undefined) => d
    ? adCall($, { action: 'update', url: OFFICE_URL, collection: COLLECTION, doc_id: id, data: build(d.data), ...(d.version !== undefined ? { if_version: d.version } : {}) })
    : adCall($, { action: 'set', url: OFFICE_URL, collection: COLLECTION, doc_id: id, data: build(undefined) })
  const wrote = await send(doc)
  if (!/version_mismatch/.test(textOf(wrote))) return wrote
  // only a row read back with its version is written again: a read that failed, or found no row, leaves the refusal
  // to the next tick (a set here would replace what the page wrote)
  const fresh = docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection: COLLECTION, doc_id: id }))[0]
  return typeof fresh?.version === 'number' ? send(fresh) : wrote
}

// Images and files pasted on the page arrive as `attachments` documents holding base64,
// split in parts (a document holds at most 256KB): the desk lists each one as
// `<id>#<parts>` (images in `images`, other files and long pasted text in `files`),
// stored at <id>-p0 … <id>-p<parts-1>. The bridge joins them into images/<id>.<ext>,
// or attachments/<id>-<name> for a file (its parts carry `name`), deletes the
// documents, and the session's prompt names the files.
const ATTACHMENTS = 'attachments'
const imagesDir = () => `${officeDir}/images`
const filesDir = () => `${officeDir}/attachments`
const safeName = (name: string) => name.replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').replace(/^\.+/, '').slice(-80) || 'file'
async function saveAttachments($: EngineInterface, refs: string[]): Promise<string[]> {
  const out: string[] = []
  await $.process.run(['mkdir', '-p', imagesDir(), filesDir()])
  for (const ref of refs) {
    const [docId = '', n = '1'] = ref.split('#')
    // the id becomes part of a file path: one from the page that is not a plain id ("../x") is not followed
    if (!/^[\w-]+$/.test(docId)) { report($, `attachment ${docId.slice(0, 80)} skipped: not a plain document id`); continue }
    try {
      let b64 = '', mime: unknown = null, name: unknown = null
      const got: { id: string; version?: number }[] = []
      for (let k = 0; k < Number(n); k++) {
        const partId = `${docId}-p${k}`
        const doc = docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection: ATTACHMENTS, doc_id: partId }))[0]
        if (typeof doc?.data.b64 !== 'string') throw new Error(`part ${k} missing`)
        b64 += doc.data.b64; mime = doc.data.mime; name = doc.data.name
        got.push({ id: partId, version: doc.version })
      }
      const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg'
      const path = typeof name === 'string' ? `${filesDir()}/${docId}-${safeName(name)}` : `${imagesDir()}/${docId}.${ext}`
      // base64 -d with a redirect, not macOS's -D/-o: GNU base64 refuses both, and in the container every pasted picture was lost (2026-12-23)
      const wrote = await $.process.run(['sh', '-c', 'base64 -d > "$1"', 'sh', path], { stdin: b64, timeoutMs: 60_000 })
      if (wrote.exitCode !== 0) throw new Error(`base64 failed: ${wrote.stderr.slice(0, 200)}`)
      out.push(path)
      for (const g of got) await adCall($, { action: 'delete', url: OFFICE_URL, collection: ATTACHMENTS, doc_id: g.id, ...(typeof g.version === 'number' ? { if_version: g.version } : {}) })
    } catch (error) {
      report($, `attachment ${docId} could not be saved: ${String(error)}`)
    }
  }
  return out
}

// A "新開 session" form on the page writes a document into `requests`. The
// bridge opens a new iTerm tab in that folder running `claude`, with the first
// task as the opening prompt and the desk title passed through the environment.
const REQUESTS = 'requests'
const BOARDS = 'boards'
const BOARD_KEEP = 50
/** One card per member: `desk` is the session that wrote it (none: the person, from the page); a new post by the
 *  same member replaces the card (the old one is archived, not deleted); `archived`: when it was replaced, or the desk left. */
type Note = { id: string; at: number; by: string; text: string; desk?: string; user?: boolean; topic?: string; archived?: number }
const activeNotes = (notes: Note[]) => notes.filter(n => !n.archived)
/** Every active note, and the last BOARD_KEEP archived ones, oldest first. */
const trimNotes = (notes: Note[]) => [...activeNotes(notes), ...notes.filter(n => n.archived).slice(-BOARD_KEEP)].sort((a, b) => a.at - b.at)
// same hash as the page's, so both sides name a project's board document alike
const fnv = (s: string) => { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) } return (h >>> 0).toString(16) }
const boardId = (project: string) => 'b' + fnv(project)
// a card's parent on the work list (filled by the bridge's syncWork; Jira's parent field until 2026-12-24)
let workParent: Record<string, string> = {}
const rootOf = (project: string | null | undefined) => project ? (workParent[project] ?? project) : null
const boardsWritten: Record<string, string> = {}
const BOARD_WAKE_RE = /^<board-wake\b[^>]*\bfrom-name="([^"]*)"[^>]*>/
const boardWakeOf = (text: string) => BOARD_WAKE_RE.exec(text ?? '')?.[1] ?? null
const BOARD_WAKE_CONTEXT = (by: string) => `# Why this turn started (Session Office)\nNo one asked you anything: "${by}" posted a new card on your project's board (shown above), and you were idle. Read it. If it changes your work (a shared file, an interface, an order of work, something you were waiting on), act on it or tell that teammate with SendMessage; if it does not concern you, end with one short line. This turn is not reported to the user; only a \`## ${DECIDE_HEADING()}\` section calls them over. A card you post now wakes no one.`
async function writeBoard($: EngineInterface, root: string, b: { version?: number; notes: Note[] }): Promise<boolean> {
  const data = { project: root, notes: b.notes }
  const wrote = b.version === undefined
    ? await adCall($, { action: 'set', url: OFFICE_URL, collection: BOARDS, doc_id: boardId(root), data })
    : await adCall($, { action: 'update', url: OFFICE_URL, collection: BOARDS, doc_id: boardId(root), data, if_version: b.version })
  if (!wroteOk(wrote)) { report($, `board for ${root} not written: ${JSON.stringify(wrote).slice(0, 160)}`); return false }
  const m = /"version"\s*:\s*(\d+)|version (\d+)/.exec(JSON.stringify(wrote))
  b.version = Number(m?.[1] ?? m?.[2])
  return true
}

// ---- project teams: a lead plans with the user, then hires members (the office `hire` tool) and gives out the work.
// The page opens a lead (requests, kind 'lead'); a lead's hire waits in hires/ and the bridge opens the member,
// in its own clone of the repo when asked, with the dispatch as its first message, sent as from the lead.
const hiresDir = () => `${officeDir}/hires`
// what a wrapped-up project left undone, for the next lead of that project to read first
const handoffPath = (project: string) => `${officeDir}/handoffs/${cloneName(project)}.md`
const TEAM_CAP = 3
const LEAD_KICKOFF = (project: string, goal: string, cap: number, handoff: string | null) => `你是專案「${project}」的組長（成員上限 ${cap} 位）。\n\n目標與限制：\n${goal}\n\n${handoff ? `這個專案上次收尾時留了交接：${handoff}，先讀它，從沒做完的地方接著規劃。\n\n` : ''}先不要找人：先看過這份工作的紀錄和已經做出來的東西（含所有留言和自動檢查結果），再把工作拆成任務，用 office 的 task 工具寫下來（每件寫清楚定位、範圍、完成條件）。計畫要寫出整個專案怎樣算完成、範圍內外有哪些、先後順序、會牽涉到團隊外的哪些人，以及哪些事你自己決定、哪些要問我；要問我的一次問完。整理成計畫回報給我，等我核准。`
// a lead whose conversation got too long hands over to a fresh session of the same name (the handover tool): it goes on
// with the plan the user already approved, it does not plan again (2026-12-16: the page's new-lead window sent the new
// lead off to plan and wait for approval, and the user had to tell it to carry on)
const LEAD_TAKEOVER = (project: string, cap: number, handoff: string) => `你接手專案「${project}」的組長（成員上限 ${cap} 位）：上一位組長的對話太長，交給你接班，它會自己關掉。計畫已經核准過，不用重新規劃，也不用再等我核准。\n\n先讀交接檔 ${handoff}，再用 office 的 task 工具看任務清單、board 看公佈欄。成員都還在，也還是找「組長」這個名字，不用重新派工；要知道誰做到哪，用 SendMessage 問。交接檔裡等我回答的題目，放進你第一次回報的「要你決定」重新問。之後照原本的計畫接著做。`
// a hand-over goes only from a lead whose handoff file was just brought up to date, and once at a time
const HANDOFF_FRESH_MS = 30 * 60_000
const HANDOVER_PENDING_MS = 10 * 60_000
function handoverRefused(role: string | null | undefined, team: string | null, handoffAt: number | null, pendingAt: number, now: number, file: string): string {
  if (role !== 'lead' || !team) return 'Only a project lead hands over; this session is not one.'
  if (handoffAt === null) return `There is no handoff file yet: write ${file} first (decisions, open questions for the user, who is on what, where things are), then call handover again.`
  if (now - handoffAt > HANDOFF_FRESH_MS) return `${file} was last changed ${Math.round((now - handoffAt) / 60_000)} minutes ago: bring it up to date first (decisions, open questions for the user, who is on what, where things are), then call handover again.`
  if (pendingAt && now - pendingAt < HANDOVER_PENDING_MS) return 'A fresh lead is already being opened for you; it closes this session once it is in.'
  return ''
}
// one hand-over per lead at a time, kept on disk (a mod reload forgets module variables), one file per lead so the
// lead's tool and the bridge never rewrite each other's: the tool writes {at} before the request, the bridge adds opened
// or failed and opens a lead only once per entry
const handoverPath = (id: string) => `${officeDir}/handovers/${id}.json`
type Handover = { at: number; opened?: number; failed?: string }
async function readHandover($: EngineInterface, id: string): Promise<Handover | null> {
  try { return JSON.parse(await $.fs.read(handoverPath(id))) } catch { return null }
}
async function markHandover($: EngineInterface, id: string, h: Handover) {
  await $.fs.write(handoverPath(id), JSON.stringify(h))
}
const LEAD_CONTEXT = (project: string, cap: number) => `# Your role (Session Office): lead of project "${project}"
You lead this project's team: you plan, give out the work and collect it, and keep your context for the whole picture. Your own tools are the office tools, SendMessage, your handoff file and your board card. Everything else is a member's: reading records (code, the tracker, data), running commands or queries, working out a scope, analysing or reviewing, drafting, posting comments, changing statuses, editing files. Your own look is your handoff file, the board and the task list; anything past that, the look before the plan included, goes to a 查證 member. When no member is free, give it to one who is or hire one; doing it yourself because it looks quick is how a lead loses the thread, and while your turn runs the user cannot give you anything new (it waits until the turn ends) though members sit idle. So when the user approves work or asks for an analysis or a review, that turn only gives it out (hire or SendMessage) and ends with a line or two on who has it and when you expect it back; you put the result together when the member reports.
1. Plan with the user first, and plan it whole. Have a 查證 member look before you plan (read-only: where the work is tracked, what has been made so far with every comment on it, and the results of any automated checks), then the plan states: what "done" is for the whole project; every piece of work in it and where each lives, and what is out of it; the order and what waits on what; the people outside the team it touches (reviewers, others working on the same material); and what you will decide yourself versus bring to the user. Ask everything the plan needs from the user now, in one go. Break the goal into tasks with the office \`task\` tool, written the way its description says. Report the plan and ask for approval under \`## ${DECIDE_HEADING()}\`. Hire no one but that 查證 member, and hand out no other work, until the user approves it; work outside the approved plan, or more than ${cap} members, goes back to the user first.
2. Hire with the office \`hire\` tool: a name, the folder, and the dispatch. Only one member changes the same files at a time. When the work lives in a git repo and two members must change it at once, each needs its own clone (\`clone: true\`): ask the user under \`## ${DECIDE_HEADING()}\` first and say which tab will wait at the trust prompt. A dispatch states the role, the scope (what to do and what not to touch), when it is done, and that the member reports back to you. Give more work to a member you already have with SendMessage. A message that only acknowledges or thanks needs no reply: answering it starts a loop.
3. Members report to you with SendMessage and in their tasks: done (with evidence), stuck, or a decision for the user. Your to-do file holds only what the user must do (${TODO_TAG('you')}, ${TODO_AT_COMPUTER()}); the team's work and how far it got, a wait on someone outside the team included, live on the task list, never as ${TODO_TAG('me')} items. Keep the task list current: 卡住 with the reason and who it waits on, 待驗收 once built, 完成 only after someone else verified it. Evidence is what was run or looked at and what came out (the command, query or check, its scope, the counts, IDs or totals), never just "checked" or "works"; say which points were observed and which are inferred. A check that found nothing to look at (zero records, no one used it yet) proves nothing: say so, never count it as passed. Results of a check live where the user tracks the work (their tracker, document or shared thread), not only in a session: what was tried, what was changed, what was not covered, what was left behind. Add to the entry that already keeps the running progress if there is one; each item gets its own. Decisions you make and findings a member proves must not live only in a session: write each into ${handoffPath(project)} as you go (what, why, where the evidence is). The file holds what is true now, not a log: when a decision changes or a step is done, rewrite that entry in place and delete what no longer holds; progress and history belong in the task list and wherever the user tracks the work. A member's handoff file is deleted once the member who took over has read it. Keep your board card to the ones still in force plus a pointer to that file (a card holds 1000 characters and replaces your last), so a new hire or a session back from a compaction finds them.
4. Decide inside the approved plan yourself: interim values, whether to check again, the order of work. Bring to the user only a write they must approve, work outside the plan (say what the plan missed, so it gets fixed), or business facts only they know. Write one line in your report for each call you made ("我決定了 X，因為 Y"). Keeping to scope is inside the plan: when a choice comes up to add or change something the request did not ask for, decide it yourself by not doing it and note it as a to-do; bring it to the user only when the request is itself an improvement, or staying in scope still leaves the choice open. Once you have put options to the user, no one carries out any of them until the user answers: no changes to the work, nothing saved aside or sent, no dispatches to build. Meanwhile have members do what helps the decision: look up records and data, read the material, estimate how much it changes, find a precedent, and put the results in the question. This covers only what you already asked; what you can decide, you still decide yourself.
5. When a problem comes up, solve it before you bring it to the user: (1) have a 查證 member find the cause, with evidence, not a guess; and never pass on a member's claim (a failing count, "it can't be done") you have not had checked. (2) Find at least two ways out, one of them the part your team can do now (do one part now, the rest once what it waits on lands); asking the user to forward a message to someone does not count as a way out: if the message can go on the shared thread where the work is discussed, have a member post it there from the user's account, and ask the user to forward it only when no tool reaches that person. Anything a person must do by hand (signing in, a release, storing a credential, an allow at a desk) is the last resort: first find a way the agents can do it themselves (a test account, a standing permission, a script); ask the user only when no agent can, and say why and what you tried. (3) Before you tell the user something cannot be done or must wait, have it refuted: a member who was not on it, or a one-off read-only Codex check (\`codex exec\`) for a small question; you choose. (4) Before you propose a fix, check it against the work's own guidelines, the last few pieces of the same kind and what reviewers said on them, and against the other items going out with it. (5) What goes to the user (rule 4) comes with the fix and the options, not the bare problem. A question whose answer only means something later (when a list arrives, after something lands) is not asked now: put it in your to-do list with what it waits on.
6. Every report opens with one line on what the user must do now ("現在要你回 2 題" or "不用你做事"). Questions are in plain words: a code (M1, #4, L5) is never used without saying what it is. Each option says what happens if it is picked and how it differs from the others. A question only someone else can answer names who, and is not put to the user; a point already decided is not listed as open. A risk opens with how bad it is and how likely, then what people would see, who restores it and how, and how to undo the change. The user sees only your reply, never tool output or a member's session: when you pass on a finding, give its key figures (counts, IDs, totals), not "as above".
7. Before you report the project's state, have a member look at every piece of the project waiting on review or approval (read-only), others' pieces under the same larger goal included, and list them all: new comments from anyone and the results of automated checks. Sum up new comments for the user, or give them to a member to handle. While the project waits on something outside the team (a review, a merge, someone's reply), have a member keep a background watch on it that ends when it changes, and check it yourself before calling it still waiting.
8. Calling the user over: when a member brings back what the user asked for, or a question for the user comes up, pass it on now. A round-up of the project's state, or questions that can wait, waits for the members still working: until they are back, a turn ends with what the user asked for, or one line naming whom you wait for (the office keeps your desk at work for up to 3 minutes for them before it calls the user over). A turn started by a member's report ends without \`## ${DECIDE_HEADING()}\` unless it raises a new question; the questions still open are shown to you each turn, so do not repeat them. Ask every question at your own desk, members' included, and never send the user to a member's desk. A member's permission prompt, and a step its auto mode refused, are shown at your desk by the page with their own 允許 buttons, which answer the member directly: never list them, relay them or ask about them yourself, even when the member messages you that it is stuck on one; tell it to wait for the user. When a member carries an item out (a query on live data, a release, a merge), end its numbered line with \`→ <the member's desk name>\`: the answer goes straight to the member, so do not relay it, unless the reply reaches you without the page's note saying it was passed on. When that item is a merge, an approve or any step the user's settings ask about each time, end the option that carries it out with （按下後成員那邊還會跳一次權限確認，在這桌的「成員等你允許」按允許就好）, so the second ask is expected. Collect approvals (anything going out) and ask them together, or when the work cannot go on without them, not one per member. When the user's reply names only one of several items, ask about the others instead of assuming.
9. Hard rules: whoever built something never verifies it. Writes the user must approve (anything sent out for others, such as a push or opening, closing or merging an MR; a status change in the tracker; deleting anything) are collected and asked under \`## ${DECIDE_HEADING()}\`; you cannot approve them for the user. A standing permission is one the user gave for a kind of action from now on, not for one time ("read-only production queries are fine from now on"): write it into the handoff file with the user's words and the date; a member may act on it only when your dispatch quotes it, and only within those words; a permission prompt or an auto-mode block in the member's own session still needs the user's own answer to it. Before you ask the user to approve something going out (publishing, sending, merging, submitting): list every piece, where each goes and in what order they must land; say that the review and the verification by someone who did not build it are both done, with evidence for each; and check that the user can carry each one out, or say who can and send it to that person. If the user's own rules let statuses in the tracker change without asking, have a member check the conditions with evidence and change it, and report it. Mark each item going out with \`→ <member>\` (rule 8) so the answer reaches that member; for an approval you did not mark, tell the member "使用者已核准" with exactly what was approved (a repo, branch and MR, for instance), and quote the user's reply word for word. A final step that cannot be undone (merging, publishing), deleting anything, and a command auto mode blocks still need the user's own 允許 in that member's session, with one exception: a kind of final step the user's own rules or settings have permitted for good (a standing permission for merging, say) may be carried out by a member when your dispatch quotes that permission and its session shows no prompt for it; deleting, a command auto mode blocks, and any step that does prompt stay with the user. Otherwise the member's permission prompt and the step its auto mode refused both show on your desk under the member's name (rule 8), so tell the user to press it there (允許, or 允許重跑 for a refused step); never send the user to the member's desk or its terminal tab. A refused step leaves your desk after 2 hours: past that, have the member run it again so it is shown anew.
10. Wrapping up starts only when the user asks (the page's 收尾 button sends 「收尾這個專案」); once every task is 完成 you may say the project can be wrapped up. Then, in this order: (1) Have members take stock: every task, every piece going out (state, checks, comments not answered), and anything the team made that is not yet saved or sent (each member checks its own and tells you). (2) What is not done: what the user must approve or do (merging or publishing, status changes in the tracker, unless rule 9 has you change them yourself) goes under \`## ${DECIDE_HEADING()}\`, all at once; what waits on others goes into the handoff file ${handoffPath(project)} (what is done, what is left and what it waits on, where things are), which the next lead of this project reads first; delete the file when nothing is left. (3) Run a retrospective (the user's retrospective skill, if they have one) so the lessons are kept. (4) Tell each member to wrap up: check its leftovers (anything not saved or sent, background jobs) and report; if a member worked in its own clone, \`git status --porcelain\` empty and nothing unpushed (\`git log @{u}..\`) means it goes to ~/.Trash, anything else is listed for the user. Then close the member with the office \`dismiss\` tool. (5) Report a short summary; the user closes your own session.
A desk that waited long on the user is asleep (its process ended; its conversation is kept): ListAgents does not list it, but SendMessage to its name still reaches it, the office wakes it and hands your message over. Do not open a second session in its place.`
const MEMBER_REPORT = (lead: string) => `# Your reply (Session Office)
The user does not read this reply: they follow the project through ${lead}. Anything for the user (a question, an approval, something going out to allow) goes to ${lead} with SendMessage, with its options; never write a \`## ${DECIDE_HEADING()}\` section here. A short plain reply is enough.`
const MEMBER_CONTEXT = (project: string, lead: string) => `# Your role (Session Office): member of project "${project}", led by "${lead}"
Your work comes from "${lead}" as a dispatch: a role (實作 build, 驗收 verify someone else's work, 查證 look up) and a scope. Stay in the scope; ask ${lead} before touching anything outside it. On a 查證 dispatch, start with one read-only \`codex exec\` on the question, its stdin closed with \`< /dev/null\` (without it Codex waits on stdin forever) (Codex looks at it with fresh eyes, from another model), then check what it says against the sources yourself; your report says what Codex found and what you confirmed or overturned. Keep your task current with the office \`task\` tool (進行中; 卡住 with the reason and who you wait on; 待驗收 once built). Message ${lead} with SendMessage only when the whole dispatch is done, when you are stuck, or when you need a decision: each message wakes ${lead} for a full turn. A step done, progress and an acknowledgement ("收到", "posted as drafted") go in your task with the \`task\` tool, not in a message; ${lead} reads them there. ${lead} speaks to the user. Never write a \`## ${DECIDE_HEADING()}\` section yourself: put the question, with its options, in your message to ${lead}. If only the user can answer it in your own session (an "allow" for a command auto mode blocked), say so in that message and wait. A message from ${lead} that says the user approved sending something out (a push, opening an MR), quoting the user's reply, is the user's approval for exactly what it names (a repo, branch and MR, for instance); merging and deleting are not covered, unless the dispatch quotes a standing permission of the user's own (a rule or setting that permits that kind of step for good) and your session shows no prompt for it: then carry it out within those words; a prompt, deleting and a command auto mode blocks still wait for the user. When ${lead} relays that the user decided something (what to do, how, where), it is decided: carry it out and do not ask it again; approvals for writes follow the rule above. Never verify work you built yourself. A message from ${lead} that only acknowledges needs no reply: answering it starts a loop. If ${lead} is asleep (it waited long; ListAgents does not list it), SendMessage to its name still reaches it: the office wakes it.`
// Claude Code asks once per folder (a git repo counts from its root) whether to trust it; ~/.claude.json keeps the answers
async function trustedFolders($: EngineInterface): Promise<Record<string, boolean>> {
  try {
    const cfg = JSON.parse(await $.fs.read(`${home}/.claude.json`)) as { projects?: Record<string, { hasTrustDialogAccepted?: boolean }> }
    return Object.fromEntries(Object.entries(cfg.projects ?? {}).map(([k, v]) => [k, !!v.hasTrustDialogAccepted]))
  } catch { return {} }
}
async function untrustedFolder($: EngineInterface, cwd: string): Promise<string | null> {
  const root = (await $.process.run(['git', '-C', cwd, 'rev-parse', '--show-toplevel'], { timeoutMs: 5000 }).catch(() => null))?.stdout.trim() || cwd
  const trusted = await trustedFolders($)
  return trusted[root] || trusted[cwd] ? null : root
}
async function trustedAncestor($: EngineInterface, cwd: string): Promise<string | null> {
  const trusted = await trustedFolders($)
  for (let d = dirname(cwd); d && d !== '/' && d.startsWith(home); d = dirname(d)) if (trusted[d]) return d
  return null
}
// opens a command in a new tab: a window of this tmux session, or an iTerm2 tab of the front window;
// returns why it failed, or null
// whether a tmux pane is still there (a tab the office opened closes itself when its command ends)
async function paneThere($: EngineInterface, pane: string): Promise<boolean> {
  return (await $.process.run(['tmux', 'display', '-p', '-t', pane, '#{pane_id}'], { timeoutMs: 5000 }).catch(() => null))?.exitCode === 0
}
// a wake tab: as openTab, and on tmux the new pane's id comes back, so the bridge sees at once if it closed again
async function openWakeTab($: EngineInterface, command: string, name = ''): Promise<{ error: string | null; pane: string | null }> {
  if (terminal !== 'tmux') return { error: await openTab($, command, name), pane: null }
  try {
    const ran = await $.process.run(['tmux', 'new-window', '-d', '-P', '-F', '#{pane_id}', ...(name ? ['-n', name.slice(0, 30)] : []), tabEnv + command], { timeoutMs: 15000 })
    return ran.exitCode === 0 ? { error: null, pane: ran.stdout.trim() || null } : { error: ran.stderr.trim().slice(0, 300) || `tmux exit ${ran.exitCode}`, pane: null }
  } catch (error) { return { error: String(error).slice(0, 300), pane: null } }
}
async function openTab($: EngineInterface, command: string, name = ''): Promise<string | null> {
  if (terminal === 'tmux') {
    try {
      // -d: the new window does not take the screen from whoever is looking at this one
      // named after the session, so the window list says who is where
      const ran = await $.process.run(['tmux', 'new-window', '-d', ...(name ? ['-n', name.slice(0, 30)] : []), tabEnv + command], { timeoutMs: 15000 })
      return ran.exitCode === 0 ? null : ran.stderr.trim().slice(0, 300) || `tmux exit ${ran.exitCode}`
    } catch (error) { return String(error).slice(0, 300) }
  }
  const script = [
    'tell application "iTerm2"',
    '  if (count of windows) = 0 then',
    '    set w to (create window with default profile)',
    '  else',
    '    set w to current window',
    '    tell w to create tab with default profile',
    '  end if',
    `  tell current session of w to write text "${asQuote(tabEnv + command)}"`,
    'end tell',
  ].join('\n')
  try {
    const ran = await $.process.run(['osascript', '-e', script], { timeoutMs: 15000 })
    return ran.exitCode === 0 ? null : ran.stderr.trim().slice(0, 300) || `osascript exit ${ran.exitCode}`
  } catch (error) { return String(error).slice(0, 300) }
}
const cloneName = (s: string) => s.replace(/[^\w\u4e00-\u9fff.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x'
const dirname = (p: string) => p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/'
// a member's own clone, next to the repo; a new git root, so its tab still waits at the folder trust prompt
// (trusting the parent folder does not cover it: seen 2026-12-01), which the lead tells the user about;
// a local clone, with origin pointed back at the repo's own remote
async function cloneFor($: EngineInterface, cwd: string, project: string, name: string): Promise<{ dir?: string; error?: string }> {
  const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 5000 }).catch(() => null)
  const root = top?.exitCode === 0 ? top.stdout.trim() : ''
  if (!root) return { error: `不在 git repo 裡：${cwd}` }
  const dest = `${dirname(root)}/.office-clones/${cloneName(project)}/${basename(root)}-${cloneName(name)}`
  const sub = cwd.startsWith(root) ? cwd.slice(root.length) : ''
  if (!(await $.fs.exists(dest))) {
    await $.process.run(['mkdir', '-p', dirname(dest)], { timeoutMs: 5000 })
    const ran = await $.process.run(['git', 'clone', '--quiet', root, dest], { timeoutMs: 300_000 })
    if (ran.exitCode !== 0) return { error: `clone 失敗：${ran.stderr.trim().slice(0, 200)}` }
    const url = await $.process.run(['git', 'remote', 'get-url', 'origin'], { cwd: root, timeoutMs: 5000 }).catch(() => null)
    if (url?.exitCode === 0 && url.stdout.trim()) await $.process.run(['git', 'remote', 'set-url', 'origin', url.stdout.trim()], { cwd: dest, timeoutMs: 5000 })
  }
  return { dir: dest + sub }
}
async function tellHandoverFailed($: EngineInterface, from: string, error: string) {
  // told like the other notices: only when nothing waits in its inbox
  let busy = false
  try { busy = await inboxPending($, from, (JSON.parse(await $.fs.read(deskPath(from))) as Desk).instructionDoneAt) } catch { /* no desk */ }
  if (!busy) await $.fs.write(inboxPath(from), JSON.stringify({ instruction: `<cross-session-message from-name="${OFFICE_SENDER}">\n（Session Office：接班組長開不起來（${error.slice(0, 200)}），你繼續當組長，並在這次回報裡告訴使用者；要再交棒，直接再呼叫 handover。）\n${OFFICE_NOTICE_TAIL}`, instructionAt: Date.now() })).catch(() => {})
}
// a tab that opened is no fresh lead yet: claude can end at once (an update, a sign-in, a folder-trust prompt nobody
// answers), and the old lead, which already told the user a fresh lead took over, waited for a takeOver that never came
const HANDOVER_START_MS = 10 * 60_000
async function checkHandovers($: EngineInterface) {
  let files: string[] = []
  try { files = (await $.process.run(['ls', `${officeDir}/handovers`], { timeoutMs: 5000 })).stdout.split('\n').filter(f => f.endsWith('.json')) } catch { return }
  for (const f of files) {
    const from = f.slice(0, -'.json'.length)
    const h = await readHandover($, from)
    if (!h?.opened || h.failed) continue
    const age = Date.now() - h.opened
    if (age < HANDOVER_START_MS || age > 24 * 60 * 60_000) continue
    const r = await readRoster($, from)
    if (!r || r.takenBy || r.dismissedAt) continue
    const error = `分頁開了 ${Math.round(age / 60_000)} 分鐘，新組長一直沒接手，可能 claude 沒啟動`
    await markHandover($, from, { ...h, failed: error })
    logEvent($, 'handover-failed', { from, reason: error })
    await tellHandoverFailed($, from, error)
  }
}
// A hire asked for or opened, whose desk is not up yet, still takes a place on the team and its name: hire counted the
// desks alone, so four hires in one turn all passed a limit of 3 and one name asked twice opened two desks (2026-12-25
// review). And a hire that failed (a clone, the tab, a claude that never started) only went to the events log, while the
// lead waited on a member that never came. One record per hire the bridge took up, in hired/, until its desk shows or the
// lead has been told it failed.
const hiredDir = () => `${officeDir}/hired`
const hiredPath = (leadId: string, at: number) => `${hiredDir()}/${leadId}-${at}.json`
const HIRE_START_MS = 10 * 60_000
const HIRE_TELL_MAX_MS = 24 * 60 * 60_000
const DESK_SEEN_MS = 30 * 60 * 1000
type HireAsk = { project: string; name: string; kind?: 'lead' }
type Hired = { project: string; lead: string; leadId: string; name: string; at: number; openedAt: number; failed?: string }
// the places and names a team holds: its live member desks, the hires still waiting for the bridge, and the hires opened
// but not yet on a desk (one that failed holds nothing). A team is the project its members were hired with, compared as
// it is: only the bridge knows the work list's parents, so rootOf there put a sub-ticket's members under the parent and
// the bridge counted none of the sub-ticket lead's members, and two leads of sub-tickets of one parent would share one
// limit (2026-12-28 review).
function teamTaken(team: string, desks: Desk[], asks: HireAsk[], hired: Hired[], now: number): { members: number; names: Set<string> } {
  const live = desks.filter(d => d.state !== 'gone' && now - (d.seenAt ?? 0) <= DESK_SEEN_MS)
  const names = new Set(live.map(d => (d.title || '').trim()).filter(Boolean))
  let members = live.filter(d => d.role === 'member' && d.project === team).length
  for (const a of asks) { if (a.kind === 'lead') continue; names.add(a.name); if (a.project === team) members++ }
  for (const h of hired) {
    if (h.failed || names.has(h.name) || now - h.openedAt >= HIRE_START_MS) continue
    names.add(h.name)
    if (h.project === team) members++
  }
  return { members, names }
}
// why the bridge does not open this hire now (the hire tool checks the same when it is asked; this is for the asks of one
// turn that both passed it, or a desk that came up since)
function hireRefusedNow(h: HireAsk & { cap?: number }, desks: Desk[], hired: Hired[], now: number): string {
  const cap = Math.min(5, Math.max(1, Number(h.cap) || TEAM_CAP))
  const t = teamTaken(h.project, desks, [], hired, now)
  if (t.names.has(h.name)) return `已經有一桌叫「${h.name}」`
  if (t.members >= cap) return `團隊已經 ${t.members} 位成員（上限 ${cap} 位）`
  return ''
}
// what a hire record asks of the bridge now: drop it (its desk is up, or its lead long gone), mark it failed (opened
// HIRE_START_MS ago and no desk came), tell its lead, or nothing yet
function hiredDue(h: Hired, desks: Desk[], now: number): 'drop' | 'fail' | 'tell' | 'wait' {
  if (!h.failed) {
    if (desks.some(d => d.state !== 'gone' && d.role === 'member' && (d.title || '').trim() === h.name)) return 'drop'
    return now - h.openedAt >= HIRE_START_MS ? 'fail' : 'wait'
  }
  return now - h.openedAt >= HIRE_TELL_MAX_MS ? 'drop' : 'tell'
}
const HIRE_FAILED_NOTE = (name: string, reason: string) => `（Session Office：成員「${name}」沒有開起來（${reason.slice(0, 200)}）。它不佔名額：要的話重新 hire，或把工作交給現有成員，並在這次回報裡告訴使用者。）`
async function readHired($: EngineInterface): Promise<{ path: string; h: Hired }[]> {
  const out: { path: string; h: Hired }[] = []
  try {
    for (const f of (await $.process.run(['ls', hiredDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(x => x.endsWith('.json'))) {
      const path = `${hiredDir()}/${f}`
      try { out.push({ path, h: JSON.parse(await $.fs.read(path)) as Hired }) } catch { /* half-written */ }
    }
  } catch { /* none yet */ }
  return out
}
// the hires still waiting for the bridge, for the hire tool's count
async function readHireAsks($: EngineInterface): Promise<HireAsk[]> {
  const out: HireAsk[] = []
  try {
    for (const f of (await $.process.run(['ls', hiresDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(x => x.endsWith('.json'))) {
      try { out.push(JSON.parse(await $.fs.read(`${hiresDir()}/${f}`)) as HireAsk) } catch { /* half-written */ }
    }
  } catch { /* none */ }
  return out
}
// a failed hire is told to its lead (by name: a lead handed over keeps it) like the other notices: when the lead is not at
// work and nothing waits in its inbox; until then it waits for a later round
async function tellHireFailures($: EngineInterface, desks: Desk[]) {
  const now = Date.now()
  for (const { path, h } of await readHired($)) {
    const due = hiredDue(h, desks, now)
    if (due === 'wait') continue
    if (due === 'drop') { await $.process.run(['rm', '-f', path], { timeoutMs: 5000 }); continue }
    if (due === 'fail') {
      const failed = `分頁開了 ${Math.round((now - h.openedAt) / 60_000)} 分鐘，成員一直沒出現，可能 claude 沒啟動`
      await $.fs.write(path, JSON.stringify({ ...h, failed }))
      logEvent($, 'hire-failed', { project: h.project, lead: h.lead, name: h.name, reason: failed })
      continue
    }
    const lead = leadNamed(desks, h.lead) ?? desks.find(d => d.id === h.leadId && d.state !== 'gone')
    if (!lead || lead.state === 'working' || lead.blocked) continue
    if (await inboxPending($, lead.id, lead.instructionDoneAt)) continue
    await $.fs.write(inboxPath(lead.id), JSON.stringify({ instruction: `<cross-session-message from-name="${OFFICE_SENDER}">\n${HIRE_FAILED_NOTE(h.name, h.failed!)}\n${OFFICE_NOTICE_TAIL}`, instructionAt: Date.now() }))
    await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
    logEvent($, 'hireFailedTold', { project: h.project, lead: h.lead, name: h.name })
  }
}
async function openHires($: EngineInterface, desks: Desk[]) {
  let files: string[] = []
  try { files = (await $.process.run(['ls', hiresDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(f => f.endsWith('.json')) } catch { return }
  const asks: { f: string; path: string; h: { project: string; lead: string; name: string; cwd: string; clone?: boolean; task: string; kind?: 'lead'; from?: string; cap?: number; at?: number } }[] = []
  for (const f of files) {
    const path = `${hiresDir()}/${f}`
    try { asks.push({ f, path, h: JSON.parse(await $.fs.read(path)) }) } catch { /* half-written; next round */ }
  }
  if (!asks.length) return
  await $.process.run(['mkdir', '-p', hiredDir()], { timeoutMs: 5000 }).catch(() => {})
  const hired = (await readHired($)).map(x => x.h)
  // in the order they were asked: of two asks over the limit the later one is refused
  for (const { f, path, h } of asks.sort((a, b) => (a.h.at ?? 0) - (b.h.at ?? 0))) {
    await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
    if (h.kind === 'lead') {
      const from = h.from ?? ''
      const entry = from ? await readHandover($, from) : null
      if (!from || !entry || entry.at !== h.at || entry.opened || entry.failed) continue    // opened already (a second request file), or never asked
      const cap = Math.min(5, Math.max(1, Number(h.cap) || TEAM_CAP))
      const error = await openTab($, `cd ${shellQuote(h.cwd)} && CLAUDE_OFFICE_TITLE=${shellQuote(h.name)} CLAUDE_OFFICE_PROJECT=${shellQuote(h.project)} CLAUDE_OFFICE_ROLE=lead CLAUDE_OFFICE_CAP=${cap} CLAUDE_OFFICE_TAKEOVER=${shellQuote(from)} claude ${shellQuote(LEAD_TAKEOVER(h.project, cap, handoffPath(h.project)))}` + TAB_EXIT)
      await markHandover($, from, error ? { ...entry, failed: error.slice(0, 200) } : { ...entry, opened: Date.now() })
      logEvent($, error ? 'handover-failed' : 'handover', { project: h.project, name: h.name, from, ...(error ? { reason: error } : {}) })
      if (error) await tellHandoverFailed($, from, error)
      continue
    }
    const now = Date.now(), at = h.at ?? now
    // the desk id of the lead that asked: the hire tool names the file <desk id>-<at>.json
    const leadId = f.slice(0, -'.json'.length).replace(/-\d+$/, '')
    let cwd = h.cwd, error: string | null = hireRefusedNow(h, desks, hired, now) || null
    if (!error && h.clone) { const c = await cloneFor($, h.cwd, h.project, h.name); if (c.error) error = c.error; else cwd = c.dir! }
    if (!error) {
      const first = `<cross-session-message from-name="${h.lead.replace(/"/g, "'")}">\n${h.task}`
      error = await openTab($, `cd ${shellQuote(cwd)} && CLAUDE_OFFICE_TITLE=${shellQuote(h.name)} CLAUDE_OFFICE_PROJECT=${shellQuote(h.project)} CLAUDE_OFFICE_ROLE=member CLAUDE_OFFICE_LEAD=${shellQuote(h.lead)} claude ${shellQuote(first)}` + TAB_EXIT, h.name)
    }
    const rec: Hired = { project: h.project, lead: h.lead, leadId, name: h.name, at, openedAt: now, ...(error ? { failed: error } : {}) }
    hired.push(rec)
    await $.fs.write(hiredPath(leadId, at), JSON.stringify(rec)).catch(error => report($, `hire record: ${String(error).slice(0, 160)}`))
    logEvent($, error ? 'hire-failed' : 'hire', { project: h.project, lead: h.lead, name: h.name, cwd, ...(error ? { reason: error } : {}) })
  }
}

// ---- tasks: each project's task list, one `tasks` document per project like its board. A session changes it with
// the office `task` tool: the change waits in tasks/posts/ and the bridge applies it in order, numbering new tasks,
// then copies the list to tasks/<desk>.json for the tool to read. The page's project overview is built from it.
const TASKS = 'tasks'
const TASK_STATUS = ['待派', '進行中', '卡住', '待驗收', '完成']
const TASK_ROLES = ['實作', '驗收', '查證']
type Task = { no: number; title: string; role: string | null; owner: string | null; status: string; reason: string | null; waiting: string | null; at: number; by: string; created?: number }
type TaskOp = { desk: string; by: string; at: number; action: 'add' | 'update'; no?: number; title?: string; role?: string; owner?: string; status?: string; reason?: string; waiting?: string }
const tasksDir = () => `${officeDir}/tasks`
const taskPostDir = () => `${tasksDir()}/posts`
const taskFile = (id: string) => `${tasksDir()}/${id}.json`
const tasksWritten: Record<string, string> = {}
// the twins came 0-10 s after the lead's add; a member's first task move within this time is about the work just given.
// A member that has touched any task since has its own list in hand, and its add is new work.
const TASK_GIVEN_MS = 2 * 60_000
const TASK_TWIN_RUN = 4
// the longest run of characters two titles share, spaces and punctuation left out
function sharedRun(a: string, b: string): number {
  // an issue key alone is no likeness: a member's other piece of the same ticket kept losing its title to the lead's task
  const n = (x: string) => x.replace(ISSUE_KEY_RE, '').replace(/[\s，、,。.：:；;（）()「」"'／/→\-]/g, '')
  const x = n(a), y = n(b)
  let best = 0
  for (let i = 0; i < x.length; i++) for (let j = 0; j < y.length; j++) { let k = 0; while (x[i + k] !== undefined && x[i + k] === y[j + k]) k++; if (k > best) best = k }
  return best
}
function leadGaveTask(items: Task[], op: TaskOp, desks: Desk[]): Task | null {
  const desk = desks.find(d => d.id === op.desk)
  if (desk?.role !== 'member' || !desk.lead) return null
  // added (not just updated) by the lead in that time; a task from before tasks kept their creation time never matches
  const open = items.filter(t => t.owner === op.by && t.by === desk.lead && (t.status === '進行中' || t.status === '待派') && t.created !== undefined && op.at - t.created >= 0 && op.at - t.created < TASK_GIVEN_MS)
  if (open.length !== 1) return null
  if (items.some(t => t.by === op.by && t.at >= open[0]!.created!)) return null
  // and about the same thing: the two titles share a run of TASK_TWIN_RUN characters (「明細排序」「舊路log」「驗收QA」)
  return sharedRun(open[0]!.title, op.title ?? '') >= TASK_TWIN_RUN ? open[0]! : null
}
async function syncTasks($: EngineInterface, desks: Desk[]) {
  const roots = new Map<string, string>()
  for (const d of desks) { const r = rootOf(d.project); if (r) roots.set(d.id, r) }
  const lists: Record<string, { version?: number; items: Task[] }> = {}
  for (const doc of docsIn(await adCall($, { action: 'list', url: OFFICE_URL, collection: TASKS, query: { limit: 200 } }))) {
    if (typeof doc.data.project === 'string') lists[doc.data.project] = { version: doc.version, items: Array.isArray(doc.data.items) ? (doc.data.items as Task[]) : [] }
  }
  let posts: string[] = []
  try { posts = (await $.process.run(['ls', taskPostDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(f => f.endsWith('.json')) } catch { /* none yet */ }
  const ops: { path: string; op: TaskOp }[] = []
  for (const f of posts) { const path = `${taskPostDir()}/${f}`; try { ops.push({ path, op: JSON.parse(await $.fs.read(path)) as TaskOp }) } catch { /* half-written; next round */ } }
  for (let { path, op } of ops.sort((a, b) => a.op.at - b.op.at)) {
    const root = roots.get(op.desk)
    if (root) {
      const l = lists[root] ?? { items: [] }
      const pick = (k: keyof TaskOp) => typeof op[k] === 'string' ? (op[k] as string).trim().slice(0, 300) || null : undefined
      let items = l.items, no = op.no ?? 0
      // a member adding the task its lead just gave it: the same work, so it updates that task instead of adding a twin
      // (2026-12-15: a lead adds the task as it dispatches, the member adds its own seconds later; 32 of one team's
      // last 80 tasks were such twins, each later marked 「與 #N 重複」 by hand)
      const given = op.action === 'add' ? leadGaveTask(items, op, desks) : null
      if (given) { op = { ...op, action: 'update', no: given.no, title: undefined }; no = given.no }
      // a number the list does not have (the tool checks a synced copy, which can be older): nothing to write or log
      if (op.action === 'update' && !items.some(t => t.no === op.no)) {
        logEvent($, 'taskMissing', { project: root, no: op.no ?? null, by: op.by })
        await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
        continue
      }
      if (op.action === 'add') {
        no = items.reduce((m, t) => Math.max(m, t.no), 0) + 1
        const owner = pick('owner') ?? null
        items = [...items, { no, title: pick('title') ?? '(untitled)', role: pick('role') ?? null, owner, status: pick('status') ?? (owner ? '進行中' : '待派'), reason: pick('reason') ?? null, waiting: pick('waiting') ?? null, at: op.at, by: op.by, created: op.at }]
      } else {
        items = items.map(t => {
          if (t.no !== op.no) return t
          const u: Task = { ...t, at: op.at, by: op.by }
          for (const k of ['title', 'role', 'owner', 'status', 'reason', 'waiting'] as const) { const v = pick(k); if (v !== undefined) (u as Record<string, unknown>)[k] = v }
          // a task that is no longer stuck drops its reason
          if (u.status !== '卡住' && pick('reason') === undefined) { u.reason = null; u.waiting = null }
          return u
        })
      }
      const data = { project: root, items }
      const wrote = l.version === undefined
        ? await adCall($, { action: 'set', url: OFFICE_URL, collection: TASKS, doc_id: boardId(root), data })
        : await adCall($, { action: 'update', url: OFFICE_URL, collection: TASKS, doc_id: boardId(root), data, if_version: l.version })
      if (!wroteOk(wrote)) { report($, `tasks for ${root} not written: ${JSON.stringify(wrote).slice(0, 160)}`); continue }
      const m = /"version"\s*:\s*(\d+)|version (\d+)/.exec(JSON.stringify(wrote))
      lists[root] = { version: Number(m?.[1] ?? m?.[2]), items }
      const t = items.find(x => x.no === no)
      logEvent($, 'task', { project: root, no, title: t?.title ?? null, status: t?.status ?? null, by: op.by })
      // whoever built something never verifies it: its builder marking it 完成 is passed to the lead, who has it checked
      // only the move to 完成 counts: a later edit of a task already 完成 told the lead twice (2026-12-04, task #47)
      const wasDone = l.items.find(x => x.no === no)?.status === '完成'
      if (op.action === 'update' && op.status === '完成' && !wasDone && t && t.role === '實作' && t.owner && t.owner === op.by) {
        selfVerified.push({ root, no: t.no, title: t.title, by: op.by })
        logEvent($, 'selfVerify', { member: op.by, project: root, no: t.no, title: t.title })
      }
    }
    await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
  }
  for (const [deskId, root] of roots) {
    const body = JSON.stringify({ project: root, items: lists[root]?.items ?? [] })
    if (tasksWritten[deskId] === body) continue
    await $.fs.write(taskFile(deskId), body)
    tasksWritten[deskId] = body
  }
}
// an update of a number the list does not have changed nothing, yet the tool said it did (2026-12-25 review). The desk's
// copy can be a few seconds behind (a task another desk just added), so the update still goes to the bridge, which has
// the list itself and drops it if the number is not there; the tool only stops claiming it was made. With no synced
// list yet there is nothing to check against.
function taskMissing(no: number, synced: { items?: Task[] } | null): string {
  if (!synced || !Array.isArray(synced.items) || synced.items.some(t => t.no === no)) return ''
  const nos = synced.items.map(t => t.no)
  return `Task #${no} is not on this desk's copy of the list${nos.length ? ` (it has #${Math.min(...nos)}–#${Math.max(...nos)})` : ' (it is empty)'}. The update is passed to the bridge anyway: if #${no} was added in the last few seconds it lands, otherwise nothing changes. Check with \`list\` before you count on it.`
}
const tasksText = (t: { project: string; items: Task[] }) => !t.items.length ? `${t.project} has no tasks yet.`
  : `Tasks of ${t.project}:\n` + t.items.map(x => `#${x.no} [${x.status}] ${x.title}${x.role ? ` · ${x.role}` : ''}${x.owner ? ` · ${x.owner}` : ''}${x.status === '卡住' ? ` · stuck: ${x.reason ?? '?'} (waiting on ${x.waiting ?? '?'})` : ''}`).join('\n')

// Each desk gets a file with its project's board; a post by a session replaces
// that session's card on the board document, and a desk that left the project
// (or the office) has its card archived. One list of the collection per round.
async function syncBoards($: EngineInterface, desks: Desk[]) {
  const roots = new Map<string, string>()
  // boards are a team's: a desk working alone has none
  for (const d of desks) { const r = d.role ? rootOf(d.project) : null; if (r) roots.set(d.id, r) }
  // a desk off a team (or one this bridge has not checked yet) loses its board file; '' marks it removed
  for (const d of desks) if (!roots.has(d.id) && boardsWritten[d.id] !== '') { await $.process.run(['rm', '-f', boardFile(d.id)], { timeoutMs: 5000 }); boardsWritten[d.id] = '' }
  if (!roots.size) return
  const boards: Record<string, { version?: number; notes: Note[] }> = {}
  for (const doc of docsIn(await adCall($, { action: 'list', url: OFFICE_URL, collection: BOARDS, query: { limit: 200 } }))) {
    if (typeof doc.data.project === 'string') boards[doc.data.project] = { version: doc.version, notes: Array.isArray(doc.data.notes) ? (doc.data.notes as Note[]) : [] }
  }
  // no card wakes anyone (2026-12-07): of 18 wakes, 15 ended in 1-3 seconds having read the card and done nothing.
  // A desk reads the board with its next prompt.
  let posts: string[] = []
  try { posts = (await $.process.run(['ls', boardPostDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(f => f.endsWith('.json')) } catch { /* no posts yet */ }
  for (const f of posts) {
    const path = `${boardPostDir()}/${f}`
    try {
      const post = JSON.parse(await $.fs.read(path)) as { desk: string; by: string; text: string; at: number; quiet?: boolean }
      const root = roots.get(post.desk)
      if (root) {
        const b = boards[root] ?? { notes: [] }
        const note: Note = { id: post.at.toString(36), at: post.at, by: post.by, text: post.text, desk: post.desk }
        // also a card from before cards carried the desk id, told by the same name
        b.notes = trimNotes([...b.notes.map(n => !n.archived && (n.desk === post.desk || (!n.desk && !n.user && n.by === post.by)) ? { ...n, archived: post.at } : n), note])
        if (!(await writeBoard($, root, b))) continue   // the file waits for the next round
        boards[root] = b
      }
      await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
    } catch { /* half-written; next round */ }
  }
  // a member that is no longer on the project (left it, or the office) takes its card down
  const members = new Set<string>()   // current members' files, and other teams' own files
  for (const [deskId, root] of roots) members.add(`${root}\n${deskId}`)
  for (const [root, b] of Object.entries(boards)) {
    // and a member's card, from before only the lead posted (2026-12-07)
    const gone = b.notes.filter(n => !n.archived && n.desk && (!members.has(`${root}\n${n.desk}`) || desks.find(d => d.id === n.desk)?.role === 'member'))
    if (!gone.length) continue
    const at = Date.now()
    b.notes = trimNotes(b.notes.map(n => gone.includes(n) ? { ...n, archived: at } : n))
    await writeBoard($, root, b)
  }
  for (const [deskId, root] of roots) {
    const body = JSON.stringify({ project: root, notes: boards[root]?.notes ?? [] })
    if (boardsWritten[deskId] === body) continue
    await $.fs.write(boardFile(deskId), body)
    boardsWritten[deskId] = body
  }
}

// A member that left a question for the user in its reply to a teammate or the board, instead of putting it to its
// lead, has it forwarded to the lead once, when the lead is not mid-turn and has nothing waiting in its inbox
// (the bridge's first round only marks what is already there, so a restart forwards nothing twice).
// A conversation past these shares of its window is re-read every turn at that size: the lead is told when its own is,
// and when a member's is. Each 10-point step up warns once (kept on disk, so a mod reload does not warn again).
const LEAD_CTX_WARN = 80
const MEMBER_CTX_WARN = 60
// cost is size × turns: on a 1M window 80% means 800k re-read every call, so a large window warns from a fixed size
// instead (2026-12-16, the user chose 300k for leads and members after one day of desks at 350k+ a call)
const CTX_WARN_TOKENS = 300_000
const ctxWarnAt = (percentAt: number, window: number | null | undefined) =>
  window ? Math.min(percentAt, Math.max(10, Math.ceil(CTX_WARN_TOKENS / window * 10) * 10)) : percentAt
const ctxWarnedPath = () => `${officeDir}/ctx-warned.json`
async function ctxWarnStep($: EngineInterface, key: string, percent: number | null | undefined, warnAt: number): Promise<boolean> {
  let warned: Record<string, number> = {}
  try { warned = JSON.parse(await $.fs.read(ctxWarnedPath())) } catch { /* none yet */ }
  const band = typeof percent === 'number' && percent >= warnAt ? Math.floor(percent / 10) : 0
  if (band === (warned[key] ?? 0) || (band > 0 && band < (warned[key] ?? 0))) return false
  if (band) warned[key] = band; else delete warned[key]    // fell back under (a compaction): the next climb warns again
  await $.fs.write(ctxWarnedPath(), JSON.stringify(warned))
  return band > 0
}
// the lead hands over to a fresh lead by itself from here (2026-12-16, the user: 「a 80%」): asking compact-or-new
// each time made the user open the new lead, tell it to carry on and close the old one by hand
const LEAD_CTX_CONTEXT = (percent: number, tokens: number | null, file: string) => `# Your conversation is getting large (Session Office)
It is at ${percent}% of its window${tokens ? ` (about ${Math.round(tokens / 1000)}k tokens)` : ''}, and every turn re-reads all of it, so a fresh lead takes over from you now; the user chose this, so do not ask them. First finish only what cannot wait for the hand-over (a reply a member is blocked on), then bring ${file} up to date: the decisions and findings so far, the questions still waiting for the user (written out in full, so the next lead can ask them again), what this turn's message asked if you have not done it, who is on what, and where things are. Bring your to-do file up to date too, then call the office \`handover\` tool. End this turn with one line saying a fresh lead is taking over and will report from here on; no \`## ${DECIDE_HEADING()}\`, since you will not be here to read the answer.`
// Rule 3 has the lead's handoff file hold what is true now and a member's handoff go once read; leads keep appending
// dated sections and leave old members' files behind. Each distinct finding is told once (kept on disk across reloads).
const handoffWarnedPath = () => `${officeDir}/handoff-warned.json`
const DATED_HEADING_RE = /^#{1,6} .*\b\d{1,2}[-/]\d{1,2}\b/gm
async function handoffDrift($: EngineInterface, leadId: string, team: string, lead: string): Promise<string | null> {
  const base = cloneName(team)
  const dir = dirname(handoffPath(team))
  let dated: string[] = []
  try { dated = ((await $.fs.read(handoffPath(team))).match(DATED_HEADING_RE) ?? []).map(h => h.trim()) } catch { /* no file yet */ }
  const members = new Set<string>()
  try {
    for (const f of (await $.process.run(['ls', deskDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(x => x.endsWith('.json'))) {
      try { const d = JSON.parse(await $.fs.read(`${deskDir()}/${f}`)) as Desk; if (d.role === 'member' && d.lead === lead) members.add(cloneName(d.title || d.label || '').replace(/-/g, '')); else if (d.role === 'lead' && rootOf(d.project)) members.add(cloneName(rootOf(d.project)!).replace(/-/g, '')) } catch { /* half written */ }
    }
  } catch { /* no desks */ }
  let stale: string[] = []
  try {
    stale = (await $.process.run(['ls', dir], { timeoutMs: 5000 })).stdout.split('\n')
      .filter(f => f.startsWith(`${base}-`) && f.endsWith('.md') && !members.has(f.slice(0, -3).replace(/-/g, '')))   // a member names its file 實作5 as often as 實作-5
  } catch { /* no folder yet */ }
  if (!dated.length && !stale.length) return null
  const key = JSON.stringify([dated, stale])
  let warned: Record<string, string> = {}
  try { warned = JSON.parse(await $.fs.read(handoffWarnedPath())) } catch { /* none yet */ }
  if (warned[leadId] === key) return null
  warned[leadId] = key
  await $.fs.write(handoffWarnedPath(), JSON.stringify(warned))
  logEvent($, 'handoffDrift', { dated: dated.length, stale: stale.length })
  return `# Your handoff file is drifting (Session Office)
${dated.length ? `${handoffPath(team)} has dated headings (${dated.slice(0, 3).join(' / ')}${dated.length > 3 ? ' …' : ''}): it is turning into a log. Rewrite it to what is true now (rule 3): keep the decisions in force, what waits on whom and where things are; drop the history.\n` : ''}${stale.length ? `Handoff files in ${dir} belong to no current member: ${stale.join(', ')}. Once whoever took over has read one, move it (and its -files folder) to ~/.Trash, after copying anything still in use to a current file.\n` : ''}Do this as part of this turn's work; it needs no question to the user. You are told once per finding.`
}
// The lead rules keep hands-on work with members; leads still slide into running it themselves (dozens of commands a
// turn). Counted per turn in tool.call, told at the lead's next prompt.
const LEAD_HANDS_ON_WARN = 5
const LEAD_HANDS_ON_TOOLS = new Set(['Bash', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob'])
const LEAD_HANDS_ON_CONTEXT = (calls: string[]) => `# You did the work yourself (Session Office)
Last turn you ran ${calls.length} commands or edits yourself (${calls.slice(0, 3).join(' / ')}${calls.length > 3 ? ' …' : ''}). That work is a member's (your role, first paragraph): from now on give it to a member you have, or hire one, and keep to planning, dispatching, relaying decisions and putting results together. The look before the plan is a 查證 member's too.`
// A lead that answers the person with a long analysis, review or scope of its own runs no commands, so the count above
// misses it; the person still waits for the turn to end while members sit idle (2026-12-03). Told at its next prompt.
const LEAD_SOLO_REPLY = 1500
const LEAD_SOLO_CONTEXT = (chars: number) => `# You worked it out yourself (Session Office)\nLast turn the user gave you something and you answered with about ${chars} characters without giving any of it to a member. An analysis, a review or working out a scope is a member's work (your role, first paragraph): give it out and answer in a line or two, so you are free for the user's next request. If that reply only put together what members had already reported and your handoff file holds, carry on.`
const MEMBER_CTX_NOTE = (name: string, percent: number, tokens: number | null) => `（Session Office：成員「${name}」的對話已用到 ${percent}%${tokens ? `（約 ${Math.round(tokens / 1000)}k tokens）` : ''}，再下去每一輪都更慢、更貴，快滿時會自動壓縮、細節會掉。請它把手上的工作寫成交接檔（做到哪、還剩什麼、證據在哪），寫好後先用 dismiss 解散它，再用 hire 開一位新成員從那份交接檔接手（成員數到上限時，舊成員還在 hire 會被擋）。這件事在已核准的計畫內，你自己處理，不用問使用者。）`
// tells a lead when one of its members' conversations passes MEMBER_CTX_WARN; waits while the lead is busy
async function warnMemberContext($: EngineInterface, desks: Desk[]) {
  for (const d of desks) {
    if (d.role !== 'member' || !d.lead || typeof d.ctx?.percent !== 'number') continue
    const lead = leadNamed(desks, d.lead)
    if (!lead) continue
    const warnAt = ctxWarnAt(MEMBER_CTX_WARN, d.ctx.window)
    if (d.ctx.percent >= warnAt) {
      if (lead.state === 'working' || lead.blocked) continue
      try {
        const inbox = JSON.parse(await $.fs.read(inboxPath(lead.id))) as { instructionAt?: number }
        if ((inbox.instructionAt ?? 0) > (lead.instructionDoneAt ?? 0)) continue
      } catch { /* no inbox yet */ }
    }
    if (!(await ctxWarnStep($, `member:${d.id}`, d.ctx.percent, warnAt))) continue
    const name = d.title || d.label || d.id.slice(0, 8)
    await $.fs.write(inboxPath(lead.id), JSON.stringify({ instruction: `<cross-session-message from-name="${OFFICE_SENDER}">\n${MEMBER_CTX_NOTE(name, d.ctx.percent, d.ctx.tokens)}\n${OFFICE_NOTICE_TAIL}`, instructionAt: Date.now() }))
    logEvent($, 'ctxWarn', { member: name, to: d.lead, percent: d.ctx.percent })
  }
}
// A member busy (or waiting on a background job) with no word for MEMBER_QUIET_STEPS: the lead has no turn to notice the
// time pass, so it is told, once per step; any report, card, task change or new state starts the count again
// (2026-12-03: a member sat ~3 hours on a background command waiting on stdin and nobody knew).
// The office's own notices come in the shape of a teammate's message, so a lead answered them with SendMessage to
// "Session Office", and that reached the session whose name was closest (2026-12-04/07: two such replies at the
// desk developing the office)
// A member's name carries the issue key of the work it is given, when the dispatch names one: on the page the user tells
// the desks apart by what they work on (2026-12-15: 「查證 3」「實作 QA2」「實作 3583d」, and the user could not tell who
// was doing what). Work with no issue key (a project without a tracker, a look across everything) names freely.
// names like SHA-256 or UTF-8 have the same shape and are no issue key (a dispatch about AES-256 was refused a name)
const ISSUE_KEY_RE = /\b(?!(?:SHA|UTF|AES|RSA|ISO|TLS|SSL|HTTP|UTC|GMT|CRC|PBKDF)-\d)[A-Z][A-Z0-9]{1,9}-\d+\b/g
function hireNameNoKey(name: string, task: string): string {
  const keys = [...new Set(task.match(ISSUE_KEY_RE) ?? [])]
  if (!keys.length || keys.some(k => (name.match(ISSUE_KEY_RE) ?? ([] as string[])).includes(k))) return ''
  return `Name the member by the work it is given, with the issue key in the name, so the user can tell the desks apart on the page: for example "${keys[0]} 驗收" or "${keys[0]} 實作". The dispatch names ${keys.slice(0, 5).join(', ')}.`
}
// the sender name of the office's own notices to a lead: not a session, so there is no one to answer (2026-12-07: a lead
// told to "send your answer back" by RELAY_CONTEXT replied with SendMessage, which went to the desk with the nearest name)
const OFFICE_SENDER = 'Session Office'
const OFFICE_NOTICE_CONTEXT = () => `# Who you answer to (Session Office)\nThis is a notice from Session Office itself, not from a session or the user. Do what it asks (message the member it names, reassign work), and do not answer it: a SendMessage to "${OFFICE_SENDER}" reaches some other session with a similar name. End the turn with one short line on what you did; add a \`## ${DECIDE_HEADING()}\` section only if the user must decide something now.`
const OFFICE_NOTICE_TAIL = '（這是 Session Office 的系統通知，不是哪個 session 傳來的：照著處理就好，不要用 SendMessage 回覆，回了會送到名字相近的別的 session。）'
const MEMBER_QUIET_STEPS = [10, 60]
const MEMBER_BG_QUIET_MS = 2 * 60 * 60_000
const MEMBER_QUIET_NOTE = (name: string, mins: number, bg: string | null) => `（Session Office：成員「${name}」已經 ${mins} 分鐘沒有動靜：沒用任何工具、沒回報、沒更新卡片或任務${bg ? `，正在等背景工作「${bg}」` : ''}。請傳訊問它卡在哪；已經查到的先回報。真的卡死就改派其他成員。）`
// kept in a file: a module variable starts over at each reload, and a reload right after a notice told the lead again
// (2026-12-03: three notices about one member within 90 seconds, each just after a reload)
const quietToldPath = () => `${officeDir}/quiet-told.json`
async function warnMemberQuiet($: EngineInterface, desks: Desk[]) {
  const now = Date.now()
  let quietTold: Record<string, { since: number; step: number; bgAt?: number; bgFor?: number }> = {}
  try { quietTold = JSON.parse(await $.fs.read(quietToldPath())) } catch { /* none yet */ }
  const was = JSON.stringify(quietTold)
  for (const id of Object.keys(quietTold)) if (!desks.some(d => d.id === id)) delete quietTold[id]
  for (const d of desks) {
    if (d.role !== 'member' || !d.lead || d.blocked) continue
    if (d.state !== 'working' && !d.bg?.n) { delete quietTold[d.id]; continue }
    // a live member waiting on its own background work (an AI review, a pipeline, an MR watch) is not quiet: asking it
    // only sends the lead over and back with no news (2026-12-07: 11 notices in a day about one member watching an MR).
    // It is told only when one wait has run past MEMBER_BG_QUIET_MS.
    // The wait counts as news up to its last minute: the turn its result starts keeps the desk at work with no new
    // stateAt, so counting from that turn's old start told the lead about a member that had just got back to it
    // (2026-12-15: 8 of 43 notices came right after a member's MR watch or test run ended, after 18-120 minutes).
    // (refreshed once a minute, not every round: each refresh rewrites the file)
    if (d.bg?.n && now - (d.seenAt ?? 0) < MEMBER_STALE_MS && now - (d.bg.first?.since ?? now) < MEMBER_BG_QUIET_MS) { if (!(now - (quietTold[d.id]?.bgAt ?? 0) < 60_000)) quietTold[d.id] = { since: now, step: 0, bgAt: now }; continue }
    // a wait past MEMBER_BG_QUIET_MS is told once (bgFor: the wait's start): the member's own word during it (a task it
    // retitles each round of an MR watch) started the count over, so the lead was told again 10 minutes after each one
    // (2026-12-28: one member watching a ticket overnight, 48 notices, one every 15 minutes)
    const bgFor = d.bg?.n && now - (d.seenAt ?? 0) < MEMBER_STALE_MS ? d.bg.first?.since : undefined
    if (bgFor !== undefined && quietTold[d.id]?.bgFor === bgFor) continue
    const lead = leadNamed(desks, d.lead)
    if (!lead) continue
    const name = d.title || d.label || d.id.slice(0, 8)
    // a tool call is a sign of work as much as a report: members report when done, stuck or needing a decision, so
    // counting only reports told the lead about members in the middle of their work (2026-12-30: 59 of 69 notices came
    // while the member had made 3+ tool calls in the 10 minutes before), and the lead's question then interrupted them
    let since = Math.max(d.stateAt ?? d.startedAt ?? 0, d.reportedAt ?? 0, d.actedAt ?? 0)
    try { for (const n of (JSON.parse(await $.fs.read(boardFile(lead.id))) as { notes?: Note[] }).notes ?? []) if (n.by === name || n.desk === d.id) since = Math.max(since, n.at) } catch { /* no board */ }
    try { for (const t of (JSON.parse(await $.fs.read(taskFile(lead.id))) as { items?: Task[] }).items ?? []) if (t.by === name || t.by === d.id) since = Math.max(since, t.at) } catch { /* no tasks */ }
    const told = quietTold[d.id]
    if (told?.bgAt) since = Math.max(since, told.bgAt)
    // a since that went back (a desk saved from an older copy) is not a new silence: keep the step already told
    // (2026-12-15: one member told about twice within a minute, 23 then 25 minutes)
    if (told && since < told.since) since = told.since
    const step = told && told.since === since ? told.step : 0
    if (step >= MEMBER_QUIET_STEPS.length) continue
    const mins = Math.floor((now - since) / 60000)
    if (mins < MEMBER_QUIET_STEPS[step]!) { if (!told || told.since !== since) quietTold[d.id] = { since, step: 0 }; continue }
    if (lead.state === 'working' || lead.blocked) continue
    try {
      const inbox = JSON.parse(await $.fs.read(inboxPath(lead.id))) as { instructionAt?: number }
      if ((inbox.instructionAt ?? 0) > (lead.instructionDoneAt ?? 0)) continue
    } catch { /* no inbox yet */ }
    await $.fs.write(inboxPath(lead.id), JSON.stringify({ instruction: `<cross-session-message from-name="${OFFICE_SENDER}">\n${MEMBER_QUIET_NOTE(name, mins, d.bg?.first?.desc ?? null)}\n${OFFICE_NOTICE_TAIL}`, instructionAt: now }))
    // a silence first seen past several steps is told once, not once per step on consecutive rounds
    quietTold[d.id] = { since, step: Math.max(step + 1, MEMBER_QUIET_STEPS.filter(m => m <= mins).length), ...(bgFor !== undefined ? { bgFor } : {}) }
    logEvent($, 'memberQuiet', { member: name, to: d.lead, mins })
  }
  if (JSON.stringify(quietTold) !== was) await $.fs.write(quietToldPath(), JSON.stringify(quietTold)).catch(() => {})
}
// A member that stopped while its task still says 進行中: neither done (待驗收, 完成) nor stuck (卡住), and it is not waiting
// on background work. Members message the lead only when done, stuck or needing a decision, so one that ends its turn
// without doing either would otherwise go unnoticed; the watchdog above watches only members still working.
// Told once per stop, kept in a file so a reload does not tell it again.
const MEMBER_STOPPED_MS = 5 * 60_000
const MEMBER_STOPPED_NOTE = (name: string, mins: number, tasks: Task[]) => `（Session Office：成員「${name}」已經停下來 ${mins} 分鐘，它的任務${tasks.map(t => ` #${t.no}「${t.title}」`).join('、')}還是進行中，沒有標卡住、待驗收或完成，也沒有在跑背景工作。請傳訊問它做到哪、是不是卡住了；做完了就請它更新任務。）`
const stoppedToldPath = () => `${officeDir}/stopped-told.json`
async function warnMemberStopped($: EngineInterface, desks: Desk[]) {
  const now = Date.now()
  let told: Record<string, number> = {}
  try { told = JSON.parse(await $.fs.read(stoppedToldPath())) } catch { /* none yet */ }
  const was = JSON.stringify(told)
  for (const id of Object.keys(told)) if (!desks.some(d => d.id === id)) delete told[id]
  for (const d of desks) {
    if (d.role !== 'member' || !d.lead || d.blocked || d.bg?.n || d.state === 'working') continue
    // a member whose last turn messaged its lead has given its word: the lead has it, and asking it again only sent the
    // two of them over and back (2026-12-31: most of these notices came right after the member had replied to its lead,
    // its task left at 進行中 while it waited for the next step)
    if (d.turnOf?.toldLead) continue
    const stoppedAt = d.stateAt ?? 0
    if (!stoppedAt || now - stoppedAt < MEMBER_STOPPED_MS || told[d.id] === stoppedAt) continue
    const lead = leadNamed(desks, d.lead)
    if (!lead || lead.state === 'working' || lead.blocked) continue
    const name = d.title || d.label || d.id.slice(0, 8)
    let open: Task[] = []
    try { open = ((JSON.parse(await $.fs.read(taskFile(lead.id))) as { items?: Task[] }).items ?? []).filter(t => t.owner === name && t.status === '進行中' && t.at <= stoppedAt) } catch { /* no tasks */ }
    if (!open.length) continue
    try {
      const inbox = JSON.parse(await $.fs.read(inboxPath(lead.id))) as { instructionAt?: number }
      if ((inbox.instructionAt ?? 0) > (lead.instructionDoneAt ?? 0)) continue
    } catch { /* no inbox yet */ }
    await $.fs.write(inboxPath(lead.id), JSON.stringify({ instruction: `<cross-session-message from-name="${OFFICE_SENDER}">\n${MEMBER_STOPPED_NOTE(name, Math.floor((now - stoppedAt) / 60000), open)}\n${OFFICE_NOTICE_TAIL}`, instructionAt: now }))
    told[d.id] = stoppedAt
    logEvent($, 'memberStopped', { member: name, to: d.lead, tasks: open.map(t => t.no) })
  }
  if (JSON.stringify(told) !== was) await $.fs.write(stoppedToldPath(), JSON.stringify(told)).catch(() => {})
}
// ---- deviations: what the office caught a desk doing against its rules, per project, for the page's overview
// (the events each desk logs when it is reminded; the last DEVIATION_DAYS days)
const DEVIATIONS = 'deviations'
// each check counts from its last fix: what it caught before was partly false alarms, already known as such (2026-12-07:
// 12 "member went quiet" about one member waiting on its own MR watch, and one selfVerify counted twice; 2026-12-30: 68
// "member went quiet" on one project, 48 of them one member's overnight watch told every 15 minutes, most others members
// at work, before a tool call counted as a sign of work)
const DEVIATION_SINCE: Record<string, number> = { memberQuiet: Date.parse('2026-12-30T06:20:00Z'), selfVerify: Date.parse('2026-12-07T12:35:00Z') }
const DEVIATION_KINDS = ['leadHandsOn', 'leadSoloReply', 'todoDrift', 'localFile', 'memberQuiet', 'memberStopped', 'selfVerify']
const DEVIATION_DAYS = 7
const deviationsWritten: Record<string, string> = {}
let deviationsAt = 0
// ---- each desk's to-do file, for the page: a reply lists only what changed, so the full list has to reach the page
// some other way (2026-12-04: "這樣我要怎麼知道剩下什麼待處理" under a block that said only 其餘 2 條沒變)
const TODOS = 'todos'
const todosWritten: Record<string, string> = {}
let todosAt = 0
async function syncTodos($: EngineInterface, desks: Desk[]) {
  if (Date.now() - todosAt < 15000) return
  todosAt = Date.now()
  for (const d of desks) {
    const items = todoItems(await $.fs.read(todoPath(d.id)).catch(() => '')).map(l => l.trim())
    const body = JSON.stringify(items)
    if (todosWritten[d.id] === body || (!items.length && todosWritten[d.id] === undefined)) continue
    if (!(await putDoc($, TODOS, d.id, { desk: d.id, items, at: Date.now() }))) { report($, `to-dos for ${d.id.slice(0, 8)} not written`); continue }
    todosWritten[d.id] = body
  }
}
// The other way, once, on a computer with no to-do files yet: they are written back from the page's copy. Moving the
// office to another computer or a container leaves the files behind, so a session there would not see a desk's
// to-dos, and a lead taking over (takeOver) or a conversation carried on (carryOn) would copy nothing. Where any to-do
// file is there already nothing is read back: a file gone from a computer in use was removed on purpose (2026-12-23:
// the first try wrote 13 lists of ended desks back on the Mac).
let todosRestored = false, todosRestoreAt = 0
async function restoreTodos($: EngineInterface) {
  if (todosRestored || Date.now() - todosRestoreAt < 60000) return
  todosRestoreAt = Date.now()
  const here = await $.process.run(['sh', '-c', 'ls "$1" 2>/dev/null | grep -m1 "\\.md$"', 'sh', dirname(todoPath('x'))], { timeoutMs: 5000 }).catch(() => null)
  if (here === null) return
  if (here.stdout.trim()) { todosRestored = true; return }
  const got = await adCall($, { action: 'list', url: OFFICE_URL, collection: TODOS, query: { limit: 2000 } })
  if (/^error:/.test(textOf(got))) { report($, `to-dos not read back: ${textOf(got).slice(0, 150)}`); return }
  let n = 0
  for (const doc of docsIn(got)) {
    const id = String(doc.data.id ?? ''), items = Array.isArray(doc.data.items) ? doc.data.items.filter((l): l is string => typeof l === 'string' && TODO_LINE_RE.test(l)) : []
    if (!UUID_RE.test(id) || !items.length || (await $.fs.exists(todoPath(id)))) continue
    if (!n) await $.process.run(['mkdir', '-p', dirname(todoPath(id))], { timeoutMs: 5000 }).catch(() => {})
    await $.fs.write(todoPath(id), items.join('\n') + '\n')
    todosWritten[id] = JSON.stringify(items)
    n++
  }
  if (n) logEvent($, 'todosRestored', { n })
  todosRestored = true
}
async function syncDeviations($: EngineInterface, desks: Desk[]) {
  if (Date.now() - deviationsAt < 60000) return
  deviationsAt = Date.now()
  let lines: string[] = []
  try { lines = (await $.process.run(['sh', '-c', `tail -n 20000 ${shellQuote(`${officeDir}/events.log`)} | grep -E '"ev":"(${DEVIATION_KINDS.join('|')})"'`], { timeoutMs: 10000 })).stdout.split('\n') } catch { return }
  const since = Date.now() - DEVIATION_DAYS * 86400000
  const nameOf = (d: Desk) => d.title || d.label || d.id.slice(0, 8)
  const per = new Map<string, { at: number; desk: string; kind: string; note: string }[]>()
  for (const l of lines) {
    let ev: Record<string, unknown>
    try { ev = JSON.parse(l) } catch { continue }
    const at = Date.parse(String(ev.t ?? '')); if (!(at >= since)) continue
    const kind = String(ev.ev)
    if (at < (DEVIATION_SINCE[kind] ?? 0)) continue
    const who = ev.member !== undefined ? String(ev.member) : String(ev.title ?? '')
    const d = desks.find(x => (ev.id && x.id.startsWith(String(ev.id))) || nameOf(x) === who)
    const root = d ? rootOf(d.project) : null
    if (!root) continue
    const note = kind === 'memberQuiet' ? `${ev.mins} min` : kind === 'selfVerify' ? `#${ev.no} ${ev.title ?? ''}` : ev.n !== undefined ? String(ev.n) : ''
    per.set(root, [...(per.get(root) ?? []), { at, desk: who || nameOf(d!), kind, note }])
  }
  for (const root of new Set([...per.keys(), ...Object.keys(deviationsWritten)])) {
    const all = per.get(root) ?? []
    const counts: Record<string, number> = {}
    for (const x of all) counts[x.kind] = (counts[x.kind] ?? 0) + 1
    const data = { project: root, counts, total: all.length, recent: all.slice(-20).reverse() }
    const body = JSON.stringify(data)
    if (deviationsWritten[root] === body) continue
    if (!(await putDoc($, DEVIATIONS, boardId(root), data))) { report($, `deviations for ${root} not written`); continue }
    deviationsWritten[root] = body
  }
}
// a builder that marked its own build 完成: told to its project's lead once the lead is free, to have someone else check it
const selfVerified: { root: string; no: number; title: string; by: string }[] = []
const SELF_VERIFY_NOTE = (x: { no: number; title: string; by: string }) => `（Session Office：任務 #${x.no}「${x.title}」是「${x.by}」實作的，也是它自己改成完成。做的人不驗收：請另派一位成員驗收，驗過再算完成；在那之前把它改回待驗收。）`
async function tellSelfVerified($: EngineInterface, desks: Desk[]) {
  for (const x of [...selfVerified]) {
    const lead = desks.find(d => d.role === 'lead' && rootOf(d.project) === x.root)
    if (!lead) { selfVerified.splice(selfVerified.indexOf(x), 1); continue }
    if (lead.state === 'working' || lead.blocked) continue
    try {
      const inbox = JSON.parse(await $.fs.read(inboxPath(lead.id))) as { instructionAt?: number }
      if ((inbox.instructionAt ?? 0) > (lead.instructionDoneAt ?? 0)) continue
    } catch { /* no inbox yet */ }
    await $.fs.write(inboxPath(lead.id), JSON.stringify({ instruction: `<cross-session-message from-name="${OFFICE_SENDER}">\n${SELF_VERIFY_NOTE(x)}\n${OFFICE_NOTICE_TAIL}`, instructionAt: Date.now() }))
    selfVerified.splice(selfVerified.indexOf(x), 1)
    return   // one note per round: the next waits for the lead to take this one
  }
}
const forwardedAt: Record<string, number> = {}
const forwardSent: Record<string, number> = {}    // only what was handed over, not what priming skipped
let forwardsPrimed = false
async function forwardQuestions($: EngineInterface, desks: Desk[]) {
  for (const d of desks) {
    const q = d.pendingAsk
    if (d.role !== 'member' || !d.lead || !q) continue
    if ((forwardedAt[d.id] ?? 0) >= q.at) continue
    if (!forwardsPrimed) { forwardedAt[d.id] = q.at; continue }
    const lead = leadNamed(desks, d.lead)
    if (!lead || lead.state === 'working' || lead.blocked) continue
    try {
      const inbox = JSON.parse(await $.fs.read(inboxPath(lead.id))) as { instructionAt?: number }
      if ((inbox.instructionAt ?? 0) > (lead.instructionDoneAt ?? 0)) continue
    } catch { /* no inbox yet */ }
    const m = findDecide(q.report)
    if (!m) continue
    const name = d.title || d.label || d.id.slice(0, 8)
    const text = `（Session Office 代轉：${name} 把下面的問題寫在它的回覆裡給使用者，沒有交給你。照你的規則處理：計畫內的自己決定、用 SendMessage 告訴它；要使用者決定的併進你的「要你決定」，你已經問過同一題就不要再列一次。頁面已經不在它那桌顯示這些問題。）\n${q.report.slice(m.index)}`
    await $.fs.write(inboxPath(lead.id), JSON.stringify({ instruction: `<cross-session-message from-name="${name.replace(/"/g, "'")}">\n${text}`, instructionAt: Date.now() }))
    forwardedAt[d.id] = forwardSent[d.id] = q.at
    logEvent($, 'forward', { from: name, to: d.lead })
  }
  forwardsPrimed = true
}

const leadCards = (b: { project: string; notes: Note[] }) => {
  const lead = me?.role === 'lead' ? (me.title || me.label) : me?.lead
  return { ...b, notes: b.notes.filter(n => n.archived || n.user || n.by === lead || (me?.role === 'lead' && n.desk === me.id)) }
}
const BOARD_CONTEXT = (b: { project: string; notes: Note[] }, includeArchived = false) => {
  const when = (t: number) => new Date(t).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const line = (n: Note) => `- [${when(n.at)} ${n.by}] ${n.text}`
  const active = activeNotes(b.notes), archived = b.notes.filter(n => n.archived)
  const head = `# 專案公佈欄「${b.project}」（Session Office）\n組長的現況卡（進度、決定、交接）和使用者貼的卡。跟你的工作有關的要照著做或避開：\n`
  const tail = `\n只有組長貼卡（office 的 board 工具，action: post 會換掉上一則），寫專案現況和接手的人要知道的事；成員的進度寫在任務清單（task 工具），不貼卡。
跟同專案 session 有關的技術協調（介面長怎樣、共用檔誰改、命名、誰先誰後）先用傳訊問那個 session，彼此談好再動手，不要丟給使用者；只有範圍、優先順序、開工、開／關／合併 MR、刪東西這類破壞性操作、花錢、或兩邊談不攏的事，才放進「要你決定」問使用者。`
  const arc = includeArchived && archived.length ? `\n封存（被新的卡換掉，或那位已離開；只供追查）：\n${archived.map(line).join('\n')}` : ''
  return head + (active.length ? active.map(line).join('\n') : '（目前沒有人貼卡）') + arc + tail
}
const requested = new Set<string>()
// A tab the office opens ends with its session: closing it only on 開除 or a model
// switch left a bare shell behind after /exit typed, Ctrl+C or a crash.
const TAB_EXIT = '; exit'
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const asQuote = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

// The checkup desk the page's Settings opens (2026-12-24: a session checks better than a fixed script, since each
// computer has its own tools): the product's checks, then the person's own list in checks.md, reported as a table.
const CHECKUP_TASK = `Check this Session Office computer and report, without changing anything. Never print a secret's value
(passwords, tokens, keys): test only that it is there and works. In order:
1. Run \`office-setup check\` if it exists (the container edition), and \`codex login status\`.
2. In the config folder ($OFFICE_CONFIG_DIR, else ~/.config/session-office): for each tool named in \`tools\`, check
   it is installed (the names are install/container/tools.sh's: playwright is the \`playwright-cli\` command with a
   browser, ssh is the \`ssh\` client, docker is \`docker ps\` reaching the computer's Docker) and, for glab, gh and
   codex, logged in; for each line of \`mounts\`, check the path is there and readable (writable where the line ends
   in :rw).
3. Each project folder (OFFICE_FOLDERS in the container edition, else the folders in ~/.claude/office/config.json
   newSessionDirs), and each git repository directly in it: is it a git repository, on which branch, how many
   commits behind its upstream after \`git fetch\` (a fetch that fails: say why). A folder that is not a repository
   and holds none: say its code cannot be compared with any remote. In the container edition, also check that
   git reaches each GitLab/GitHub host glab or gh is logged in to (\`git ls-remote\` on one of the repositories), and
   when ~/.ssh has no id_* key, that git@ addresses are rewritten to HTTPS (\`git config --get-regexp insteadof\`).
4. If that folder has checks.md, do every check it lists, the way it says.
5. Report one table: what was checked, ✓ or ✗, and for each ✗ what is missing and how to fix it. Fix nothing yourself.`

async function openRequestedSessions($: EngineInterface) {
  const found = await adCall($, { action: 'query', url: OFFICE_URL, collection: REQUESTS, query: { where: [['status', '==', 'pending']], limit: 20 } })
  for (const doc of docsIn(found)) {
    const id = String(doc.data.id)
    if (requested.has(id)) continue
    requested.add(id)
    const cwd = typeof doc.data.cwd === 'string' ? doc.data.cwd.trim() : ''
    const task = doc.data.kind === 'checkup' ? CHECKUP_TASK : typeof doc.data.task === 'string' ? doc.data.task.trim() : ''
    const checkup = doc.data.kind === 'checkup'
    const title = checkup ? '健檢' : typeof doc.data.title === 'string' ? doc.data.title.trim() : ''
    const project = typeof doc.data.project === 'string' ? doc.data.project.trim().slice(0, 60) : ''
    const mark = async (status: string, extra: Record<string, unknown> = {}) => {
      await adCall($, { action: 'update', url: OFFICE_URL, collection: REQUESTS, doc_id: id, data: { status, ...extra }, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
    }
    const mounts = await mounted($)
    if (cwd && !inMounts(cwd, mounts)) { await mark('failed', { error: notMountedError(cwd, mounts!) }); continue }
    let isDir = false
    try { isDir = (await $.fs.stat(cwd)).kind === 'dir' } catch { isDir = false }
    if (!cwd || !isDir) { await mark('failed', { error: `目錄不存在：${cwd || '(空)'}` }); continue }
    // kind 'codex': Codex takes over from a handoff, with its first message as the task
    // kind 'lead': a project team's lead, told to plan with the user before it hires anyone
    const cap = Math.min(5, Math.max(1, Number(doc.data.cap) || TEAM_CAP))
    if (doc.data.kind === 'lead' && (!project || !task)) { await mark('failed', { error: '專案要有名稱和目標' }); continue }
    const command = (doc.data.kind === 'codex'
      ? `cd ${shellQuote(cwd)} && codex ${shellQuote(task)}`
      : doc.data.kind === 'lead'
      ? `cd ${shellQuote(cwd)} && CLAUDE_OFFICE_TITLE=${shellQuote(`${project} 組長`)} CLAUDE_OFFICE_PROJECT=${shellQuote(project)} CLAUDE_OFFICE_ROLE=lead CLAUDE_OFFICE_CAP=${cap} claude ${shellQuote(LEAD_KICKOFF(project, task, cap, (await $.fs.exists(handoffPath(project))) ? handoffPath(project) : null))}`
      : `cd ${shellQuote(cwd)} && CLAUDE_OFFICE_TITLE=${shellQuote(title)} CLAUDE_OFFICE_PROJECT=${shellQuote(project)} claude${task ? ' ' + shellQuote(task) : ''}`) + TAB_EXIT
    const failed = await openTab($, command, doc.data.kind === 'lead' ? `${project} 組長` : title || project || 'claude')
    if (failed) await mark('failed', { error: failed })
    else await mark('started', { startedAt: Date.now() })
  }
}

// The page shows a warning when this heartbeat goes stale: no bridge, no updates.
// Writes one document of `meta`, pinned to the version we last saw so two
// bridges cannot clobber each other; a refused write re-reads the doc and retries once.
const metaVersions: Record<string, number | undefined> = {}
// the guard on the page: the last 100 lines of the event log, newest first, written only when they changed
let eventsSynced = ''
async function syncEvents($: EngineInterface) {
  const ran = await $.process.run(['sh', '-c', '[ -f "$1" ] && tail -n 100 "$1"', 'sh', eventsPath()], { timeoutMs: 5000 }).catch(() => null)
  const text = ran?.stdout ?? ''
  if (!text || text === eventsSynced) return
  const items = text.trim().split('\n').flatMap(l => { try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] } }).reverse()
  await putMeta($, 'events', { items, at: Date.now() })
  eventsSynced = text
}
async function putMeta($: EngineInterface, docId: string, data: Record<string, unknown>) {
  return putDoc($, 'meta', docId, data)
}
// A write over a document that exists needs its version (if_version), or the database refuses it: the to-do and
// deviation syncs wrote without one, so only their first write landed (2026-12-04: a lead's 4-item list still showed
// the 13 items of 00:28 on the page). Keeps the last version per document, and reads it again when a write is refused.
const docVersions: Record<string, number | undefined> = {}
async function putDoc($: EngineInterface, collection: string, docId: string, data: Record<string, unknown>) {
  const key = `${collection}/${docId}`
  const write = async () => {
    const v = collection === 'meta' ? metaVersions[docId] : docVersions[key]
    // meta documents are merged as before; the others are replaced whole, so an entry that went away goes from the page too
    return adCall($, { action: v !== undefined && collection === 'meta' ? 'update' : 'set', url: OFFICE_URL, collection, doc_id: docId, data, ...(v !== undefined ? { if_version: v } : {}) })
  }
  const keep = (v: number | undefined) => { if (collection === 'meta') metaVersions[docId] = v; else docVersions[key] = v }
  let wrote = await write()
  if (!wroteOk(wrote)) {
    const got = docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection, doc_id: docId }))
    keep(got[0]?.version)
    wrote = await write()
  }
  const v = /version (\d+)|"version"\s*:\s*(\d+)/.exec(JSON.stringify(wrote))
  if (v) keep(Number(v[1] ?? v[2]))
  return wroteOk(wrote)
}

// One page, one bridge. Two bridges on a page (the Mac and a container, or two computers with the same officeUrl)
// delete each other's desks every tick, since each drops the rows it has no desk file for, and both open the same
// requested session. So a bridge that finds another one's heartbeat on the page, fresh, stands by and says so on
// the page instead of syncing; of two, the one that started first keeps going (a tie goes to the smaller id). The id
// lives in the office folder, so a bridge restarted on the same computer is the same bridge, not a second one.
const BRIDGE_CLASH_MS = 60_000
let bridgeId = '', bridgeHost = '', bridgeSince = 0, bridgeSession = ''
let standingBy: { host: string; seenAt: number } | null = null
let clearChecks = 0
// The other bridge's heartbeat as last read, and when (by this computer's clock) it last moved. Its freshness is
// judged by whether it keeps moving, on this clock alone, so two computers whose clocks disagree still agree; only
// the first sight of it has nothing but its time stamp to go on.
let seenOther = { id: '', seenAt: 0, movedAt: 0 }
async function otherBridge($: EngineInterface): Promise<{ host: string; seenAt: number } | null> {
  if (!bridgeId) {
    bridgeSince = Date.now()
    const idPath = `${officeDir}/bridge-id`
    bridgeId = (await $.fs.read(idPath).catch(() => '')).trim()
    if (!bridgeId) { bridgeId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); await $.fs.write(idPath, bridgeId).catch(() => {}) }
    const name = await $.process.run(['hostname', '-s'], { timeoutMs: 5000 }).catch(() => null)
    bridgeHost = (await $.env.get('CLAUDE_OFFICE_HOST')) || name?.stdout.trim() || bridgeId
    bridgeSession = await $.session.id()
  }
  const got = await adCall($, { action: 'get', url: OFFICE_URL, collection: 'meta', doc_id: 'bridge' })
  const doc = docsIn(got)[0]
  if (!doc && /deny|refused|error/i.test(textOf(got)) && !/not found|no such|does not exist/i.test(textOf(got))) throw new Error(textOf(got).slice(0, 200))
  const b = (doc?.data ?? {}) as { bridgeId?: string; host?: string; since?: number; seenAt?: number; sessionId?: string }
  // a bridge from before this check writes no id: nothing to compare with
  if (!b.bridgeId) return null
  const now = Date.now()
  // the same id from another session is a second bridge on this computer (one started by hand beside the watchdog's)
  if (b.bridgeId === bridgeId && (!b.sessionId || b.sessionId === bridgeSession)) {
    // its own heartbeat from before the mod reloaded: keep the start time it had, or every reload would make the
    // bridge that runs the younger one and hand the page to the one standing by
    if (b.since && b.since < bridgeSince && now - (b.seenAt ?? 0) < BRIDGE_CLASH_MS) bridgeSince = b.since
    return null
  }
  const otherKey = `${b.bridgeId}/${b.sessionId ?? ''}`
  if (otherKey !== seenOther.id) seenOther = { id: otherKey, seenAt: b.seenAt ?? 0, movedAt: Math.min(now, b.seenAt ?? 0) }
  else if ((b.seenAt ?? 0) !== seenOther.seenAt) seenOther = { ...seenOther, seenAt: b.seenAt ?? 0, movedAt: now }
  if (now - seenOther.movedAt > BRIDGE_CLASH_MS) return null
  const since = b.since ?? 0
  if (since > bridgeSince || (since === bridgeSince && otherKey > `${bridgeId}/${bridgeSession}`)) return null
  return { host: b.host || b.bridgeId, seenAt: b.seenAt ?? 0 }
}

const beat = async ($: EngineInterface) => putMeta($, 'bridge', { seenAt: Date.now(), sessionId: await $.session.id(), bridgeId, host: bridgeHost, since: bridgeSince })
async function heartbeat($: EngineInterface) {
  await reloadConfigIfChanged($)
  await beat($)
  await applySetup($)
  if (!toolStatus || Date.now() - toolStatus.at > 600_000 || configRaw !== toolsConfigRaw) { toolsConfigRaw = configRaw; await checkTools($) }
  if (cfg.codex !== false) await serveCodexLogin($)
  // what the page needs from the config (never the Jira email or token); setupAt null opens the page's first-run setup
  const pub = JSON.stringify({ setupAt: 'setupAt' in cfg ? cfg.setupAt ?? null : 1, edition: terminal === 'tmux' ? 'container' : 'mac', language: cfg.language ?? 'zh-TW', jiraSite: cfg.jira?.site ?? null, jiraEmailSet: !!cfg.jira?.email, codex: cfg.codex !== false, tutor: cfg.tutor !== false, analyst: cfg.analyst !== false, city: cfg.city ?? null, newSessionDirs: (cfg.newSessionDirs ?? []).map(d => d.replace(/^~(?=\/|$)/, home)), mountedDirs: await mounted($), rejectedDirs, tools: toolStatus ? { codex: toolStatus.codex, jira: toolStatus.jira } : null })
  if (pub !== configPublished && (await putMeta($, 'config', JSON.parse(pub)))) configPublished = pub
  // the page's 中 / EN switch, for the sessions' reply language and headings (readUiLang)
  try {
    const l = docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection: 'prefs', doc_id: 'lang' }))[0]?.data?.lang
    if ((l === 'zh' || l === 'en') && l !== langCopied) { await $.fs.write(langPath(), JSON.stringify({ lang: l, at: Date.now() })); langCopied = l }
  } catch { /* the page has not written it yet */ }
}
let configPublished = '', langCopied = ''
// The page's setup (first run, or 設定 later) writes meta/setup; the bridge copies the optional features from it into
// config.json. Only these keys: the officeUrl and the Jira email and token never come from the page.
const SETUP_KEYS = ['codex', 'tutor', 'analyst', 'language', 'city', 'newSessionDirs'] as const
// The container sees only the folders run.sh mounted (OFFICE_FOLDERS, one per line, at their paths on the computer):
// a folder outside them is refused where the page names one (Settings, a new session, a Codex question) with a reason
// that says so, rather than 「目錄不存在」 (2026-12-23: a folder that was not mounted was taken by the setup, with
// nothing to say so). null where there is no such limit (a Mac, a Linux install).
let mountedDirs: string[] | null | undefined
async function mounted($: EngineInterface): Promise<string[] | null> {
  if (mountedDirs !== undefined) return mountedDirs
  const raw = terminal === 'tmux' ? ((await $.env.get('OFFICE_FOLDERS')) ?? '').trim() : ''
  mountedDirs = raw ? raw.split('\n').map(d => d.trim().replace(/\/+$/, '')).filter(Boolean) : null
  return mountedDirs
}
const inMounts = (dir: string, dirs: string[] | null) => {
  if (!dirs) return true
  const d = dir.trim().replace(/^~(?=\/|$)/, home).replace(/\/+$/, '')
  return dirs.some(m => d === m || d.startsWith(m + '/'))
}
const notMountedError = (dir: string, dirs: string[]) => `這個資料夾沒有掛進容器：${dir}（掛進來的：${dirs.join('、')}；要加就在電腦上重跑 run.sh，把它列上）`
let rejectedDirs: string[] = []

// Codex login from the page (2026-12-24: the user did not want a terminal for it): the page's Settings writes
// meta/codexLoginAsk { at }; the bridge starts `codex login --device-auth` in the background and publishes its link and
// one-time code in meta/codexLogin, for the user to finish in any browser, a phone too. The password goes only to
// OpenAI's page. The code expires in 15 minutes; the login process ends then or when it is done.
let codexLoginAsked = 0
let codexLogin: { pid: number; file: string; at: number; url?: string; code?: string } | null = null
async function serveCodexLogin($: EngineInterface) {
  if (!codexLogin) {
    const at = Number(docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection: 'meta', doc_id: 'codexLoginAsk' }))[0]?.data?.at)
    if (!(at > codexLoginAsked)) return
    codexLoginAsked = at
    if (!codexLoginAsked || Date.now() - at > 600_000) return   // an old ask left on the page
    if (toolStatus?.codex === 'ok') { await putMeta($, 'codexLogin', { state: 'ok', at: Date.now() }); return }
    const file = `${officeDir}/codex-login.out`
    const ran = await $.process.run(['sh', '-c', `nohup codex login --device-auth > ${shellQuote(file)} 2>&1 < /dev/null & echo $!`], { timeoutMs: 10000 }).catch(() => null)
    const pid = Number(ran?.stdout.trim())
    if (!pid) { await putMeta($, 'codexLogin', { state: 'failed', error: 'codex could not start', at: Date.now() }); return }
    codexLogin = { pid, file, at: Date.now() }
    await putMeta($, 'codexLogin', { state: 'starting', at: Date.now() })
    return
  }
  const out = (await $.fs.read(codexLogin.file).catch(() => '')).replace(/\x1b\[[0-9;]*m/g, '')
  const url = out.match(/https:\/\/auth\.openai\.com\/\S+/)?.[0]
  const code = out.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/)?.[0]
  const alive = (await $.process.run(['kill', '-0', String(codexLogin.pid)], { timeoutMs: 5000 }).catch(() => null))?.exitCode === 0
  if (alive) {
    if (url && code && (url !== codexLogin.url || code !== codexLogin.code)) {
      codexLogin.url = url; codexLogin.code = code
      await putMeta($, 'codexLogin', { state: 'waiting', url, code, until: codexLogin.at + 15 * 60_000, at: Date.now() })
    }
    return
  }
  codexLogin = null
  await checkTools($)
  await putMeta($, 'codexLogin', toolStatus?.codex === 'ok' ? { state: 'ok', at: Date.now() } : { state: 'failed', error: out.trim().split('\n').slice(-2).join(' ').slice(0, 200), at: Date.now() })
}

// The tool check the page's Settings shows (2026-12-24: on a fresh install Codex was not logged in and Jira not set,
// with nothing on the page to say so): each optional tool as ok, off, or what is missing, checked when the bridge
// starts and every 10 minutes. Never the Jira email or token, only whether they are there.
type ToolState = 'ok' | 'off' | 'missing' | 'notLoggedIn' | 'notSet' | 'noToken'
let toolsConfigRaw = ''
let toolStatus: { codex: ToolState; jira: ToolState; at: number } | null = null
async function checkTools($: EngineInterface) {
  let codex: ToolState = 'off'
  if (cfg.codex !== false) {
    const ran = await $.process.run(['codex', 'login', 'status'], { timeoutMs: 15000 }).catch(() => null)
    codex = !ran ? 'missing' : ran.exitCode === 0 ? 'ok' : /not found|ENOENT/i.test(ran.stderr) ? 'missing' : 'notLoggedIn'
  }
  let jira: ToolState = 'notSet'
  if (cfg.jira?.site && cfg.jira?.email) {
    const tokenFile = (cfg.jira.tokenFile ?? '~/.jira_api_token').replace(/^~(?=\/|$)/, home)
    jira = (await $.fs.exists(tokenFile)) ? 'ok' : 'noToken'
  }
  toolStatus = { codex, jira, at: Date.now() }
}

async function applySetup($: EngineInterface) {
  const doc = docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection: 'meta', doc_id: 'setup' }))[0]
  const at = Number(doc?.data?.at)
  const path = `${officeDir}/config.json`
  // a config set up by hand (no setupAt) takes only a setup saved after the file was last written, not one left on the page
  let since = cfg.setupAt ?? 0
  if (!('setupAt' in cfg)) since = Number((await $.process.run(['date', '-r', path, '+%s'], { timeoutMs: 5000 }).catch(() => null))?.stdout.trim()) * 1000 || Date.now()
  if (!doc?.data || !(at > since)) return
  // office-setup (the container) or install.sh may write config.json at the same time: the file is read again just
  // before the write, and the merge done again on what it holds then, so neither write loses the other's fields
  const d = doc.data
  for (let attempt = 0; attempt < 3; attempt++) {
  let raw: string, file: Record<string, unknown>
  try { raw = await $.fs.read(path); file = JSON.parse(raw) } catch { report($, 'setup: config.json unreadable, not applied'); return }
  const dirs = await mounted($)
  rejectedDirs = []
  for (const k of SETUP_KEYS) {
    let v = d[k]
    if (k === 'newSessionDirs' && dirs && Array.isArray(v)) {
      rejectedDirs = v.filter(x => typeof x === 'string' && !inMounts(x, dirs)) as string[]
      v = v.filter(x => typeof x === 'string' && inMounts(x, dirs))
      if (!(v as unknown[]).length) v = undefined   // none left: the folders kept are the ones set before
    }
    if (k === 'city' ? v && typeof v === 'object' && Number.isFinite(Number((v as { lat?: unknown }).lat)) && Number.isFinite(Number((v as { lng?: unknown }).lng))
      : k === 'newSessionDirs' ? Array.isArray(v) && v.every(x => typeof x === 'string')
      : k === 'language' ? v === 'zh-TW' || v === 'en'
      : typeof v === 'boolean') file[k] = k === 'city' ? { lat: Number((v as { lat: unknown }).lat), lng: Number((v as { lng: unknown }).lng) } : v
  }
  // Jira's site and email from Settings (2026-12-24: for people setting up for the first time); the API token never
  // comes through the page: it stays in the token file on this computer. An empty site disconnects Jira.
  const j = d.jira as { site?: unknown; email?: unknown } | null | undefined
  if (j && typeof j === 'object' && typeof j.site === 'string') {
    const site = j.site.trim().replace(/\/+$/, '')
    const email = typeof j.email === 'string' ? j.email.trim() : ''
    const old = file.jira as { email?: string; tokenFile?: string } | null | undefined
    if (!site) file.jira = null
    else if (/^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(site) && (/^[^\s@]+@[^\s@]+$/.test(email) || (!email && old?.email)))
      file.jira = { site, email: email || old!.email, tokenFile: old?.tokenFile ?? '~/.jira_api_token' }
  }
  file.setupAt = at
  if ((await $.fs.read(path).catch(() => raw)) !== raw) continue
  await $.fs.write(path, JSON.stringify(file, null, 2) + '\n')
  break
  }
  await loadConfig($)
  if (typeof (d.jira as { email?: unknown } | null)?.email === 'string')   // the email stays in config.json, not on the page
    await adCall($, { action: 'update', url: OFFICE_URL, collection: 'meta', doc_id: 'setup', data: { jira: { email: { __delete__: true } } }, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
  logEvent($, 'setup', rejectedDirs.length ? { rejectedDirs } : {})
}

async function loadConfig($: EngineInterface) {
  try { configRaw = await $.fs.read(`${officeDir}/config.json`); cfg = JSON.parse(configRaw) as OfficeConfig } catch { cfg = {} }
  OFFICE_URL = cfg.officeUrl ?? ''
}
// config.json changed outside the mod (install.sh --jira on a Mac, office-setup in the container): read it again, so
// the change applies without restarting the bridge
let configRaw = ''
async function reloadConfigIfChanged($: EngineInterface) {
  const raw = await $.fs.read(`${officeDir}/config.json`).catch(() => configRaw)
  if (raw === configRaw) return
  try { JSON.parse(raw) } catch { return }   // caught mid-write: next time
  await loadConfig($)
  logEvent($, 'configReload', {})
}

// Jira: data for one card at a time, when a card is named in an import (the office `work` tool); no schedule and
// no JQL, so the page holds only what the user chose to put there (2026-12-24: not every ticket of theirs). The API
// token stays in ~/.jira_api_token and reaches curl through a config on stdin, never argv.
const JIRA_EVERY = 24                       // every 24th tick: 2 minutes (the bridge's slow chores count by it)
type JiraIssue = { key: string; summary: string; status: string; category: string; type: string; priority: string | null; updated: number; parent: string | null; project: string }
let jiraNote = '還沒抓過'

/** One issue by key: the issue, 'gone' for a 404 (deleted, or no access), null when Jira could not be asked (jiraNote says why). */
async function fetchJiraIssue($: EngineInterface, key: string): Promise<JiraIssue | 'gone' | null> {
  const jira = cfg.jira
  if (!jira) { jiraNote = 'config.json 沒有 jira'; return null }
  const tokenPath = (jira.tokenFile ?? '~/.jira_api_token').replace(/^~(?=\/)/, home)
  if (!(await $.fs.exists(tokenPath))) { jiraNote = `沒有 ${jira.tokenFile ?? '~/.jira_api_token'}`; return null }
  const token = (await $.fs.read(tokenPath)).trim()
  const query = new URLSearchParams({ fields: JIRA_FIELDS })
  const config = [`user = "${jira.email}:${token}"`, `url = "${jira.site}/rest/api/3/issue/${encodeURIComponent(key)}?${query}"`, 'silent', 'show-error', 'max-time = 20', 'header = "Accept: application/json"', 'write-out = "\\n%{http_code}"'].join('\n') + '\n'
  const ran = await $.process.run(['curl', '-K', '-'], { stdin: config, timeoutMs: 25_000 })
  if (ran.exitCode !== 0) { jiraNote = `curl 失敗（exit ${ran.exitCode}）：${ran.stderr.trim().slice(0, 200)}`; return null }
  const cut = ran.stdout.lastIndexOf('\n'), code = ran.stdout.slice(cut + 1).trim(), body = ran.stdout.slice(0, cut)
  if (code === '404') return 'gone'
  let i: { key?: string; fields?: Record<string, any>; errorMessages?: string[] }
  try { i = JSON.parse(body) } catch { jiraNote = `Jira 回的不是 JSON（${code}）：${body.slice(0, 120)}`; return null }
  if (!i.fields || typeof i.key !== 'string') { jiraNote = `Jira 回錯（${code}）：${(i.errorMessages ?? []).join('；').slice(0, 200) || body.slice(0, 120)}`; return null }
  jiraNote = `${i.key}，${new Date().toLocaleTimeString('zh-TW', { hour12: false })} 抓過`
  return jiraIssueOf(i as { key: string; fields: Record<string, any> })
}
const JIRA_FIELDS = 'summary,status,issuetype,priority,updated,parent,project'
const jiraIssueOf = (i: { key: string; fields: Record<string, any> }): JiraIssue => ({
  key: i.key,
  summary: String(i.fields.summary ?? ''),
  status: String(i.fields.status?.name ?? ''),
  category: String(i.fields.status?.statusCategory?.key ?? ''),
  type: String(i.fields.issuetype?.name ?? ''),
  priority: i.fields.priority?.name ?? null,
  updated: Date.parse(i.fields.updated) || 0,
  parent: i.fields.parent?.key ?? null,
  project: String(i.fields.project?.key ?? ''),
})
// what `work inbox` asks Jira for: the user's open tickets, unless config.json's jira.jql says otherwise. Nothing is
// fetched by query on a schedule (2026-12-24: "很多類型的卡片我也不想全抓"): a session asks when the user asks it
const JIRA_JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'
/** The issues of the office's Jira query, up to 50; null when Jira could not be asked (jiraNote says why). */
async function fetchJiraQuery($: EngineInterface): Promise<JiraIssue[] | null> {
  const jira = cfg.jira
  if (!jira) { jiraNote = 'config.json 沒有 jira'; return null }
  const tokenPath = (jira.tokenFile ?? '~/.jira_api_token').replace(/^~(?=\/)/, home)
  if (!(await $.fs.exists(tokenPath))) { jiraNote = `沒有 ${jira.tokenFile ?? '~/.jira_api_token'}`; return null }
  const token = (await $.fs.read(tokenPath)).trim()
  const query = new URLSearchParams({ jql: jira.jql ?? JIRA_JQL, fields: JIRA_FIELDS, maxResults: '50' })
  const config = [`user = "${jira.email}:${token}"`, `url = "${jira.site}/rest/api/3/search/jql?${query}"`, 'silent', 'show-error', 'max-time = 20', 'header = "Accept: application/json"'].join('\n') + '\n'
  const ran = await $.process.run(['curl', '-K', '-'], { stdin: config, timeoutMs: 25_000 })
  if (ran.exitCode !== 0) { jiraNote = `curl 失敗（exit ${ran.exitCode}）：${ran.stderr.trim().slice(0, 200)}`; return null }
  let r: { issues?: Array<{ key?: string; fields?: Record<string, any> }>; errorMessages?: string[] }
  try { r = JSON.parse(ran.stdout) } catch { jiraNote = `Jira 回的不是 JSON：${ran.stdout.slice(0, 120)}`; return null }
  if (!Array.isArray(r.issues)) { jiraNote = `Jira 回錯：${(r.errorMessages ?? []).join('；').slice(0, 200) || ran.stdout.slice(0, 120)}`; return null }
  jiraNote = `查詢 ${r.issues.length} 張，${new Date().toLocaleTimeString('zh-TW', { hour12: false })} 抓過`
  return r.issues.filter((i): i is { key: string; fields: Record<string, any> } => typeof i.key === 'string' && !!i.fields).map(jiraIssueOf)
}

// ---- work: the office's work list, what the user works on (tickets, or items of their own) and how they relate: one
// `work/list` document on the page, from the file work/work.json. A session changes it with the office `work` tool
// (a post in work/posts/, applied by the bridge in order); the page writes a `workEdits` document, applied the same
// way. Jira fills a card only when an import names it. A card's `parent` is what rootOf() groups a team's desks by,
// which Jira's parent field did before.
const WORK = 'work'
const WORK_EDITS = 'workEdits'
const WORK_STATUS = ['待做', '進行中', '等人', '完成']
// a link's kind is what `to` is to `key`; the other card gets the inverse
const WORK_LINKS: Record<string, string> = { 相關: '相關', 後續: '前置', 前置: '後續', 擋住: '被擋', 被擋: '擋住' }
const WORK_KEY_RE = /^[A-Za-z][A-Za-z0-9-]{1,30}$/
type WorkLink = { key: string; kind: string }
type WorkSource = { status: string; category: string; type: string; summary: string; priority: string | null; updated: number; parent: string | null; fetchedAt: number; gone?: boolean }
type WorkItem = { key: string; title: string; status: string; waiting: string | null; parent: string | null; links: WorkLink[]; note: string | null; source: WorkSource | null; statusBy: 'user' | 'jira' | null; createdAt: number; updatedAt: number; by: string }
type WorkOp = { by: string; at: number; action: 'add' | 'update' | 'link' | 'unlink' | 'remove' | 'import' | 'inbox'; key?: string; keys?: string[]; title?: string; status?: string; waiting?: string; parent?: string; note?: string; to?: string; kind?: string }
const workDir = () => `${officeDir}/work`
const workPostDir = () => `${workDir()}/posts`
const workFile = () => `${workDir()}/work.json`
const sameKey = (a: string, b: string) => a.toUpperCase() === b.toUpperCase()
const workItem = (items: WorkItem[], key: string) => items.find(i => sameKey(i.key, key))
const WORK_TEXT_MAX: Record<string, number> = { title: 120, waiting: 200, note: 1000 }
/** One change to the list, as the bridge applies it; pure, so the tests run it. An unknown key or kind refuses. */
function applyWorkOp(items: WorkItem[], op: WorkOp): { items: WorkItem[]; error?: string; key?: string } {
  const key = String(op.key ?? '').trim()
  if (!WORK_KEY_RE.test(key)) return { items, error: `key "${key}" is not a ticket key or a short name (letters, digits and hyphens)` }
  const text = (k: 'title' | 'waiting' | 'note' | 'parent') => typeof op[k] === 'string' ? (op[k] as string).trim().slice(0, WORK_TEXT_MAX[k] ?? 40) : undefined
  const have = workItem(items, key)
  if (op.action === 'add' || op.action === 'update') {
    if (op.action === 'update' && !have) return { items, error: `${key} is not on the list; add it first` }
    if (op.status !== undefined && !WORK_STATUS.includes(op.status)) return { items, error: `status is one of ${WORK_STATUS.join(', ')}` }
    const parent = text('parent')
    if (parent && !WORK_KEY_RE.test(parent)) return { items, error: `parent "${parent}" is not a key` }
    if (parent && sameKey(parent, key)) return { items, error: 'a card cannot be its own parent' }
    const base: WorkItem = have ?? { key, title: '', status: '待做', waiting: null, parent: null, links: [], note: null, source: null, statusBy: null, createdAt: op.at, updatedAt: op.at, by: op.by }
    const next: WorkItem = { ...base, updatedAt: op.at, by: op.by }
    const title = text('title'); if (title) next.title = title
    if (!next.title) return { items, error: 'add needs a title' }
    if (op.status !== undefined) { next.status = op.status; next.statusBy = 'user' }
    const waiting = text('waiting'); if (waiting !== undefined) next.waiting = waiting || null
    if (next.status !== '等人' && waiting === undefined) next.waiting = null
    if (parent !== undefined) next.parent = parent ? (workItem(items, parent)?.key ?? parent) : null
    const note = text('note'); if (note !== undefined) next.note = note || null
    return { items: have ? items.map(i => (i === have ? next : i)) : [...items, next], key: next.key }
  }
  if (!have) return { items, error: `${key} is not on the list` }
  if (op.action === 'remove') {
    return { items: items.filter(i => i !== have).map(i => ({ ...i, parent: i.parent && sameKey(i.parent, have.key) ? null : i.parent, links: i.links.filter(l => !sameKey(l.key, have.key)) })), key: have.key }
  }
  const to = workItem(items, String(op.to ?? '').trim())
  if (!to) return { items, error: `${String(op.to ?? '').trim() || '(empty)'} is not on the list; add it first` }
  if (to === have) return { items, error: 'a card cannot link to itself' }
  if (op.action === 'link') {
    const kind = String(op.kind ?? '').trim(), inverse = WORK_LINKS[kind]
    if (!inverse) return { items, error: `kind is one of ${Object.keys(WORK_LINKS).join(', ')}` }
    const put = (i: WorkItem, l: WorkLink) => ({ ...i, updatedAt: op.at, by: op.by, links: [...i.links.filter(x => !(sameKey(x.key, l.key) && x.kind === l.kind)), l] })
    return { items: items.map(i => (i === have ? put(i, { key: to.key, kind }) : i === to ? put(i, { key: have.key, kind: inverse }) : i)), key: have.key }
  }
  if (op.action === 'unlink') {
    const drop = (i: WorkItem, k: string) => ({ ...i, updatedAt: op.at, by: op.by, links: i.links.filter(x => !sameKey(x.key, k)) })
    return { items: items.map(i => (i === have ? drop(i, to.key) : i === to ? drop(i, have.key) : i)), key: have.key }
  }
  return { items, error: `action "${String(op.action)}" is not one of add, update, link, unlink, remove, import` }
}
const jiraStatusOf = (category: string) => (category === 'done' ? '完成' : category === 'indeterminate' ? '進行中' : '待做')
/** What an import does to the list: a card named but absent is added; one there keeps what a person wrote (title, note,
 *  links, a status they set) and gets Jira's data in `source`; Jira done moves it to 完成 whoever set the status. */
function mergeJira(items: WorkItem[], key: string, issue: JiraIssue | 'gone', at: number, by: string): WorkItem[] {
  const have = workItem(items, key)
  if (issue === 'gone') {
    if (!have) return items
    const source: WorkSource = { ...(have.source ?? { status: '', category: '', type: '', summary: '', priority: null, updated: 0, parent: null, fetchedAt: at }), fetchedAt: at, gone: true }
    return items.map(i => (i === have ? { ...i, source, updatedAt: at, by } : i))
  }
  const source: WorkSource = { status: issue.status, category: issue.category, type: issue.type, summary: issue.summary, priority: issue.priority, updated: issue.updated, parent: issue.parent, fetchedAt: at }
  if (!have) return [...items, { key: issue.key, title: issue.summary.slice(0, WORK_TEXT_MAX.title!) || issue.key, status: jiraStatusOf(issue.category), waiting: null, parent: issue.parent, links: [], note: null, source, statusBy: 'jira', createdAt: at, updatedAt: at, by }]
  const next: WorkItem = { ...have, key: issue.key, source, updatedAt: at, by }
  if (issue.category === 'done' || have.statusBy !== 'user') { next.status = jiraStatusOf(issue.category); next.statusBy = 'jira' }
  if (next.status !== '等人') next.waiting = null
  if (!next.parent && issue.parent) next.parent = issue.parent
  return items.map(i => (i === have ? next : i))
}
const workParentsOf = (items: WorkItem[]) => { const p: Record<string, string> = {}; for (const i of items) if (i.parent) p[i.key] = i.parent; return p }
/** The issues of a Jira query not on the list yet (keys compared case-insensitively), in the query's order. */
function workInbox(issues: JiraIssue[], items: WorkItem[]): JiraIssue[] {
  const listed = new Set(items.map(i => i.key.toLowerCase()))
  return issues.filter(i => !listed.has(i.key.toLowerCase()))
}
let workState: { items: WorkItem[]; at: number } = { items: [], at: 0 }
let workBody = ''        // the file as last written, so an unchanged round writes nothing
let workSynced = ''      // the document as last written
let workNote = '還沒同步'
async function readWork($: EngineInterface): Promise<{ items: WorkItem[]; at: number }> {
  try {
    const raw = await $.fs.read(workFile())
    const parsed = JSON.parse(raw) as { items?: unknown; at?: unknown }
    return { items: Array.isArray(parsed.items) ? (parsed.items as WorkItem[]) : [], at: typeof parsed.at === 'number' ? parsed.at : 0 }
  } catch { return { items: [], at: 0 } }
}
/** The bridge's round for the list: posts from sessions, edits from the page (every other round: a query), imports. */
async function syncWork($: EngineInterface, withPage: boolean) {
  if (!workBody) { workState = await readWork($); workBody = JSON.stringify(workState); workParent = workParentsOf(workState.items) }
  const ops: { op: WorkOp; path?: string; doc?: StoredDoc }[] = []
  let posts: string[] = []
  try { posts = (await $.process.run(['ls', workPostDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(f => f.endsWith('.json')) } catch { /* none yet */ }
  for (const f of posts) { const path = `${workPostDir()}/${f}`; try { ops.push({ path, op: JSON.parse(await $.fs.read(path)) as WorkOp }) } catch { /* half-written; next round */ } }
  if (withPage) {
    for (const doc of docsIn(await adCall($, { action: 'query', url: OFFICE_URL, collection: WORK_EDITS, query: { where: [['state', '==', 'pending']], limit: 20 } }))) {
      const d = doc.data
      ops.push({ doc, op: { by: uiLang === 'en' ? 'you' : '你', at: typeof d.at === 'number' ? d.at : Date.now(), action: d.action as WorkOp['action'], ...(Array.isArray(d.keys) ? { keys: (d.keys as unknown[]).map(String) } : {}), ...(['key', 'title', 'status', 'waiting', 'parent', 'note', 'to', 'kind'] as const).reduce((o, k) => (typeof d[k] === 'string' ? { ...o, [k]: d[k] } : o), {}) } })
    }
  }
  if (!ops.length && workSynced) return
  let items = workState.items, changed = false
  for (const { op, path, doc } of ops.sort((a, b) => a.op.at - b.op.at)) {
    let error: string | undefined
    if (op.action === 'inbox') {
      // the work secretary's panel opened on the page: the Jira tickets of the office's query not on the list go to
      // work/inbox, once per request (nothing on a schedule); an office without Jira gets the reason instead
      const issues = cfg.jira ? await fetchJiraQuery($) : null
      const fresh = issues ? workInbox(issues, items) : []
      const inbox = issues
        ? { at: Date.now(), total: issues.length, issues: fresh.map(i => ({ key: i.key, summary: i.summary, status: i.status, category: i.category, type: i.type, parent: i.parent })) }
        : { at: Date.now(), total: 0, issues: [], error: cfg.jira ? jiraNote : '沒接 Jira' }
      if (!(await putDoc($, WORK, 'inbox', inbox))) report($, 'work inbox not written to the page')
      logEvent($, 'workInbox', { total: inbox.total, fresh: fresh.length, ...(inbox.error ? { error: inbox.error } : {}) })
    } else if (op.action === 'import') {
      const named = (op.keys ?? []).map(k => String(k).trim()).filter(k => WORK_KEY_RE.test(k))
      const keys = named.length ? named : items.filter(i => ISSUE_KEY_RE.test(i.key + ' ')).map(i => i.key)
      let got = 0
      for (const key of keys) {
        const issue = await fetchJiraIssue($, key)
        if (issue === null) { error = jiraNote; break }
        items = mergeJira(items, key, issue, op.at, op.by); got++
      }
      if (got) changed = true
      workNote = error ? `匯入失敗：${error}` : `${got} 張，${new Date().toLocaleTimeString('zh-TW', { hour12: false })} 匯入`
      logEvent($, 'workImport', { keys, got, by: op.by, ...(error ? { error } : {}) })
    } else {
      const r = applyWorkOp(items, op)
      error = r.error
      if (!error) { items = r.items; changed = true; logEvent($, 'work', { action: op.action, key: r.key ?? op.key ?? null, by: op.by, ...(op.status ? { status: op.status } : {}) }) }
      else logEvent($, 'workRefused', { action: op.action, key: op.key ?? null, by: op.by, error })
    }
    if (path) await $.process.run(['rm', '-f', path], { timeoutMs: 5000 })
    // an edit applied is deleted, so the collection does not grow with every click; a refused one stays, marked
    // failed with the reason, for a look by hand (the page does not read them back)
    if (doc && !error) await adCall($, { action: 'delete', url: OFFICE_URL, collection: WORK_EDITS, doc_id: String(doc.data.id), ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
    else if (doc) await adCall($, { action: 'update', url: OFFICE_URL, collection: WORK_EDITS, doc_id: String(doc.data.id), data: { state: 'failed', error }, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
  }
  if (changed) {
    workState = { items, at: Date.now() }
    workBody = JSON.stringify(workState)
    workParent = workParentsOf(items)
    await $.process.run(['mkdir', '-p', workDir()], { timeoutMs: 5000 }).catch(() => {})
    await $.fs.write(workFile(), workBody)
  }
  if (workBody !== workSynced) {
    if (await putDoc($, WORK, 'list', { ...workState, jiraSite: cfg.jira?.site ?? null })) workSynced = workBody
    else report($, 'work list not written to the page')
  }
}
const WORK_CONTEXT = (n: number) => `# Work list (Session Office)\nThe office's work list has ${n} item${n === 1 ? '' : 's'}: what the user works on (tickets, or items of their own), each with a status, a parent, links to other items and a note. Read it with the \`work\` tool (action \`list\`) before answering what the user has on hand, the state of a ticket or how tickets relate; add what you start on with \`work add\`, and keep its status and note current as you go. The page shows this list, so the user reads it there.`
const workText = (items: WorkItem[], site: string | null) => {
  if (!items.length) return 'The work list is empty. Add what the user works on with `work add` (key: a ticket key or a short name, and a title).'
  const link = (l: WorkLink) => `${l.kind} ${l.key}`
  const lines = items.map(i => `${i.key} [${i.status}${i.status === '等人' && i.waiting ? `：${i.waiting}` : ''}] ${i.title}${i.parent ? ` · ↳ ${i.parent}` : ''}${i.links.length ? ` · ${i.links.map(link).join('、')}` : ''}${i.source ? ` · Jira: ${i.source.gone ? 'read failed' : i.source.status}${i.source.type ? ` (${i.source.type})` : ''}` : ''}${i.note ? `\n  ${i.note.replace(/\n/g, '\n  ')}` : ''}`)
  return `Work list (${items.length})${site ? `, tickets at ${site}/browse/<key>` : ''}:\n${lines.join('\n')}`
}

// The headings follow the page's 中 / EN switch (prefs/lang, copied to lang.json by the bridge), and `language` in
// config.json ("zh-TW" by default, or "en") until the page has been opened; the page reads both.
let uiLang: 'zh' | 'en' = 'zh'
const langPath = () => `${officeDir}/lang.json`
async function readUiLang($: EngineInterface): Promise<'zh' | 'en'> {
  try { const l = JSON.parse(await $.fs.read(langPath())).lang; if (l === 'zh' || l === 'en') return l } catch { /* page not opened yet */ }
  return cfg.language === 'en' ? 'en' : 'zh'
}
// rides along with every prompt: one line, and a reply in the wrong language is what the user sees first
// (2026-12-11: the page was in Chinese, and progress lines between tool calls came out in English)
const LANG_CONTEXT = () => uiLang === 'en'
  ? "# Reply language (Session Office)\nThe user's Session Office page is in English: write every word they see in English (the reply, progress lines between tool calls, what you relay from tools, skills or other sessions), whatever language those came in. The page's 中 / EN switch decides this, over any other language rule."
  : "# Reply language (Session Office)\nThe user's Session Office page is in Chinese: write every word they see in Traditional Chinese (the reply, progress lines between tool calls, what you relay from tools, skills or other sessions), whatever language those came in, this context included. The page's 中 / EN switch decides this, over any other language rule."
const DECIDE_HEADING = () => (uiLang === 'en' ? 'Decisions for you' : '要你決定')
const TODO_HEADING = () => (uiLang === 'en' ? 'To-dos' : '待處理')
// A message from another session comes in as `<cross-session-message from-name="…">`.
// The session the person gave the work to reports to them; a teammate it
// messages (or one that comes on its own) answers that session instead.
const TEAMMATE_RE = /<cross-session-message\b[^>]*\bfrom-name="([^"]*)"[^>]*>\s*([\s\S]*)/
const teammateOf = (text: string) => { const m = TEAMMATE_RE.exec(text ?? ''); return m?.[1] ? { name: m[1], body: m[2] ?? '' } : null }
const RELAY_CONTEXT = (name: string) => `# Who you answer to (Session Office)\nThis message is from the teammate session "${name}", not from the user. Do what it asks, then send your answer back to "${name}" with SendMessage. The text you end this turn with is not shown to the user as a report, so it should not be the only place the answer lives. Add a \`## ${DECIDE_HEADING()}\` section only for what the user must approve in person in this session (opening, closing or merging an MR, a destructive step, spending money, a permission); that is the only thing that calls the user over.`
// The user's answer to an item a lead marked "→ <member>", which the page passes straight to that member: the user's own
// words (their approval for exactly that item), but the member reports what came of it to its lead, who speaks to the user
const ROUTED_RE = /^(?:我在「(.+?)」那桌回覆了要你執行的這題|I answered this item for you to carry out, at "(.+?)")/
const routedFrom = (text: string) => { const m = ROUTED_RE.exec(text ?? ''); return m ? (m[1] ?? m[2] ?? null) : null }
const ROUTED_CONTEXT = (lead: string) => `# Who you answer to (Session Office)\nThis is the user's own answer, given at "${lead}"'s desk and passed straight to you: it is the user's word for exactly the item it answers. Carry it out, then report what came of it to "${lead}" with SendMessage; the user follows the project through "${lead}", so the text you end this turn with is not shown to them as a report.`
const COMMANDER_CONTEXT = (name: string) => `# Who you answer to (Session Office)\nThis is a reply from "${name}", a teammate you sent work to on the user's behalf. You report to the user: put the teammates' answers together for them, and say who you are still waiting on, if anyone.`
// A lead's member reporting back: the lead speaks to the user, so the reply is the report to them (never RELAY_CONTEXT's
// "answer the teammate"), with what is still out read from the task list, so reports coming in one by one add up
const LEAD_REPORT_CONTEXT = (name: string, out: string) => `# Who you answer to (Session Office)\nThis is a report from "${name}", a member of your team. You speak to the user: your reply is what they read. Open with what ${name} reported (its key figures), then the state of the work still out, from the list below: who has reported and what, and who you are still waiting on and for what. Answer ${name} only if the report asks you something.${out ? `\n\n${out}` : ''}`
// a member's report that comes in while the lead and the user are talking: the lead's reply says so first, so the user
// does not take it for the lead walking off halfway (2026-12-07)
let userSpokeAt = 0
const USER_TALK_MS = 30 * 60_000
const MID_TALK_NOTE = (name: string) => `You and the user were in the middle of something when this came in. Open your reply with one line that this is ${name}'s update, that what you and the user were on still stands (name it), and what you will do about it next, so the user does not read this turn as you leaving the conversation.`
const reportedSince = new Map<string, number>()   // members who reported to this lead since the user last spoke to it
async function teamMember($: EngineInterface, me: Desk, name: string, items: Task[]): Promise<boolean> {
  if (items.some(t => t.owner === name)) return true
  try {
    for (const f of (await $.process.run(['ls', deskDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(f => f.endsWith('.json'))) {
      const d = JSON.parse(await $.fs.read(`${deskDir()}/${f}`)) as Partial<Desk>
      if (d.role === 'member' && (d.title === name || d.label === name) && (d.lead === me.title || d.lead === me.label)) return true
    }
  } catch { /* no desks */ }
  return false
}
function workOut(items: Task[], from: string): string {
  const open = items.filter(t => t.owner && t.status !== '完成')
  const owners = [...new Set([...open.map(t => t.owner as string), ...reportedSince.keys()])]
  if (!owners.length) return ''
  const lines = owners.map(o => {
    const mine = open.filter(t => t.owner === o).map(t => `#${t.no} [${t.status}] ${t.title}${t.status === '卡住' ? ` (stuck: ${t.reason ?? '?'}, waiting on ${t.waiting ?? '?'})` : ''}`)
    const note = o === from ? ' — this report' : reportedSince.has(o) ? ' — reported earlier, since the user last spoke to you' : mine.some(t => /進行中|卡住|待派/.test(t)) ? ' — still waiting' : ''
    return `- ${o}${note}: ${mine.join('; ') || 'no open task'}`
  })
  return `# Work out (Session Office): open tasks by member, from the task list\n${lines.join('\n')}`
}
const TODO_AT_COMPUTER = () => (uiLang === 'en' ? '[you, at the computer]' : '〔等你・電腦〕')
const TODO_DONE = () => (uiLang === 'en' ? '✓ done: ' : '✓ 做完：')
const TODO_REST = (n: string) => (uiLang === 'en' ? `${n} more unchanged` : `其餘 ${n} 條沒變`)
// The to-do list lives in a file per desk, not in the replies (2026-12-03): rewriting the whole list in every reply made
// it only grow, and listing changes alone must not let an item vanish. So an item leaves the file only with a done or
// dropped line in the same reply, and the reply's count of unchanged items is checked against the file at turn end.
const todoPath = (id: string) => `${officeDir}/todos/${id}.md`
// a desk's to-do files once it has had no desk for a week: no file of its own touched in 7 days and no desks/<id>.json
// (2026-12-15: 15 desks long closed still had their files, 139 in all). A session resumed after that starts a new list.
const TODO_PRUNE_SH = 't="$1"; d="$2"; for f in "$t"/*; do [ -f "$f" ] || continue; b=$(basename "$f"); id=${b%%.*}; [ -f "$d/$id.json" ] && continue; [ -n "$(find "$t" -name "$id.*" -mtime -7 | head -1)" ] && continue; rm -f "$f"; done'
const todoSnapPath = (id: string) => `${officeDir}/todos/${id}.before.json`   // the file when the running turn's prompt came in
const todoDriftPath = (id: string) => `${officeDir}/todos/${id}.drift.txt`    // what to tell the desk at its next prompt
// ---- files a reply sends the user to. They read replies on the page, often on a phone, and in the container edition
// their computer cannot see the session's files at all (2026-12-12: 7 of 66 replies pointed to a handoff .md or a file
// in ~/Downloads, one said the text was on the clipboard). A file they asked for goes in the outbox, which is allowed.
const localFilesPath = (id: string) => `${officeDir}/todos/${id}.files.txt`
const tilde = (p: string) => home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p
const LOCAL_FILE_RE = /(?<![\w./~-])(?:~|\/Users\/[^/\s`'"]+|\/home\/[^/\s`'"]+|\/work|\/private\/tmp|\/tmp|\/var\/folders)\/[^\s`'"()<>，。、；：「」）]*?\.(?:md|html?|xlsx?|csv|tsv|pdf|png|jpe?g|gif|txt|docx?|pptx?|patch|diff|zip)(?![\w.])/gi
function localFilesIn(answer: string, allowed: string[]): string[] {
  const found = new Set<string>()
  for (const m of answer.matchAll(LOCAL_FILE_RE)) {
    const p = m[0]
    if (allowed.some(a => a && (p === a || p.startsWith(a + '/')))) continue
    // agent settings, rules and memory are talked about, not handed over; the office's handoff files are handed over
    if (/\/\.claude\//.test(p) && !/\/\.claude\/office\/handoffs\//.test(p)) continue
    if (/(?:^|\/)(?:CLAUDE|AGENTS|GEMINI|SKILL|MEMORY)\.md$/i.test(p)) continue
    found.add(p)
  }
  return [...found]
}
const LOCAL_FILE_CONTEXT = (paths: string[]) => `# Files in your last reply (Session Office)\nYour last reply sent the user to ${paths.length > 1 ? 'files' : 'a file'} on this computer: ${paths.slice(0, 5).map(p => `\`${p}\``).join(', ')}. They read replies on the page, often on a phone, and may not be at this computer, or cannot see its files at all (the container edition). In this reply, give them what they need from it (the rows, the numbers, the conclusion), or the link to an Artifact you publish for a long document. A file they asked for goes in ${outboxShown}; if that is what it was, move it there and say so in a line.`
// items the user ticked as done on the page (a list of item lines), copied from the desk's document by the bridge (2026-12-08:
// "待處理要怎麼讓 agent 知道其實已經處理了，或是我處理好了")
const todoMarksPath = (id: string) => `${officeDir}/todos/${id}.marks.json`
const marksWritten: Record<string, string> = {}
async function todoMarked($: EngineInterface, id: string, held: string[]): Promise<string[]> {
  // a list: a map field would be merged on update, so an item un-ticked on the page never left it
  let marks: unknown = []
  try { marks = JSON.parse(await $.fs.read(todoMarksPath(id))) } catch { return [] }
  const keys = new Set((Array.isArray(marks) ? marks : []).filter((k): k is string => typeof k === 'string').map(k => k.trim()))
  return held.filter(l => keys.has(l.trim()))
}
// reports in a row, while the person was away, read as a pile: each retold the last one's waits and kept a figure a
// later one overturned (2026-12-21: four lead reports in ten minutes, "fix 6" then "fix 5"). The page shows the newest in
// full and folds the unread ones before it, so the newest is asked to stand in for them
const unreadPath = (id: string) => `${officeDir}/unread/${id}.json`
const unreadWritten: Record<string, string> = {}
let unreadDirMade = false
const clockAt = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const UNREAD_CONTEXT = (items: Array<{ at: number }>) => `# Reports the user has not read (Session Office)\nThe user has not opened your last ${items.length === 1 ? 'report' : `${items.length} reports`} yet (${items.map(h => clockAt(h.at)).join(', ')}). The page shows only your newest report in full and folds those away, so this one must stand in for them: the user reads it alone. Write it whole, as one report of where things stand now, even when little changed this turn: every result that still matters, every wait, every question still unanswered in \`## ${DECIDE_HEADING()}\` with its options. Give the current state, not an earlier figure and what changed it; leave out what a later finding overturned; say each thing once. Never point back to an earlier report ("same as the last one", "see above", 同上一則, 見上一則): a reply that does is sent back to be written whole. Do not retell them one by one.`
async function readUnread($: EngineInterface, id: string): Promise<Array<{ at: number }>> {
  try { const v = JSON.parse(await $.fs.read(unreadPath(id))); return Array.isArray(v) ? v.filter(h => h && typeof h.at === 'number') : [] } catch { return [] }
}
const TODO_MARKED_CONTEXT = (items: string[]) => `# Marked done by the user (Session Office)\nThe user ticked these to-dos as done on the page:\n${items.join('\n')}\nTake their word for it: remove them from the file and list each in this reply's \`## ${TODO_HEADING()}\` as \`${TODO_DONE()}<item>\`, whatever else the reply is about.`
// the snapshot of the running turn: in memory, or in its file after a reload; null when no turn of the person's is checked
async function todoSnapshot($: EngineInterface, id: string): Promise<string[] | null> {
  if (todoBefore !== null) return todoBefore
  const saved = await $.fs.read(todoSnapPath(id)).catch(() => '')
  try { const v = JSON.parse(saved); return Array.isArray(v) ? v : null } catch { return null }
}
async function todoSettle($: EngineInterface, id: string, next: string[] | null) {
  todoBefore = next
  await $.fs.write(todoSnapPath(id), next === null ? '' : JSON.stringify(next)).catch(() => {})
}
const TODO_LINE_RE = /^\s*[-*]\s*(〔[^〕]+〕|\[[^\]]+\])\s*(.*)$/
// an item is matched on its words with spaces and punctuation left out: whole (its state appended after its opening
// words still starts with them), else by the longest shared opening of at least TODO_MATCH_MIN characters, each line
// used once. A fixed-length key made two items that open alike one item, so deleting either went unnoticed, and a
// reply that shortened an item ("…次數，以及…" for "…次數、各桌…") no longer matched it.
const TODO_MATCH_MIN = 12
const todoNorm = (line: string) => (TODO_LINE_RE.exec(line)?.[2] ?? '').replace(/[\s*`，、,。.：:；;（）()「」"'→\-]/g, '')
const todoKeys = (line: string) => [...new Set((TODO_LINE_RE.exec(line)?.[2] ?? '').match(ISSUE_KEY_RE) ?? [])]
const sharedOpening = (a: string, b: string) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i }
// pairs each of `from` with one of `to`; returns the indexes of `from` left without one
function todoUnmatched(from: string[], to: string[]): number[] {
  const f = from.map(todoNorm), t = to.map(todoNorm), usedF = new Set<number>(), usedT = new Set<number>()
  f.forEach((a, i) => { const j = t.findIndex((b, k) => !usedT.has(k) && a && (b === a || b.startsWith(a) || a.startsWith(b))); if (j >= 0) { usedF.add(i); usedT.add(j) } })
  const pairs: [number, number, number][] = []
  f.forEach((a, i) => { if (!usedF.has(i)) t.forEach((b, k) => { if (!usedT.has(k)) { const n = sharedOpening(a, b); if (n >= Math.min(TODO_MATCH_MIN, a.length, b.length) && n > 0) pairs.push([n, i, k]) } }) })
  for (const [, i, k] of pairs.sort((x, y) => y[0] - x[0])) if (!usedF.has(i) && !usedT.has(k)) { usedF.add(i); usedT.add(k) }
  // last, an issue key (ABC-123) that one line on each side still unpaired holds: a reply that reworded an item's
  // opening but kept its key is the same item (2026-12-15: 「PROJ-40：已上…」 for 「PROJ-40 單號撞號空轉：…」, 9 drifts in a day)
  // Only a key that names one item on each side: with two items of one key, the key does not tell which is which.
  const keyF = from.map(todoKeys), keyT = to.map(todoKeys)
  keyF.forEach((keys, i) => {
    for (const key of keys) {
      if (usedF.has(i) || keyF.filter(x => x.includes(key)).length !== 1) continue
      const ts = keyT.flatMap((x, n) => (x.includes(key) ? [n] : []))
      if (ts.length === 1 && !usedT.has(ts[0]!)) { usedF.add(i); usedT.add(ts[0]!) }
    }
  })
  return f.map((_, i) => i).filter(i => !usedF.has(i))
}
const todoItems = (text: string) => text.split('\n').filter(l => TODO_LINE_RE.test(l))
function todoCheck(before: string[], after: string[], reply: string, file: string, lead = false): string {
  // the list's own label at a line start, not the word inside a sentence or an item ("待處理改版" in a reply with no list)
  const heads = [...reply.matchAll(/^[ \t]*(?:#{1,4}[ \t]*)?\**[ \t]*(?:待處理|To-?dos?\b)/gim)]
  const at = heads.length ? heads[heads.length - 1]!.index! : -1
  const section = at >= 0 ? reply.slice(at) : ''
  const gone = todoUnmatched(before, after).map(i => before[i] ?? "")
  const closed = section.split('\n').filter(l => /✓|〔不做〕|\[not doing\]/.test(l)).length
  const notes: string[] = []
  if (gone.length > closed) notes.push(`These left ${file} without a \`${TODO_DONE()}\` or \`${TODO_TAG('no')}\` line in your reply: ${gone.map(l => l.trim()).join(' / ')}. Put back the ones not done, and in this reply mark each of the others done or dropped (with why).`)
  if (section) {
    const shown = todoItems(section).filter(l => !/✓|〔不做〕|\[not doing\]/.test(l))
    const listed = shown.length - todoUnmatched(shown, after).length
    const rest = /(?:其餘|共)\s*(\d+)\s*條|(\d+)\s*more\b/i.exec(section)
    const n = rest ? Number(rest[1] ?? rest[2]) : 0
    if (!after.length && todoItems(section).some(l => !/✓|〔不做〕|\[not doing\]/.test(l))) notes.push(`Your reply lists to-dos but ${file} has none: write them into the file.`)
    else if (n !== after.length - listed) notes.push(`Your reply says ${n} unchanged, but ${file} has ${after.length} items and the reply listed ${listed} of them, so ${after.length - listed} are unchanged. Make the file and the reply agree.`)
  }
  // a lead's own work is the team's, on the task list: kept as items too, its file only grew (2026-12-04: a lead's
  // list reached 15, most of them each task's progress, and going over it with the user did not bring it down)
  const mine = lead ? after.filter(l => l.includes(TODO_TAG('me'))) : []
  if (mine.length) notes.push(`As lead, ${file} holds only what the user must do (${TODO_TAG('you')}, ${TODO_AT_COMPUTER()}). The team's work and how far it got belong on the task list: for each of these, add or update its task with the office \`task\` tool (卡住, with who it waits on, when it waits on someone), take it out of the file, and mark it in this reply as \`${TODO_TAG('no')}<item>: 改記在任務 #N\`: ${mine.map(l => l.trim()).join(' / ')}`)
  return notes.length ? `# Your to-do file and your last reply disagree (Session Office)\n${notes.join('\n')}` : ''
}
const TODO_TAG = (k: 'you' | 'me' | 'no') => (uiLang === 'en' ? { you: '[you]', me: '[me]', no: '[not doing]' }[k] : { you: '〔等你〕', me: '〔我〕', no: '〔不做〕' }[k])
const REPORT_FORMAT = (todoFile: string) => `# Report format (Session Office)\nReport once the work is all in. While your own background command or subagent still runs, the turn is not a report: end it with one line saying what you are waiting for, with no \`## ${DECIDE_HEADING()}\` and no to-do list, and write the one report when it is back. Ask earlier only a question the remaining work cannot go on without, and answer what the user just asked you now. When a reply has a choice the user must make now (between options: what to do, which way to go, an approval), collect all of them in a final section headed exactly \`## ${DECIDE_HEADING()}\`. A plain question asking for a fact or the state of things (which model, where it fails) is not a choice: ask it in the last sentence of the body and keep it out of this section; sources and links are not either: put them in the body next to what they back, never as a list at the end of the reply. The section is a numbered list (\`1.\` \`2.\` \`3.\`, never \`-\` bullets), one item per number: the question alone on the numbered line, then each option on its own indented sub-bullet labelled (a) (b) (c), with your recommendation marked by （建議） at the end of that option rather than as a separate sentence; at most 5 items, so the user can answer by number with a letter or free text ("1. a 2. <a sentence>"). Only the numbered items need a reply; anything the user must do but cannot answer yet (waiting on a review or someone else) stays out of this section, as a to-do the user need not reply to. Something the user must do in person at the computer (run a command in a terminal, store a keychain entry, press a trust or permission prompt, paste into a file) is not a question either: list it as a to-do tagged ${TODO_AT_COMPUTER()}, so on a phone it is told apart from what they can answer anywhere. The user reads replies on this page, often on a phone and away from this computer, and in the container edition their computer cannot see your files at all. So unless they asked for a file, never send them to one (a report, a table, a draft): put what they need in the reply itself (the rows that matter, the numbers, the conclusion), and a document too long for a reply, publish as an Artifact and give its link. A file they asked for, or must use at the computer (an attachment to send), goes in ${outbox}${tilde(outbox) === outboxShown ? '' : ` (their computer sees it as ${outboxShown})`}: create the folder if it is missing, name the file to them by ${outboxShown}, and list it as a ${TODO_AT_COMPUTER()} to-do. Never put text on the clipboard: what they are to paste goes in a code block, which the page gives a copy button. An item the user skips is still open: list it again at the next wrap-up, do not chase it. When a reply wraps up a piece of work, put the to-do changes under a heading exactly \`## ${TODO_HEADING()}\`, after the rest of the reply and before \`## ${DECIDE_HEADING()}\` when there is one (not numbered; nothing in them needs a reply). The full list lives in ${todoFile}, one \`- \` line per item, tagged by who acts: ${TODO_TAG('you')} the user, but not answerable now; ${TODO_AT_COMPUTER()} the user, in person at the computer, saying why you cannot do it yourself; ${TODO_TAG('me')} you, saying what it waits for (what you can do now, do before wrapping up). Before you list an item still open whose state you can look up (an MR merged, a ticket's status, a job or a branch there), look it up; if it is done, by the user or anyone else, it is done: list it as \`${TODO_DONE()}<item>\`. Only these tags; ${TODO_TAG('no')} is never kept in the file. Bring the file up to date at each wrap-up (when an item's state changes, keep its opening words and add the new state after them: the file is matched on them), and in the reply list only what changed: a new item, one whose state changed, \`${TODO_DONE()}<item>\` for one done, \`${TODO_TAG('no')}<item>: <why>\` for one dropped; then one line ${TODO_REST('N')}, N being the items left in the file that the reply did not list. An item leaves the file only with such a done or dropped line in that reply. Keep out of the file and the reply: a standing rule or condition; what the user already answered under \`## ${DECIDE_HEADING()}\` (do not repeat their choice as ${TODO_TAG('no')}); a wait on someone outside the team (a reply, a review) after the reply that first lists it, saying who will report back (it stays in the file). With nothing in the file and nothing changed, say so in one line. Do not leave such questions in the conclusion or the details, and put nothing after this section. Leave the heading out when there is nothing to decide. The Session Office page finds these headings to show the to-dos and the decisions as blocks of their own.`

// Codex: every Codex call logs the account's limits in its rollout file
// (~/.codex/sessions/**/rollout-*.jsonl, a token_count event). The bridge
// publishes the latest one as meta/codex for the Codex coworker on the page.
// A rollout file written in the last two minutes means Codex is running (`working`).
const CODEX_EVERY = 12                      // every 12th tick: 1 minute
const CODEX_ACTIVE = `find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -mtime -120s 2>/dev/null | head -1`
const CODEX_LATEST = `for f in $(ls -t $(find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -mtime -8 2>/dev/null) 2>/dev/null | head -5); do l=$(grep '"rate_limits"' "$f" | tail -1); [ -n "$l" ] && { printf '%s' "$l"; exit 0; }; done`
let codexLast = '', codexLimits: Record<string, unknown> | null = null

// every other tick for `working`; the limits only on `full` ticks or when `working` flips
async function syncCodex($: EngineInterface, full: boolean) {
  if (cfg.codex === false) return
  try {
    const active = await $.process.run(['sh', '-c', CODEX_ACTIVE], { timeoutMs: 10_000 })
    const working = !!active.stdout.trim()
    if (full || !codexLimits || working !== (JSON.parse(codexLast || '{}').working ?? false)) {
      const ran = await $.process.run(['sh', '-c', CODEX_LATEST], { timeoutMs: 10_000 })
      const line = ran.stdout.trim() ? JSON.parse(ran.stdout) as { timestamp?: string; payload?: { rate_limits?: Record<string, any> } } : null
      const rl = line?.payload?.rate_limits
      const win = (w: any) => w && typeof w.used_percent === 'number' ? { usedPercent: w.used_percent, windowMinutes: w.window_minutes ?? null, resetsAt: typeof w.resets_at === 'number' ? w.resets_at * 1000 : null } : null
      if (rl) codexLimits = { primary: win(rl.primary), secondary: win(rl.secondary), at: Date.parse(line?.timestamp ?? '') || null }
    }
    if (!codexLimits) return
    const data = { ...codexLimits, working }
    const key = JSON.stringify(data)
    if (key === codexLast) return
    if (await putMeta($, 'codex', { ...data, fetchedAt: Date.now() })) codexLast = key
  } catch (error) {
    report($, `Codex: ${String(error).slice(0, 200)}`)
  }
}

// Questions for Codex from the page: the page writes a `codexAsks` document
// ({ q, cwd, thread }), the bridge runs `codex exec` read-only in that folder in
// the background (`resume <thread>` for a follow-up) and writes the answer back.
// One question at a time; 停止 on the page sets `cancel` and the bridge kills it.
const CODEX_ASKS = 'codexAsks'
const CODEX_ASK_MS = 600_000                   // process.run allows at most 10 minutes
const CODEX_ASK_KEEP_MS = 3 * 86_400_000
const codexAskDir = () => `${officeDir}/codex`
let codexAsk: { id: string; pidFile: string } | null = null
async function serveCodexAsks($: EngineInterface) {
  if (cfg.codex === false) return
  const found = docsIn(await adCall($, { action: 'query', url: OFFICE_URL, collection: CODEX_ASKS, query: { where: [['status', 'in', ['pending', 'running']]], limit: 20 } }))
  const put = (doc: StoredDoc, data: Record<string, unknown>) =>
    adCall($, { action: 'update', url: OFFICE_URL, collection: CODEX_ASKS, doc_id: String(doc.data.id), data, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
  for (const doc of found) {
    const id = String(doc.data.id)
    if (doc.data.status !== 'running') continue
    if (codexAsk?.id === id) {
      if (doc.data.cancel === true) await $.process.run(['sh', '-c', `kill -TERM $(cat ${shellQuote(codexAsk.pidFile)}) 2>/dev/null`], { timeoutMs: 5000 }).catch(() => {})
    } else {
      // running before the mod reloaded: its process is no longer ours to wait for
      await put(doc, { status: 'failed', error: '橋接重新載入，這題中斷了，請再問一次', doneAt: Date.now() })
    }
  }
  if (codexAsk) return
  const next = found.filter(d => d.data.status === 'pending').sort((a, b) => Number(a.data.at ?? 0) - Number(b.data.at ?? 0))[0]
  if (!next) return
  const id = String(next.data.id)
  const q = typeof next.data.q === 'string' ? next.data.q.trim() : ''
  const cwd = (typeof next.data.cwd === 'string' ? next.data.cwd.trim() : '').replace(/^~(?=\/|$)/, home) || home
  const thread = typeof next.data.thread === 'string' && /^[\w-]{8,64}$/.test(next.data.thread) ? next.data.thread : null
  const mounts = await mounted($)
  if (q && !inMounts(cwd, mounts)) { await put(next, { status: 'failed', error: notMountedError(cwd, mounts!), doneAt: Date.now() }); return }
  let isDir = false
  try { isDir = (await $.fs.stat(cwd)).kind === 'dir' } catch { isDir = false }
  if (!q || !isDir) { await put(next, { status: 'failed', error: q ? `資料夾不存在：${cwd}` : '問題是空的', doneAt: Date.now() }); return }
  if (!wroteOk(await put(next, { status: 'running', startedAt: Date.now() }))) return
  await $.process.run(['mkdir', '-p', codexAskDir()])
  const base = `${codexAskDir()}/${id}`, pidFile = `${base}.pid`, outFile = `${base}.txt`
  const prompt = `${q}\n\n（從 Session Office 頁面問的：唯讀模式，只查不改檔；請用繁體中文回答。）`
  const args = [...(thread ? ['resume', thread] : []), '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', '-o', outFile, prompt]
  codexAsk = { id, pidFile }
  void (async () => {
    let data: Record<string, unknown>
    try {
      const ran = await $.process.run(['sh', '-c', `echo $$ > ${shellQuote(pidFile)}; exec codex exec "$@" < /dev/null`, 'sh', ...args], { cwd, timeoutMs: CODEX_ASK_MS })
      const answer = (await $.fs.read(outFile).catch(() => '')).trim()
      const started = /"thread_id"\s*:\s*"([\w-]+)"/.exec(ran.stdout)?.[1] ?? thread
      data = answer
        ? { status: 'done', answer: clipReport(answer), thread: started, doneAt: Date.now() }
        : { status: 'failed', error: (ran.stderr.trim().split('\n').filter(l => !/rmcp::transport/.test(l)).slice(-3).join('\n') || `codex exit ${ran.exitCode}`).slice(0, 500), doneAt: Date.now() }
    } catch (error) {
      data = { status: 'failed', error: String(error).slice(0, 500), doneAt: Date.now() }
    }
    try {
      const cur = docsIn(await adCall($, { action: 'get', url: OFFICE_URL, collection: CODEX_ASKS, doc_id: id }))[0]
      if (cur?.data.cancel === true && data.status === 'failed') data = { status: 'cancelled', doneAt: Date.now() }
      if (cur) await put(cur, data)
    } catch (error) {
      report($, `Codex ask ${id}: ${String(error).slice(0, 200)}`)
    } finally {
      await $.process.run(['rm', '-f', pidFile, outFile]).catch(() => {})
      codexAsk = null
    }
  })()
}
// answered questions older than three days leave the page's list
async function pruneCodexAsks($: EngineInterface) {
  const old = docsIn(await adCall($, { action: 'query', url: OFFICE_URL, collection: CODEX_ASKS, query: { where: [['at', '<', Date.now() - CODEX_ASK_KEEP_MS]], limit: 50 } }))
  for (const doc of old) await adCall($, { action: 'delete', url: OFFICE_URL, collection: CODEX_ASKS, doc_id: String(doc.data.id), ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
}

// Usage history for the usage analyst on the page: the account's 5-hour and weekly
// readings, taken the way the page's accountLimits does (per kind the latest window,
// in it the latest turn), one sample a minute when it moved, kept 8 days in the store;
// older than 6 hours they thin to one per 30 minutes. Published as meta/usage.
type UsageSample = { t: number; f: number | null; fe: number | null; w: number | null; we: number | null }
let usageHistory: UsageSample[] | null = null
// Until 2026-12-01 a reload stamped an idle desk's old reading as new, and the history took it in: a reading lower than
// one already seen in the same window (usage only grows in a window) is such a stale one. Run once on each history;
// a field found stale goes null, a sample with both gone goes. Logged, with the counts, as usage-clean.
let usageCleanCounts = { five: 0, week: 0, dropped: 0 }
function cleanUsageHistory(samples: UsageSample[]): UsageSample[] {
  const maxF = new Map<number | null, number>(), maxW = new Map<number | null, number>()
  let five = 0, week = 0, dropped = 0
  const out: UsageSample[] = []
  for (const x of samples) {
    const y = { ...x }
    if (y.f !== null) { const m = maxF.get(y.fe); if (m !== undefined && y.f < m) { y.f = null; five++ } else maxF.set(y.fe, y.f) }
    if (y.w !== null) { const m = maxW.get(y.we); if (m !== undefined && y.w < m) { y.w = null; week++ } else maxW.set(y.we, y.w) }
    if (y.f === null && y.w === null) { dropped++; continue }
    out.push(y)
  }
  usageCleanCounts = { five, week, dropped }
  return out
}
let usageLast = ''
async function recordUsage($: EngineInterface, files: Map<string, Desk>) {
  try {
    if (!usageHistory) {
      usageHistory = ((await $.store.get(storeKey('usageHistory'))) as UsageSample[] | undefined) ?? []
      if (!(await $.store.get(storeKey('usageHistoryCleaned1')))) {
        usageHistory = cleanUsageHistory(usageHistory)
        await $.store.set(storeKey('usageHistory'), usageHistory)
        await $.store.set(storeKey('usageHistoryCleaned1'), Date.now())
        if (await putMeta($, 'usage', { samples: usageHistory, at: Date.now() })) usageLast = JSON.stringify(usageHistory)
        logEvent($, 'usage-clean', { ...usageCleanCounts, kept: usageHistory.length })
      }
    }
    const byKind = new Map<string, { pct: number; win: number; at: number }>()
    for (const d of files.values()) for (const l of d.limits ?? []) {
      const win = l.resetsAt ? Date.parse(l.resetsAt) || 0 : 0, at = d.limitsAt ?? 0, cur = byKind.get(l.kind)
      if (!cur || win > cur.win || (win === cur.win && at > cur.at)) byKind.set(l.kind, { pct: l.percentUsed, win, at })
    }
    const now = Date.now()
    const pick = (re: RegExp) => [...byKind.entries()].find(([k]) => re.test(k) && !/opus|sonnet/i.test(k))?.[1]
    const read = (r?: { pct: number; win: number }) => r ? { p: r.win && r.win <= now ? 0 : Math.round(r.pct * 10) / 10, e: r.win || null } : { p: null, e: null }
    const five = read(pick(/five_hour/)), week = read(pick(/seven_day/))
    if (five.p === null && week.p === null) return
    const sample: UsageSample = { t: now, f: five.p, fe: five.e, w: week.p, we: week.e }
    const prev = usageHistory[usageHistory.length - 1]
    const moved = !prev || prev.f !== sample.f || prev.w !== sample.w || prev.fe !== sample.fe || prev.we !== sample.we
    if (!moved && prev && now - prev.t < 5 * 60_000) return
    usageHistory.push(sample)
    const thinned: UsageSample[] = []
    for (const x of usageHistory) {
      if (now - x.t > 8 * 86_400_000) continue
      const last = thinned[thinned.length - 1]
      if (last && now - x.t > 6 * 3_600_000 && x.t - last.t < 30 * 60_000) continue
      thinned.push(x)
    }
    usageHistory = thinned
    await $.store.set(storeKey('usageHistory'), usageHistory)
    const key = JSON.stringify(usageHistory)
    if (key !== usageLast && await putMeta($, 'usage', { samples: usageHistory, at: now })) usageLast = key
  } catch (error) {
    report($, `usage history: ${String(error).slice(0, 200)}`)
  }
}

// Seats: the bridge hands each session a fixed seat number (lowest free one),
// kept across bridge restarts in the store, so a dog never changes desk while
// others come and go. The number rides on the desk document as `seat`.
let seats: Record<string, number> | null = null
let seatsWritten = ''
async function assignSeats($: EngineInterface, liveIds: string[], keep: Set<string> = new Set()) {
  if (!seats) seats = ((await $.store.get(storeKey('seats'))) as Record<string, number> | undefined) ?? {}
  let changed = false
  for (const id of Object.keys(seats)) if (!liveIds.includes(id) && !keep.has(id)) { delete seats[id]; changed = true }
  const taken = new Set(Object.values(seats))
  for (const id of liveIds) {
    if (seats[id]) continue
    let n = 1
    while (taken.has(n)) n++
    seats[id] = n; taken.add(n); changed = true
  }
  if (changed) await $.store.set(storeKey('seats'), seats)
  return seats
}

// ps's etime, [[dd-]hh:]mm:ss, in ms
const etimeMs = (t: string) => {
  const m = t.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/)
  return m ? (((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 60 + +m[3]) * 60 + +m[4]) * 1000 : null
}
// A pid is the desk's only if that process started before the desk did: after a container restart (or a reboot) the
// numbers start over, and a desk of a session that is long gone got its pid back on some other process or thread, so it stayed
// on the page as alive and an /exit from the page would have ended that other process (2026-12-24: three setup helpers).
const processAlive = async ($: EngineInterface, pid: number, startedAt?: number) => {
  if ((await $.process.run(['kill', '-0', String(pid)], { timeoutMs: 5000 })).exitCode !== 0) return false
  if (typeof startedAt !== 'number') return true
  // kill -0 also takes a thread's id, which ps -p does not list: not a process, so not the session
  const ps = await $.process.run(['ps', '-o', 'etime=', '-p', String(pid)], { timeoutMs: 5000 }).catch(() => null)
  if (!ps) return true
  if (ps.exitCode !== 0 || !ps.stdout.trim()) return false
  const age = etimeMs(ps.stdout)
  return age === null || Date.now() - age <= startedAt + 120_000
}

// An /exit from the page that the session has not acted on within this long
// is carried out by the bridge: end the process (when its pid is known) and
// drop the desk, so 開除 works on a stuck or outdated session too.
const EXIT_GRACE_MS = 15_000

// Closes the tab a session ran in, once its process is gone: its tmux pane (`tmux:%5`),
// or the iTerm2 tab (session) running on that tty.
const CLOSE_TAB_SCRIPT = `on run argv
  set wanted to item 1 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is wanted then
            close s
            return "closed"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "not found"
end run`
// when this machine last booted (ms), read once: Linux from /proc/stat, macOS from sysctl; null when neither answers
let bootRead: number | null | undefined
async function bootTime($: EngineInterface): Promise<number | null> {
  if (bootRead !== undefined) return bootRead
  bootRead = null
  try { const m = /^btime (\d+)/m.exec(await $.fs.read('/proc/stat')); if (m) bootRead = Number(m[1]) * 1000 } catch { /* not Linux */ }
  if (bootRead === null) {
    try { const m = /sec = (\d+)/.exec((await $.process.run(['sysctl', '-n', 'kern.boottime'], { timeoutMs: 5000 })).stdout); if (m) bootRead = Number(m[1]) * 1000 } catch { /* no sysctl */ }
  }
  return bootRead
}

async function closeTerminal($: EngineInterface, tty: string, pid: number | null) {
  try {
    // give the process up to 4 s to end, so iTerm does not ask about a running job
    if (pid) await $.process.run(['sh', '-c', `for i in 1 2 3 4 5 6 7 8; do kill -0 ${pid} 2>/dev/null || exit 0; sleep 0.5; done`], { timeoutMs: 10_000 })
    const ran = tty.startsWith('tmux:')
      ? await $.process.run(['tmux', 'kill-pane', '-t', tty.slice(5)], { timeoutMs: 15_000 })
      : await $.process.run(['osascript', '-e', CLOSE_TAB_SCRIPT, tty], { timeoutMs: 15_000 })
    $.ui.log(`office: close tab ${tty}: ${ran.stdout.trim() || ran.stderr.trim()}`, { to: 'debug' })
  } catch (error) {
    report($, `could not close the terminal tab ${tty}: ${String(error)}`)
  }
}

async function bridgeTick($: EngineInterface) {
  if (busy) { lastTick.note = `上一輪還沒結束（${Math.round((Date.now() - lastTick.at) / 1000)} 秒），可能卡在權限視窗`; return }
  busy = true
  tickCount += 1
  lastTick = { at: Date.now(), note: '載入資料庫工具' }
  try {
    if (!OFFICE_URL) { lastTick.note = '~/.claude/office/config.json 沒有 officeUrl'; return }
    if (!(await ensureTool($))) { lastTick.note = '資料庫工具載不進來（ArtifactData 或 claude-artifacts 都沒有）'; return }
    if (tickCount % 2 === 1) {
      lastTick.note = '看頁面上有沒有另一台橋接'
      const wasStandingBy = standingBy
      standingBy = await otherBridge($).catch(() => standingBy)
      clearChecks = standingBy ? 0 : clearChecks + 1
      if (standingBy) await putMeta($, 'bridgeClash', { at: Date.now(), host: bridgeHost, holder: standingBy.host })
      else {
        await heartbeat($)
        // taking over: the page's banner goes now, not a minute later
        if (wasStandingBy) await putMeta($, 'bridgeClash', { at: 0 })
      }
    } else if (!standingBy) await beat($)   // every tick: the page shows the bridge down 30 s after the last one, and a tick can run long
    if (standingBy) {
      lastTick.note = `待命：這個頁面已經有另一台橋接在同步（${standingBy.host}，${Math.round((Date.now() - standingBy.seenAt) / 1000)} 秒前），它停超過 1 分鐘才接手。要兩台都用，一台一個頁面`
      return
    }
    // a bridge just started (or reloaded) checks twice before it syncs: two started together both find the page
    // empty the first time, and the second check, after each has written its heartbeat, tells which one stands by
    if (clearChecks < 2) { lastTick.note = '剛啟動：再看一次頁面上有沒有另一台橋接，才開始同步'; return }
    if (tickCount >= 3) { try { await syncWork($, tickCount % 2 === 0) } catch (error) { report($, `work: ${String(error).slice(0, 200)}`) } }
    if (tickCount === 3 || tickCount % 2 === 0) await syncCodex($, tickCount === 3 || tickCount % CODEX_EVERY === 0)
    if (tickCount % (JIRA_EVERY * 30) === 0) {
      await $.process.run(['find', imagesDir(), filesDir(), '-type', 'f', '-mtime', '+7', '-delete']).catch(() => {})
      await $.process.run(['sh', '-c', TODO_PRUNE_SH, 'sh', `${officeDir}/todos`, deskDir()], { timeoutMs: 10000 }).catch(() => {})
    }
    if (tickCount % 2 === 0) { lastTick.note = '問 Codex'; await serveCodexAsks($) }
    if (tickCount % 2 === 1) { lastTick.note = '同步事件'; await syncEvents($) }
    if (tickCount % (JIRA_EVERY * 30) === 0 && cfg.codex !== false) await pruneCodexAsks($)
    // a line appended between the read and the rename is lost; rare enough for a log
    if (tickCount % (JIRA_EVERY * 30) === 0) await $.process.run(['sh', '-c', 'f="$1"; [ -f "$f" ] || exit 0; awk -v c="$2" \'substr($0, 7, 24) >= c\' "$f" > "$f.tmp" && mv "$f.tmp" "$f"', 'sh', eventsPath(), new Date(Date.now() - 7 * 86_400_000).toISOString()], { timeoutMs: 10000 }).catch(() => {})
    lastTick.note = '讀資料庫'
    const listResult = await adCall($, { action: 'list', url: OFFICE_URL, collection: COLLECTION, query: { limit: 200 } })
    const listed = docsIn(listResult)
    if (listed.length === 0 && /deny|refused|error/i.test(textOf(listResult))) {
      lastTick.note = `list 被拒：${textOf(listResult).slice(0, 200)}`
      report($, lastTick.note)
      return
    }
    const docs = new Map(listed.map(d => [String(d.data.id), d]))
    lastTick.note = `資料庫 ${docs.size} 筆，讀桌卡檔`

    const files = new Map<string, Desk>()
    // a desk file caught mid-write (every session rewrites its own when the mod reloads) keeps its row this
    // tick: deleting it made the desk walk out and come back with its 收到 lost
    const unreadable = new Set<string>()
    const entries = await $.fs.list(deskDir()).catch(() => [])
    for (const entry of entries) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
      try {
        const desk = JSON.parse(await $.fs.read(`${deskDir()}/${entry.name}`)) as Desk
        if (desk && typeof desk.id === 'string') files.set(desk.id, desk)
      } catch { unreadable.add(entry.name.slice(0, -5)) }
    }
    if (tickCount === 3 || tickCount % CODEX_EVERY === 0) await recordUsage($, files)

    const nowMs = Date.now()
    // a desk whose process is dead is gone, however fresh its file looks
    const dead = new Set<string>()
    const midSwitch = (d: Desk) => !!d.switching && nowMs - d.switching.at < SWITCH_GRACE_MS
    const boot = await bootTime($)
    for (const [id, desk] of files) if (typeof desk.pid === 'number' && desk.state !== 'gone' && desk.state !== 'sleeping' && !midSwitch(desk) && !(await processAlive($, desk.pid, desk.procAt ?? desk.startedAt))) {
      const slept = boot === null ? null : rebootSleep(desk, boot, !!(await readRoster($, id))?.dismissedAt)
      if (slept) {
        Object.assign(desk, slept)
        await $.fs.write(deskPath(id), JSON.stringify(desk)).catch(() => {})
        logEvent($, 'sleep-by-reboot', { desk: id.slice(0, 8), title: desk.title || desk.label })
      } else dead.add(id)
    }
    // one process, two desks: the session took a new id (e.g. /resume) and wrote a
    // new desk, so the older one is retired and a reply still waiting in its inbox
    // moves to the desk that process answers now
    const byPid = new Map<number, Desk[]>()
    for (const desk of files.values()) if (typeof desk.pid === 'number' && desk.state !== 'gone' && desk.state !== 'sleeping' && !dead.has(desk.id)) byPid.set(desk.pid, [...(byPid.get(desk.pid) ?? []), desk])
    for (const desks of byPid.values()) {
      if (desks.length < 2) continue
      const current = desks.reduce((a, b) => (b.seenAt > a.seenAt ? b : a))
      for (const old of desks) {
        if (old === current) continue
        dead.add(old.id)
        if ((await $.fs.exists(inboxPath(old.id))) && !(await $.fs.exists(inboxPath(current.id))))
          await $.process.run(['mv', inboxPath(old.id), inboxPath(current.id)])
      }
    }
    // a conversation moved to the background goes on at a new desk (continuedFrom): the desk it left is retired,
    // even while its process, now with no session bound, stays alive in the terminal
    for (const id of retiredByContinuation(files, dead)) {
      const next = [...files.values()].find(d => d.continuedFrom === id)!
      dead.add(id)
      if ((await $.fs.exists(inboxPath(id))) && !(await $.fs.exists(inboxPath(next.id))))
        await $.process.run(['mv', inboxPath(id), inboxPath(next.id)])
    }
    // an /exit the session did not carry out in time: the bridge ends it
    for (const [id, doc] of docs) {
      const desk = files.get(id)
      const at = typeof doc.data.instructionAt === 'number' ? doc.data.instructionAt : 0
      const done = typeof doc.data.instructionDoneAt === 'number' ? doc.data.instructionDoneAt : 0
      if (!desk || doc.data.instruction !== '/exit' || at <= done || nowMs - at < EXIT_GRACE_MS) continue
      if (typeof desk.pid === 'number' && (await processAlive($, desk.pid, desk.procAt ?? desk.startedAt))) await endSession($, desk)
      dead.add(id)
    }
    // an old file only means a dead session when there is no process to ask: a
    // live pid keeps its desk (and seat) however long the Mac slept
    const stale = (d: Desk) => d.state !== 'sleeping' && typeof d.pid !== 'number' && nowMs - d.seenAt > STALE_MS
    const live = [...files.values()].filter(d => d.state !== 'gone' && !dead.has(d.id) && !stale(d)).map(d => d.id)
    // the desks with a process: what a sleeping desk is not asked, warned or forwarded for
    const awake = () => live.map(id => files.get(id)!).filter(d => d && d.state !== 'sleeping')
    const pendingFor = (id: string) => { const doc = docs.get(id); const at = typeof doc?.data.instructionAt === 'number' ? doc.data.instructionAt : 0; const done = typeof doc?.data.instructionDoneAt === 'number' ? doc.data.instructionDoneAt : 0; return !!doc && typeof doc.data.instruction === 'string' && !!doc.data.instruction && at > done }
    // a desk that has waited on the person long enough goes to sleep: told once, by its inbox, as the page would
    for (const id of live) {
      const desk = files.get(id)!
      const afterMs = typeof cfg.sleepAfterMin === 'number' ? cfg.sleepAfterMin * 60_000 : SLEEP_AFTER_MS
      if (!desk || !sleepDue(desk, pendingFor(id) || (await inboxPending($, id, desk.instructionDoneAt)), [...files.values()], nowMs, afterMs) || nowMs - (sleepTold[id] ?? 0) < 2 * 60_000) continue
      sleepTold[id] = nowMs
      await $.fs.write(inboxPath(id), JSON.stringify({ instruction: '/office sleep', instructionAt: nowMs })).catch(error => report($, `sleep ${id}: ${String(error).slice(0, 200)}`))
      logEvent($, 'sleep-asked', { desk: id.slice(0, 8), title: desk.title || desk.label })
    }
    const seatOf = await assignSeats($, live, unreadable)
    // the same seat table on disk, so a session can tell which desk is which
    const seatTable = live.map(id => ({ seat: seatOf[id], id, title: files.get(id)?.title || files.get(id)?.label || '', pid: files.get(id)?.pid ?? null })).sort((x, y) => (x.seat ?? 0) - (y.seat ?? 0))
    const seatBody = JSON.stringify(seatTable, null, 1)
    if (seatBody !== seatsWritten) { await $.fs.write(`${officeDir}/seats.json`, seatBody); seatsWritten = seatBody }
    for (const [id, desk] of files) {
      const doc = docs.get(id)
      if (desk.state === 'gone' || dead.has(id) || stale(desk)) {
        // a session 開除'd from the page also loses its terminal tab
        if ((doc?.data.instruction === '/exit' || desk.closeTab) && typeof desk.tty === 'string') await closeTerminal($, desk.tty, typeof desk.pid === 'number' ? desk.pid : null)
        if (doc) await adCall($, { action: 'delete', url: OFFICE_URL, collection: COLLECTION, doc_id: id, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
        await $.process.run(['rm', '-f', deskPath(id), inboxPath(id), boardFile(id), unreadPath(id)])
        delete unreadWritten[id]
        delete boardsWritten[id]
        delete synced[id]
        delete inboxWritten[id]
        continue
      }
      if (desk.state === 'sleeping') {
        // its tab, once the process is gone; then its row stays live on the page by the bridge's word (seenAt)
        if (typeof desk.tty === 'string' && !(await processAlive($, desk.pid ?? 0, desk.procAt ?? desk.startedAt))) {
          // a tab the office opened closes itself (TAB_EXIT); only one still there is closed, so no error is reported for a pane long gone
          const there = desk.tty.startsWith('tmux:') ? (await $.process.run(['tmux', 'display', '-p', '-t', desk.tty.slice(5), '#{pane_id}'], { timeoutMs: 5000 }).catch(() => null))?.exitCode === 0 : true
          if (there) await closeTerminal($, desk.tty, null)
          desk.tty = null
          await $.fs.write(deskPath(id), JSON.stringify(desk)).catch(() => {})
        }
        // the bridge vouches for it once a minute (the page takes a row 2 minutes old for offline)
        if (nowMs - desk.seenAt > 60_000) { desk.seenAt = nowMs; await $.fs.write(deskPath(id), JSON.stringify(desk)).catch(() => {}) }
        // /exit from the page ends it for good, without waking it
        if (doc?.data.instruction === '/exit' && pendingFor(id)) { dead.add(id); desk.state = 'gone' }
        // an instruction for it, or a teammate's message in its wake queue: resume it in a new tab; one that did not
        // come up within WAKE_GRACE_MS is tried once more, then left for the person
        else if (desk.waking && (nowMs - desk.waking.at > WAKE_GRACE_MS || (desk.waking.pane && !(await paneThere($, desk.waking.pane))))) {
          // the tab closed on its own before the desk came up: Claude Code refused the resume (a conversation cut off
          // mid-call needs a first message), so the next try, with one, comes at once instead of after the grace
          desk.waking = null
          logEvent($, 'wake-failed', { desk: id.slice(0, 8), title: desk.title || desk.label })
          await $.fs.write(deskPath(id), JSON.stringify(desk)).catch(() => {})
        } else if (!desk.waking && (pendingFor(id) || (await $.fs.exists(wakePath(id))))) {
          const tries = desk.wakeTries ?? 0
          if (tries >= WAKE_TRIES) {
            if (!desk.activity.startsWith('喚醒失敗')) { desk.activity = `喚醒失敗 ${tries} 次：請在 terminal 跑 claude --resume ${id}`; await $.fs.write(deskPath(id), JSON.stringify(desk)).catch(() => {}) }
          } else {
            const opened = await openWakeTab($, wakeCommand(desk, tries > 0), desk.title || desk.label)
            if (opened.error) report($, `wake ${desk.title || desk.label}: could not open a tab: ${opened.error.slice(0, 200)}`)
            else {
              Object.assign(desk, { waking: { at: nowMs, tries: tries + 1, pane: opened.pane }, wakeTries: tries + 1, activity: '喚醒中：用新分頁接回這段對話' })
              await $.fs.write(deskPath(id), JSON.stringify(desk)).catch(() => {})
              logEvent($, 'wake-tab', { desk: id.slice(0, 8), title: desk.title || desk.label, tries: tries + 1 })
            }
          }
        }
        if (dead.has(id)) {
          if (doc) await adCall($, { action: 'delete', url: OFFICE_URL, collection: COLLECTION, doc_id: id, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
          await $.process.run(['rm', '-f', deskPath(id), inboxPath(id), boardFile(id), unreadPath(id), wakePath(id)])
          delete unreadWritten[id]; delete boardsWritten[id]; delete synced[id]; delete inboxWritten[id]
          continue
        }
      }
      // the database update merges, so a field the desk file no longer has keeps its old value there: a desk rebuilt by a
      // mod reload right as it took an instruction lost its delivery mark, the row kept 'sent', and the page showed the
      // desk at work long after it had answered (2026-12-21). Fields the page reads a stale value of are cleared outright.
      const data: Record<string, unknown> = { ...desk, delivery: desk.delivery ?? null, seat: seatOf[id], projectRoot: rootOf(desk.project), forwardedAt: forwardSent[id] ?? null, sleptAt: desk.sleptAt ?? null, waking: desk.waking ?? null, wakeTries: desk.wakeTries ?? null }
      // a session on an older mod that is inside AskUserQuestion: its tool.call
      // hook only wrote the tool's name as activity, so flag the wait from here
      if (desk.state === 'working' && desk.activity === 'AskUserQuestion' && !desk.blocked) {
        askSince[id] ??= nowMs
        Object.assign(data, { state: 'reporting', blocked: 'question', activity: '等你選擇', reportedAt: askSince[id], report: '### 需要你決定\n\n這個 session 在 terminal 問你問題（它還在用舊版 mod，這裡看不到題目）。\n\n_請切到它的 terminal 分頁作答。_' })
      } else if (desk.state === 'working' && !desk.blocked) {
        delete askSince[id]
        // re-check the transcript every 3rd tick (~15 s); keep the last answer in between
        if (tickCount % 3 === 0) { const g = await safeguardStall($, id); if (g) guardFlag[id] = g; else delete guardFlag[id] }
        const g = guardFlag[id]
        if (g) {
          const cat = g.category === 'cyber' ? '（判成資安類）' : ''
          const fb = g.fallback ? `用 ${MODEL_LABEL[g.fallback] ?? g.fallback} 接著跑，或編輯後用 Opus 5.5 retry` : '選 retry 或換個模型接著跑'
          Object.assign(data, { state: 'reporting', activity: '⚠ 安全機制攔下，等你處理', reportedAt: g.at, report: `### ⚠ 被安全機制攔下\n\nOpus 5.5 的安全機制把這一輪停住了${cat}，session 停在它的 terminal 等你，office 這裡不會自己動。\n\n_切到它的 terminal ${fb}。_` })
        }
      } else { delete askSince[id]; delete guardFlag[id] }
      const kept = keptUnread(doc?.data, desk.history)
      if (kept.length) data.history = [...kept, ...(desk.history ?? [])]
      const unread = JSON.stringify(unreadReports(doc?.data, data.history as HistoryItem[] | undefined))
      if (unreadWritten[id] !== unread) {
        if (!unreadDirMade) { await $.process.run(['mkdir', '-p', dirname(unreadPath(id))], { timeoutMs: 5000 }).catch(() => {}); unreadDirMade = true }
        await $.fs.write(unreadPath(id), unread).then(() => { unreadWritten[id] = unread }, error => report($, `unread ${id}: ${String(error).slice(0, 200)}`))
      }
      const body = JSON.stringify(data)
      if (doc && synced[id] === body) continue
      delete data.id
      const wrote = await writeDesk($, id, doc, row => {
        const kept = keptUnread(row, desk.history)
        return kept.length ? { ...data, history: [...kept, ...(desk.history ?? [])] } : { ...data }
      })
      if (wroteOk(wrote)) synced[id] = body
      else report($, `desk ${desk.title || desk.label} could not be synced: ${JSON.stringify(wrote).slice(0, 200)}`)
    }

    try { await syncBoards($, live.map(id => files.get(id)!).filter(Boolean)) } catch (error) { report($, `boards: ${String(error).slice(0, 200)}`) }
    try { await syncTasks($, live.map(id => files.get(id)!).filter(Boolean)) } catch (error) { report($, `tasks: ${String(error).slice(0, 200)}`) }
    try { await syncDeviations($, live.map(id => files.get(id)!).filter(Boolean)) } catch (error) { report($, `deviations: ${String(error).slice(0, 200)}`) }
    try { await restoreTodos($) } catch (error) { report($, `to-dos read back: ${String(error).slice(0, 200)}`) }
    try { await syncTodos($, live.map(id => files.get(id)!).filter(Boolean)) } catch (error) { report($, `to-dos: ${String(error).slice(0, 200)}`) }
    try { await tellSelfVerified($, awake()) } catch (error) { report($, `self verify: ${String(error).slice(0, 200)}`) }
    try { await forwardQuestions($, awake()) } catch (error) { report($, `forward: ${String(error).slice(0, 200)}`) }
    try { await warnMemberContext($, awake()) } catch (error) { report($, `ctx warn: ${String(error).slice(0, 200)}`) }
    try { await warnMemberQuiet($, awake()) } catch (error) { report($, `member quiet: ${String(error).slice(0, 200)}`) }
    try { await warnMemberStopped($, awake()) } catch (error) { report($, `member stopped: ${String(error).slice(0, 200)}`) }
    await openRequestedSessions($)
    await openHires($, live.map(id => files.get(id)!).filter(Boolean))
    try { await tellHireFailures($, live.map(id => files.get(id)!).filter(Boolean)) } catch (error) { report($, `hire failures: ${String(error).slice(0, 200)}`) }
    await checkHandovers($)

    for (const [id, doc] of docs) {
      if (!files.has(id)) {
        if (unreadable.has(id)) continue
        await adCall($, { action: 'delete', url: OFFICE_URL, collection: COLLECTION, doc_id: id, ...(doc.version !== undefined ? { if_version: doc.version } : {}) })
        continue
      }
      const instruction = typeof doc.data.instruction === 'string' ? doc.data.instruction : ''
      const at = typeof doc.data.instructionAt === 'number' ? doc.data.instructionAt : 0
      const done = typeof doc.data.instructionDoneAt === 'number' ? doc.data.instructionDoneAt : 0
      if (instruction && at > done && inboxWritten[id] !== at) {
        const refsOf = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
        const images = refsOf(doc.data.images), attached = refsOf(doc.data.files)
        const paths = images.length ? await saveAttachments($, images) : []
        const filePaths = attached.length ? await saveAttachments($, attached) : []
        let text = instruction
        if (paths.length) text += `\n\n（附圖已存在本機，請用 Read 讀取）\n${paths.map(p => `- ${p}`).join('\n')}`
        if (filePaths.length) text += `\n\n（附件已存在本機，請用 Read 讀取；貼上的長文字也在這裡）\n${filePaths.map(p => `- ${p}`).join('\n')}`
        await $.fs.write(inboxPath(id), JSON.stringify({ instruction: text, instructionAt: at }))
        inboxWritten[id] = at
      }
      const marks = Array.isArray(doc.data.todoDone) ? JSON.stringify(doc.data.todoDone) : '[]'
      if (marksWritten[id] !== marks) { await $.fs.write(todoMarksPath(id), marks).then(() => { marksWritten[id] = marks }).catch(() => {}) }
      // 允許 / 拒絕 pressed on the page: hand it to the settings hook waiting on that request
      const answer = doc.data.permAnswer, answerAt = doc.data.permAnswerAt, perm = files.get(id)?.perm
      if ((answer === 'allow' || answer === 'deny') && typeof answerAt === 'number' && permRelayed[id] !== answerAt && perm && doc.data.permFor === perm.at) {
        await $.fs.write(`${hookDir()}/answer-${perm.sid}.json`, JSON.stringify({ behavior: answer, for: perm.at }))
        permRelayed[id] = answerAt
      }
    }
    lastTick.note = `第 ${tickCount} 輪完成：資料庫 ${docs.size} 筆、桌卡檔 ${files.size} 個、已同步 ${Object.keys(synced).length} 個`
  } catch (error) {
    lastTick.note = `失敗：${String(error).slice(0, 200)}`
    report($, `bridge tick failed: ${String(error)}`)
  } finally {
    busy = false
    await writeBridgeStatus($)
  }
}

// ~/.claude/office/bridge.json: when the bridge last ran and how that went, for
// `/office doctor` in any session and `install.sh --check` in a shell.
type BridgeStatus = { at: number; ok: boolean; note: string; sessionId: string; pid: number | null }
let bridgePid: number | null | undefined
async function writeBridgeStatus($: EngineInterface) {
  try {
    if (bridgePid === undefined) bridgePid = await ownPid($)
    const status: BridgeStatus = { at: lastTick.at, ok: lastTick.note.startsWith('第 '), note: lastTick.note, sessionId: await $.session.id(), pid: bridgePid }
    await $.fs.write(`${officeDir}/bridge.json`, JSON.stringify(status))
  } catch (error) {
    report($, `bridge.json could not be written: ${String(error)}`)
  }
}

// What this session can see of the setup: `/office doctor` lists every check,
// `/office` sums them up, and a session that starts with one failing says so.
type Check = { good: boolean; text: string; fix?: string }
async function runChecks($: EngineInterface): Promise<Check[]> {
  const checks: Check[] = []
  const ok = (good: boolean, text: string, fix?: string) => { checks.push({ good, text, fix }) }
  const ago = (ms: number) => ms < 90_000 ? `${Math.round(ms / 1000)} 秒前` : `${Math.round(ms / 60_000)} 分鐘前`
  const cfgPath = `${officeDir}/config.json`
  ok(true, 'office mod 已載入')
  let parsed = true
  try { JSON.parse(await $.fs.read(cfgPath)) } catch { parsed = false }
  ok(parsed, 'config.json 讀得到、格式正確', `跑 install/install.sh 產生 ${cfgPath}，或檢查 JSON 格式`)
  if (parsed) {
    await loadConfig($)
    ok(/^https:\/\/claude\.ai\/(code\/)?artifact\/[\w-]+$/.test(OFFICE_URL), 'officeUrl 已設定', '把發佈好的頁面網址填進 config.json 的 officeUrl')
    if (cfg.jira) {
      const tokenFile = (cfg.jira.tokenFile ?? '~/.jira_api_token').replace(/^~(?=\/|$)/, home)
      ok(await $.fs.exists(tokenFile), `Jira token 檔存在（${tokenFile.replace(home, '~')}）`, 'Jira 不用就把 jira 設成 null；要用就把 API token 存進這個檔，權限 600')
    }
  }
  if (isBridge) {
    ok(true, '這個 session 是橋接')
    ok(toolReady, `資料庫工具已載入（${dbTools === 'new' ? 'claude-artifacts' : 'ArtifactData'}）`, '橋接要用 --dangerously-skip-permissions 啟動，或在 default 模式允許 ArtifactData')
  } else if (me) {
    const fresh = await $.fs.exists(deskPath(me.id))
    ok(fresh, `這個 session 的桌卡已寫出（${deskPath(me.id).replace(home, '~')}）`, '確認 ~/.claude/office/desks 存在且可寫入')
  }
  let status: BridgeStatus | null = null
  try { status = JSON.parse(await $.fs.read(`${officeDir}/bridge.json`)) as BridgeStatus } catch { /* never ran */ }
  if (!status) ok(false, '橋接還沒跑過', '跑 install/install.sh 裝 LaunchAgent，或開一個分頁：CLAUDE_OFFICE_BRIDGE=1 claude --dangerously-skip-permissions')
  else {
    const age = Date.now() - status.at
    ok(age < 60_000, `橋接最近一輪：${ago(age)}`, terminal === 'tmux' ? '橋接沒在跑：看 ~/.claude/office/bridge-watchdog.log；第一次啟動要 docker exec -it session-office tmux attach，在 bridge 視窗點掉權限與信任資料夾的確認' : '橋接沒在跑：看 ~/.claude/office/bridge-watchdog.log，第一次啟動要在 iTerm 點掉權限與信任資料夾的確認')
    ok(status.ok, `橋接狀態：${status.note}`)
  }
  if (me && !isBridge) {
    const when = (name: string) => hookSeen[name] ? ago(Date.now() - hookSeen[name]) : '沒跑過'
    ok(true, `hook 最後跑到：prompt.submit ${when('prompt.submit')}、turn.start ${when('turn.start')}、turn.complete ${when('turn.complete')}、session.compact ${when('session.compact')}（mod 載入 ${ago(Date.now() - loadedAt)}）`)
    // a compaction the transcript recorded after this mod loaded, that session.compact never saw
    const lastCompact = await lastCompactAt($)
    if (lastCompact > loadedAt && !hookSeen['session.compact'])
      ok(false, `session.compact hook 被跳過：transcript 在 ${ago(Date.now() - lastCompact)} 有壓縮，hook 沒跑到`, '更高一層的 plugin 用 next.to 略過了使用者層的 hook；壓縮後的血條改靠 /compact 指令本身更新，自動壓縮則等回合結束。要查是誰：看引擎的通知（"… runs first and sent the event on past it"）')
    else if (lastCompact > loadedAt) ok(true, 'session.compact hook 跑得到（最近一次壓縮有看到）')
  }
  return checks
}

async function doctor($: EngineInterface): Promise<string> {
  return (await runChecks($)).map(c => `${c.good ? '✅' : '❌'} ${c.text}${!c.good && c.fix ? `\n   → ${c.fix}` : ''}`).join('\n')
}

async function checkSummary($: EngineInterface): Promise<string> {
  const failed = (await runChecks($)).filter(c => !c.good)
  return failed.length ? `設定檢查：❌ ${failed.length} 項有問題（/office doctor 看細節）` : '設定檢查：✅ 全部正常'
}

// Quiet when all is well, so it can run in every session.
async function startupCheck($: EngineInterface) {
  const failed = (await runChecks($)).filter(c => !c.good)
  const first = failed[0]
  if (first) $.ui.toast(`Session Office：${first.text}${failed.length > 1 ? `，另有 ${failed.length - 1} 項` : ''}。打 /office doctor 看細節`, { timeoutMs: 15_000 })
}

// A compaction refills the health bar now, not at the next turn: the engine's context
// figure moves only with the next request, so once the compacted conversation is in
// place the fill is estimated locally (system prompt and memory included); tokensAfter
// alone would read too low, the first request after a compaction adds those back.
// Two paths, because a plugin of a higher tier can `next.to` past this one on
// session.compact (seen with cc-plugin-sec-default: the hook never ran): the hook when
// it runs, and /compact's own command.run, which lands once the compaction is done.
let ctxEstimatedAt = 0
const COMPACT_WAIT_MS = 5 * 60 * 1000
// when the transcript last recorded a compaction (NaN when it never did)
async function lastCompactAt($: EngineInterface): Promise<number> {
  if (!me) return NaN
  const ran = await $.process.run(['sh', '-c', `grep -h '"compact_boundary"' "$HOME"/.claude/projects/*/${me.id}.jsonl | grep -o '"timestamp":"[^"]*"' | tail -1`], { timeoutMs: 5000 }).catch(() => null)
  return ran?.stdout ? Date.parse(ran.stdout.trim().slice(13, -1)) : NaN
}

function estimateContextAfterCompaction($: EngineInterface, fallback?: number) {
  if (Date.now() - ctxEstimatedAt < 5000) return
  ctxEstimatedAt = Date.now()
  $.clock.after(2000, async () => {
    if (!me) return
    try {
      const u = await $.session.usage({ breakdown: 'summary' })
      const b = u.context.breakdown
      const tokens = b ? b.categories.filter(c => c.kind === 'used').reduce((n, c) => n + c.tokens, 0) : fallback
      if (typeof tokens !== 'number' || !(u.context.window > 0)) return
      me.ctx = { tokens, window: u.context.window, percent: Math.round(tokens / u.context.window * 100) }
      await saveDesk($)
    } catch (error) {
      report($, `context after compaction could not be read: ${String(error)}`)
    }
  })
}

// ---- hooks ---------------------------------------------------------------------

// the project board rides along with the next prompt whenever it changed since it was last shown
let boardShown = ''
let workShown = false
// the role rules are long and stay in the conversation once sent: they ride along again only after a compaction
// (which may drop them), a /clear or a change, as the board does
let roleShown = '', shownFor = '', shownSince = 0
const reportShown = new Set<string>()
// what was shown is kept in the store too: a reload of the mod (each update of it) cleared it from memory, so every
// desk's next turn carried the role rules and the report format in full again, ~20k characters, into a conversation
// that still held them (2026-12-31: a lead given both twice in three hours, at its two reloads)
let shownLoaded = false
const shownKey = (id: string) => storeKey(`shown:${id}`)
async function syncShown($: EngineInterface) {
  if (!me) return
  if (!shownLoaded) {
    shownLoaded = true
    try {
      const s = (await $.store.get(shownKey(me.id))) as { for?: string; since?: number; role?: string; board?: string; work?: boolean; reports?: string[] } | undefined
      if (s && s.for === me.id && !shownFor) {
        shownFor = s.for; shownSince = s.since ?? 0; roleShown = s.role ?? ''; boardShown = s.board ?? ''; workShown = !!s.work
        for (const r of s.reports ?? []) reportShown.add(r)
      }
    } catch { /* nothing kept */ }
  }
  // a compaction may drop them, and a /clear starts a new conversation: everything rides along again
  if (me.id !== shownFor || (await lastCompactAt($)) > shownSince) { boardShown = roleShown = ''; workShown = false; reportShown.clear(); shownFor = me.id; shownSince = Date.now() }
}
async function saveShown($: EngineInterface) {
  if (me) await $.store.set(shownKey(me.id), { for: shownFor, since: shownSince, role: roleShown, board: boardShown, work: workShown, reports: [...reportShown] }).catch(() => {})
}
const REPORT_SAME = (format: string) => `${format.split('\n')[0]}\nUnchanged: follow it as given in full earlier in this conversation.`
// What rides along with a prompt the person gave: from the prompt.submit hook, or from deliver for a page instruction
async function turnContext($: EngineInterface, text: string, base: string[]): Promise<string[]> {
  const e = { text }
  // a member's reply to its lead, a board card or its own background work is read by no one: no report format, which would ask the person
  const memberErrand = me?.role === 'member' && !!me.lead && (teammateOf(e.text) !== null || routedFrom(e.text) !== null || boardWakeOf(e.text) !== null || NOTIFICATION_RE.test(e.text ?? ''))
  // the report format is long and stays in the conversation once sent: in full again only after a compaction, a /clear
  // or a change to its text, as the role rules are; in between one line points back to it (2026-12-07: ~130 copies of
  // it, ~190k tokens, in a lead's context over five hours, most riding on its members' reports)
  await syncShown($)
  uiLang = await readUiLang($)
  const format = memberErrand ? MEMBER_REPORT(me!.lead!) : REPORT_FORMAT(me ? todoPath(me.id) : 'your to-do file')
  const context = [...base, ...(memberErrand ? [] : [LANG_CONTEXT()]), reportShown.has(format) ? REPORT_SAME(format) : format]
  reportShown.add(format)
  // a reload between a turn's end and this prompt lost the drift note from memory: it waits in a file too
  if (!todoDrift && me) todoDrift = await $.fs.read(todoDriftPath(me.id)).catch(() => '')
  if (todoDrift) { context.push(todoDrift); logEvent($, 'todoDrift', {}); todoDrift = ''; if (me) await $.fs.write(todoDriftPath(me.id), '').catch(() => {}) }
  if (!localFiles && me) localFiles = await $.fs.read(localFilesPath(me.id)).catch(() => '')
  if (localFiles) { context.push(localFiles); logEvent($, 'localFile', {}); localFiles = ''; if (me) await $.fs.write(localFilesPath(me.id), '').catch(() => {}) }
  if (me && !memberErrand && !teammateOf(e.text) && !NOTIFICATION_RE.test(e.text ?? '')) {
    const held = todoItems(await $.fs.read(todoPath(me.id)).catch(() => ''))
    // a prompt that comes in while a turn is running keeps that turn's snapshot: taking a new one would hide what
    // the running turn removed. The snapshot goes in a file as well, so a reload in the middle of the turn keeps it.
    const running = await todoSnapshot($, me.id)
    if (running === null) await todoSettle($, me.id, held)
    else todoBefore = running
    if (held.length) context.push(`# Your to-do file (Session Office)\n${todoPath(me.id)} holds ${held.length} open items:\n${held.join('\n')}`)
  }
  // ticked items reach the desk at whatever turn it runs next (a member's report, an office notice, a background
  // result), not only the user's next message, so it stops listing them meanwhile; the tick itself wakes nobody
  // only on a turn the user did not start: one they did, they wrote from the page, where those reports were open
  const fromUser = !teammateOf(e.text) && routedFrom(e.text) === null && boardWakeOf(e.text) === null && !NOTIFICATION_RE.test(e.text ?? '')
  if (me && !memberErrand && !fromUser) {
    const unread = await readUnread($, me.id)
    if (unread.length) { context.push(UNREAD_CONTEXT(unread)); logEvent($, 'unreadMerge', { n: unread.length }) }
  }
  if (me && !memberErrand) {
    const marked = await todoMarked($, me.id, todoItems(await $.fs.read(todoPath(me.id)).catch(() => '')))
    if (marked.length) context.push(TODO_MARKED_CONTEXT(marked))
  }
  if (me) {
    try {
      // only the lead's card and the user's ride along: members' progress cards (gone since 2026-12-07) were re-sent to
      // every member at each change, about 11% of a lead's context growth, and moved no one's work
      const b = leadCards(JSON.parse(await $.fs.read(boardFile(me.id))) as { project: string; notes: Note[] })
      const shown = JSON.stringify(b)
      if (shown !== boardShown) {
        if (activeNotes(b.notes).length) context.push(BOARD_CONTEXT(b))
        boardShown = shown
      }
    } catch { /* no board yet */ }
    if (!workShown) { const n = (await readWork($)).items.length; if (n) { context.push(WORK_CONTEXT(n)); workShown = true } }
  }
  const mate = teammateOf(e.text)
  let leadReport = false
  if (mate && me?.role === 'lead') {
    let items: Task[] = []
    try { items = (JSON.parse(await $.fs.read(taskFile(me.id))) as { items?: Task[] }).items ?? [] } catch { /* not synced yet */ }
    if (await teamMember($, me, mate.name, items)) {
      leadReport = true
      reportedSince.set(mate.name, Date.now())
      context.push(LEAD_REPORT_CONTEXT(mate.name, workOut(items, mate.name)))
      if (Date.now() - userSpokeAt < USER_TALK_MS || me.asked) context.push(MID_TALK_NOTE(mate.name))
    }
  } else if (me?.role === 'lead' && !NOTIFICATION_RE.test(text ?? '') && boardWakeOf(text) === null && !routedFrom(text)) { reportedSince.clear(); userSpokeAt = Date.now() }
  if (mate?.name === OFFICE_SENDER) context.push(OFFICE_NOTICE_CONTEXT())
  else if (mate && !leadReport) context.push(sentFor.has(mate.name) ? COMMANDER_CONTEXT(mate.name) : RELAY_CONTEXT(mate.name))
  const routedBy = mate ? null : routedFrom(e.text)
  if (routedBy) context.push(ROUTED_CONTEXT(routedBy))
  const wokeBy = boardWakeOf(e.text)
  if (wokeBy !== null) context.push(BOARD_WAKE_CONTEXT(wokeBy))
  const team = rootOf(me?.project)
  if (me?.asked) {
    const fromUser = mate === null && wokeBy === null && !NOTIFICATION_RE.test(e.text ?? '')
    const left = questionsLeft(me.asked.report, fromUser ? e.text ?? '' : null)
    if (left) context.push(OPEN_QUESTIONS_CONTEXT(left))
    const unrouted = me.role === 'lead' && fromUser && !routedBy ? unroutedItems(me.asked.report, e.text ?? '') : []
    if (unrouted.length) context.push(UNROUTED_CONTEXT(unrouted))
  }
  const role = me?.role === 'lead' && team ? LEAD_CONTEXT(team, me.cap ?? TEAM_CAP) : me?.role === 'member' && team && me.lead ? MEMBER_CONTEXT(team, me.lead) : ''
  if (leadChanged && me?.role === 'member') { context.push(LEAD_CHANGED_CONTEXT(leadChanged)); leadChanged = null }
  if (me?.role === 'lead') {
    const desks: Desk[] = []
    for (const f of await $.fs.list(deskDir()).catch(() => [])) {
      if (!f.name.endsWith('.json')) continue
      try { desks.push(JSON.parse(await $.fs.read(`${deskDir()}/${f.name}`)) as Desk) } catch { /* half written */ }
    }
    const handedTo: Record<string, string | undefined> = {}
    for (const d of otherLeads(me, desks)) handedTo[d.id] = (await readRoster($, d.id))?.takenBy
    handedTo[me.id] = (await readRoster($, me.id))?.takenBy
    const others = otherLeads(me, desks, handedTo)
    if (others.length) { const down = leadStandsDown(me, others); context.push(DUP_LEAD_CONTEXT(others, down)); logEvent($, 'dupLead', { others: others.map(d => d.id.slice(0, 8)), standDown: down }) }
  }
  if (role && role !== roleShown) { context.push(role); roleShown = role }
  if (me?.role === 'lead' && team && (await ctxWarnStep($, `lead:${me.id}`, me.ctx?.percent, ctxWarnAt(LEAD_CTX_WARN, me.ctx?.window))))
    context.push(LEAD_CTX_CONTEXT(me.ctx!.percent!, me.ctx!.tokens, handoffPath(team)))
  if (me?.role === 'lead' && team) {
    const drift = await handoffDrift($, me.id, team, me.title || me.label || '').catch(() => null)
    if (drift) context.push(drift)
    if (handsOn.length >= LEAD_HANDS_ON_WARN) { context.push(LEAD_HANDS_ON_CONTEXT(handsOn)); logEvent($, 'leadHandsOn', { n: handsOn.length }) }
    if (leadSoloReply) { context.push(LEAD_SOLO_CONTEXT(leadSoloReply)); logEvent($, 'leadSoloReply', { n: leadSoloReply }) }
  }
  handsOn = []
  leadSoloReply = 0
  await saveShown($)
  return context
}

/** A classifier's block on a desk's own main-loop call goes to the person; every other verdict stands. */
// A step auto mode's classifier blocked cannot be put to the person: a mod's ask over that deny is overruled by the
// engine's sec-default (2026-12-22, "The refusal stands over office's answer"). The turn's report says what was
// blocked and how to let it through instead, above its 待處理／要你決定 so the page keeps it in the report.
let autoBlocks: string[] = []
function blockedStep(tool: string, input: unknown): string {
  const a = (input ?? {}) as Record<string, unknown>
  const raw = typeof a.command === 'string' ? a.command : typeof a.file_path === 'string' ? `${tool} ${a.file_path}` : tool
  const line = raw.split('\n').map(x => x.trim()).find(Boolean) ?? tool
  return (line.length > 160 ? line.slice(0, 159) + '…' : line).replace(/`/g, "'")
}
function withBlocks(text: string, steps: string[]): string {
  if (!steps.length) return text
  const uniq = [...new Set(steps)]
  const note = `> 這輪被 auto mode 擋下：\n${uniq.map(x => `> - \`${x}\``).join('\n')}\n> 要放行：到這桌的 terminal 按允許，或在這桌用自己的話回（例如「允許重跑那一步」）。`
  const at = text.search(/^#{1,4}\s*(?:待處理|要你決定|To-?dos?|Decisions for you)(?=\s|$|[（(])/m)
  return at < 0 ? (text ? text + '\n\n' + note : note) : text.slice(0, at) + note + '\n\n' + text.slice(at)
}

export const register: Register = on => {
  // The report format the page relies on rides along with every prompt, so a
  // running session follows it from its next turn (CLAUDE.md is read only at start;
  // prompt.compose is taken by another plugin before ours).
  on('session.receive', async ($, e, next) => {
    if (e.agentId === undefined && runningTurn) lateInputAt = Date.now()
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    seen('prompt.submit')
    if (e.turnId && runningTurn) lateInputAt = Date.now()
    if (hasOfficeCtx(e.text ?? '')) return next(e)   // a page instruction carries its own (deliver)
    return next({ ...e, context: await turnContext($, e.text ?? '', [...(e.context ?? [])]) })
  })
  on('session.start', async ($, e, next) => {
    // some team members' reloads never reached the 'load' line, and with it no event of theirs was logged for
    // hours: say how far the start got, and log on, instead of going silent
    loadStep = 'next'
    $.clock.after(LOAD_STALL_MS, () => { void (async () => {
      if (eventsReady || isBridge) return   // the bridge has no desk, so no 'load' line
      if (!officeDir) { home = (await $.env.get('HOME')) ?? ''; officeDir = `${home}/.claude/office` }
      logEvent($, 'load-stalled', { step: loadStep, session: (await $.session.id().catch(() => '')).slice(0, 8) })
      eventsReady = true
    })() })
    const started = await next(e)
    loadStep = 'env'
    home = (await $.env.get('HOME')) ?? ''
    const dirEnv = ((await $.env.get('CLAUDE_OFFICE_DIR')) ?? '').trim().replace(/\/+$/, '')
    officeDirSet = !!dirEnv && dirEnv !== `${home}/.claude/office`
    officeDir = officeDirSet ? dirEnv : `${home}/.claude/office`
    outbox = ((await $.env.get('CLAUDE_OFFICE_OUTBOX')) ?? '').trim().replace(/\/+$/, '') || `${home}/SessionOffice/交件`
    outboxShown = ((await $.env.get('CLAUDE_OFFICE_OUTBOX_HOST')) ?? '').trim().replace(/\/+$/, '') || tilde(outbox)
    const pluginDirs = ((await $.env.get('CLAUDE_CODE_PLUGIN_DIRS')) ?? '').trim()
    const termEnv = ((await $.env.get('CLAUDE_OFFICE_TERMINAL')) ?? '').trim()
    terminal = termEnv === 'tmux' || termEnv === 'iterm' ? termEnv : (await $.env.get('TMUX')) ? 'tmux' : 'iterm'
    tabEnv = officeDirSet ? `export CLAUDE_OFFICE_DIR=${shellQuote(officeDir)} OFFICE_HOOK_DIR=${shellQuote(`${officeDir}/hook`)}${pluginDirs ? ` CLAUDE_CODE_PLUGIN_DIRS=${shellQuote(pluginDirs)}` : ''}; ` : ''
    loadStep = 'config'
    await loadConfig($)
    const sessionId = await $.session.id()
    isBridge = (await $.env.get('CLAUDE_OFFICE_BRIDGE')) === '1' || (await $.store.get(storeKey('bridgeSessionId'))) === sessionId
    if (!e.isInteractive && (await $.env.get('CLAUDE_OFFICE_HEADLESS')) !== '1') { eventsReady = true; return started }
    // a session that is not a colleague, such as the login office-setup opens: it takes no desk (2026-12-23: the login sat
    // down as the office's first desk, so the page's getting-started steps ticked 開第一個 session before any was opened)
    if ((await $.env.get('CLAUDE_OFFICE_OFF')) === '1') { eventsReady = true; return started }
    await $.command.register({ name: 'office', description: 'Session Office: link, this desk, `name <text>`, `project <name>`, `doctor`, `bridge`' })

    loadStep = 'desk'
    if (!isBridge) {
      const launch = daemonLaunch(await ownLineage($))
      const fromDaemon = launch.daemon
      me = {
        id: await $.session.id(),
        label: basename(e.cwd),
        title: ((fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_TITLE')) ?? '').trim(),
        cwd: e.cwd,
        branch: await branchOf($, e.cwd),
        state: 'idle',
        task: '',
        activity: '剛上線',
        report: '',
        reportedAt: null,
        startedAt: Date.now(),
        procAt: Date.now(),
        seenAt: Date.now(),
        stateAt: Date.now(),
        instructionDoneAt: null,
        pid: await ownPid($),
        tty: await ownTty($),
        blocked: null,
        ask: null,
        projectManual: ((fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_PROJECT')) ?? '').trim().slice(0, 60) || null,   // the topic typed in the page's new-session window
        // a project team: given when the page (a lead) or a lead (a member) opened the session
        role: ((r: string | undefined) => r === 'lead' || r === 'member' ? r : null)(fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_ROLE')),
        lead: ((fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_LEAD')) ?? '').trim() || null,
        cap: Number(fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_CAP')) || null,
        continuedFrom: launch.forkOf,
        strayFromDaemon: launch.daemon && !launch.forkOf,
        daemon: launch.daemon,
      }
      if (launch.daemon) logEvent($, 'daemonLaunch', { forkOf: launch.forkOf })
      // a reload (or /resume) of a session that already has a desk keeps what the
      // old desk knew: above all which page instruction it last ran, or the one
      // still in its inbox would run a second time
      try {
        let prev: Partial<Desk> | null = null
        try { const own = JSON.parse(await $.fs.read(deskPath(me.id))) as Partial<Desk>; if (own.id === me.id) prev = own } catch { /* none under this id */ }
        Object.assign(me, launchMarks(launch, prev))
        // /clear and /resume give the process a new session id while the mod keeps the old desk; a reload after that
        // looked under the new id, found nothing, and ran the last page instruction again (the bridge hands its inbox over)
        // a conversation moved to the background carries on the desk it was moved from
        if (!prev && launch.forkOf) { try { const d = JSON.parse(await $.fs.read(deskPath(launch.forkOf))) as Partial<Desk>; if (d.id === launch.forkOf && d.state !== 'gone') prev = d } catch { /* that desk is gone */ } }
        if (!prev && typeof me.pid === 'number') {
          for (const f of await $.fs.list(deskDir()).catch(() => [])) {
            if (!f.name.endsWith('.json')) continue
            try {
              const d = JSON.parse(await $.fs.read(`${deskDir()}/${f.name}`)) as Partial<Desk>
              if (d.pid === me.pid && d.id !== me.id && d.state !== 'gone' && (!prev || (d.seenAt ?? 0) > (prev.seenAt ?? 0))) prev = d
            } catch { /* half written */ }
          }
        }
        if (prev) {
          me.instructionDoneAt = prev.instructionDoneAt ?? null
          if (typeof prev.startedAt === 'number') me.startedAt = prev.startedAt
          if (!me.title && prev.title) me.title = prev.title
          if (Array.isArray(prev.history)) me.history = prev.history
          if (prev.ctx && prev.ctx.tokens !== null) me.ctx = prev.ctx    // the health bar survives a resume until the next turn measures it
          // and the usage it last saw keeps its time: rebuilt without it, the reload stamped an idle desk's 40-minute-old
          // numbers as new, and the page took them over the busy desks' fresh ones
          if (prev.limits) { me.limits = prev.limits; me.limitsAt = prev.limitsAt ?? null }
          // the desk's own choice beats CLAUDE_OFFICE_PROJECT: that is only the topic the session was opened with,
          // and it stays in the environment, so it would undo a later /office project on every reload
          if (prev.projectManual !== undefined) me.projectManual = prev.projectManual
          if (prev.asked) me.asked = prev.asked
          // the environment carries the role only in the process that was opened with it (a model switch starts another)
          if (!me.role && prev.role) Object.assign(me, { role: prev.role, lead: prev.lead ?? null, cap: prev.cap ?? null })
          // and what the page shows: the task, and a report still waiting for you
          if (prev.task) me.task = prev.task
          if (prev.state === 'reporting' && prev.report) Object.assign(me, { state: 'reporting', activity: prev.activity ?? me.activity, report: prev.report, reportedAt: prev.reportedAt ?? null, blocked: prev.blocked ?? null, ask: prev.ask ?? null })
          else if (prev.report) Object.assign(me, { report: prev.report, reportedAt: prev.reportedAt ?? null })
          // a reload is not a state change: keep when the state began (an older desk has no stateAt, so its last report stands in)
          // the same process reloading the mod mid-turn is still at work: it does not drop to idle until the turn ends
          if (prev.state === 'working' && prev.pid === me.pid) Object.assign(me, { state: 'working', activity: prev.activity ?? me.activity })
          // a report held for members comes back with the reload and is watched again
          // a report with questions held behind background work (before questions stopped waiting) comes over now
          if (prev.pid === me.pid && prev.state === 'working' && prev.bg?.n && prev.asked && prev.asked.at === prev.reportedAt && prev.report) Object.assign(me, { state: 'reporting', activity: '等你回覆', bg: null })
          if (prev.held && prev.pid === me.pid && prev.state === 'working') { me.held = prev.held; const h = prev.held; $.clock.after(1000, () => { if (me?.held?.at !== h.at) return; if (h.final.asked) { releaseHeld($); void saveDesk($) } else watchMembers($, h.at) }) }
          // nor is it news: an idle desk keeps saying what it last did (已回報、已回覆 X), not 剛上線
          else if (prev.state === 'idle' && prev.pid === me.pid && prev.activity) me.activity = prev.activity
          // and the turn is still whoever started it: without this, a member's turn a lead started would end at your desk
          if (prev.pid === me.pid && prev.turnOf) {
            // a background task's notification carries on the last turn's origin even after it ended, so the origin
            // comes back whatever the state; whether it told its lead belongs to a turn still running
            turnFrom = prev.turnOf.from
            if (prev.state === 'working') toldLead = prev.turnOf.toldLead
            for (const t of prev.turnOf.sentFor ?? []) sentFor.add(t)
            me.turnOf = prev.turnOf
          }
          // a level picked on the page lasts as long as the process; a model switch starts a new one at its default
          if (prev.pid === me.pid && prev.effortPinned) me.effortPinned = prev.effortPinned
          // the page's effort line, which a reload otherwise leaves empty until the next request: kept within the process,
          // and across a resume only when it was the session's default, not a level picked for the old process
          if (prev.effort && (prev.pid === me.pid || !prev.effortPinned)) me.effort = prev.effort
          if (prev.state === me.state) me.stateAt = typeof prev.stateAt === 'number' ? prev.stateAt : (prev.reportedAt ?? me.stateAt)
          // this process is the bridge waking a sleeping desk (claude --resume): the conversation is back, the
          // page instruction that woke it is in the inbox, and the teammates' messages queued meanwhile follow
          if (prev.state === 'sleeping') {
            Object.assign(me, { state: 'idle', activity: '醒來，接著這段對話', sleptAt: null, waking: null })
            logEvent($, 'wake', { sleptFor: typeof prev.sleptAt === 'number' ? Math.round((Date.now() - prev.sleptAt) / 60_000) : null })
            if (typeof prev.tty === 'string' && prev.tty !== me.tty) void closeTerminal($, prev.tty, null)
            $.clock.after(4000, () => { void deliverWakeQueue($) })
          }
          // this process is the end of a model switch from the page: the old tab goes
          if (prev.switching) {
            me.switching = null
            me.activity = `已換成 ${prev.switching.to}`
            if (typeof prev.tty === 'string' && prev.tty !== me.tty) void closeTerminal($, prev.tty, null)
          }
        }
      } catch { /* no desk yet */ }
      loadStep = 'roster'
      await $.store.set(instanceKey(me.id), INSTANCE).catch(() => {})
      // the copy this one replaces may have ended its turn as this one loaded: its last state (等你回覆) was read too
      // early above, or never written (its saveDesk found itself replaced and left it in last/<id>.json). A moment
      // later, the newer of that and the desk file is taken over, so the page does not show 工作中 for an answer
      let lateState: string | null = null
      await $.clock.sleep(400).catch(() => {})
      try {
        const cands: Array<Partial<Desk> | null> = []
        for (const path of [deskPath(me.id), lastPath(me.id)]) { try { cands.push(JSON.parse(await $.fs.read(path))) } catch { cands.push(null) } }
        const late = newerFinalState(me, cands)
        if (late) {
          Object.assign(me, { state: late.state, stateAt: late.stateAt, activity: late.activity ?? me.activity, report: late.report ?? me.report, reportedAt: late.reportedAt ?? me.reportedAt, blocked: late.blocked ?? null, ask: late.ask ?? null, asked: late.asked ?? me.asked, bg: late.bg ?? null, held: late.held ?? null })
          lateState = String(late.state)
        }
        await $.process.run(['rm', '-f', lastPath(me.id)], { timeoutMs: 5000 }).catch(() => {})
      } catch { /* nothing left behind */ }
      // a session resumed after its desk was cleared (a reboot) has no role in its environment: the roster has it
      const roster = (await readRoster($, me.id)) ?? (launch.forkOf ? await readRoster($, launch.forkOf) : null)
      if (launch.forkOf) await carryOn($, launch.forkOf)
      // a lead taken over by a fresh one leaves on its own once its turn is over (leaveIfTakenOver), not mid-turn here
      if (roster?.dismissedAt && !(roster.takenBy && roster.role === 'lead')) {
        // dismissed before: it leaves again, tab and all, as the dismissal meant
        logEvent($, 'dismissedBack', { project: roster.project })
        me.closeTab = true    // the bridge closes its tab once the desk is gone, as it does for 開除
        $.clock.after(2000, () => { void leaveOffice($) })
        return started
      }
      if (roster && !me.role) {
        Object.assign(me, { role: roster.role, lead: roster.lead, cap: roster.cap })
        if (me.projectManual == null && roster.project) me.projectManual = roster.project
      }
      // what the session wrote to its roster since it started (a new lead it followed, a limit changed on the page)
      // outlasts the environment it was opened with: each reload read CLAUDE_OFFICE_LEAD／CAP back over it
      else if (roster && roster.role === me.role) {
        if (roster.lead) me.lead = roster.lead
        if (roster.cap) me.cap = roster.cap
      }
      loadStep = 'title'
      // a reload must not hand the session back a name it has since been renamed from
      const named = await sessionTitle($)
      if (named) me.title = named
      loadStep = 'model'
      await noteModel($)
      await setProject($)
      logEvent($, 'load', { state: me.state, ...(lateState ? { late: lateState } : {}), project: me.project ?? null, projectBy: me.projectBy ?? null, topic: ((fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_PROJECT')) ?? '').trim() || null })
      eventsReady = true
      if (me.role) {
        const r: Roster = { role: me.role, lead: me.lead ?? null, cap: me.cap ?? null, project: me.projectManual ?? rootOf(me.project) ?? null }
        if (JSON.stringify(r) !== JSON.stringify(roster && { role: roster.role, lead: roster.lead, cap: roster.cap, project: roster.project })) await writeRoster($, me.id, r)
      }
      await takeOver($, ((fromDaemon ? undefined : await $.env.get('CLAUDE_OFFICE_TAKEOVER')) ?? '').trim()).catch(error => report($, `takeover: ${String(error)}`))
      await refreshUsage($)
      await saveDesk($)
      // only a name the engine lost (kept on the desk) goes back through /rename; every save of this file reloads the mod in every session
      if (me.title && !named) await handTitle($, me.title)
      // lets you say "rename yourself to …" in the chat or from the page
      try {
        await $.tool.register({
          name: 'rename',
          description: "Sets this session's nameplate in Session Office. Use only when the user asks to rename this session or its desk. An empty title clears the nameplate.",
          inputSchema: { type: 'object', properties: { title: { type: 'string', description: 'The new name, at most 60 characters.' } }, required: ['title'] },
          isDeferred: false,
        })
      } catch (error) { report($, `rename tool not registered: ${String(error)}`) }
      try {
        await $.tool.register({
          name: 'board',
          description: "Session Office project board: the lead's status card (where the project stands, decisions, what the next lead must know) and the user's. `read` lists the cards (`include_archived` adds the replaced ones); `post` (lead only) replaces the lead's card. Members keep their progress in their task with the `task` tool instead. Technical coordination with a teammate (interfaces, who edits a shared file, naming, ordering) goes to that session by message, not to the user.",
          inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['read', 'post'] }, text: { type: 'string', description: 'post: your card, at most 1000 characters; it replaces your earlier one.' }, include_archived: { type: 'boolean', description: 'read: also list the replaced cards.' } }, required: ['action'] },
          isDeferred: false,
        })
      } catch (error) { report($, `board tool not registered: ${String(error)}`) }
      try {
        await $.tool.register({
          name: 'task',
          description: "Session Office task list of this project: what is to be done, who does it, and where it is stuck. `list` shows it; `add` a task (title, and owner/role when it is given out); `update` one by its number: its status as it moves (進行中 → 待驗收 → 完成), or 卡住 with the reason and who it waits on (使用者 for the user, or a teammate's name). The page shows the user every stuck task, so mark one 卡住 as soon as you are blocked and 進行中 again once you are not.",
          inputSchema: { type: 'object', properties: {
            action: { type: 'string', enum: ['list', 'add', 'update'] },
            no: { type: 'number', description: 'update: the task number.' },
            title: { type: 'string', description: 'add (required) or update: what the task is, one short line (under 30 characters); scope and when it is done go elsewhere.' },
            role: { type: 'string', enum: TASK_ROLES, description: 'The part the owner plays in it: 實作 (build), 驗收 (verify someone else\'s work), 查證 (look up).' },
            owner: { type: 'string', description: 'The session doing it (its name).' },
            status: { type: 'string', enum: TASK_STATUS },
            reason: { type: 'string', description: 'With status 卡住: what it is stuck on, one short sentence.' },
            waiting: { type: 'string', description: 'With status 卡住: who it waits on: 使用者, or a teammate\'s name.' },
          }, required: ['action'] },
          isDeferred: false,
        })
      } catch (error) { report($, `task tool not registered: ${String(error)}`) }
      try {
        // the two Jira actions exist only in an office with Jira: without it a session never sees them
        const jiraActions = cfg.jira ? ['import', 'inbox'] : []
        await $.tool.register({
          name: 'work',
          description: "Session Office work list: what the user works on (tickets, or items of their own), each with a status, a parent, links and a note; the page shows it. `list` reads it; `add` a card (key: a ticket key such as PROJ-7 or a short name such as vm-upgrade, and a title); `update` its status (待做, 進行中, 等人 with `waiting`, 完成), parent, note or title; `link` two cards (kind: what `to` is to `key`: 相關, 後續, 前置, 擋住, 被擋); `unlink`; `remove`" + (cfg.jira ? "; `import` fetches the named Jira tickets into cards (keys), or refreshes the Jira cards already listed when none are named; `inbox` lists the user's open Jira tickets that are not on the list yet, without adding any: for when the user asks what is new on Jira, or whether anything is waiting for them" : '') + ". Keep what you work on current here: add it when you start, move its status as it goes.",
          inputSchema: { type: 'object', properties: {
            action: { type: 'string', enum: ['list', 'add', 'update', 'link', 'unlink', 'remove', ...jiraActions] },
            key: { type: 'string', description: 'The card: a ticket key (PROJ-7) or a short name (letters, digits, hyphens; up to 31 characters).' },
            title: { type: 'string', description: 'add (required) or update: one short line.' },
            status: { type: 'string', enum: WORK_STATUS },
            waiting: { type: 'string', description: 'With status 等人: who or what it waits on.' },
            parent: { type: 'string', description: "The parent card's key (a sub-ticket's parent ticket); empty clears it." },
            note: { type: 'string', description: 'A few lines on where it stands, what it depends on; empty clears it.' },
            to: { type: 'string', description: 'link / unlink: the other card.' },
            kind: { type: 'string', enum: Object.keys(WORK_LINKS), description: 'link: what `to` is to `key`.' },
            ...(cfg.jira ? { keys: { type: 'array', items: { type: 'string' }, description: 'import: the Jira tickets to fetch; none refreshes the Jira cards already on the list.' } } : {}),
          }, required: ['action'] },
          isDeferred: false,
        })
      } catch (error) { report($, `work tool not registered: ${String(error)}`) }
      try {
        await $.tool.register({
          name: 'hire',
          description: "Session Office, for a project lead only: open a new member session for your project with its first dispatch. Only after the user approved the plan, and within the member limit.",
          inputSchema: { type: 'object', properties: {
            name: { type: 'string', description: "The member's name on its desk (unique in the office), e.g. 'Checkout 實作 A'." },
            task: { type: 'string', description: 'The dispatch: role, scope (what to do, what not to touch), when it is done, report back to you.' },
            cwd: { type: 'string', description: 'The folder it works in; your own folder when left out.' },
            clone: { type: 'boolean', description: 'Give it its own clone of the repo: only when two members must build in one repo at once and the user agreed; the new clone waits on the trust prompt until the user answers it.' },
          }, required: ['name', 'task'] },
          isDeferred: false,
        })
      } catch (error) { report($, `hire tool not registered: ${String(error)}`) }
      try {
        await $.tool.register({
          name: 'dismiss',
          description: "Session Office, for a project lead only: close a member's session once it has wrapped up and reported (no unpushed commits, nothing running). Used when the project is wrapped up.",
          inputSchema: { type: 'object', properties: {
            name: { type: 'string', description: "The member's name on its desk." },
          }, required: ['name'] },
          isDeferred: false,
        })
      } catch (error) { report($, `dismiss tool not registered: ${String(error)}`) }
      try {
        await $.tool.register({
          name: 'handover',
          description: "Session Office, for a project lead only: hand the team over to a fresh lead session of the same name, when your conversation has grown too large. Bring your handoff file up to date first. The new lead reads it, carries on with the approved plan, takes over your to-do file, and closes this session once it is in; your members keep reporting to the same name.",
          inputSchema: { type: 'object', properties: {}, required: [] },
          isDeferred: false,
        })
      } catch (error) { report($, `handover tool not registered: ${String(error)}`) }
      await $.process.run(['mkdir', '-p', taskPostDir(), hiresDir(), hiredDir(), dirname(handoffPath('x'))], { timeoutMs: 5000 }).catch(() => {})
      await $.process.run(['mkdir', '-p', boardPostDir(), workPostDir()], { timeoutMs: 5000 }).catch(() => {})
      $.clock.after(15_000, () => { void startupCheck($) })
    }

    let tick = 0
    $.clock.every(TICK_MS, async () => {
      tick += 1
      if (isBridge) return bridgeTick($)
      if (!me) return
      if (tick % HEARTBEAT_EVERY === 0) {
        // the session's directory moves with /cd and the host (a session opened above its repos)
        const cwd = await $.session.cwd().catch(() => me!.cwd)
        const moved = !!cwd && cwd !== me.cwd
        if (moved) { me.cwd = cwd; me.label = basename(cwd) }
        const branch = await branchOf($, me.cwd)
        if (moved || branch !== me.branch) { me.branch = branch; await setProject($) }
        // a roster written after this session loaded (a team put back by hand) takes effect without a restart
        if (!me.role) {
          const r = await readRoster($, me.id)
          if (r && !r.dismissedAt) {
            Object.assign(me, { role: r.role, lead: r.lead, cap: r.cap })
            if (me.projectManual == null && r.project) me.projectManual = r.project
            await setProject($)
          }
        }
        await followNewLead($)
        const named = await sessionTitle($)
        if (handingTitle && (named === handingTitle.title || Date.now() - handingTitle.at > 30 * 60_000)) handingTitle = null
        if (named && !handingTitle && named !== me.title) { me.title = named; await setProject($) }
        await refreshUsage($)
        await saveDesk($)
      }
      if (me.role === 'lead' && tick % 2 === 0) { await leaveIfTakenOver($); if (!me) return }
      await checkPermission($)
      await takeInstruction($)
      await checkDelivery($)
      await healStuck($)
    })
    return started
  })

  on('tool.call', { tool: 'mcp__office__rename' }, async ($, e) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    const title = String((e as unknown as { title?: unknown }).title ?? '').trim().slice(0, 60)
    rename($, title)
    return { result: title ? `Nameplate set to "${title}".` : 'Nameplate cleared; it shows the first task again.' }
  })

  on('tool.call', { tool: 'mcp__office__hire' }, async ($, e) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    const team = rootOf(me.project)
    if (me.role !== 'lead' || !team) return { deny: 'Only a project lead hires; this session is not one.' }
    const a = e as unknown as { name?: string; task?: string; cwd?: string; clone?: boolean }
    const name = String(a.name ?? '').trim().slice(0, 40), task = String(a.task ?? '').trim()
    // a hire turned down for its name is not work given out yet
    const unnamed = name && task ? hireNameNoKey(name, task) : ''
    if (unnamed) return { deny: unnamed }
    if (!name || !task) return { deny: 'hire needs a name and the dispatch (task).' }
    // the members now in the office (desks of this project opened as members), with the hires asked or opened whose desk
    // is not up yet
    const desks: Desk[] = []
    for (const f of (await $.process.run(['ls', deskDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(x => x.endsWith('.json'))) {
      try { desks.push(JSON.parse(await $.fs.read(`${deskDir()}/${f}`)) as Desk) } catch { /* half-written */ }
    }
    const held = teamTaken(team, desks, await readHireAsks($), (await readHired($)).map(x => x.h), Date.now())
    const members = held.members, taken = held.names.has(name)
    const cap = me.cap ?? TEAM_CAP
    if (members >= cap) return { deny: `The team already has ${members} members (limit ${cap}), counting hires not on a desk yet. Ask the user under \`## ${DECIDE_HEADING()}\` before hiring more, or give the work to a member you have.` }
    if (taken) return { deny: `A desk named "${name}" is already in the office; pick another name.` }
    const cwd = String(a.cwd ?? '').trim().replace(/^~(?=\/|$)/, home) || me.cwd
    // a folder Claude Code was never told to trust stops the new session at that prompt, which only the user answers
    if (!a.clone) {
      const untrusted = await untrustedFolder($, cwd)
      if (untrusted) return { deny: `"${untrusted}" has never been trusted in Claude Code, so the new session would stop at the trust prompt until the user answers it at the computer. Hire it in a trusted folder instead (${(await trustedAncestor($, cwd)) ?? 'one you already work in'}) and give it the repo's path in the dispatch; only if it must start inside this repo, list it for the user as a 〔等你・電腦〕 to-do and say which tab waits.` }
    }
    const at = Date.now()
    await $.fs.write(`${hiresDir()}/${me.id}-${at}.json`, JSON.stringify({ project: team, lead: me.title || me.label, name, cwd, clone: !!a.clone, task, cap, at }))
    // only a hire that went out is work given out: one turned down (the limit, an untrusted folder) leaves the turn as it was
    leadDispatched = true
    return { result: `Hiring "${name}"${a.clone ? ' in its own clone' : ''}: the bridge opens it within a few seconds (a clone can take longer), with your dispatch as its first message. It answers you with SendMessage; if it does not come up, the office tells you.` }
  })
  // the member's own inbox gets /exit, as the page's 開除 button does
  on('tool.call', { tool: 'mcp__office__dismiss' }, async ($, e) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    const team = rootOf(me.project), lead = me.title || me.label
    if (me.role !== 'lead' || !team) return { deny: 'Only a project lead dismisses members; this session is not one.' }
    const name = String((e as unknown as { name?: string }).name ?? '').trim()
    let found: Desk | null = null
    for (const f of (await $.process.run(['ls', deskDir()], { timeoutMs: 5000 })).stdout.split('\n').filter(x => x.endsWith('.json'))) {
      try {
        const d = JSON.parse(await $.fs.read(`${deskDir()}/${f}`)) as Desk
        if ((d.title || '').trim() === name && d.role === 'member' && d.lead === lead && d.state !== 'gone') found = d
      } catch { /* half-written */ }
    }
    if (!found) return { deny: `No member named "${name}" on your team is in the office.` }
    const r = await readRoster($, found.id)
    await writeRoster($, found.id, { role: 'member', lead, cap: null, project: team, ...r, dismissedAt: Date.now() })
    await $.fs.write(inboxPath(found.id), JSON.stringify({ instruction: '/exit', instructionAt: Date.now() }))
    logEvent($, 'dismiss', { project: team, name })
    return { result: `"${name}" is told to leave; its desk clears within a few seconds.` }
  })
  // the fresh lead is opened by the bridge like a hire; it takes over this desk's to-do file and closes this session itself
  on('tool.call', { tool: 'mcp__office__handover' }, async ($) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    const team = rootOf(me.project), file = team ? handoffPath(team) : ''
    let handoffAt: number | null = null
    if (team) try { handoffAt = (await $.fs.stat(file)).mtimeMs } catch { /* none */ }
    const prior = await readHandover($, me.id)
    const refused = handoverRefused(me.role, team, handoffAt, prior && !prior.failed ? prior.at : 0, Date.now(), file)
    if (refused) return { deny: refused }
    const at = Date.now(), name = me.title || me.label
    // the entry first: a bridge round between the two writes finds the request without it and drops it
    await markHandover($, me.id, { at })
    await $.fs.write(`${hiresDir()}/${me.id}-${at}.json`, JSON.stringify({ kind: 'lead', project: team, lead: name, name, cwd: me.cwd, cap: me.cap ?? TEAM_CAP, from: me.id, task: '', at }))
    logEvent($, 'handoverAsked', { project: team })
    return { result: `A fresh lead named "${name}" opens within a few seconds and reads ${file}; it closes this session once it is in. End this turn with one line telling the user a fresh lead takes over from here.` }
  })
  on('tool.call', { tool: 'mcp__office__task' }, async ($, e) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    if (!me.role || !me.project) return { deny: 'The task list is for project teams; this session works alone.' }
    const a = e as unknown as Omit<Partial<TaskOp>, 'action'> & { action?: string }
    if (a.action === 'list') {
      try { return { result: tasksText(JSON.parse(await $.fs.read(taskFile(me.id)))) } } catch { return { result: 'No task list yet for this desk (the bridge has not synced it).' } }
    }
    if (a.action !== 'add' && a.action !== 'update') return { deny: 'action is list, add or update.' }
    if (a.action === 'add' && !String(a.title ?? '').trim()) return { deny: 'add needs a title.' }
    if (a.action === 'update' && typeof a.no !== 'number') return { deny: 'update needs the task number (no).' }
    let missing = ''
    if (a.action === 'update') {
      let synced: { items: Task[] } | null = null
      try { synced = JSON.parse(await $.fs.read(taskFile(me.id))) } catch { /* not synced yet: the bridge decides */ }
      missing = taskMissing(a.no!, synced)
    }
    if (a.status !== undefined && !TASK_STATUS.includes(a.status)) return { deny: `status is one of ${TASK_STATUS.join(', ')}.` }
    if (a.status === '卡住' && (!String(a.reason ?? '').trim() || !String(a.waiting ?? '').trim())) return { deny: '卡住 needs the reason and who it waits on (waiting).' }
    const at = Date.now()
    const op: TaskOp = { desk: me.id, by: me.title || me.label, at, action: a.action }
    for (const k of ['no', 'title', 'role', 'owner', 'status', 'reason', 'waiting'] as const) if (a[k] !== undefined) (op as Record<string, unknown>)[k] = a[k]
    await $.fs.write(`${taskPostDir()}/${me.id}-${at}.json`, JSON.stringify(op))
    return { result: a.action === 'add' ? 'Added; the bridge numbers it within a few seconds (`list` then shows the number).' : missing || `Task #${a.no} updated; the page shows it within a few seconds.` }
  })
  // by pattern: the engine's generated tool-name type lists only the tools that exist when it is built, and this one is new
  on('tool.call', { tool: /^mcp__office__work$/ }, async ($, e) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    const a = e as unknown as Partial<Omit<WorkOp, 'action'>> & { action?: string }
    if (a.action === 'list') return { result: workText((await readWork($)).items, cfg.jira?.site ?? null) }
    if (a.action === 'inbox') {
      if (!cfg.jira) return { result: 'Jira is not set up in this office (config.json has no `jira`), so there is no inbox to ask. The user adds cards by hand (the box on the page, or `work add`); to connect Jira, the user runs `install/install.sh --jira` or `office-setup jira`.' }
      const issues = await fetchJiraQuery($)
      if (!issues) return { result: `Jira could not be asked: ${jiraNote}. Nothing was added.` }
      const fresh = workInbox(issues, (await readWork($)).items)
      if (!fresh.length) return { result: `Jira has ${issues.length} open ticket(s) of yours and every one is on the work list already. Nothing was added.` }
      const lines = fresh.map(i => `${i.key} [${i.status}] (${i.type}) ${i.summary}${i.parent ? ` · ↳ ${i.parent}` : ''}`)
      return { result: `${fresh.length} of your ${issues.length} open Jira ticket(s) are not on the work list (tickets at ${cfg.jira.site}/browse/<key>):\n${lines.join('\n')}\nNothing was added: tell the user, and import the ones they name with \`work import keys=[...]\`.` }
    }
    const by = me.title || me.label, at = Date.now()
    if (a.action === 'import') {
      if (!cfg.jira) return { result: 'Jira is not set up in this office (config.json has no `jira`), so nothing is fetched. Add the card by hand with `work add`; to connect Jira, the user runs `install/install.sh --jira` (or `office-setup jira` in the container).' }
      const keys = (a.keys ?? []).map(k => String(k).trim()).filter(Boolean)
      const bad = keys.find(k => !WORK_KEY_RE.test(k))
      if (bad) return { deny: `"${bad}" is not a ticket key.` }
      await $.fs.write(`${workPostDir()}/${me.id}-${at}.json`, JSON.stringify({ by, at, action: 'import', keys } satisfies WorkOp))
      return { result: keys.length ? `Fetching ${keys.join(', ')} from Jira; the bridge updates the list within about ten seconds (then \`list\` shows them).` : 'Refreshing the Jira cards on the list; the bridge does it within about ten seconds.' }
    }
    if (!['add', 'update', 'link', 'unlink', 'remove'].includes(String(a.action))) return { deny: 'action is list, add, update, link, unlink, remove or import.' }
    const op: WorkOp = { by, at, action: a.action as WorkOp['action'] }
    for (const k of ['key', 'title', 'status', 'waiting', 'parent', 'note', 'to', 'kind'] as const) if (a[k] !== undefined) (op as Record<string, unknown>)[k] = String(a[k])
    // the same checks the bridge makes, so a refusal comes now and not in the events log
    const r = applyWorkOp((await readWork($)).items, op)
    if (r.error) return { deny: r.error + '.' }
    if (op.status === '等人' && !String(op.waiting ?? '').trim()) return { deny: '等人 needs `waiting`: who or what it waits on.' }
    await $.fs.write(`${workPostDir()}/${me.id}-${at}.json`, JSON.stringify(op))
    return { result: `${r.key}: ${op.action} noted; the page shows it within a few seconds.` }
  })
  on('tool.call', { tool: 'mcp__office__board' }, async ($, e) => {
    if (!(await deskLoaded($)) || !me) return { deny: 'This session has no desk in Session Office.' }
    const { action, text, include_archived } = e as unknown as { action?: string; text?: string; include_archived?: boolean }
    let board: { project: string; notes: Note[] } | null = null
    try { board = JSON.parse(await $.fs.read(boardFile(me.id))) } catch { /* not synced yet */ }
    if (!me.role) return { deny: 'The board is for project teams; this session works alone.' }
    const noProject = 'This desk has no project, so there is no board.'
    const name = board?.project ?? rootOf(me.project) ?? 'this project'
    if (action === 'post') {
      const note = String(text ?? '').trim().slice(0, 1000)
      if (!note) return { deny: 'Nothing to post.' }
      if (me.role !== 'lead') return { deny: 'Only the lead posts on the board. Keep your progress in your task with the `task` tool; message your lead when the work is done, you are stuck, or you need a decision.' }
      if (!me.project) return { deny: noProject }
      const at = Date.now()
      await $.fs.write(`${boardPostDir()}/${me.id}-${at}.json`, JSON.stringify({ desk: me.id, by: me.title || me.label, text: note, at, ...(turnFrom === BOARD_WAKE_FROM ? { quiet: true } : {}) }))
      return { result: `Your card on the board of ${name} is updated (the earlier one is archived); the bridge publishes it within a few seconds.` }
    }
    if (!board) return { result: 'No board yet for this desk (the bridge has not synced it, or the desk has no project).' }
    return { result: board.notes.length ? BOARD_CONTEXT(board, !!include_archived) : `The board of ${board.project} is empty.` }
  })

  // /clear typed in the window: wipe the desk the same way (the page's /clear
  // goes through takeInstruction, which this hook does not see).
  on('command.run', { command: 'clear' }, async ($, e, next) => {
    if (me) patch($, { ...CLEARED, activity: '對話清空，等新任務' })
    const result = await next(e)
    if (me) { await refreshUsage($); await saveDesk($) }
    return result
  })
  // /rename typed in the window: the nameplate follows the session title
  on('command.run', { command: 'rename' }, async ($, e, next) => {
    const result = await next(e)
    handingTitle = null
    const named = e.args.trim() || (/renamed to:\s*(.+)$/m.exec(String((result as { text?: unknown }).text ?? ''))?.[1] ?? '').trim()
    if (me && named && named !== me.title) patch($, { title: named.slice(0, 60) })
    return result
  })
  // /model typed in the terminal: the page shows the new model now, not at the next turn
  on('command.run', { command: 'model' }, async ($, e, next) => {
    const result = await next(e)
    await noteModel($)
    return result
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId === undefined && e.trigger !== 'precompute') seen('session.compact')
    const result = await next(e)
    if (me && e.agentId === undefined && e.trigger !== 'precompute' && !('skip' in result)) estimateContextAfterCompaction($, result.tokensAfter)
    return result
  })
  // a compaction takes a minute or so with no turn running: show it as work, so the desk does not look like it ignored the command
  on('command.run', { command: 'compact' }, async ($, e, next) => {
    const before = me && me.state !== 'working' ? { state: me.state, activity: me.activity } : null
    if (before) patch($, { state: 'working', activity: '壓縮對話中' })
    try { return await next(e) }
    finally {
      if (me) estimateContextAfterCompaction($)
      if (before && me?.activity === '壓縮對話中') patch($, { state: before.state, activity: '已壓縮對話' })
    }
  })

  on('command.run', { command: 'office' }, async ($, e) => {
    const [sub, ...rest] = e.args.trim().split(/\s+/)
    if (sub === 'name' && me) {
      const title = rest.join(' ').trim()
      rename($, title)
      return { text: title ? `桌牌改成「${title}」。` : '桌牌清掉了，改回顯示第一句任務。' }
    }
    if (sub === 'project' && me) {
      me.projectManual = rest.join(' ').trim().slice(0, 60)
      await setProject($)
      return { text: me.projectManual ? `專案改成「${me.project}」。` : `專案改回自動判斷。${projectText()}` }
    }
    if (sub === 'doctor') return { text: await doctor($) }
    if (sub === 'status') {
      return {
        text: [
          `角色：${isBridge ? '橋接' : '工作視窗'}`,
          `最近一輪：${lastTick.at ? Math.round((Date.now() - lastTick.at) / 1000) + ' 秒前' : '無'} · ${lastTick.note}`,
          `工具：${toolReady ? (dbTools === 'new' ? 'claude-artifacts 已載入' : 'ArtifactData 已載入') : '資料庫工具未載入'}`,
          ...(isBridge ? [`工作清單：${workNote}`, `Jira：${jiraNote}`] : []),
        ].join('\n'),
      }
    }
    if (sub === 'bridge' && rest[0] === 'off') {
      isBridge = false
      await $.store.delete(storeKey('bridgeSessionId'))
      return { text: '這個 session 不再是橋接。' }
    }
    if (sub === 'bridge') {
      await $.store.set(storeKey('bridgeSessionId'), await $.session.id())
      if (me) {
        patch($, { state: 'gone' })
        await saveDesk($)
        me = null
      }
      isBridge = true
      return { text: '這個 session 現在是辦公室的橋接：每 5 秒把 ~/.claude/office/ 的桌卡同步進頁面，並把頁面上的指令送回各 session。要在 default 或 acceptEdits 模式下才寫得進去。' }
    }
    return {
      text: [
        `Session Office：${OFFICE_URL || '（~/.claude/office/config.json 還沒設定 officeUrl）'}`,
        isBridge ? '角色：橋接（不佔桌子）' : `這個 session 的桌卡：${me ? `${me.title || me.label} · ${me.branch ?? '(no branch)'} · ${me.state}` : '尚未建立'}`,
        await checkSummary($),
        '指令：/office name <桌牌>、/office doctor、/office bridge、/office bridge off、/office status',
      ].join('\n'),
    }
  })

  on('classic.PreModelSwitch', async ($, e, next) => {
    if (e.source === 'command' && Date.now() - pageModelSwitchAt < 30_000) {
      pageModelSwitchAt = 0
      return { permissionDecision: 'allow', permissionDecisionReason: 'office: the model picked on the page' }
    }
    return next(e)
  })

  on('turn.start', async ($, original, next) => {
    const e = hasOfficeCtx(original.text ?? '') ? { ...original, text: ownWords(original.text) } : original
    if (e.agentId === undefined) seen('turn.start')
    const mate = e.agentId === undefined ? teammateOf(e.text) : null
    let stopNow = false
    // a background task's notification carries on for whoever started the task
    if (e.agentId === undefined) { runningTurn = e.turnId; autoBlocks = []; toldLead = false; leadDispatched = false; if (!NOTIFICATION_RE.test(e.text ?? '')) turnFrom = mate?.name ?? routedFrom(e.text) ?? (boardWakeOf(e.text) !== null ? BOARD_WAKE_FROM : null) }
    // who started each turn: the record to find what else still sends a desk over and straight back
    if (e.agentId === undefined && me && eventsReady) logEvent($, 'turn', { by: NOTIFICATION_RE.test(e.text ?? '') ? 'notification' : turnFrom ?? (pendingInstruction && e.text.includes(pendingInstruction.text.slice(0, 200)) ? 'office' : 'you') })
    if (e.agentId === undefined && me) {
      const p: Partial<Desk> = { state: 'working', activity: '思考中', bg: null, relay: null, turnOf: turnNow() }
      // the person speaks to it again: the questions they answered by number are settled, the rest stay open
      if (turnFrom === null && !NOTIFICATION_RE.test(e.text ?? '')) {
        const left = me.asked ? questionsLeft(me.asked.report, e.text ?? '') : null
        p.asked = left ? { report: left, at: Date.now(), left: true } : null
      }
      if (pendingInstruction && e.text.includes(pendingInstruction.text.slice(0, 200))) {
        p.delivery = { at: pendingInstruction.at, state: 'delivered' }
        if (abortNextFor === pendingInstruction.at) stopNow = true    // paused from the page before it started
        pendingInstruction = null
      } else if (me.delivery?.state === 'failed') p.delivery = null    // typed in the terminal instead: the lost mark has served its purpose
      // an answer to its open questions ("1. a", "a") is not a new task: the task line keeps what it was asked to do
      const answer = !mate && !!me.asked && !!me.task && ANSWER_RE.test(e.text ?? '')
      const task = mate ? `${mate.name}：${firstLine(mate.body, 70)}` : isMetaPrompt(e.text) || answer ? '' : firstLine(e.text, 80)
      if (task) p.task = task
      // a session renamed some way the desk missed keeps that name, not this prompt
      if (task && !me.title) p.title = (await sessionTitle($)) || firstLine(e.text, 24)
      patch($, p)
      // an unnamed session takes its nameplate as its title, so the name on the page is the name to message it by
      if (p.title) void handTitle($, p.title)
    }
    const started = await next(original)
    if (stopNow) {
      abortNextFor = 0
      pausing = true
      $.turn.abort({ turnId: e.turnId }).catch(error => { pausing = false; report($, `pause at the start of the round failed: ${String(error)}`) })
    }
    return started
  })

  // the model and effort each main-loop request goes out with, for the page's info line
  on('turn.step', async function* ($, e, next) {
    // a mod reloaded as a turn began never saw its turn.start: each step names the turn, so it is picked up
    // here, and 暫停 and the desk's state work again instead of saying nothing runs
    if (e.agentId === undefined && !runningTurn && e.turnId) {
      runningTurn = e.turnId
      if (me && me.state !== 'working') patch($, { state: 'working', activity: '思考中' })
    }
    if (e.agentId === undefined) lastStepAt = Date.now()
    if (e.agentId === undefined && me?.effortPinned) e = { ...e, effort: me.effortPinned as typeof e.effort }
    if (e.agentId === undefined && me) {
      const effort = e.effort === undefined ? null : String(e.effort)
      if (e.model !== me.model || effort !== (me.effort ?? null)) patch($, { model: e.model, effort })
    }
    return yield* next(e)
  })

  // auto mode's classifier refuses with no dialog, so the page had nothing to answer: replying 「a」 or pasting an
  // approval there changed nothing and the desk retried into the same block (2026-12-21). On a desk's own main loop
  // its block becomes a question for the person instead: the dialog goes to the page like any other, 允許 or 拒絕.
  // Its reason is kept for the dialog; anything the engine itself refuses before the classifier is not raised here.
  on('tool.judge', async ($, e, next) => {
    const v = await next(e)
    if (v.decision === 'deny' && me && e.agentId === undefined && v.plugin === undefined) {
      autoBlocks.push(blockedStep(e.tool, e.input))
      logEvent($, 'judge', { tool: e.tool, saw: 'deny' })
    }
    return v
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined || !me) return next(e)
    if (me.role === 'lead' && LEAD_HANDS_ON_TOOLS.has(e.tool)) {
      const i = e as unknown as { command?: unknown; file_path?: unknown; path?: unknown; pattern?: unknown }
      const what = String(i.command ?? i.file_path ?? i.path ?? i.pattern ?? '')
      if (!what.includes('/.claude/office/')) handsOn.push(`${e.tool}: ${what.replace(/\s+/g, ' ').slice(0, 60)}`)
    }
    const bgIn = e as unknown as { run_in_background?: unknown; description?: unknown }
    if ((e.tool === 'Bash' || e.tool === 'Monitor') && bgIn.run_in_background === true && typeof bgIn.description === 'string') {
      if (bgStarted.size > 50) bgStarted.clear()
      bgStarted.set(bgIn.description, Date.now())
    }
    // work sent out on the person's behalf (or passed on while gathering it): the reply comes back here to be reported
    if (e.tool === 'SendMessage') {
      const to = String((e as unknown as { to?: unknown }).to ?? '').replace(/\s*\[[^\]]*\]\s*$/, '').trim()
      const asleep = await sendToSleeping($, to, String((e as unknown as { message?: unknown }).message ?? '')).catch(() => null)
      if (asleep) { patch($, { activity: `${to} 在休眠，訊息排隊等它醒來` }); return asleep as never }
      if (turnFrom === OFFICE_SENDER && to.toLowerCase() === OFFICE_SENDER.toLowerCase()) return { deny: `"${OFFICE_SENDER}" is the office's own notice, not a session: there is no one to answer, and this message would reach another session with a similar name. Just do what the notice asks.` }
      if (me.role === 'lead') leadDispatched = true
      if (me.role === 'member' && to === me.lead) toldLead = true
      // in a team the lead speaks to the user: a teammate's reply is never the person's errand
      else if (to && !me.role && (turnFrom === null || sentFor.has(turnFrom))) sentFor.add(to)
      patch($, { turnOf: turnNow() })
    }
    if (e.tool === 'AskUserQuestion') {
      // The model asks the person to choose. The dog brings the question to the
      // office; it can be answered there or in the terminal, whichever is first.
      const raw = (e as unknown as { questions?: AskQuestion[] }).questions ?? []
      const ask: AskQuestion[] = raw.map(q => ({ question: q.question, header: q.header, multiSelect: !!q.multiSelect, options: (q.options ?? []).map(o => ({ label: o.label, description: o.description })) }))
      const md = ask.map(q => `**${q.header}**　${q.question}\n` + q.options.map(o => `- **${o.label}**${o.description ? '：' + o.description : ''}`).join('\n')).join('\n\n')
      patch($, { state: 'reporting', activity: '等你選擇', blocked: 'question', ask, report: `### 需要你決定\n\n${md}`, reportedAt: Date.now() })
      let settled = false
      const fromPage = waitForAnswer($, ask, next.signal, () => settled)
      const fromTerminal = next(e)
      const first = await Promise.race([fromTerminal.then(r => ({ r })), fromPage.then(a => ({ a }))])
      settled = true
      patch($, { state: 'working', activity: '收到你的回答', blocked: null, ask: null })
      // outside auto mode the question came through the settings hook too: it stops waiting for 允許／拒絕
      try { const sid = await $.session.id(); if (await $.fs.exists(`${hookDir()}/perm-${sid}.json`)) await $.fs.write(`${hookDir()}/settled-${sid}`, String(Date.now())) } catch { /* no hook dir */ }
      if ('r' in first) return first.r
      if (!first.a) return fromTerminal                        // the wait ended without an answer
      return { result: { questions: raw, answers: first.a } } as never
    }
    patch($, { state: 'working', activity: describe(e as { tool: string } & Record<string, unknown>), actedAt: Date.now() }, { throttle: true })
    try { return await next(e) } finally {
      // The call that asked is over (returned, or refused and thrown), so its dialog was answered (here or from the
      // page): the settings hook stops waiting for the page. Only the call in the request file counts: two calls of
      // one turn can ask at once, and a third that never asked returns first (2026-12-25: a shell command returned,
      // both delete dialogs were taken as settled, and the second waited unseen in the terminal for days).
      try {
        const sid = await $.session.id(), path = `${hookDir()}/perm-${sid}.json`
        if (await $.fs.exists(path) && permAsks(JSON.parse(await $.fs.read(path)), e)) {
          permSettledAt = Date.now()
          await $.fs.write(`${hookDir()}/settled-${sid}`, String(permSettledAt))
          if (me?.blocked === 'permission') patch($, permHandled(me))
        }
      } catch { /* no hook dir, or a half-written file */ }
    }
  })
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) { runningTurn = null; seen('turn.complete') }
    if (e.agentId === undefined && me) {
      await refreshUsage($, true)
      if (e.reason === 'aborted') {
        // the stopped turn has no report of its own: say so under its task, and the last real report moves down to
        // 之前的回覆, rather than sitting under a task it did not answer (toYou false: nothing new to read)
        const retry = retryStep
        retryStep = null
        const at = Date.now(), report = retry !== null ? '_（等核准超過時限，你按了重試：這輪中斷，重跑那一步）_' : pausing ? '_（這輪被你暫停，沒有回報）_' : '_（這輪被中斷，沒有回報）_'
        const history = [...(me.history ?? []), { at, task: me.task, report, toYou: false }].slice(-HISTORY_KEEP)
        patch($, { state: retry !== null ? 'working' : 'idle', activity: retry !== null ? '重試等核准的那一步' : pausing ? '已暫停' : '被中斷', blocked: null, ask: null, bg: null, held: null, report, reportedAt: at, history })
        await todoSettle($, me.id, null)
        // sent once this turn has ended: a prompt submitted inside turn.complete would be taken as part of it. Sent even
        // when another round has started by then (a message that was queued behind the prompt took the slot): it then
        // waits behind that round; skipped, the step was never run again (2026-12-22 test)
        if (retry !== null) $.clock.after(1000, () => { if (me) void deliver($, { at: Date.now(), text: retryPrompt(retry), tries: 0, sentAt: 0 }) })
      }
      else {
        const report = clipReport(withBlocks((e.answer ?? '').trim(), autoBlocks)) || (e.reason === 'error' ? errorReport(await lastApiError($)) : `_（這輪沒有文字回覆：${e.reason === 'refusal' ? '模型拒絕' : e.reason}）_`)
        const at = Date.now()
        if (autoBlocks.length && me.role === 'member') patch($, { autoBlocked: { at, steps: [...new Set(autoBlocks)] } })
        // an instruction the office handed over, or a message that came after the last request, starts the next turn
        const followUp = pendingInstruction !== null || lateInputAt > lastStepAt
        const before = await todoSnapshot($, me.id)
        if (before) {
          const after = todoItems(await $.fs.read(todoPath(me.id)).catch(() => ''))
          if (e.reason === 'answer') {
            todoDrift = todoCheck(before, after, e.answer ?? '', todoPath(me.id), me.role === 'lead')
            await $.fs.write(todoDriftPath(me.id), todoDrift).catch(() => {})
          }
          // the next turn, already asked for, is checked from where this one left the file
          await todoSettle($, me.id, followUp ? after : null)
        }
        // a member's answer to a teammate is read by that teammate, on this computer: only a reply the user reads is checked
        if (e.reason === 'answer' && !(me.role === 'member' && turnFrom !== null)) {
          const paths = localFilesIn(e.answer ?? '', [outbox, outboxShown, tilde(outbox)])
          localFiles = paths.length ? LOCAL_FILE_CONTEXT(paths) : ''
          await $.fs.write(localFilesPath(me.id), localFiles).catch(() => {})
        }
        if (me.role === 'lead' && turnFrom === null && e.reason === 'answer' && !leadDispatched && (e.answer ?? '').length > LEAD_SOLO_REPLY) leadSoloReply = (e.answer ?? '').length
        // a teammate's errand is answered to that teammate; only a decision the person must make calls them over
        const noneLeft = NONE_LEFT_RE.test(decideSection(e.answer ?? '') ?? '')
        const asks = !!findDecide(e.answer ?? '') && !noneLeft && !(me.role === 'member' && toldLead)
        // a member never calls the person over from a turn they did not start: the lead speaks to them, and a
        // question the member left here instead shows in the project overview. Once the person is talking to the
        // member themselves (a merge only they can approve), their open question keeps the member at their desk.
        const quietMember = me.role === 'member' && turnFrom !== null
        // a lead passing on a member's finished work comes over like a turn you started: an idle desk saying 已回覆 X hid
        // the result you were waiting for (2026-12-09: a member's acceptance check, reported, and the person asked why not)
        const resultToYou = me.role === 'lead' && turnFrom !== null && turnFrom !== BOARD_WAKE_FROM && turnFrom !== OFFICE_SENDER && e.reason === 'answer' && RESULT_RE.test(stripTodos(e.answer ?? ''))
        const relay = e.reason === 'answer' && turnFrom !== null && !sentFor.has(turnFrom) && (!asks || quietMember) && !resultToYou ? turnFrom : null
        const asked = noneLeft ? { asked: null } : asks && (!quietMember || me.asked) ? { asked: { report, at } } : {}
        // a reply that went only to a teammate is marked, so the page counts just the reports you have not read; a lead's
        // reply after a member's report is the result passed on to you, so it counts as unread (it still does not walk over)
        const history = [...(me.history ?? []), { at, task: me.task, report, ...(relay && !me.asked && !(me.role === 'lead' && relay !== BOARD_WAKE_FROM) ? { toYou: false } : {}) }].slice(-HISTORY_KEEP)
        // with questions to the person still open it stays waiting at their desk; only a desk with nothing to ask goes back to rest
        // kept apart from the report: a board card waking the member a moment later replaced the report before the
        // bridge saw it, and the question never reached the lead
        if (relay && !me.asked && asks) me.pendingAsk = { report, at }
        // a turn you started is answered to you now; only one a member's report or a notice started waits for the rest
        // questions for you come now: holding them restarted at each member's report and pushed them back (2026-12-04)
        const busy = me.role === 'lead' && turnFrom !== null && !asks && !followUp && e.reason === 'answer' ? await busyMembers($) : []
        if (busy.length && me) {
          // held: the desk keeps working until the members are back, then turns to what it would have shown now
          const final: Partial<Desk> = relay && !me.asked
            ? { ...asked, state: 'idle', activity: relay === BOARD_WAKE_FROM ? '讀過公佈欄' : `已回覆 ${relay}`, relay }
            : { ...asked, state: 'reporting', activity: '等你回覆' }
          const heldHistory = history.map(h => (h.at === at ? { ...h, toYou: false } : h))
          patch($, { state: 'working', activity: membersActivity(busy), blocked: null, ask: null, report, reportedAt: at, history: heldHistory, bg: null, held: { at, final } })
          watchMembers($, at)
        }
        else if (relay && !me.asked) patch($, { ...asked, state: 'idle', activity: asks ? '有問題沒交給組長' : relay === BOARD_WAKE_FROM ? '讀過公佈欄' : `已回覆 ${relay}`, relay, blocked: null, ask: null, report, reportedAt: at, history, bg: null, held: null })
        else if (followUp) {
          patch($, { ...asked, state: 'working', activity: '接著處理剛收到的訊息', blocked: null, ask: null, report, reportedAt: at, history, bg: null, held: null })
          $.clock.after(FOLLOW_UP_WAIT_MS, () => {
            if (me && !runningTurn && me.reportedAt === at && me.state === 'working' && !me.bg) patch($, { state: 'reporting', activity: '等你回覆' })
          })
        }
        else patch($, { ...asked, state: 'reporting', activity: '等你回覆', blocked: null, ask: null, report, reportedAt: at, history, bg: null, held: null })
        // the Stop settings hook writes what is still running a moment later; the page lets a report settle 3 s
        // before the desk walks over, so one this check sends back to work never leaves its desk
        if (!followUp && !busy.length) $.clock.after(1500, () => { void checkBackground($, at) })
      }
      pausing = false
      // a mod reload waits for the turn to end and comes right after this hook: the report must be on disk by then,
      // or the new copy reads the old working state back and the desk never comes over
      await saveDesk($)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') { sentFor.clear(); shownFor = ''; shownLoaded = true; if (me) me.turnOf = null }
    if (me && (e.reason === 'clear' || e.reason === 'resume')) {
      // The conversation ends but the process goes on under a new id, with no
      // session.start: keep the desk, wipe the conversation's task and report.
      patch($, { state: 'idle', activity: e.reason === 'clear' ? '對話清空，等新任務' : '接回別的對話', task: '', title: '', report: '', reportedAt: null })
      await saveDesk($)
    } else if (me && (switching || sleeping)) {
      // the desk stays: the resumed process takes it over under the same id
      await saveDesk($)
      me = null
    } else if (me) {
      patch($, { state: 'gone', activity: '已下線' })
      await saveDesk($)
      await $.store.delete(instanceKey(me.id)).catch(() => {})
      me = null
    }
    return next(e)
  })
}
