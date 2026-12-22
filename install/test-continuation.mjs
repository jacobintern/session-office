#!/usr/bin/env node
// Checks how a session started by Claude Code's background daemon is told apart (daemonLaunch): office variables it
// inherited are not its own, and a conversation the daemon resumes (--fork-session --resume <old>) carries on the old
// desk; which desks the bridge then retires (retiredByContinuation); and when two live leads of one project are told,
// and which of them stands down (otherLeads, leadStandsDown).
// Pulls the code out of register.tsx and runs it on Node's own TypeScript support (Node 23.6+).
// Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const launch = cut('const UUID_RE', 'async function endSession(')
const retired = cut('function retiredByContinuation', '// a conversation moved to the background: the new session takes')
const leads = cut('function otherLeads', 'const DUP_LEAD_CONTEXT')
const dir = mkdtempSync(join(tmpdir(), 'continuation-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any
const rootOf = (p: string | null | undefined) => p ?? null
const projectOf = (d: Desk) => d.projectManual ?? rootOf(d.project) ?? null
${launch}
${retired}
${leads}
export { daemonLaunch, launchMarks, stopArgv, retiredByContinuation, otherLeads, leadStandsDown }
`)
const { daemonLaunch, launchMarks, stopArgv, retiredByContinuation, otherLeads, leadStandsDown } = await import(join(dir, 'm.mts'))

let failed = 0
const ok = (cond, name) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) failed++ }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// the process lines as ps printed them on 2026-12-21, nearest first
const OLD = 'd763158c-8106-416a-8dcb-1297f4d8f7f5', NEW = 'faa32875-a7cc-49df-a89a-291043129db9'
const forked = `/opt/homebrew/Caskroom/claude-code/2.1.345/claude --session-id ${NEW} --fork-session --resume /Users/u/.claude/projects/-Users-u-P/${OLD}.jsonl --plugin-dir /Users/u/.claude/office/live-mod`
const ptyHost = `/opt/homebrew/Caskroom/claude-code/2.1.345/claude --bg-pty-host /tmp/cc-daemon-502/0d20f9c8/pty/faa32875.sock 214 61 -- ${forked}`
ok(eq(daemonLaunch([forked, ptyHost, 'claude daemon']), { daemon: true, forkOf: OLD }), '移到背景的對話：由 daemon 帶起，接續原本那張桌')
ok(eq(daemonLaunch(['claude bg-spare --bg-spare /tmp/cc-daemon-502/0d20f9c8/spare/74691370.claim.sock', 'claude daemon']), { daemon: true, forkOf: null }), '被認領的 spare：不是任何人的接續，也不沿用環境變數')
ok(eq(daemonLaunch(['claude bg-pty-host --bg-pty-host /tmp/x.pty.sock 200 50 -- /opt/claude --bg-spare /tmp/s']), { daemon: true, forkOf: null }), '還在待命的 spare 也算 daemon 帶起的')
ok(eq(daemonLaunch(['claude --model opus', '-zsh', 'login -pfl u /bin/zsh']), { daemon: false, forkOf: null }), '一般在 terminal 開的 session：照舊讀環境變數')
ok(eq(daemonLaunch([`claude --fork-session --resume ${OLD}`, '-zsh']), { daemon: false, forkOf: null }), '自己在 terminal 分岔一段對話：是新的一桌，不接手原本那桌')
ok(eq(daemonLaunch([`claude --session-id ${NEW} --fork-session --resume=${OLD}`, ptyHost]), { daemon: true, forkOf: OLD }), '--resume=<id> 的寫法也認得')
ok(eq(daemonLaunch([`claude --session-id ${NEW} --fork-session --resume '/a b/${OLD}.jsonl'`, ptyHost]), { daemon: true, forkOf: OLD }), '路徑有空白、加了引號也認得')
ok(eq(daemonLaunch([`claude --session-id ${NEW} --resume /x/notes.jsonl --fork-session`, 'claude --bg-pty-host /tmp/p.sock 214 61 -- claude --resume /x/notes.jsonl --fork-session']), { daemon: true, forkOf: null }), '接續的不是 session id：不當成接續')
ok(eq(daemonLaunch([]), { daemon: false, forkOf: null }), '查不到 process：照舊')

{
  const fresh = { daemon: true, forkOf: null }, carry = { daemon: true, forkOf: OLD }, term = { daemon: false, forkOf: null }
  ok(eq(launchMarks(fresh, null), { strayFromDaemon: true, continuedFrom: null }), '第一次上線的 spare：標成空白')
  ok(eq(launchMarks(carry, null), { strayFromDaemon: false, continuedFrom: OLD }), '第一次上線的接續：記下接續自哪張')
  ok(eq(launchMarks(term, null), { strayFromDaemon: false, continuedFrom: null }), 'terminal 開的：都不標')
  ok(eq(launchMarks(fresh, { strayFromDaemon: false, continuedFrom: OLD }), { strayFromDaemon: false, continuedFrom: OLD }), '接續的組長被 daemon 用 --resume 重開：仍是接續，不變成空白')
  ok(eq(launchMarks(fresh, { strayFromDaemon: true, continuedFrom: null }), { strayFromDaemon: true, continuedFrom: null }), 'spare 被 kill 後重開：仍是空白')
  ok(eq(launchMarks(term, { strayFromDaemon: true }), { strayFromDaemon: true, continuedFrom: null }), '標記跟著桌卡走，不看這次怎麼開')
  ok(eq(launchMarks(fresh, { title: 'x' }), { strayFromDaemon: true, continuedFrom: null }), '修正前的舊桌卡沒有標記：照這次怎麼開來判斷')
}
ok(eq(stopArgv({ id: NEW, pid: 50958, daemon: true }), ['claude', 'stop', 'faa32875']), 'daemon 跑的 session：用 claude stop 停（kill 會被 daemon 重開）')
ok(eq(stopArgv({ id: NEW, pid: 123 }), ['kill', '-TERM', '123']), 'terminal 開的 session：照舊送 TERM')
ok(stopArgv({ id: NEW, pid: null }) === null, '沒有 pid 又不是 daemon 的：不動')
const desk = (id, extra = {}) => ({ id, state: 'idle', role: 'lead', projectManual: 'PROJ-100', title: 'PROJ-100 組長', startedAt: 1000, ...extra })
{
  const files = new Map([[OLD, desk(OLD)], [NEW, desk(NEW, { continuedFrom: OLD, startedAt: 2000 })], ['other', desk('other', { role: null, projectManual: null })]])
  ok(eq(retiredByContinuation(files, new Set()), [OLD]), '新桌接續了舊桌：舊桌退下')
  ok(eq(retiredByContinuation(files, new Set([NEW])), []), '接續的那桌已經死了：舊桌留著')
  ok(eq(retiredByContinuation(new Map([[NEW, desk(NEW, { continuedFrom: OLD })]]), new Set()), []), '舊桌已經不在：沒有要退的')
  ok(eq(retiredByContinuation(new Map([[OLD, desk(OLD, { state: 'gone' })], [NEW, desk(NEW, { continuedFrom: OLD })]]), new Set()), []), '舊桌已經下線：不重複處理')
  ok(eq(retiredByContinuation(new Map([[NEW, desk(NEW, { continuedFrom: NEW })]]), new Set()), []), '接續自己：不算')
}

{
  const a = desk('aaaa1111', { startedAt: 1000 }), b = desk('bbbb2222', { startedAt: 2000 }), member = desk('m1', { role: 'member' })
  const otherProject = desk('cccc3333', { projectManual: 'OPS-7', title: 'OPS-7 組長' })
  ok(eq(otherLeads(b, [a, b, member, otherProject]).map(d => d.id), ['aaaa1111']), '同專案另一張組長：找得到；成員和別的專案不算')
  ok(leadStandsDown(b, [a]) === true, '比較晚開的那張先停手')
  ok(leadStandsDown(a, [b]) === false, '比較早的那張照常做事（但會被提醒）')
  const c = desk('cccc0000', { startedAt: 1000 })
  ok(leadStandsDown(a, [c]) !== leadStandsDown(c, [a]), '同一刻開的兩張：只有一張停手')
  ok(eq(otherLeads(b, [desk('aaaa1111', { state: 'gone' })]), []), '已下線的組長不算')
  const stray = desk('dddd4444', { startedAt: 500, strayFromDaemon: true }), carried = desk('eeee5555', { startedAt: 900, continuedFrom: 'old' })
  ok(leadStandsDown(stray, [carried]) === true, 'daemon 帶起的空白 spare：就算比較早開也要停手')
  ok(leadStandsDown(carried, [stray]) === false, '接續對話的那張不會因為 spare 比較早開就停手')
  ok(leadStandsDown(stray, [desk('ffff6666', { startedAt: 100, strayFromDaemon: true })]) === true, '兩張都是 spare：照開的時間，較晚的停手')
  ok(eq(otherLeads(desk(NEW, { continuedFrom: OLD }), [desk(OLD)]), []), '接續前的舊桌不算第二張組長')
  ok(eq(otherLeads(desk(OLD), [desk(NEW, { continuedFrom: OLD })]), []), '舊桌看接續它的新桌，也不算')
  ok(eq(otherLeads(b, [a], { [a.id]: b.id }), []), '交棒給我的舊組長（下線前）不算第二張組長')
  ok(eq(otherLeads(a, [b], { [a.id]: b.id }), []), '舊組長看接它棒的新組長，也不算')
  ok(eq(otherLeads(b, [a], { [a.id]: 'zzzz9999' }).map(d => d.id), ['aaaa1111']), '交棒給別人的那張，對我來說還是第二張組長')
  ok(eq(otherLeads(member, [a, b]), []), '成員不檢查')
  ok(eq(otherLeads(desk('x', { projectManual: null, project: null }), [a]), []), '沒有專案的組長不檢查')
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed)
