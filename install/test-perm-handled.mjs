#!/usr/bin/env node
// Checks that a permission answered takes the 「等你確認權限」 notice off the desk's report (permHandled in
// mod/hooks/register.tsx): the last real report comes back, and a report that is not the notice is left as it is.
// Pulls the code out of register.tsx and runs it on Node's own TypeScript support (Node 22.6+). Exit status: failures.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const dir = mkdtempSync(join(tmpdir(), 'perm-handled-'))
writeFileSync(join(dir, 'm.mts'), `type Desk = any\n${cut('const PERM_REPORT_RE', 'async function checkPermission')}\nexport { permHandled, permUnsettled, dialogOnScreen, PERM_TAKE_MS }\n`)
const { permHandled, permUnsettled, dialogOnScreen, PERM_TAKE_MS } = await import(join(dir, 'm.mts'))

let failures = 0
const ok = (name, cond, got = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : `  (got ${got})`}`); if (!cond) failures++ }
const notice = '### 等你確認權限\n\nBash：Resolve missing-field thread\n\n_在下面按永遠允許或拒絕，或到它的 terminal 分頁回答。_'
const history = [{ at: 1, task: 'a', report: '舊的匯報' }, { at: 2, task: 'b', report: '上一輪的匯報' }]

{
  const p = permHandled({ report: notice, history })
  ok('權限處理完：回到工作中、清掉權限', p.state === 'working' && p.blocked === null && p.perm === null, JSON.stringify(p))
  ok('權限通知換回上一輪的匯報', p.report === '上一輪的匯報' && p.reportedAt === 2, JSON.stringify(p))
}
{
  const p = permHandled({ report: notice, history: [] })
  ok('沒有上一輪：通知清成空白', p.report === '' && p.reportedAt === null, JSON.stringify(p))
}
{
  const p = permHandled({ report: '這輪的匯報', history })
  ok('匯報不是權限通知：不動匯報', !('report' in p) && !('reportedAt' in p), JSON.stringify(p))
}

// the page answered, and the call did not settle: the request goes back on the desk, for the terminal only
{
  const at = 1000, d = { blocked: null, permAnswered: { at, when: 5000 }, history }
  ok('回答後還沒到 30 秒：不動', permUnsettled(d, 0, at, 'Bash：rm x', 5000 + PERM_TAKE_MS - 1) === null)
  const p = permUnsettled(d, 0, at, 'Bash：rm x', 5000 + PERM_TAKE_MS)
  ok('30 秒沒結束：改回等你確認權限、只在 terminal 回答', p && p.blocked === 'permission' && p.perm.terminal === true && p.perm.at === at && p.permAnswered === null && p.state === 'reporting', JSON.stringify(p))
  ok('通知寫明頁面的回答沒生效', p && /^### 等你確認權限\n\nBash：rm x\n/.test(p.report) && p.report.includes('頁面的回答沒生效'), JSON.stringify(p && p.report))
  const s = permUnsettled(d, at, at, 'Bash：rm x', 5000 + PERM_TAKE_MS)
  ok('呼叫已結束：只清掉記號', s && s.permAnswered === null && !('blocked' in s), JSON.stringify(s))
  const n = permUnsettled(d, 0, at + 7, 'Bash：rm x', 5000 + PERM_TAKE_MS)
  ok('hook 已換成新的請求：只清掉記號', n && n.permAnswered === null && !('blocked' in n), JSON.stringify(n))
  ok('桌卡已經在等別的：不動', permUnsettled({ ...d, blocked: 'question' }, 0, at, '', 9e9) === null)
  ok('沒有頁面回答過：不動', permUnsettled({ blocked: null, permAnswered: null, history }, 0, at, '', 9e9) === null)
  ok('permHandled 清掉記號', permHandled({ report: notice, history }).permAnswered === null)
}

// the tmux screen decides whether the dialog is still open
{
  const dialog = 'Bash command\n\n  rm -rf build\n\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don\'t ask again for rm commands in /home/x\n  3. No\n\nEsc to cancel'
  const edit = 'Edit file\n  src/a.ts\n\nDo you want to make this edit to a.ts?\n❯ 1. Yes\n  2. Yes, allow all edits during this session (shift+tab)\n  3. No, and tell Claude what to do differently (esc)'
  const running = 'running tests...\n  PASS a\n  PASS b\n'
  ok('畫面最後有對話框：還開著', dialogOnScreen(dialog) === true)
  ok('編輯的對話框也算', dialogOnScreen(edit) === true)
  ok('畫面只有工具輸出：沒開著', dialogOnScreen(running) === false)
  ok('捲動紀錄裡的舊對話框不算', dialogOnScreen(dialog + '\n' + Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n')) === false)
  ok('空畫面：沒開著', dialogOnScreen('') === false)
  const at = 1000, d = { blocked: null, permAnswered: { at, when: 5000 }, history }, late = 5000 + PERM_TAKE_MS
  ok('tmux 畫面沒有對話框：不動（工具還在跑）', permUnsettled(d, 0, at, 'Bash：npm test', late, false) === null)
  ok('tmux 畫面還有對話框：改回等你確認權限', permUnsettled(d, 0, at, 'Bash：npm test', late, true)?.blocked === 'permission')
  ok('沒有 tmux 分頁：照時間判斷', permUnsettled(d, 0, at, 'Bash：npm test', late, null)?.blocked === 'permission')
}
process.exit(failures)
