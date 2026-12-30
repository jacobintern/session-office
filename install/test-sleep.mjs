#!/usr/bin/env node
// Checks sleepDue and wakeCommand in mod/hooks/register.tsx: which desk the bridge puts to sleep (waiting on the person
// for SLEEP_AFTER_MS with nothing running, no instruction pending, a lead only when no member is awake) and how a
// sleeping one is resumed (same id, same model). Runs on Node's own TypeScript support (Node 23.6+).
// Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(process.env.OFFICE_MOD ? join(process.env.OFFICE_MOD, 'hooks', 'register.tsx') : join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (from, fnName) => { const a = src.indexOf(from), f = src.indexOf(fnName, a), b = src.indexOf('\n}\n', f) + 3; return src.slice(a, b) }
const line = from => { const a = src.indexOf(from); return src.slice(a, src.indexOf('\n', a) + 1) }
const dir = mkdtempSync(join(tmpdir(), 'sleep-'))
writeFileSync(join(dir, 's.mts'), `type Desk = any
${line('const SLEEP_AFTER_MS = ')}
${line('const TAB_EXIT = ')}
${line('const shellQuote = ')}
${cut('/** Whether a desk is due to sleep', 'function sleepDue')}
${cut('/** The command that resumes', 'function wakeCommand')}
export { sleepDue, wakeCommand, SLEEP_AFTER_MS }
`)
const m = await import(join(dir, 's.mts'))

let fail = 0, ran = 0
const ok = (name, cond, info = '') => { ran++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
process.on('exit', () => { if (ran !== 15) { console.log(`FAIL only ${ran} of 15 checks ran`); process.exitCode = (process.exitCode || 0) + 1 } })
const now = 10_000_000_000
const old = now - m.SLEEP_AFTER_MS - 1000
const desk = (o = {}) => ({ id: 'a', title: 'A', label: 'repo', state: 'reporting', stateAt: old, seenAt: now, pid: 1, blocked: null, ...o })

ok('等你回覆超過門檻 → 睡', m.sleepDue(desk(), false, [desk()], now))
ok('閒置超過門檻 → 睡', m.sleepDue(desk({ state: 'idle' }), false, [], now))
ok('門檻內 → 不睡', !m.sleepDue(desk({ stateAt: now - 60_000 }), false, [], now))
ok('工作中 → 不睡', !m.sleepDue(desk({ state: 'working', stateAt: old }), false, [], now))
ok('有指令待送 → 不睡', !m.sleepDue(desk(), true, [], now))
ok('卡在權限 → 不睡', !m.sleepDue(desk({ blocked: 'permission' }), false, [], now))
ok('背景工作還在跑 → 不睡', !m.sleepDue(desk({ bg: { n: 1, kinds: ['shell'] } }), false, [], now))
ok('沒有 pid（舊 mod）→ 不睡', !m.sleepDue(desk({ pid: null }), false, [], now))
ok('daemon 的 session → 不睡', !m.sleepDue(desk({ daemon: true }), false, [], now))
ok('設定 sleepAfterMin 蓋過預設；0 關掉休眠', m.sleepDue(desk({ stateAt: now - 2 * 60_000 }), false, [], now, 60_000) && !m.sleepDue(desk(), false, [], now, 0))
ok('沒有 stateAt 的舊桌卡用 reportedAt 算', m.sleepDue(desk({ stateAt: undefined, reportedAt: old }), false, [], now) && !m.sleepDue(desk({ stateAt: undefined, reportedAt: now - 1000 }), false, [], now))
const lead = desk({ id: 'L', title: '組長', role: 'lead' })
const member = s => desk({ id: 'm', title: 'M', role: 'member', lead: '組長', state: s, stateAt: now })
ok('組長：有成員醒著 → 不睡', !m.sleepDue(lead, false, [lead, member('working')], now) && !m.sleepDue(lead, false, [lead, member('reporting')], now))
ok('組長：成員都休眠或結束 → 睡', m.sleepDue(lead, false, [lead, member('sleeping'), member('gone')], now))
ok('wakeCommand：同一個 id、同一個模型、分頁結束就關', m.wakeCommand({ id: 'abc-1', cwd: '/home/x/my repo', model: 'claude-opus-5-5' }) === `cd '/home/x/my repo' && claude --resume abc-1 --model claude-opus-5-5; exit`, m.wakeCommand({ id: 'abc-1', cwd: '/home/x/my repo', model: 'claude-opus-5-5' }))
ok('wakeCommand：沒有模型或模型字串可疑 → 不帶 --model', !m.wakeCommand({ id: 'a', cwd: '/x', model: null }).includes('--model') && !m.wakeCommand({ id: 'a', cwd: '/x', model: 'x; rm -rf' }).includes('--model'))
console.log(fail ? `${fail} FAILED` : 'all passed')
process.exitCode = fail
