#!/usr/bin/env node
// Checks how a reply's item numbers are read (the mod's itemNumbers, the page's routeAnswers) and how the office's
// context block is told apart from the user's own text (hasOfficeCtx, ownWords). Pulls those pieces out of
// mod/hooks/register.tsx and page/session-office.html. Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'mod', 'hooks', 'register.tsx'), 'utf8')
const pick = names => names.map(n => { const l = src.split('\n').find(x => x.startsWith(`const ${n} `)); if (!l) throw new Error(`no ${n}`); return l }).join('\n')
const dir = mkdtempSync(join(tmpdir(), 'answers-'))
writeFileSync(join(dir, 'a.mts'), `${pick(['ITEM_NUMBER_RE', 'OPENS_NUMBERED_RE', 'itemNumbers', 'OFFICE_CTX_OPEN', 'OFFICE_CTX_CLOSE', 'OFFICE_CTX_HEAD', 'hasOfficeCtx', 'ownWords'])}\nexport { itemNumbers, hasOfficeCtx, ownWords, OFFICE_CTX_HEAD, OFFICE_CTX_CLOSE }\n`)
const { itemNumbers, hasOfficeCtx, ownWords, OFFICE_CTX_HEAD, OFFICE_CTX_CLOSE } = await import(join(dir, 'a.mts'))

// the page's routeAnswers, run against a stub desk whose open decision has the given items
const page = readFileSync(join(root, 'page', 'session-office.html'), 'utf8')
const start = page.indexOf('  function routeAnswers(id, reply) {')
const end = page.indexOf('\n  }\n', start) + 4
const desks = new Map([['d', { id: 'd', title: '組長' }], ['m', { id: 'm', title: '成員A' }]])
const routeWith = decide => new Function('desks', 'openDecide', 'liveness', 'tt', `${page.slice(start, end)}\nreturn routeAnswers;`)(desks, () => ({ decide }), () => 'live', k => k)
const TWO = '1. 要不要合併？ → 成員A\n   - (a) 合併\n   - (b) 不合併\n2. 要不要轉狀態？ → 成員A\n   - (a) 轉\n   - (b) 不轉'

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
let r

r = itemNumbers('1 a 2 b'); ok('mod: 「1 a 2 b」是第 1、2 題', same(r, ['1', '2']), r)
r = itemNumbers('1. a 2. b'); ok('mod: 「1. a 2. b」是第 1、2 題', same(r, ['1', '2']), r)
r = itemNumbers('a 1 b'); ok('mod: 「a 1 b」沒有題號', same(r, []), r)
r = itemNumbers('a，另外 2. b'); ok('mod: 開頭不是題號時「2.」仍算', same(r, ['2']), r)
r = itemNumbers('等 5 分鐘'); ok('mod: 「等 5 分鐘」沒有題號', same(r, []), r)

const route = routeWith(TWO)
r = route('d', '1 a 2 b'); ok('頁面: 「1 a 2 b」兩題都轉給成員', same(r.map(x => x.n), ['1', '2']), JSON.stringify(r))
r = route('d', 'a 1 b'); ok('頁面: 「a 1 b」不當成第 1 題，提醒補題號', r.length === 0 && r.noNumber === 2, JSON.stringify({ r, noNumber: r.noNumber }))
r = route('d', '1. a 另外等 5 分鐘'); ok('頁面: 「1. a 另外等 5 分鐘」只答第 1 題', same(r.map(x => x.n), ['1']), JSON.stringify(r))

const ctx = `${OFFICE_CTX_HEAD}\n# Report format\n…${OFFICE_CTX_CLOSE}`
ok('附上的區塊認得出來', hasOfficeCtx('幫我看 X' + ctx))
ok('切掉附上的區塊', ownWords('幫我看 X' + ctx) === '幫我看 X', ownWords('幫我看 X' + ctx))
const pasted = '貼上的紀錄：\n\n<session-office-context>\n舊的提醒\n</session-office-context>\n後面還有我的話'
ok('使用者貼的標記不算附上的區塊', !hasOfficeCtx(pasted))
ok('使用者貼的標記不會被切掉', ownWords(pasted) === pasted)
ok('貼了標記又有附上的區塊：只切最後那段', ownWords(pasted + ctx) === pasted, ownWords(pasted + ctx))

// the page's todoRefNotes: 待N in a reply → the item, pinned to what 💬 picked, else the list as shown
const rs = page.indexOf('  function todoRefNotes(id, reply) {'), re_ = page.indexOf('\n  }\n', rs) + 4
const zh = { todoRef: '待{n}', todoRefNote: '（{r} 是待處理「{t}」）' }
const ttz = (k, v) => zh[k].replace(/\{(\w+)\}/g, (_, x) => v[x])
const refsOf = refs => new Function('todoRefs', 'tt', `${page.slice(rs, re_)}\nreturn todoRefNotes;`)({ d: refs }, ttz)
const now = ['- 〔等你〕 甲事', '- 〔等你・電腦〕 乙事']
r = refsOf({ now })('d', '待2：先等等'); ok('頁面: 待2 附上第 2 條原文', r === '（待2 是待處理「〔等你・電腦〕 乙事」）', r)
r = refsOf({ now, picked: { '待2': '- 〔等你〕 按的那條' } })('d', '待2：x'); ok('頁面: 按 💬 時記下的那條優先', r.includes('按的那條'), r)
r = refsOf({ now })('d', '待9 跟 待1 待1'); ok('頁面: 不存在的代號略過、重複只附一次', r === '（待1 是待處理「〔等你〕 甲事」）', r)
r = refsOf({ now })('d', '1. a'); ok('頁面: 沒有代號不附', r === '', r)
r = itemNumbers('待2：先等等'); ok('mod: 「待2：」不算第 2 題', same(r, []), r)

process.exit(fail)
