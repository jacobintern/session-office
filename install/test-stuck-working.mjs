#!/usr/bin/env node
// Checks stuckWorking in mod/hooks/register.tsx: when a desk that says 工作中 while this copy of the mod sees nothing
// running goes back to idle (2026-12-24: PROJ-9 stayed 工作中 for two hours). Pulls the function and STUCK_MS out of
// register.tsx and runs them on Node's own TypeScript support (Node 23.6+). Exit status: the number of failed checks.
// OFFICE_MOD=<folder> checks another copy of the mod.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const mod = process.env.OFFICE_MOD || join(dirname(fileURLToPath(import.meta.url)), '..', 'mod')
const src = readFileSync(join(mod, 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('const STUCK_MS'), to = src.indexOf('\n}\n', src.indexOf('function stuckWorking')) + 3
const dir = mkdtempSync(join(tmpdir(), 'stuck-working-'))
writeFileSync(join(dir, 'stuck.mts'), `${src.slice(from, to)}\nexport { stuckWorking, STUCK_MS }\n`)
const { stuckWorking, STUCK_MS } = await import(join(dir, 'stuck.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const now = 10_000_000
const quiet = { state: 'working', runningTurn: false, pendingInstruction: false, blocked: null, bg: 0, held: false, switching: false, delivery: null, quietSince: now - STUCK_MS }
const at = (over) => ({ ...quiet, ...over })

ok('安靜滿門檻、沒東西在跑：校正', stuckWorking(quiet, now) === true)
ok('差一毫秒不到門檻：不校正', stuckWorking(at({ quietSince: now - STUCK_MS + 1 }), now) === false)
ok('剛轉態不久：不校正', stuckWorking(at({ quietSince: now - 30_000 }), now) === false)
ok('不是工作中：不校正', stuckWorking(at({ state: 'reporting' }), now) === false && stuckWorking(at({ state: 'idle' }), now) === false)
ok('有回合在跑：不校正', stuckWorking(at({ runningTurn: true }), now) === false)
ok('指令送進去還沒開始：不校正', stuckWorking(at({ pendingInstruction: true }), now) === false)
ok('等權限：不校正', stuckWorking(at({ blocked: 'permission' }), now) === false)
ok('等問題／對話框：不校正', stuckWorking(at({ blocked: 'question' }), now) === false && stuckWorking(at({ blocked: 'dialog' }), now) === false)
ok('有背景工作：不校正', stuckWorking(at({ bg: 1 }), now) === false)
ok('報告被壓著：不校正', stuckWorking(at({ held: true }), now) === false)
ok('換模型中：不校正', stuckWorking(at({ switching: true }), now) === false)
ok('指令在路上（sent／retried）：不校正', stuckWorking(at({ delivery: 'sent' }), now) === false && stuckWorking(at({ delivery: 'retried' }), now) === false)
ok('指令已送達或失敗：照常校正', stuckWorking(at({ delivery: 'delivered' }), now) === true && stuckWorking(at({ delivery: 'failed' }), now) === true)
ok('門檻是 10 分鐘', STUCK_MS === 600_000)

console.log(fail ? `${fail} failed` : 'all passed')
process.exit(fail)
