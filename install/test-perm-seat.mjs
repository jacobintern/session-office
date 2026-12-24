// The page's queue test for a permission you answered: node install/test-perm-seat.mjs. Exit status: failed checks.
import { readFileSync } from 'node:fs'
const page = readFileSync(new URL('../page/session-office.html', import.meta.url), 'utf8')
const from = page.indexOf('  const permSent = d =>'), to = page.indexOf('  // 稍後處理:', from)
const { permSent, isWaiting } = new Function(page.slice(from, to) + '; return { permSent, isWaiting }')()
let fails = 0
const ok = (name, got, want) => { const pass = got === want; console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass ? '' : ` :: got ${got}, want ${want}`)); fails += pass ? 0 : 1 }
const P = 1000
const asking = { state: 'reporting', reportedAt: P, blocked: 'permission', perm: { at: P } }
ok('還沒按：在你面前等', isWaiting(asking), true)
ok('還沒按：不算已答', permSent(asking), false)
ok('按了允許：回座位', isWaiting({ ...asking, permFor: P }), false)
ok('按了允許：算已答', permSent({ ...asking, permFor: P }), true)
ok('答的是上一次的提示：這次照樣等', isWaiting({ ...asking, permFor: P - 1 }), true)
ok('一般回報不受影響', isWaiting({ state: 'reporting', reportedAt: P }), true)
ok('按過收到的回報不等', isWaiting({ state: 'reporting', reportedAt: P, ackAt: P }), false)
process.exit(fails)
