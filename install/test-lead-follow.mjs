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
const given = cut('const TASK_GIVEN_MS', 'async function syncTasks')
const hireName = cut('const ISSUE_KEY_RE', '// the sender name of the office')
const handover = cut('const HANDOFF_FRESH_MS', '// one hand-over per lead at a time')
const inboxPending = cut('async function inboxPending', '// written and read by install/office-hook.sh')
const result = cut('const RESULT_RE', 'const stripTodos') + cut('const stripTodos', '\n') + '\n'
const dir = mkdtempSync(join(tmpdir(), 'lead-follow-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any; type EngineInterface = any
let me: any = null
const rootOf = (p: string | null | undefined) => p ?? null
const deskDir = () => '/desks'
export const rosters: any[] = [], events: any[] = []
export const rosterOf: Record<string, any> = {}
const writeRoster = async (_$: any, id: string, r: any) => { rosters.push({ id, ...r }); rosterOf[id] = r }
const readRoster = async (_$: any, id: string) => rosterOf[id] ?? null
export const left: any[] = []
const leaveOffice = async (_$: any, activity: string) => { left.push(activity); me = null }
const todoPath = (id: string) => '/todos/' + id + '.md', inboxPath = (id: string) => '/inbox/' + id + '.json'
${inboxPending}const logEvent = (_$: any, ev: string, data: any) => { events.push({ ev, ...data }) }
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
type Task = any; type TaskOp = any
${given}
${hireName}
${handover}
export const setMe = (d: any) => { me = d }
export const getMe = () => me
export const changed = () => leadChanged
export { followNewLead, RESULT_RE, stripTodos, setCap, leadGaveTask, hireNameNoKey, handoverRefused, takeOver, leaveIfTakenOver, leadNamed }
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

// 9. a member adding the task its lead just gave it updates that task
{
  const m = await fresh()
  const desks = [{ id: 'l', role: 'lead', title: 'Lead' }, { id: 'm', role: 'member', title: 'Checker', lead: 'Lead' }]
  const leadTask = { no: 7, title: '驗收 QA MR2 c74bf7c3', owner: 'Checker', by: 'Lead', status: '進行中', at: 1000, created: 1000 }
  const op = { desk: 'm', by: 'Checker', at: 6000, action: 'add', title: '驗收 QA MR2 修正' }
  ok('成員重開組長剛派的任務：併進那筆', m.leadGaveTask([leadTask], op, desks)?.no === 7)
  ok('超過 2 分鐘就當新任務', m.leadGaveTask([leadTask], { ...op, at: 1000 + 3 * 60_000 }, desks) === null)
  ok('成員派工後已動過任務，再開的是新工作', m.leadGaveTask([leadTask, { no: 8, title: '自己的', owner: 'Checker', by: 'Checker', status: '進行中', at: 3000 }], op, desks) === null)
  ok('那筆已待驗收就當新任務', m.leadGaveTask([{ ...leadTask, status: '待驗收' }], op, desks) === null)
  ok('組長同時派兩筆不猜', m.leadGaveTask([leadTask, { ...leadTask, no: 8 }], op, desks) === null)
  ok('派給別人的不算', m.leadGaveTask([{ ...leadTask, owner: 'Builder' }], op, desks) === null)
  ok('標題沒有共同的字就是另一件事', m.leadGaveTask([leadTask], { ...op, title: '補 migration test' }, desks) === null)
  ok('舊任務被組長剛更新不算剛派', m.leadGaveTask([{ ...leadTask, at: 5000, created: 1000 - 86_400_000 }], op, desks) === null)
  ok('沒有建立時間的舊任務不合併', m.leadGaveTask([{ ...leadTask, created: undefined }], op, desks) === null)
  ok('實際例子：查批次調整明細排序 / 查證批次明細排序', m.leadGaveTask([{ ...leadTask, title: '查批次調整明細排序新舊差異' }], { ...op, title: '查證批次明細排序（偶發失敗）' }, desks)?.no === 7)
  ok('組長自己開任務不受影響', m.leadGaveTask([leadTask], { ...op, desk: 'l', by: 'Lead' }, desks) === null)
  ok('只有票號相同：成員自己的另一件工作不併', m.leadGaveTask([{ ...leadTask, title: '驗收 ABC-3583 修正' }], { ...op, title: 'ABC-3583 補 migration 測試' }, desks) === null)
  ok('票號相同、內容也相同：照樣併', m.leadGaveTask([{ ...leadTask, title: '驗收 ABC-3583 明細排序' }], { ...op, title: 'ABC-3583 明細排序驗收' }, desks)?.no === 7)
}

// 10. a member named by the issue key of its work
{
  const m = await fresh()
  ok('派工有票號、名字沒有：擋下並給例子', m.hireNameNoKey('查證 3', '請驗收 ABC-3583 的修正 d2509fd9').includes('"ABC-3583 驗收"'))
  ok('名字有票號：放行', m.hireNameNoKey('ABC-3583 驗收', '請驗收 ABC-3583 的修正') === '')
  ok('派工沒有票號（沒有追蹤系統的專案）：放行', m.hireNameNoKey('盤點', '看一下整個 repo 的設定檔') === '')
  ok('名字的票號跟派工無關：擋下', m.hireNameNoKey('XYZ-999 驗收', '驗收 ABC-3583').includes('ABC-3583'))
  ok('SHA-256、UTF-8、AES-256 不是票號：放行', m.hireNameNoKey('加密驗收', '檢查 AES-256 設定，驗簽改 SHA-256，檔案存 UTF-8') === '')
  ok('技術名詞旁邊有真的票號：照樣擋', m.hireNameNoKey('加密驗收', 'ABC-12 改 SHA-256').includes('"ABC-12 驗收"'))
  ok('連續呼叫結果一樣（全域 regex 不留狀態）', m.hireNameNoKey('ABC-1 驗收', 'ABC-1') === '' && m.hireNameNoKey('ABC-1 驗收', 'ABC-1') === '')
}

// 11. a lead handing over to a fresh lead of the same name
{
  const m = await fresh(), MIN = 60_000, now = 100 * MIN, f = '/h/P.md'
  ok('成員不能交棒', m.handoverRefused('member', 'P', now, 0, now, f).includes('Only a project lead'))
  ok('沒有交接檔不能交棒', m.handoverRefused('lead', 'P', null, 0, now, f).includes('no handoff file'))
  ok('交接檔 30 分鐘沒更新要先更新', m.handoverRefused('lead', 'P', now - 45 * MIN, 0, now, f).includes('45 minutes ago'))
  ok('交接檔剛更新可以交棒', m.handoverRefused('lead', 'P', now - 2 * MIN, 0, now, f) === '')
  ok('已在交棒中不重複開', m.handoverRefused('lead', 'P', now - 2 * MIN, now - 3 * MIN, now, f).includes('already'))
  ok('上次交棒 10 分鐘還沒接上可以再試', m.handoverRefused('lead', 'P', now - 2 * MIN, now - 11 * MIN, now, f) === '')
}
{
  const m = await fresh(), disk = new Map([['/todos/old.md', '- 〔等你〕一條\n']])
  const $ = { fs: { exists: async p => disk.has(p), read: async p => { if (!disk.has(p)) throw new Error('none'); return disk.get(p) }, write: async (p, v) => { disk.set(p, v) } } }
  m.rosterOf.old = { role: 'lead', lead: null, cap: 4, project: 'P' }
  m.setMe({ id: 'new', role: 'lead', title: 'P 組長' })
  m.advance(1000)
  await m.takeOver($, 'old')
  ok('接班組長接手舊組長的待辦', disk.get('/todos/new.md') === '- 〔等你〕一條\n', String(disk.get('/todos/new.md')))
  ok('不寫舊組長的 inbox（會蓋掉頁面送的指令）', !disk.has('/inbox/old.json'))
  ok('舊組長的 roster 記下誰接班', m.rosterOf.old.takenBy === 'new')
  ok('舊組長的 roster 標成已解散（resume 回來會自己離開）', !!m.rosterOf.old.dismissedAt && m.rosterOf.old.cap === 4)
  ok('記事件', m.events.at(-1)?.ev === 'handoverDone' && m.events.at(-1)?.from === 'old', JSON.stringify(m.events))
  // second run (a reload: the environment still names the old lead): nothing again
  const n0 = m.rosters.length; disk.set('/todos/new.md', '- 〔等你〕一條\n- 〔我〕新的一條\n')
  await m.takeOver($, 'old')
  ok('重新載入後不再重做（不覆蓋自己的待辦、不重寫 roster）', m.rosters.length === n0 && disk.get('/todos/new.md').includes('新的一條'))
}
{
  const m = await fresh(), disk = new Map([['/todos/old.md', '- 舊的\n'], ['/todos/new.md', '- 自己的\n']])
  const $ = { fs: { exists: async p => disk.has(p), read: async p => disk.get(p), write: async (p, v) => { disk.set(p, v) } } }
  m.rosterOf.old = { role: 'lead', lead: null, cap: 3, project: 'P' }
  m.setMe({ id: 'new', role: 'lead' })
  await m.takeOver($, 'old')
  ok('自己已有待辦檔就不蓋掉', disk.get('/todos/new.md') === '- 自己的\n')
  const n = await fresh(); n.rosterOf.x = { role: 'lead' }; n.setMe({ id: 'm', role: 'member' })
  const d2 = new Map(); await n.takeOver({ fs: { exists: async p => d2.has(p), read: async () => '', write: async (p, v) => { d2.set(p, v) } } }, 'x')
  ok('成員不會接班', !d2.size && !n.rosterOf.x.dismissedAt)
}

// the old lead leaves by itself once taken over, only when its turn is over
{
  const MIN = 60_000
  const run = async (desk, roster, wait = 0) => { const m = await fresh(); m.advance(10 * MIN); if (roster) m.rosterOf.L = { role: 'lead', ...roster, dismissedAt: roster.dismissedAt ?? 10 * MIN }; m.setMe({ id: 'L', role: 'lead', ...desk }); m.advance(wait); await m.leaveIfTakenOver({}); return m.left }
  ok('被接班、這輪結束：離開', (await run({ state: 'reporting' }, { takenBy: 'N' }))[0] === '已交棒給新組長，下線')
  ok('被接班、還在跑這一輪：等它跑完', (await run({ state: 'working' }, { takenBy: 'N' })).length === 0)
  ok('沒被接班：不動', (await run({ state: 'idle' }, { cap: 3 })).length === 0)
  ok('被頁面開除（沒有 takenBy）不歸這裡管', (await run({ state: 'idle' }, { dismissedAt: 5 })).length === 0)
  ok('卡在問題上：先等', (await run({ state: 'working', blocked: 'question' }, { takenBy: 'N' }, 5 * MIN)).length === 0)
  ok('卡在問題上 30 分鐘：離開', (await run({ state: 'working', blocked: 'question' }, { takenBy: 'N' }, 31 * MIN)).length === 1)
  ok('成員不受影響', (await run({ role: 'member', state: 'idle' }, { takenBy: 'N' })).length === 0)
  {
    const m = await fresh(); m.advance(10 * MIN); m.rosterOf.L = { role: 'lead', takenBy: 'N', dismissedAt: 10 * MIN }
    m.setMe({ id: 'L', role: 'lead', state: 'idle', instructionDoneAt: 5 })
    const inbox = { fs: { read: async () => JSON.stringify({ instruction: '你好', instructionAt: 9 }) } }
    await m.leaveIfTakenOver(inbox)
    ok('收件匣還有使用者的指令：先處理再走', m.left.length === 0)
    m.getMe().instructionDoneAt = 9; await m.leaveIfTakenOver(inbox)
    ok('指令處理完：離開', m.left.length === 1)
  }
}
{
  const m = await fresh()
  const desks = [{ id: 'a', role: 'lead', title: 'P 組長', startedAt: 1 }, { id: 'b', role: 'lead', title: 'P 組長', startedAt: 9 }, { id: 'c', role: 'member', title: 'P 組長', startedAt: 20 }]
  ok('同名兩位組長時通知給新的那位', m.leadNamed(desks, 'P 組長')?.id === 'b')
  ok('找不到就是 undefined', m.leadNamed(desks, 'Q 組長') === undefined)
}

process.exit(fail)
