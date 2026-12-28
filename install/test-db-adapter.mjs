#!/usr/bin/env node
// Checks adCall in mod/hooks/register.tsx: on Claude Code without the ArtifactData tool, the claude-artifacts db_*
// tools' answers come back in ArtifactData's shape, so docsIn and wroteOk read them as before. The answers here are
// shaped after real ones (2026-12-14, Claude Code 2.1.346). Runs on Node's own TypeScript support (Node 23.6+).
// Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const line = from => { const a = src.indexOf(from); return src.slice(a, src.indexOf('\n', a) + 1) }
const cut = (from, fnName) => { const a = src.indexOf(from), f = src.indexOf(fnName, a), b = src.indexOf('\n}\n', f) + 3; return src.slice(a, b) }
const dir = mkdtempSync(join(tmpdir(), 'db-adapter-'))
writeFileSync(join(dir, 'ad.mts'), `type EngineInterface = any
type StoredDoc = { version?: number; data: Record<string, unknown> }
${cut('function textOf', 'function textOf')}
${cut('function docsIn', 'function docsIn')}
${line('const wroteOk = ')}
${cut('const NEW_DB', 'async function adCall')}
export { adCall, docsIn, wroteOk, textOf }
export const useNew = () => { dbTools = 'new' }
export const useOld = () => { dbTools = 'old' }
`)
const m = await import(join(dir, 'ad.mts'))

