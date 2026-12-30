#!/usr/bin/env node
// Checks the hire limits and a failed hire in mod/hooks/register.tsx: the places and names a team holds count the hires
// not on a desk yet (teamTaken), the bridge refuses the later of two asks over the limit (hireRefusedNow), and a hire
// record ends in its desk, a failure told to its lead, or nothing (hiredDue).
// Pulls the code out of register.tsx and runs it on Node's own TypeScript support (Node 22.6+). Exit status: failures.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const hire = cut('const HIRE_START_MS', 'const HIRE_FAILED_NOTE')
const dir = mkdtempSync(join(tmpdir(), 'hire-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any
const TEAM_CAP = 3
// the bridge knows the work list's parents (ABC-7 sits under Shop); a lead's own session does not
const workParent: Record<string, string> = (globalThis as any).workParent ?? {}
const rootOf = (p: string | null | undefined) => p ? (workParent[p] ?? p) : null
${hire}
export { teamTaken, hireRefusedNow, hiredDue, HIRE_START_MS, HIRE_TELL_MAX_MS }
`)
globalThis.workParent = {}
const m = await import(join(dir, 'm.mts'))

let failures = 0
const ok = (name, cond, got = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : `  (got ${got})`}`); if (!cond) failures++ }

const now = 10 * 60 * 60_000
const desk = (title, role, project, extra = {}) => ({ id: title, title, role, project, state: 'idle', seenAt: now - 1000, ...extra })
const lead = desk('Shop 組長', 'lead', 'Shop')
const a = desk('ABC-1 實作', 'member', 'Shop')
const other = desk('XYZ-9 實作', 'member', 'Other')

{
  const t = m.teamTaken('Shop', [lead, a, other], [], [], now)
  ok('只數本專案的成員桌', t.members === 1, String(t.members))
  ok('全辦公室的桌名都算佔用', t.names.has('XYZ-9 實作') && t.names.has('Shop 組長'), JSON.stringify([...t.names]))
}
{
  const asks = [{ project: 'Shop', name: 'ABC-2 實作' }, { project: 'Shop', name: 'ABC-3 驗收' }, { project: 'Shop', name: 'Shop 組長', kind: 'lead' }]
  const t = m.teamTaken('Shop', [lead, a], asks, [], now)
  ok('還在等橋接的 hire 佔名額（交棒請求不算）', t.members === 3, String(t.members))
  ok('還在等橋接的 hire 佔名字', t.names.has('ABC-3 驗收'))
}
{
  const hired = [
    { project: 'Shop', lead: 'Shop 組長', leadId: 'L', name: 'ABC-4 實作', at: 1, openedAt: now - 60_000 },
    { project: 'Shop', lead: 'Shop 組長', leadId: 'L', name: 'ABC-5 實作', at: 2, openedAt: now - 60_000, failed: 'clone 失敗' },
    { project: 'Shop', lead: 'Shop 組長', leadId: 'L', name: 'ABC-6 實作', at: 3, openedAt: now - m.HIRE_START_MS - 1 },
  ]
  const t = m.teamTaken('Shop', [lead, a], [], hired, now)
  ok('開了但桌子還沒出現的佔名額；失敗的、逾時的不佔', t.members === 2, String(t.members))
  ok('失敗的不佔名字', !t.names.has('ABC-5 實作') && t.names.has('ABC-4 實作'))
  const up = m.teamTaken('Shop', [lead, a, desk('ABC-4 實作', 'member', 'Shop')], [], hired.slice(0, 1), now)
  ok('桌子出現後不重複計算', up.members === 2, String(up.members))
}
{
  const stale = desk('ABC-7 實作', 'member', 'Shop', { seenAt: now - 31 * 60_000 })
  const gone = desk('ABC-8 實作', 'member', 'Shop', { state: 'gone' })
  const t = m.teamTaken('Shop', [lead, stale, gone], [], [], now)
  ok('30 分鐘沒更新的、已離開的桌不算', t.members === 0 && !t.names.has('ABC-7 實作'), String(t.members))
}
{
  // one turn asked four hires against a limit of 3, one member already there: the bridge opens two and refuses the rest
  const hired = []
  const asks = ['ABC-2 實作', 'ABC-3 實作', 'ABC-4 實作'].map(name => ({ project: 'Shop', name, cap: 3 }))
  const refused = asks.map(h => { const r = m.hireRefusedNow(h, [lead, a], hired, now); if (!r) hired.push({ project: 'Shop', lead: 'Shop 組長', leadId: 'L', name: h.name, at: 0, openedAt: now }); return r })
  ok('同一輪超過上限：前兩位開、第三位擋下', !refused[0] && !refused[1] && refused[2].includes('上限 3 位'), JSON.stringify(refused))
  ok('同名的第二次 hire 擋下', m.hireRefusedNow({ project: 'Shop', name: 'ABC-2 實作', cap: 5 }, [lead, a], hired, now).includes('ABC-2 實作'))
  ok('沒帶上限的舊請求用預設 3 位', m.hireRefusedNow({ project: 'Shop', name: 'ABC-9 實作' }, [lead, a], hired, now).includes('上限 3 位'))
  ok('上限 5 時還能開', m.hireRefusedNow({ project: 'Shop', name: 'ABC-9 實作', cap: 5 }, [lead, a], hired, now) === '')
}
{
  const h = { project: 'Shop', lead: 'Shop 組長', leadId: 'L', name: 'ABC-4 實作', at: 1, openedAt: now - 60_000 }
  ok('剛開、桌子還沒出現：等', m.hiredDue(h, [lead], now) === 'wait')
  ok('桌子出現：刪紀錄', m.hiredDue(h, [lead, desk('ABC-4 實作', 'member', 'Shop')], now) === 'drop')
  ok('同名但不是成員的桌不算出現', m.hiredDue(h, [lead, desk('ABC-4 實作', 'lead', 'Shop')], now) === 'wait')
  ok('開了 10 分鐘還沒出現：判失敗', m.hiredDue({ ...h, openedAt: now - m.HIRE_START_MS }, [lead], now) === 'fail')
  ok('失敗的要告訴組長', m.hiredDue({ ...h, failed: 'x' }, [lead], now) === 'tell')
  ok('失敗超過一天還沒告訴到：放棄', m.hiredDue({ ...h, failed: 'x', openedAt: now - m.HIRE_TELL_MAX_MS }, [lead], now) === 'drop')
}

