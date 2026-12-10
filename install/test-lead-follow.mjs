#!/usr/bin/env node
// Checks two pieces of mod/hooks/register.tsx: a member following its project's new lead once its old lead is gone
// (followNewLead), and which lead replies count as finished work passed on to you (RESULT_RE / stripTodos).
// Pulls the code out of register.tsx and runs it on Node's own TypeScript support (Node 23.6+). Exit status: failures.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const follow = cut('const LEAD_GONE_MS', '// the page changes a lead')
const setCap = cut('async function setCap', 'const LEAD_CHANGED_CONTEXT')
const result = cut('const RESULT_RE', 'const stripTodos') + cut('const stripTodos', '\n') + '\n'
const dir = mkdtempSync(join(tmpdir(), 'lead-follow-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any; type EngineInterface = any
let me: any = null
const rootOf = (p: string | null | undefined) => p ?? null
const deskDir = () => '/desks'
export const rosters: any[] = [], events: any[] = []
const writeRoster = async (_$: any, id: string, r: any) => { rosters.push({ id, ...r }) }
const logEvent = (_$: any, ev: string, data: any) => { events.push({ ev, ...data }) }
export const saved: any[] = []
const saveDesk = async (_$: any) => { saved.push(me.lead) }
let clock = 0
const Date = { now: () => clock }
export const advance = (ms: number) => { clock += ms }
${follow}
export const patched: any[] = []
const patch = (_$: any, p: any) => { patched.push(p) }
${setCap}
${result}
export const setMe = (d: any) => { me = d }
export const getMe = () => me
export const changed = () => leadChanged
export { followNewLead, RESULT_RE, stripTodos, setCap }
`)

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const engine = desks => ({
  process: { run: async () => ({ stdout: desks.map(d => `${d.id}.json`).join('\n') }) },
  fs: { read: async p => JSON.stringify(desks.find(d => p.endsWith(`/${d.id}.json`))) },
})
// a fresh copy of the module per scenario, as a mod reload would give
let n = 0
const fresh = async () => import(join(dir, 'm.mts') + `?v=${++n}`)
const beat = async (m, $) => { m.advance(1 + 5 * 60_000); await m.followNewLead($) }
const member = () => ({ id: 'm1', role: 'member', lead: 'Shop 1 組長', project: 'Shop 1', projectManual: 'Shop 1', state: 'idle' })
const newLead = { id: 'l2', role: 'lead', title: 'Shop1 組長', project: 'Shop 1', projectManual: 'Shop 1', state: 'idle' }
const oldLead = { id: 'l1', role: 'lead', title: 'Shop 1 組長', project: 'Shop 1', projectManual: 'Shop 1', state: 'idle' }

// 1. old lead gone, one new lead in the project: moves once it has been missing 5 minutes, not before
{
  const m = await fresh(); m.setMe(member()); const $ = engine([m.getMe(), newLead])
  m.advance(1); await m.followNewLead($)
  m.advance(4 * 60_000); await m.followNewLead($)
  ok('消失不到 5 分鐘不換', m.getMe().lead === 'Shop 1 組長', m.getMe().lead)
  m.advance(60_000); await m.followNewLead($)
  ok('滿 5 分鐘換到新組長', m.getMe().lead === 'Shop1 組長', m.getMe().lead)
  ok('先存桌卡再寫 roster', m.saved.length === 1 && m.saved[0] === 'Shop1 組長', JSON.stringify(m.saved))
  ok('寫進 roster', m.rosters.length === 1 && m.rosters[0].lead === 'Shop1 組長' && m.rosters[0].role === 'member', JSON.stringify(m.rosters))
  ok('記事件', m.events[0]?.ev === 'leadFollowed' && m.events[0].from === 'Shop 1 組長', JSON.stringify(m.events))
  ok('留下要告訴成員的變更', m.changed()?.to === 'Shop1 組長', JSON.stringify(m.changed()))
  // second write: the following heartbeats find the lead and change nothing
  await beat(m, $); await beat(m, $)
  ok('換完之後不再重寫', m.rosters.length === 1 && m.events.length === 1, JSON.stringify(m.rosters))
}
// 2. old lead still there
{
  const m = await fresh(); m.setMe(member()); const $ = engine([m.getMe(), oldLead, newLead])
  await beat(m, $); await beat(m, $); await beat(m, $)
  ok('舊組長還在就不換', m.getMe().lead === 'Shop 1 組長' && !m.rosters.length, m.getMe().lead)
}
// 3. two leads in the project: no guessing
{
  const m = await fresh(); m.setMe(member()); const other = { ...newLead, id: 'l3', title: 'Shop1 組長 2' }
  const $ = engine([m.getMe(), newLead, other])
  await beat(m, $); await beat(m, $)
  ok('同專案兩位組長不換', m.getMe().lead === 'Shop 1 組長' && !m.rosters.length, m.getMe().lead)
}
// 4. the only lead belongs to another project
{
  const m = await fresh(); m.setMe(member()); const $ = engine([m.getMe(), { ...newLead, project: 'Billing', projectManual: 'Billing' }])
  await beat(m, $); await beat(m, $)
  ok('別專案的組長不換', m.getMe().lead === 'Shop 1 組長', m.getMe().lead)
}
// 5. a lead desk marked gone does not count as there
{
  const m = await fresh(); m.setMe(member()); const $ = engine([m.getMe(), { ...oldLead, state: 'gone' }, newLead])
  await beat(m, $); await beat(m, $)
  ok('舊組長 gone 視為不在', m.getMe().lead === 'Shop1 組長', m.getMe().lead)
}
// 6. not a member: nothing happens
{
  const m = await fresh(); m.setMe({ ...member(), role: 'lead', lead: null }); const $ = engine([m.getMe(), newLead])
  await beat(m, $); await beat(m, $)
  ok('組長自己不動', !m.rosters.length)
}

// 7. which lead replies count as a result
{
  const m = await fresh()
  const isResult = r => m.RESULT_RE.test(m.stripTodos(r))
  ok('驗收完成算結果', isResult('不用你做事。查證 8 回報驗收留言已經留好。\n\n這張單的測試站驗收到這裡就完成了。\n\n## 待處理\n- 其餘 5 條沒變'))
  ok('補驗通過算結果', isResult('驗收 6 回報第 3 列在測試站補驗通過，跟預期一致。'))
  ok('英文 done 算結果', isResult('The member is done: tests passed.'))
  ok('只有待處理裡的 ✓ 做完不算', !isResult('收到，驗收 6 還在跑。\n\n## 待處理\n- ✓ 做完：舊的一條\n- 其餘 2 條沒變'))
  ok('進度訊息不算', !isResult('這次沒有傳訊問驗收 6：它在背景每 15 分鐘看一次部署，不是卡住。'))
  ok('句中的「待處理」不會切掉內文', isResult('它說待處理那條已經做完了'))
}

// 8. the page changes a lead's member limit
{
  const m = await fresh(); m.setMe({ id: 'l2', role: 'lead', title: 'Shop1 組長', projectManual: 'Shop 1', cap: 3 })
  await m.setCap({}, '5')
  ok('上限改成 5', m.getMe().cap === 5, String(m.getMe().cap))
  ok('上限寫進 roster', m.rosters.at(-1)?.cap === 5 && m.rosters.at(-1)?.role === 'lead' && m.rosters.at(-1)?.project === 'Shop 1', JSON.stringify(m.rosters))
  ok('桌卡顯示新上限', m.patched.at(-1)?.cap === 5, JSON.stringify(m.patched))
  await m.setCap({}, '9'); await m.setCap({}, 'x'); await m.setCap({}, '')
  ok('超出 1～5 或不是數字不改', m.getMe().cap === 5 && m.rosters.length === 1, String(m.getMe().cap))
  const n = await fresh(); n.setMe(member()); await n.setCap({}, '4')
  ok('成員不能改上限', n.getMe().cap === undefined && !n.rosters.length)
}

process.exit(fail)
