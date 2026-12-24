#!/usr/bin/env node
// Checks the unread reports merged into one: the bridge's unreadReports (what a desk is told it has not had read), the page's mergedTodo (the to-do changes of the unread reports and the
// current one as one list) and the bridge's keptUnread (unread reports kept on the page past HISTORY_KEEP). Pulls the
// functions out of page/session-office.html and mod/hooks/register.tsx; register.tsx runs on Node's own TypeScript
// support (Node 23.6+). Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const slice = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); if (a < 0 || b < 0) throw new Error('not found: ' + from); return src.slice(a, b) }

const page = readFileSync(join(root, 'page', 'session-office.html'), 'utf8')
const split = slice(page, '  const unfenced = ', '  // the bubble over a desk')
const merge = slice(page, '  const TODO_REST_RE', '  function renderHistory(d) {')
const pageFns = new Function('shownUnread', `${split}\n${merge}\nreturn { mergedTodo, splitDecide }`)

const mod = readFileSync(join(root, 'mod', 'hooks', 'register.tsx'), 'utf8')
const kept = slice(mod, 'const UNREAD_KEEP', '\ntype DeskState')
const dir = mkdtempSync(join(tmpdir(), 'unread-check-'))
writeFileSync(join(dir, 'kept.mts'), `type Desk = { history?: Array<{ at: number; task: string; report: string; toYou?: boolean }> }\n${kept}\nexport { keptUnread, unreadReports }\n`)
const { keptUnread, unreadReports } = await import(join(dir, 'kept.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const rep = (at, todo, body = '內文') => ({ at, task: 't', report: `${body}\n\n## 待處理\n${todo}` })
const merged = (older, current) => {
  const { mergedTodo, splitDecide } = pageFns(() => older)
  const d = { reportedAt: 999 }
  return mergedTodo(d, splitDecide(current).todo)
}

// mergedTodo: the newest report's to-do changes alone (it stands in for the unread ones; 2026-12-24)
let r = merged([rep(1, '- 〔我〕 等 review\n其餘 2 條沒變')], '結論\n\n## 待處理\n- 〔我〕 等 review → 已 approve\n其餘 2 條沒變')
ok('只留最新那則的變化', r === '- 〔我〕 等 review → 已 approve', r)
r = merged([rep(1, '- 〔我〕 IT 合併後轉 210：等合併'), rep(2, '- 〔我〕 合併後轉 210：等你核准')], '## 待處理\n- ✓ 做完：合併後轉 210')
ok('未讀回報的舊行不併回來（措辭不同也一樣）', r === '- ✓ 做完：合併後轉 210', r)
r = merged([rep(1, '- 〔我〕 跑測試'), rep(2, '- 〔我〕 跑測試')], '## 待處理\n其餘 1 條沒變')
ok('最新那則只有「其餘 N 條」時是空的', r === '', r)
r = merged([], '## 待處理\n- 〔我〕 跑測試\n- 〔我〕 跑測試\n其餘 3 條沒變')
ok('沒有未讀時就是本則的變化，重複只留一次', r === '- 〔我〕 跑測試', r)

// keptUnread
const h = at => ({ at, task: 't', report: 'r' + at })
const own = [6, 7, 8, 9, 10].map(h)
let k = keptUnread({ history: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(h), readAt: 2 }, own)
ok('擠掉的未讀補回來，已讀的不補', JSON.stringify(k.map(x => x.at)) === '[3,4,5]', JSON.stringify(k))
k = keptUnread({ history: [1, 2, 3].map(h), ackAt: 2, readItems: [3] }, own)
ok('收到與逐則已讀都算讀過', k.length === 0, JSON.stringify(k))
k = keptUnread({ history: [{ ...h(4), toYou: false }, h(5)] }, own)
ok('只給隊友的不算未讀', JSON.stringify(k.map(x => x.at)) === '[5]', JSON.stringify(k))
k = keptUnread({ history: [h(7)] }, [h(6), h(8)])
ok('桌子自己還在範圍內的不補', k.length === 0, JSON.stringify(k))
k = keptUnread({ history: Array.from({ length: 40 }, (_, i) => h(i + 1)) }, [h(100)])
ok('最多補 UNREAD_KEEP 則、留最新的', k.length === 30 && k[0].at === 11, k.length + ' ' + k[0]?.at)
ok('頁面還沒有那一筆時不出錯', keptUnread(undefined, own).length === 0)

// unreadReports: what the desk is told it has not had read, so its next report stands in for them
let u = unreadReports({ readAt: 7, readItems: [9] }, [6, 7, 8, 9, 10].map(h))
ok('已讀標記之後、沒逐則讀過的才算', JSON.stringify(u.map(x => x.at)) === '[8,10]', JSON.stringify(u))
u = unreadReports({ ackAt: 10 }, [6, 7, 8, 9, 10].map(h))
ok('按過收到就全部讀過', u.length === 0, JSON.stringify(u))
u = unreadReports(undefined, [{ ...h(1), toYou: false }, h(2)])
ok('頁面還沒有那一筆：給你的都算未讀，給隊友的不算', JSON.stringify(u) === '[{"at":2,"task":"t"}]', JSON.stringify(u))
ok('沒有歷史時是空的', unreadReports({}, undefined).length === 0)

process.exit(fail)
