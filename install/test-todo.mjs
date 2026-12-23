#!/usr/bin/env node
// Checks the to-do drift check in mod/hooks/register.tsx (todoCheck): which items count as gone from the to-do file,
// and whether a reply's 「其餘 N 條沒變」 adds up. Pulls those functions out of register.tsx and runs them on Node's own
// TypeScript support (Node 23.6+). Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('const TODO_LINE_RE'), fn = src.indexOf('function todoCheck'), to = src.indexOf('\n}\n', fn) + 3
const body = src.slice(from, to).split('\n').filter(l => !/^const todo(Snap|Drift)?Path\b/.test(l) && !/^\s*(async function|if \(todoBefore|const saved|try \{ const v|await \$|todoBefore = next)/.test(l)).join('\n')
const keyRe = src.slice(src.indexOf('const ISSUE_KEY_RE'), src.indexOf('\n', src.indexOf('const ISSUE_KEY_RE')) + 1)
const dir = mkdtempSync(join(tmpdir(), 'todo-check-'))
writeFileSync(join(dir, 'todo.mts'), `const TODO_DONE = () => '✓ 做完：'; const TODO_TAG = (k: string) => ({ you: '〔等你〕', me: '〔我〕', no: '〔不做〕' } as Record<string, string>)[k]; const TODO_AT_COMPUTER = () => '〔等你・電腦〕'\n${keyRe}${body}\nexport { todoCheck }\n`)
const { todoCheck } = await import(join(dir, 'todo.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const F = 'file'
let r

// 1. 開頭相同的兩條，刪掉 B 要抓到（Codex 發現 1）
const ab = ['- 〔我〕 修正 production deployment 設定 A', '- 〔我〕 修正 production deployment 設定 B']
r = todoCheck(ab, [ab[0]], '結論\n待處理\n其餘 1 條沒變', F)
ok('同開頭兩條刪一條被抓到', r.includes('設定 B'), r)

// 2. 狀態接在後面，不算消失
r = todoCheck(['- 〔我〕 等 review'], ['- 〔我〕 等 review → 已 approve'], '待處理\n- 〔我〕 等 review → 已 approve\n其餘 0 條沒變', F)
ok('狀態接在後面不算消失', r === '', r)

// 3. 狀態被換掉，但開頭保留 12 字以上
r = todoCheck(['- 〔我〕 跑 update_69269.py 補資料 → 等 DBA'], ['- 〔我〕 跑 update_69269.py 補資料 → 已跑完'], '待處理\n- 〔我〕 跑 update_69269.py 補資料 → 已跑完\n其餘 0 條沒變', F)
ok('狀態替換仍配對', r === '', r)

// 4. 優化組長回報：縮排子項目＋回覆裡縮寫
const after4 = ['- 〔我〕 觀察一週效果：todoDrift 次數、各桌待辦條數', '- 〔等你〕 決定要不要推']
const reply4 = '待處理\n- 待辦檔剛建立，以下兩條是新加的：\n  - 〔我〕 觀察一週效果：todoDrift 次數，以及條數\n  - 〔等你〕 決定要不要推\n其餘 0 條沒變'
r = todoCheck([], after4, reply4, F)
ok('縮排子項目＋縮寫算有列到', r === '', r)

// 5. 有 ✓ 做完 行可以離開
r = todoCheck(['- 〔我〕 寫 D 文件'], [], '待處理\n✓ 做完：寫 D 文件\n其餘 0 條沒變', F)
ok('有做完行可離開', r === '', r)

// 6. 默默刪掉
r = todoCheck(['- 〔我〕 寫 D 文件', '- 〔我〕 其他事'], ['- 〔我〕 其他事'], '待處理\n其餘 1 條沒變', F)
ok('默默刪掉被抓到', r.includes('寫 D 文件'), r)

// 7. N 對不上
r = todoCheck(['- 〔我〕 A 事情'], ['- 〔我〕 A 事情', '- 〔我〕 B 事情'], '待處理\n- 〔我〕 B 事情\n其餘 0 條沒變', F)
ok('N 對不上被抓到', r.includes('1 are unchanged'), r)

// 8. 一對一：同前綴兩條、檔案只剩改寫過的 B
r = todoCheck(['- 〔我〕 修正 production deployment 設定 A → 等', '- 〔我〕 修正 production deployment 設定 B → 等'], ['- 〔我〕 修正 production deployment 設定 B → 好了'], '待處理\n- 〔我〕 修正 production deployment 設定 B → 好了\n其餘 0 條沒變', F)
ok('一對一配對只放過一條', r.includes('設定 A') && !r.includes('設定 B → 等'), r)

// 組長的待辦只放使用者要做的：〔我〕項目要搬到任務清單（12-04 一位組長的清單長到 15 條）
const leadAfter = ['- 〔等你〕 跟 CM 排 release', '- 〔我〕 並行遷移 job（#51）：等 reviewer 合併']
r = todoCheck(leadAfter, leadAfter, '待處理\n其餘 2 條沒變', F, true)
ok('組長待辦有〔我〕會提醒搬到任務清單', r.includes('並行遷移 job') && r.includes('task'), r)
ok('組長的〔等你〕不提醒', !r.includes('跟 CM 排 release'), r)
r = todoCheck(leadAfter, leadAfter, '待處理\n其餘 2 條沒變', F)
ok('成員或一般桌的〔我〕不提醒', r === '', r)
r = todoCheck(['- 〔等你〕 跟 CM 排 release'], ['- 〔等你〕 跟 CM 排 release'], '待處理\n其餘 1 條沒變', F, true)
ok('組長只有〔等你〕不提醒', r === '', r)

// 票號還在、開頭換了說法：同一條（2026-12-15 一桌一天被判 9 次）
const keyFile = ['- 〔等你〕 ABC-4088 單號撞號空轉：已合併；已上測試站等 QA', '- 〔等你〕 ABC-2567 流水多算：等客服回覆']
r = todoCheck(keyFile, keyFile, '## 待處理\n- 〔等你〕 ABC-4088：已上測試站，等 QA\n- 其餘 1 條沒變。', F)
ok('票號相同、開頭改寫仍算有列到', r === '', r)
r = todoCheck(keyFile, [keyFile[1]], '## 待處理\n- 其餘 1 條沒變。', F)
ok('有票號的那條真的被刪掉還是抓到', r.includes('ABC-4088'), r)
r = todoCheck(['- 〔我〕 ABC-1 改 A', '- 〔我〕 ABC-1 改 B'], ['- 〔我〕 ABC-1 改 A'], '## 待處理\n- 其餘 1 條沒變。', F)
ok('同票號兩條刪一條還是抓到', r.includes('改 B'), r)

r = todoCheck(['- 〔我〕 ABC-123：實作中', '- 〔等你〕 ABC-123：等 QA'], ['- 〔我〕 ABC-123：實作中', '- 〔等你〕 ABC-123：安排 release'], '## 待處理\n- 〔等你〕 ABC-123：安排 release\n- 其餘 1 條沒變。', F)
ok('同票號兩條時不靠票號配對，刪掉的那條抓得到', r.includes('等 QA'), r)

r = todoCheck(['- 〔我〕 處理 ABC-1 與 DEF-2 的問題'], ['- 〔我〕 DEF-2：等待 QA'], '## 待處理\n- 〔我〕 DEF-2：等待 QA\n- 其餘 0 條沒變。', F)
ok('一條有兩個票號，用第二個也配得上', r === '', r)

process.exit(fail)
