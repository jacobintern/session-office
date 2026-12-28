#!/usr/bin/env node
// Checks writeDesk in mod/hooks/register.tsx: a desk row write the database refuses as version_mismatch (the page wrote
// the row between the tick's list and the write) is sent again with the row read back, once; other answers go
// through as they are; and a write the database took without naming a version counts as written (2026-12-28).
// Runs on Node's own TypeScript support (Node 23.6+). Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(process.env.OFFICE_MOD ? join(process.env.OFFICE_MOD, 'hooks', 'register.tsx') : join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (from, fnName) => { const a = src.indexOf(from), f = src.indexOf(fnName, a), b = src.indexOf('\n}\n', f) + 3; return src.slice(a, b) }
const line = from => { const a = src.indexOf(from); return src.slice(a, src.indexOf('\n', a) + 1) }
const dir = mkdtempSync(join(tmpdir(), 'desk-write-'))
writeFileSync(join(dir, 'w.mts'), `type EngineInterface = any
type StoredDoc = { version?: number; data: Record<string, unknown> }
let OFFICE_URL = 'https://claude.ai/artifact/x'
const COLLECTION = 'desks'
${cut('function textOf', 'function textOf')}
${cut('function docsIn', 'function docsIn')}
${line('const wroteOk = ')}
${cut('async function writeDesk', 'async function writeDesk')}
${cut('const NEW_DB', 'async function adCall')}
export { writeDesk, wroteOk }
export const useNew = () => { dbTools = 'new' }
`)
const m = await import(join(dir, 'w.mts'))
m.useNew()

let fail = 0, ran = 0
const ok = (name, cond, info = '') => { ran++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
process.on('exit', () => { if (ran !== 10) { console.log(`FAIL only ${ran} of 10 checks ran`); process.exitCode = (process.exitCode || 0) + 1 } })
const tag = 'untrusted-document-72b62593c173'
const mcp = text => ({ result: { content: [{ type: 'text', text }] } })
const mismatch = '{"error":{"code":"version_mismatch","message":"the document has changed since the version this write was pinned to — nothing was written","status":409,"version":2}}'
const getAnswer = (version, data) => `{"notice":"…","count":1,"exists":true,"version":${version}}<${tag}>\n${JSON.stringify(data)}\n</${tag}>IMPORTANT: …`
let calls = []
const engine = answer => ({ tool: { call: async input => { calls.push(input); return mcp(answer(input)) } } })
const build = row => ({ state: 'working', history: row?.readAt ? ['kept'] : [] })

// 1. the write goes through: one call, no read back
calls = []
let r = await m.writeDesk(engine(() => '{"results":[{"version":2}]}'), 'a', { version: 1, data: { id: 'a' } }, build)
ok('寫入成功 → 一次就好，不重讀', calls.length === 1 && calls[0].tool === 'mcp__claude-artifacts__db_write' && calls[0].ops[0].ifVersion === 1 && m.wroteOk(r), JSON.stringify(calls))

// 2. version_mismatch: read the row back, send again with its version and the data built from the fresh row
calls = []
r = await m.writeDesk(engine(input => input.tool.endsWith('db_get') ? getAnswer(2, { readAt: 5 }) : calls.filter(c => c.tool.endsWith('db_write')).length === 1 ? mismatch : '{"results":[{"version":3}]}'), 'a', { version: 1, data: { id: 'a' } }, build)
const writes = calls.filter(c => c.tool.endsWith('db_write')), gets = calls.filter(c => c.tool.endsWith('db_get'))
ok('撞版本 → 重讀一次', gets.length === 1 && gets[0].path === 'desks/a', JSON.stringify(calls))
ok('撞版本 → 用重讀到的版本再寫一次', writes.length === 2 && writes[0].ops[0].ifVersion === 1 && writes[1].ops[0].ifVersion === 2, JSON.stringify(writes))
ok('第二次的資料用重讀到的那列算（保留它的未讀）', writes[1].ops[0].data.history[0] === 'kept' && writes[0].ops[0].data.history.length === 0, JSON.stringify(writes))
ok('第二次成功 → 算寫成功', m.wroteOk(r), JSON.stringify(r))

// 3. mismatch twice: only one retry, the refusal comes back
calls = []
r = await m.writeDesk(engine(input => input.tool.endsWith('db_get') ? getAnswer(2, {}) : mismatch), 'a', { version: 1, data: { id: 'a' } }, build)
ok('連撞兩次 → 只重試一次，回報被拒', calls.filter(c => c.tool.endsWith('db_write')).length === 2 && !m.wroteOk(r) && /version_mismatch/.test(JSON.stringify(r)), JSON.stringify(r))

// 4. the row is gone, or cannot be read, when read back: no second write (a set would replace what the page wrote)
calls = []
r = await m.writeDesk(engine(input => input.tool.endsWith('db_get') ? '{"exists":false}' : mismatch), 'a', { version: 1, data: { id: 'a' } }, build)
ok('重讀發現列不見了 → 不再寫，回報原本的被拒', calls.filter(c => c.tool.endsWith('db_write')).length === 1 && !m.wroteOk(r) && /version_mismatch/.test(JSON.stringify(r)), JSON.stringify(calls))
calls = []
r = await m.writeDesk(engine(input => input.tool.endsWith('db_get') ? '{"error":{"code":"rate_limited","message":"slow down","status":429}}' : mismatch), 'a', { version: 1, data: { id: 'a' } }, build)
ok('重讀失敗 → 不再寫，回報原本的被拒', calls.filter(c => c.tool.endsWith('db_write')).length === 1 && !m.wroteOk(r) && /version_mismatch/.test(JSON.stringify(r)), JSON.stringify(calls))

// 5. a write the database took without a version (nothing changed) is written; an error is not
ok('update done（沒版本號）→ 算寫成功', m.wroteOk({ text: 'update done' }))
ok('error 裡的 version 不算成功', !m.wroteOk({ text: 'error: version_mismatch the document has changed since the version this write was pinned to' }))
console.log(fail ? `${fail} FAILED` : 'all passed')
process.exitCode = fail
