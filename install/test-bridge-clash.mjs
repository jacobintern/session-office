#!/usr/bin/env node
// Checks the one-bridge-per-page guard in mod/hooks/register.tsx (otherBridge): when a bridge stands by because
// another one already syncs the page. Pulls the code out of register.tsx and runs it on Node's own TypeScript
// support (Node 23.6+) with a stand-in for the engine. Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('const BRIDGE_CLASH_MS'), fn = src.indexOf('async function otherBridge'), to = src.indexOf('\n}\n', fn) + 3
const dir = mkdtempSync(join(tmpdir(), 'bridge-clash-'))
writeFileSync(join(dir, 'bc.mts'), `type EngineInterface = any
let officeDir = '/office', OFFICE_URL = 'u'
const docsIn = (r: any) => r.docs ?? [], textOf = (r: any) => JSON.stringify(r)
const adCall = ($: any, a: any) => $.tool.call(a)
${src.slice(from, to)}
export { otherBridge }
export const state = () => ({ bridgeId, bridgeHost, bridgeSince })
export const reset = () => { bridgeId = ''; bridgeHost = ''; bridgeSince = 0; seenOther = { id: '', seenAt: 0, movedAt: 0 } }
`)
const m = await import(join(dir, 'bc.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const files = {}
const engine = page => ({
  fs: { read: async p => { if (p in files) return files[p]; throw new Error('no') }, write: async (p, t) => { files[p] = t } },
  process: { run: async () => ({ stdout: 'mac\n' }) },
  env: { get: async () => undefined },
  session: { id: async () => 'sess-me' },
  tool: { call: async () => page() },
})
const doc = data => ({ docs: [{ data, version: 1 }] })

// first run: makes and keeps an id, names the host
let r = await m.otherBridge(engine(() => ({ docs: [] })))
const me = m.state()
ok('頁面沒有心跳就不待命', r === null)
ok('id 存進辦公室資料夾', files['/office/bridge-id'] === me.bridgeId && me.bridgeId.length > 8)
ok('主機名來自 hostname', me.bridgeHost === 'mac')

r = await m.otherBridge(engine(() => doc({ bridgeId: me.bridgeId, seenAt: Date.now(), since: m.state().bridgeSince })))
ok('自己的心跳不算另一台', r === null)
r = await m.otherBridge(engine(() => doc({ bridgeId: 'zzz', host: 'box', seenAt: Date.now(), since: me.bridgeSince - 5000 })))
ok('先開的另一台還在跑 → 待命', r?.host === 'box', JSON.stringify(r))
m.reset(); await m.otherBridge(engine(() => ({ docs: [] })))
r = await m.otherBridge(engine(() => doc({ bridgeId: 'yyy', host: 'box', seenAt: Date.now() - 61_000, since: 1 })))
ok('第一次看到就是 1 分鐘前的心跳 → 接手', r === null)
r = await m.otherBridge(engine(() => doc({ bridgeId: 'zzz', host: 'box', seenAt: Date.now(), since: me.bridgeSince + 5000 })))
ok('另一台比我晚開 → 我繼續跑（它會待命）', r === null)
r = await m.otherBridge(engine(() => doc({ seenAt: Date.now(), sessionId: 's' })))
ok('舊版橋接沒寫 id → 不比', r === null)
const tieSmall = await m.otherBridge(engine(() => doc({ bridgeId: '0', host: 'a', seenAt: Date.now(), since: m.state().bridgeSince })))
const tieBig = await m.otherBridge(engine(() => doc({ bridgeId: '~', host: 'b', seenAt: Date.now(), since: m.state().bridgeSince })))
ok('同時開：id 小的跑、大的待命', tieSmall?.host === 'a' && tieBig === null)
let threw = false
try { await m.otherBridge(engine(() => ({ error: 'refused' }))) } catch { threw = true }
ok('讀不到頁面 → 丟錯（呼叫端沿用上一輪的判斷）', threw)

// the clocks: judged by whether the other heartbeat moves, on this computer's clock
const realNow = Date.now
let t = realNow()
Date.now = () => t
m.reset(); await m.otherBridge(engine(() => ({ docs: [] })))
const mine = m.state().bridgeSince
// the other computer's clock runs 5 minutes slow: its fresh heartbeat looks old the first time...
let other = { bridgeId: 'slow', host: 'pc', seenAt: t - 300_000, since: mine - 600_000 }
r = await m.otherBridge(engine(() => doc(other)))
ok('對方時鐘慢 5 分鐘：第一次看起來過期', r === null)
// ...and fresh once it moves
t += 10_000; other = { ...other, seenAt: other.seenAt + 10_000 }
r = await m.otherBridge(engine(() => doc(other)))
ok('對方心跳有在動 → 待命（不管時鐘差多少）', r?.host === 'pc', JSON.stringify(r))
// the other computer's clock runs fast: a heartbeat that stopped moving goes stale by this clock
m.reset(); t += 1000; await m.otherBridge(engine(() => ({ docs: [] })))
other = { bridgeId: 'fast', host: 'pc2', seenAt: t + 300_000, since: 1 }
r = await m.otherBridge(engine(() => doc(other)))
ok('對方時鐘快：心跳看起來新鮮 → 待命', r?.host === 'pc2')
t += 50_000
r = await m.otherBridge(engine(() => doc(other)))
ok('對方心跳 50 秒沒動 → 還在待命', r?.host === 'pc2')
t += 15_000
r = await m.otherBridge(engine(() => doc(other)))
ok('對方心跳 65 秒沒動 → 接手', r === null)

// a reload resets the start time to now; the bridge that runs takes back the one on its own heartbeat
m.reset(); t += 1000; await m.otherBridge(engine(() => ({ docs: [] })))
const id = m.state().bridgeId, oldSince = t - 3_600_000
r = await m.otherBridge(engine(() => doc({ bridgeId: id, host: 'mac', seenAt: t - 5000, since: oldSince })))
ok('重新載入後沿用自己心跳上的啟動時間', r === null && m.state().bridgeSince === oldSince, String(m.state().bridgeSince))
// so a bridge that started after it, standing by, still loses to it
r = await m.otherBridge(engine(() => doc({ bridgeId: 'later', host: 'box', seenAt: t, since: oldSince + 60_000 })))
ok('重新載入後，比它晚開的那台仍待命（它自己繼續）', r === null)
m.reset(); t += 1000; await m.otherBridge(engine(() => ({ docs: [] })))
r = await m.otherBridge(engine(() => doc({ bridgeId: id, host: 'mac', seenAt: t - 120_000, since: oldSince })))
ok('自己的舊心跳已經停了 2 分鐘 → 用新的啟動時間', m.state().bridgeSince !== oldSince)
Date.now = realNow

// restarted on the same computer: same id, so its own last heartbeat is not a second bridge
m.reset()
r = await m.otherBridge(engine(() => doc({ bridgeId: me.bridgeId, host: 'mac', seenAt: Date.now(), since: 1 })))
ok('同一台重開沿用 id，不會擋自己', r === null && m.state().bridgeId === me.bridgeId)

// two bridges on one computer share the id; the session tells them apart
m.reset(); await m.otherBridge(engine(() => ({ docs: [] })))
const st = m.state()
r = await m.otherBridge(engine(() => doc({ bridgeId: st.bridgeId, sessionId: 'sess-other', host: 'mac', seenAt: Date.now(), since: st.bridgeSince - 1000 })))
ok('同一台另一個 session 先開的橋接 → 待命', r?.host === 'mac', JSON.stringify(r))
r = await m.otherBridge(engine(() => doc({ bridgeId: st.bridgeId, sessionId: 'sess-me', host: 'mac', seenAt: Date.now(), since: st.bridgeSince })))
ok('同一個 session 的心跳是自己', r === null)

process.exit(fail)
