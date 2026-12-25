#!/usr/bin/env node
// Checks answering by tapping on the page: decideItems (the questions and options of a 要你決定 block), picksOf (what
// the reply box answers), expandPicks (the "aba" / "照建議" shortcuts spelled out) and setPick (a tap written into the
// reply box in place). Pulls them out of page/session-office.html. Exit status: the number of failed checks.
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const page = readFileSync(join(root, 'page', 'session-office.html'), 'utf8')
const a = page.indexOf('  function decideAll('), b = page.indexOf('  // A decision a member will carry out ends', a)
if (a < 0 || b < 0) throw new Error('helpers not found')
const { decideAll, decideItems, picksOf, expandPicks, setPick } = new Function(`${page.slice(a, b)}\nreturn { decideAll, decideItems, picksOf, expandPicks, setPick }`)()

let fail = 0
const ok = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const pass = g === w; console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass ? '' : ` :: got ${g}, want ${w}`)); if (!pass) fail++ }

const decide = `1. 低級分支要不要推上去並開 MR？ → PROJ-42 低級實作 2
   - (a) 推上去並開 MR，不 squash（建議）
   - (b) 先不推
2. 中級 7 條要不要修？
   - (a) 7 條全修 → PROJ-42 中級實作（建議）
   - (b) 延到搬遷後
   - (c) 只修其中幾條
3. 清單整理怎麼做？
   - (a) 一起做
   - (b) 只更新清單`
const items = decideItems(decide)
ok('題目與選項、建議都讀得到', items, [{ n: '1', opts: ['a', 'b'], rec: 'a' }, { n: '2', opts: ['a', 'b', 'c'], rec: 'a' }, { n: '3', opts: ['a', 'b'], rec: null }])
ok('建議後面接理由（「（建議：…）」）也算建議', decideItems('1. 衣櫃？\n   - (a) 系統衣櫃（建議：坪數小）\n   - (b) 衣架').map(x => x.rec), ['a'])
ok('沒有選項的題目不算', decideItems('1. 你那邊幾點？\n2. 要不要合併？\n   - (a) 合併\n   - (b) 不合').map(x => x.n), ['2'])
ok('decideAll 留著沒選項的題目，位置跟畫面的清單對得上（12-25：夾在中間的日期題讓整區點不了）', decideAll('1. 先開哪張？\n   - (a) PROJ-4459（建議）\n   - (b) PROJ-4462\n2. ETA 填哪天？（直接回日期）\n3. 怎麼送出？\n   - (a) 全做（建議） → PROJ-45 前端\n   - (b) 不送 → PROJ-45 前端').map(x => [x.n, x.opts.length]), [['1', 2], ['2', 0], ['3', 2]])
ok('同一段 decideItems 只留能點的兩題', decideItems('1. 先開哪張？\n   - (a) PROJ-4459（建議）\n   - (b) PROJ-4462\n2. ETA 填哪天？（直接回日期）\n3. 怎麼送出？\n   - (a) 全做（建議） → PROJ-45 前端\n   - (b) 不送 → PROJ-45 前端').map(x => x.n), ['1', '3'])

ok('照建議：有建議的題目選上，沒建議的留空', expandPicks('照建議', items), '1. a\n2. a')
ok('照建議後面的補充照原樣接上', expandPicks('照建議 第 3 題明天再說', items), '1. a\n2. a 第 3 題明天再說')
ok('aba：第幾個字母對第幾題', expandPicks('aba', items), '1. a\n2. b\n3. a')
ok('aca 後面接補充', expandPicks('aca，第 2 題先修 U41', items), '1. a\n2. c\n3. a 第 2 題先修 U41')
ok('字母數跟題數不同：不展開', expandPicks('ab', items), 'ab')
ok('某題沒有那個選項：不展開', expandPicks('acc', items), 'acc')
ok('一般的話不動', expandPicks('ok 再想想', items), 'ok 再想想')
ok('原本的寫法不動', expandPicks('1. a 2. b', items), '1. a 2. b')
ok('只有一題時不展開（單一字母本來就算回答）', expandPicks('a', items.slice(0, 1)), 'a')

ok('讀回覆框：1. a 2. b', picksOf('1. a 2. b 但等明天', items), { 1: 'a', 2: 'b' })
ok('讀回覆框：捷徑也算', picksOf('aba', items), { 1: 'a', 2: 'b', 3: 'a' })
ok('讀回覆框：不存在的選項不算', picksOf('2. d', items), {})
ok('只有一題：單一字母就是答案', picksOf('b 但先等', items.slice(0, 1)), { 1: 'b' })

ok('點選：空的回覆框', setPick('', items, '2', 'a'), '2. a')
ok('點選：插在前一題後面', setPick('1. a 3. b', items, '2', 'c'), '1. a\n2. c\n3. b')
ok('點選：前一題有補充，新的一題接在補充後面', setPick('1. a 先等 pipeline', items, '2', 'b'), '1. a 先等 pipeline\n2. b')
ok('點選：補充後面還有下一題，插在下一題前面', setPick('1. a 先等 pipeline 3. b', items, '2', 'c'), '1. a 先等 pipeline\n2. c\n3. b')
ok('點選：補充換行打的也一樣', setPick('1. a\n先等 pipeline\n', items, '2', 'b'), '1. a\n先等 pipeline\n2. b')
ok('點選：放到最前面，打過的字留著', setPick('記得先跑測試', items, '1', 'b'), '1. b\n記得先跑測試')
ok('點選：換選項就地改，補充不動', setPick('1. a 但先等 pipeline 2. b', items, '1', 'b'), '1. b 但先等 pipeline 2. b')
ok('點選：再點一次取消', setPick('1. a 2. b 3. a', items, '2', null), '1. a 3. a')
ok('點選：取消一題連它的補充一起拿掉，不留空行', setPick('1. a\n2. b 先等\n3. a', items, '2', null), '1. a\n3. a')
ok('點選：讀回覆框也認得換行的寫法', picksOf('1. a 先等\n2. c', items), { 1: 'a', 2: 'c' })
ok('點選：取消第一題', setPick('1. a 2. b', items, '1', null), '2. b')
ok('點選：打了捷徑再點，先展開再改', setPick('aba', items, '3', 'b'), '1. a\n2. b\n3. b')
ok('點選：同一行的數字不被當成題號', setPick('等 5 分鐘', items, '1', 'a'), '1. a\n等 5 分鐘')

process.exit(fail)