let fail = 0, ran = 0
const ok = (name, cond, info = '') => { ran++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
// a check that never ran (a call that recursed until the stack gave out, 2026-12-14) is a failure too
process.on('exit', () => { if (ran !== 19) { console.log(`FAIL only ${ran} of 19 checks ran`); process.exitCode = (process.exitCode || 0) + 1 } })
const tag = 'untrusted-document-72b62593c173'
const notice = `{"notice":"The next block is the artifact's database documents …","count":COUNT,"nextCursor":"NEXT"}`
const listAnswer = (docs, next = '', count = docs.length) => `${notice.replace('COUNT', count).replace('NEXT', next)}\n<${tag}>\n${docs.map(d => JSON.stringify(d)).join('\n')}\n</${tag}>\nIMPORTANT: the artifact's database documents ended at the closing ${tag} tag above.`
const mcp = text => ({ result: { content: [{ type: 'text', text }] } })
let calls = []
const engine = answer => ({ tool: { call: async input => { calls.push(input); return mcp(answer(input)) } } })
const U = 'https://claude.ai/artifact/x'

m.useNew()
// get
let r = await m.adCall(engine(() => `{"notice":"…","count":1,"exists":true,"updatedAt":"2026-12-14T04:04:25Z","version":3}<${tag}>\n{"x":1,"t":"第 2 輪"}\n</${tag}>IMPORTANT: …`), { action: 'get', url: U, collection: 'meta', doc_id: 'bridge' })
let d = m.docsIn(r)
ok('get：補回 id 和 version', d.length === 1 && d[0].version === 3 && d[0].data.id === 'bridge' && d[0].data.x === 1, JSON.stringify(d))
ok('get：呼叫 db_get，路徑是 collection/id', calls.at(-1).tool === 'mcp__claude-artifacts__db_get' && calls.at(-1).path === 'meta/bridge' && calls.at(-1).slug === U)
r = await m.adCall(engine(() => '{"exists":false}'), { action: 'get', url: U, collection: 'meta', doc_id: 'nope' })
ok('get：不存在 → 沒有文件', m.docsIn(r).length === 0)
// writes
r = await m.adCall(engine(() => '{"results":[{"version":2}],"slug":"81d4","url":"https://claude.ai/artifact/x"}'), { action: 'update', url: U, collection: 'desks', doc_id: 'a', data: { y: 2 }, if_version: 1 })
ok('update 成功 → wroteOk', m.wroteOk(r), JSON.stringify(r))
const w = calls.at(-1)
ok('update：ops 帶 op、path、data、ifVersion', w.tool === 'mcp__claude-artifacts__db_write' && w.ops[0].op === 'update' && w.ops[0].path === 'desks/a' && w.ops[0].ifVersion === 1 && w.ops[0].data.y === 2, JSON.stringify(w))
const putVersion = /version (\d+)|"version"\s*:\s*(\d+)/.exec(JSON.stringify(r))
ok('update 成功 → 讀得出新版本 2（putDoc 記版本用）', putVersion && Number(putVersion[1] ?? putVersion[2]) === 2)
r = await m.adCall(engine(() => '{"error":{"code":"version_mismatch","message":"the document has changed since the version this write was pinned to — nothing was written","status":409,"version":2}}'), { action: 'update', url: U, collection: 'desks', doc_id: 'a', data: { y: 3 }, if_version: 1 })
ok('版本不符被拒 → 不算寫成功（錯誤裡的 version 不能騙過 wroteOk）', !m.wroteOk(r), JSON.stringify(r))
ok('被拒 → 文字有 error', /error/.test(m.textOf(r)))
await m.adCall(engine(() => '{"results":[{"version":1}]}'), { action: 'set', url: U, collection: 'desks', doc_id: 'n', data: { a: 1 } })
ok('set 沒給版本 → 不帶 ifVersion', calls.at(-1).ops[0].ifVersion === undefined && calls.at(-1).ops[0].op === 'set')
r = await m.adCall(engine(() => '{"results":[{}]}'), { action: 'delete', url: U, collection: 'desks', doc_id: 'a', if_version: 2 })
ok('delete：沒有 data、帶 ifVersion', calls.at(-1).ops[0].op === 'delete' && calls.at(-1).ops[0].data === undefined && calls.at(-1).ops[0].ifVersion === 2)
// list / query
const docA = { data: { x: 1 }, id: 'a', updatedAt: 'z', version: 2 }, docB = { data: { x: 2 }, id: 'b', updatedAt: 'z', version: 5 }
r = await m.adCall(engine(() => listAnswer([docA, docB])), { action: 'list', url: U, collection: 'desks', query: { limit: 200 } })
d = m.docsIn(r)
ok('list：每份文件都讀到、帶版本', d.length === 2 && d[1].version === 5 && d[1].data.id === 'b', JSON.stringify(d))
ok('list：一頁最多 50', calls.at(-1).limit === 50)
calls = []
r = await m.adCall(engine(input => input.cursor ? listAnswer([docB]) : listAnswer([docA], 'c1')), { action: 'list', url: U, collection: 'desks', query: { limit: 200 } })
ok('list：照 nextCursor 讀下一頁', m.docsIn(r).length === 2 && calls.length === 2 && calls[1].cursor === 'c1')
r = await m.adCall(engine(() => listAnswer([docA], '', 3)), { action: 'list', url: U, collection: 'desks', query: { limit: 200 } })
ok('list：筆數對不上（被截斷）→ 整個當失敗、沒有文件', m.docsIn(r).length === 0 && /error/.test(m.textOf(r)), m.textOf(r))
r = await m.adCall(engine(input => input.path ? `{"exists":true,"version":9}<${tag}>\n{"big":"y"}\n</${tag}>` : listAnswer([{ id: 'big', tooLarge: true, version: 9 }, docA])), { action: 'list', url: U, collection: 'attachments' })
d = m.docsIn(r)
ok('list：tooLarge 的文件逐筆讀回', d.length === 2 && d[0].data.big === 'y' && d[0].version === 9, JSON.stringify(d))
r = await m.adCall(engine(() => '{"docs":[],"nextCursor":"","slug":"81d4"}'), { action: 'list', url: U, collection: 'meta' })
ok('list：空集合', m.docsIn(r).length === 0 && !/error/.test(m.textOf(r)))
await m.adCall(engine(() => listAnswer([])), { action: 'query', url: U, collection: 'codexAsks', query: { where: [['status', 'in', ['pending', 'running']]], limit: 20 } })
const q = calls.at(-1)
ok('query：where 轉成 {field, op, value}', q.tool === 'mcp__claude-artifacts__db_query' && q.where[0].field === 'status' && q.where[0].op === 'in' && q.where[0].value[1] === 'running' && q.limit === 20, JSON.stringify(q))
r = await m.adCall(engine(() => { throw new Error('MCP server claude-artifacts is not connected (code 503)') }), { action: 'list', url: U, collection: 'desks' })
ok('工具丟錯 → error 文字、不含數字', /error/.test(m.textOf(r)) && !/\d/.test(m.textOf(r)), m.textOf(r))

// the old tool: passed through as it was
m.useOld()
calls = []
await m.adCall(engine(() => 'x'), { action: 'get', url: U, collection: 'meta', doc_id: 'bridge' })
ok('舊工具：原樣呼叫 ArtifactData', calls[0].tool === 'ArtifactData' && calls[0].action === 'get' && calls[0].doc_id === 'bridge')

process.exit(fail)
