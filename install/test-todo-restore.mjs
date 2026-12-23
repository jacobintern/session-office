#!/usr/bin/env node
// Checks restoreTodos in mod/hooks/register.tsx: on a computer with no to-do files the page's copies are written back,
// on one that has any nothing is, and a failed read is tried again later. Pulls the function out of
// register.tsx and runs it on Node's own TypeScript support (Node 23.6+). Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const line = (start) => { const i = src.indexOf(start); return src.slice(i, src.indexOf('\n', i) + 1) }
const from = src.indexOf('let todosRestored'), to = src.indexOf('\n}\n', from) + 3
const dir = mkdtempSync(join(tmpdir(), 'todo-restore-'))
writeFileSync(join(dir, 'restore.mts'), `type EngineInterface = any
const OFFICE_URL = 'page', TODOS = 'todos', officeDir = '/office'
const todosWritten: Record<string, string> = {}
${line('const UUID_RE')}${line('const TODO_LINE_RE')}${line('const dirname')}${line('const todoPath')}
let calls = 0, fail = false
const store: Record<string, unknown>[] = []
async function adCall(_$: any, a: any) { calls++; if (fail) return { text: 'error: offline' }; return { text: store.map(d => JSON.stringify({ id: d.id, version: 1, data: d })).join('\\n') } }
const textOf = (r: any) => r.text
const docsIn = (r: any) => r.text.split('\\n').filter((l: string) => l.startsWith('{')).map((l: string) => { const p = JSON.parse(l); return { version: p.version, data: { ...p.data, id: p.id } } })
const events: unknown[] = [], reports: string[] = []
const logEvent = (_$: any, ev: string, x: unknown) => events.push([ev, x])
const report = (_$: any, m: string) => reports.push(m)
${src.slice(from, to)}
export { restoreTodos, store, todosWritten, events, reports }
export const set = (k: string, v: any) => { if (k === 'fail') fail = v; if (k === 'reset') { todosRestored = false; todosRestoreAt = 0 } }
export const callCount = () => calls
`)
const m = await import(join(dir, 'restore.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const files = new Map(), runs = []
const $ = { fs: { exists: async p => files.has(p), write: async (p, t) => { files.set(p, t) } }, process: { run: async a => { runs.push(a); return { exitCode: 0, stdout: a[0] === 'sh' && [...files.keys()].some(k => k.endsWith('.md')) ? 'x.md\n' : '' } } } }
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222', C = '33333333-3333-3333-3333-333333333333'
m.store.push(
  { id: A, desk: A, items: ['- 〔我〕 等 review', '- 〔等你〕 決定要不要推'] },
  { id: B, desk: B, items: ['- 〔我〕 這台已經有檔案'] },
  { id: C, desk: C, items: [] },
  { id: 'not-a-desk', items: ['- 〔我〕 x'] },
)

// 1. 讀取失敗：什麼都不寫，之後再試
m.set('fail', true)
await m.restoreTodos($)
ok('讀取失敗不寫檔', files.size === 0, [...files.keys()].join())
ok('讀取失敗有回報', m.reports.length === 1, m.reports.join())
await m.restoreTodos($)
ok('一分鐘內不重試', m.callCount() === 1, m.callCount())

// 2. 讀取成功：只補本機沒有的
m.set('fail', false); m.set('reset')
await m.restoreTodos($)
ok('缺的檔寫回來', files.get(`/office/todos/${A}.md`) === '- 〔我〕 等 review\n- 〔等你〕 決定要不要推\n', files.get(`/office/todos/${A}.md`))
ok('別桌也寫回', files.get(`/office/todos/${B}.md`) === '- 〔我〕 這台已經有檔案\n')
ok('空清單不建檔', !files.has(`/office/todos/${C}.md`))
ok('不是桌號的不寫', ![...files.keys()].some(k => k.includes('not-a-desk')))
ok('先建資料夾', runs.some(r => r.join(' ') === 'mkdir -p /office/todos'), JSON.stringify(runs))
ok('記下已同步，不會馬上再上傳', m.todosWritten[A] === JSON.stringify(m.store[0].items))
ok('記一筆事件', JSON.stringify(m.events) === JSON.stringify([['todosRestored', { n: 2 }]]), JSON.stringify(m.events))

// 3. 成功後不再讀
const before = m.callCount()
await m.restoreTodos($)
ok('成功後同一個橋接不再讀', m.callCount() === before, `${before} ${m.callCount()}`)

// 4. 已經有待辦檔的電腦：一個都不讀回
files.clear(); files.set(`/office/todos/${C}.md`, '- 〔我〕 本機的\n'); m.set('reset')
const c4 = m.callCount()
await m.restoreTodos($)
ok('已有待辦檔就不讀資料庫', m.callCount() === c4, m.callCount())
ok('已有待辦檔就不寫', files.size === 1, [...files.keys()].join())

process.exit(fail)
