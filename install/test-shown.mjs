#!/usr/bin/env node
// Checks that what a desk was already shown (its role rules, the report format, the board, the work list) survives a
// reload of the mod: syncShown / saveShown in mod/hooks/register.tsx. Pulls them out of register.tsx (or the file given
// as the first argument) and runs them on Node's own TypeScript support, each step on a fresh copy of the module, as a
// reload gives; the store outlives the copies. Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx')
const src = readFileSync(file, 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const body = cut('let boardShown', 'const REPORT_SAME')
const dir = mkdtempSync(join(tmpdir(), 'shown-'))
writeFileSync(join(dir, 'm.mts'), `type EngineInterface = any
const storeKey = (k: string) => k
let me: any = null
let compactAt = 0
const lastCompactAt = async (_$: any) => compactAt
export const setup = (id: string, compact: number) => { me = { id }; compactAt = compact }
${body}
export const shown = () => ({ role: roleShown, board: boardShown, work: workShown, reports: [...reportShown], for: shownFor })
export const show = (role: string, report: string) => { roleShown = role; reportShown.add(report); boardShown = 'b'; workShown = true }
export const clear = () => { shownFor = ''; shownLoaded = true }
export { syncShown, saveShown }
`)

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
let n = 0
const store = new Map()
const $ = { store: { get: async k => store.get(k), set: async (k, v) => { store.set(k, structuredClone(v)) }, delete: async k => { store.delete(k) } } }
const copy = async (id = 'D', compact = 0) => { const m = await import(join(dir, 'm.mts') + `?v=${++n}`); m.setup(id, compact); return m }

// 1. shown, then the mod reloads: still shown
{
  const a = await copy()
  await a.syncShown($); a.show('ROLE', 'FORMAT'); await a.saveShown($)
  const b = await copy()
  await b.syncShown($)
  const s = b.shown()
  ok('重新載入後仍記得角色說明和回報格式已給過', s.role === 'ROLE' && s.reports.includes('FORMAT') && s.board === 'b' && s.work === true, JSON.stringify(s))
}
// 2. a compaction after it was shown: everything rides along again
{
  const b = await copy('D', Date.now() + 1000)
  await b.syncShown($)
  const s = b.shown()
  ok('壓縮對話之後重新給完整版', s.role === '' && s.reports.length === 0 && s.board === '' && s.work === false, JSON.stringify(s))
}
// 3. another desk's record is not taken
{
  const a = await copy('D')
  await a.syncShown($); a.show('ROLE', 'FORMAT'); await a.saveShown($)
  const c = await copy('E')
  await c.syncShown($)
  ok('別桌的紀錄不會被拿來用', c.shown().role === '' && c.shown().for === 'E', JSON.stringify(c.shown()))
}
// 4. a /clear right after a reload, before any turn: the kept record is not loaded back
{
  const a = await copy('D')
  await a.syncShown($); a.show('ROLE', 'FORMAT'); await a.saveShown($)
  const b = await copy('D')
  b.clear()
  await b.syncShown($)
  ok('重新載入後馬上 /clear：不沿用舊紀錄', b.shown().role === '' && b.shown().reports.length === 0, JSON.stringify(b.shown()))
}

process.exit(fail)
