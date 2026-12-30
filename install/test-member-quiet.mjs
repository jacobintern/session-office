#!/usr/bin/env node
// Checks the "member went quiet" notice in mod/hooks/register.tsx (warnMemberQuiet): when a lead is told that a member
// has had no word for a while. Pulls the function out of register.tsx (or of the file given as the first argument) and
// runs it on Node's own TypeScript support (Node 23.6+), each tick on a fresh copy of the module, as a reload would give;
// what it keeps between ticks lives in a fake file system. Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx')
const src = readFileSync(file, 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const body = cut('const MEMBER_QUIET_STEPS', '// A member that stopped')
const named = cut('const leadNamed', '\n') + '\n'
const dir = mkdtempSync(join(tmpdir(), 'member-quiet-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any; type Note = any; type Task = any; type EngineInterface = any
const officeDir = '/o'
const MEMBER_STALE_MS = 3 * 60_000
const OFFICE_SENDER = 'Session Office', OFFICE_NOTICE_TAIL = ''
const boardFile = (id: string) => '/o/boards/' + id, taskFile = (id: string) => '/o/tasks/' + id, inboxPath = (id: string) => '/o/inbox/' + id
export const events: any[] = []
const logEvent = (_$: any, ev: string, data: any) => { events.push({ ev, ...data }) }
let clock = 0
const Date = { now: () => clock }
export const setClock = (ms: number) => { clock = ms }
${named}${body}
export { warnMemberQuiet }
`)

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const MIN = 60_000
let n = 0
// one scenario: a fake disk shared by every tick, a fresh module per tick
function office() {
  const disk = new Map()
  const $ = { fs: { read: async p => { if (!disk.has(p)) throw new Error('none'); return disk.get(p) }, write: async (p, v) => { disk.set(p, v) } } }
  const told = []
  return {
    told,
    async tick(at, desks) {
      const m = await import(join(dir, 'm.mts') + `?v=${++n}`)
      m.setClock(at)
      // the lead reads each notice before the next tick
      const lead = desks.find(d => d.role === 'lead'); lead.instructionDoneAt = at
      await m.warnMemberQuiet($, desks)
      for (const e of m.events) told.push({ at: at / MIN, mins: e.mins })
    },
    // the same, with the lead's task list holding one item the member last touched at taskAt
    async tickWithTask(at, desks, taskAt) {
      disk.set('/o/tasks/L', JSON.stringify({ items: [{ no: 1, by: 'Member', at: taskAt }] }))
      await this.tick(at, desks)
    },
  }
}
const lead = () => ({ id: 'L', role: 'lead', title: 'Lead', state: 'idle' })
const member = (p) => ({ id: 'M', role: 'member', lead: 'Lead', title: 'Member', state: 'working', stateAt: 0, seenAt: 0, ...p })

// 1. a member waiting 90 minutes on its own MR watch, then working on what the watch brought back: not quiet right away
{
  const o = office()
  for (let t = 5; t <= 90; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, bg: { n: 1, first: { desc: 'watch MR', since: 5 * MIN } } })])
  ok('等背景期間不提醒', o.told.length === 0, JSON.stringify(o.told))
  for (let t = 91; t <= 99; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, bg: null })])
  ok('背景工作剛結束不馬上提醒', o.told.length === 0, JSON.stringify(o.told))
  for (let t = 100; t <= 102; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, bg: null })])
  ok('背景工作結束 10 分鐘還沒消息才提醒', o.told.length === 1 && o.told[0].mins === 10, JSON.stringify(o.told))
}
// 2. the desk's time goes back a few minutes (saved from an older copy): not a second notice
{
  const o = office()
  for (let t = 6; t <= 23; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, stateAt: 5 * MIN })])
  ok('10 分鐘提醒一次', o.told.length === 1, JSON.stringify(o.told))
  for (let t = 24; t <= 30; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, stateAt: 3 * MIN })])
  ok('時間往回跳不重複提醒', o.told.length === 1, JSON.stringify(o.told))
}
// 3. plain quiet member: 10 and 60 minutes, then no more
{
  const o = office()
  for (let t = 1; t <= 150; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN })])
  ok('10、60 分鐘各一次就停', o.told.length === 2 && o.told[0].mins === 10 && o.told[1].mins === 60, JSON.stringify(o.told))
}
// 4. a real new word after a notice starts a new count
{
  const o = office()
  for (let t = 1; t <= 12; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN })])
  for (let t = 13; t <= 25; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, reportedAt: 13 * MIN })])
  ok('有新消息後重新計時', o.told.length === 2 && o.told[1].at === 23, JSON.stringify(o.told))
}
// 5. one wait past two hours is told
{
  const o = office()
  for (let t = 5; t <= 140; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, bg: { n: 1, first: { desc: 'watch MR', since: 5 * MIN } } })])
  ok('同一個背景工作等超過 2 小時會提醒', o.told.length >= 1 && o.told[0].at <= 140, JSON.stringify(o.told))
}

// 6. a long wait (an MR watch hours long) that the member reports on every 15 minutes by retitling its task: told once
// for that wait, not again 10 minutes after each retitle (2026-12-28: one member told 48 times overnight this way)
{
  const o = office()
  for (let t = 5; t <= 6 * 60; t += 1) {
    const at = t * MIN
    const retitled = 5 + Math.floor((t - 5) / 15) * 15
    const desks = [lead(), member({ seenAt: at, bg: { n: 1, first: { desc: 'watch MR', since: 5 * MIN } } })]
    await o.tickWithTask(at, desks, retitled * MIN)
  }
  ok('長時間背景等待、每 15 分鐘改任務標題：同一個等待只提醒一次', o.told.length === 1, JSON.stringify(o.told))
}

// 7. a member at work (a tool call every minute) is not quiet, however long it goes without a report; it is once its
// tool calls stop for 10 minutes (2026-12-30: 59 of 69 notices came while the member had made 3+ tool calls in the
// 10 minutes before)
{
  const o = office()
  for (let t = 1; t <= 40; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, actedAt: t * MIN })])
  ok('一直有工具動作：40 分鐘沒回報也不提醒', o.told.length === 0, JSON.stringify(o.told))
  for (let t = 41; t <= 52; t += 1) await o.tick(t * MIN, [lead(), member({ seenAt: t * MIN, actedAt: 40 * MIN })])
  ok('工具動作停了 10 分鐘才提醒', o.told.length === 1 && o.told[0].at === 50 && o.told[0].mins === 10, JSON.stringify(o.told))
}

process.exit(fail)
