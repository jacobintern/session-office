#!/usr/bin/env node
// Checks the "member stopped without reporting" notice in mod/hooks/register.tsx (warnMemberStopped): a member that
// ended its turn while its task is still 進行中. Pulls the function out of register.tsx (or of the file given as the
// first argument) and runs it on Node's own TypeScript support. Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx')
const src = readFileSync(file, 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const body = cut('const MEMBER_STOPPED_MS', '// ---- deviations')
const named = cut('const leadNamed', '\n') + '\n'
const dir = mkdtempSync(join(tmpdir(), 'member-stopped-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any; type Task = any; type EngineInterface = any
const officeDir = '/o'
const OFFICE_SENDER = 'Session Office', OFFICE_NOTICE_TAIL = ''
const taskFile = (id: string) => '/o/tasks/' + id, inboxPath = (id: string) => '/o/inbox/' + id
export const events: any[] = []
const logEvent = (_$: any, ev: string, data: any) => { events.push({ ev, ...data }) }
let clock = 0
const Date = { now: () => clock }
export const setClock = (ms: number) => { clock = ms }
${named}${body}
export { warnMemberStopped }
`)

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const MIN = 60_000
let n = 0
async function run(memberProps) {
  const disk = new Map([['/o/tasks/L', JSON.stringify({ items: [{ no: 1, owner: 'Member', status: '進行中', at: 0, title: 't' }] })]])
  const $ = { fs: { read: async p => { if (!disk.has(p)) throw new Error('none'); return disk.get(p) }, write: async (p, v) => { disk.set(p, v) } } }
  const m = await import(join(dir, 'm.mts') + `?v=${++n}`)
  m.setClock(10 * MIN)
  const lead = { id: 'L', role: 'lead', title: 'Lead', state: 'idle', instructionDoneAt: 0 }
  const member = { id: 'M', role: 'member', lead: 'Lead', title: 'Member', state: 'idle', stateAt: 2 * MIN, ...memberProps }
  await m.warnMemberStopped($, [lead, member])
  return m.events.length
}

ok('停下來、任務還在進行中、這輪沒跟組長說：提醒', (await run({ turnOf: { from: null, toldLead: false, sentFor: [] } })) === 1)
// 2026-12-31: most of these notices came right after the member had replied to its lead, who already had its word
ok('最後一輪有傳訊息給組長：不提醒', (await run({ turnOf: { from: 'Lead', toldLead: true, sentFor: [] } })) === 0)
ok('沒有 turnOf 的舊桌照舊提醒', (await run({})) === 1)

process.exit(fail)