{
  // a lead opened on a sub-ticket: its session asks for team ABC-7, the bridge sees ABC-7's members under Shop
  globalThis.workParent['ABC-7'] = 'Shop'
  const subLead = desk('ABC-7 組長', 'lead', 'ABC-7'), m1 = desk('ABC-7 實作', 'member', 'ABC-7'), m2 = desk('ABC-7 驗收', 'member', 'ABC-7')
  const asks = [{ project: 'ABC-7', name: 'ABC-7 查證' }]
  const t = m.teamTaken('ABC-7', [subLead, m1, m2], asks, [], now)
  ok('橋接知道上層票時，子票組長的成員桌和請求照樣算', t.members === 3, String(t.members))
  ok('橋接照子票組長的上限擋下第 4 位', m.hireRefusedNow({ project: 'ABC-7', name: 'ABC-7 第四', cap: 3 }, [subLead, m1, m2], [{ project: 'ABC-7', lead: 'ABC-7 組長', leadId: 'x', name: 'ABC-7 查證', at: now, openedAt: now }], now) !== '')
  // a second sub-ticket of the same parent is a team of its own, with its own limit
  globalThis.workParent['ABC-8'] = 'Shop'
  const t8 = m.teamTaken('ABC-8', [subLead, m1, m2, desk('ABC-8 組長', 'lead', 'ABC-8')], asks, [], now)
  ok('同一上層票的另一張子票不共用名額', t8.members === 0, String(t8.members))
  ok('另一張子票的組長照樣能找第一位成員', m.hireRefusedNow({ project: 'ABC-8', name: 'ABC-8 實作', cap: 3 }, [subLead, m1, m2], [], now) === '')
  delete globalThis.workParent['ABC-8']
  delete globalThis.workParent['ABC-7']
}
process.exit(failures)
