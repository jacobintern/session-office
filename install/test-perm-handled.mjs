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
writeFileSync(join(dir, 'm.mts'), `type Desk = any\n${cut('const PERM_REPORT_RE', 'async function checkPermission')}\nexport { permHandled }\n`)
const { permHandled } = await import(join(dir, 'm.mts'))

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
process.exit(failures)
