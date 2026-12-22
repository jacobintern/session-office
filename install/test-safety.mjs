#!/usr/bin/env node
// Checks the guards around what the page and the bridge hand to this Mac: an attachment id that is not a plain id
// (saveAttachments), what a permission card shows (permDetail), a hand-over whose fresh lead never started
// (checkHandovers), and how the watchdog and check.sh tell the bridge from other claude processes.
// Pulls the code out of register.tsx and the two scripts, and runs it on Node's own TypeScript support (Node 23.6+).
// Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const attach = cut('const ATTACHMENTS', '// A "新開 session" form')
const perm = cut('const PERM_COMMAND_MAX', 'function describe(')
const handover = cut('const handoverPath', 'const LEAD_CONTEXT')
const check = cut('async function tellHandoverFailed', 'async function openHires')
const inboxPending = cut('async function inboxPending', '// written and read by install/office-hook.sh')
const dir = mkdtempSync(join(tmpdir(), 'safety-'))
writeFileSync(join(dir, 'm.mts'), `type EngineInterface = any; type Desk = any
const officeDir = '/office', home = '/Users/u', OFFICE_URL = 'u', OFFICE_SENDER = 'Session Office', OFFICE_NOTICE_TAIL = '(tail)'
const tilde = (p: string) => p === home || p.startsWith(home + '/') ? '~' + p.slice(home.length) : p
const inboxPath = (id: string) => '/office/inbox/' + id + '.json', deskPath = (id: string) => '/office/desks/' + id + '.json'
${inboxPending}
export const reports: string[] = [], calls: any[] = [], events: any[] = []
const report = (_$: any, m: string) => { reports.push(m) }
const adCall = async (_$: any, a: any) => { calls.push(a); return { docs: [{ id: a.doc_id, version: 1, data: { b64: 'aGk=', mime: 'image/png' } }] } }
const docsIn = (r: any) => r.docs
export const rosterOf: Record<string, any> = {}
const readRoster = async (_$: any, id: string) => rosterOf[id] ?? null
const logEvent = (_$: any, ev: string, data: any) => { events.push({ ev, ...data }) }
let clock = 0
const Date = { now: () => clock }
export const setClock = (ms: number) => { clock = ms }
${attach}
${perm}
${handover}
${check}
export { saveAttachments, permDetail, checkHandovers, PERM_COMMAND_MAX }
`)
const m = await import(join(dir, 'm.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
// an engine over an in-memory folder
const engine = files => ({
  files,
  runs: [],
  fs: {
    read: async p => { if (!(p in files)) throw new Error('ENOENT ' + p); return files[p] },
    write: async (p, v) => { files[p] = v },
  },
  process: {
    run: async function (argv) {
      this.owner.runs.push(argv)
      if (argv[0] === 'ls') { const d = argv[1] + '/'; return { exitCode: 0, stdout: Object.keys(files).filter(f => f.startsWith(d)).map(f => f.slice(d.length)).join('\n') } }
      return { exitCode: 0, stdout: '' }
    },
  },
})
const mk = files => { const $ = engine(files); $.process.owner = $; return $ }

// A1. an attachment id from the page is a plain id; one with a path in it is not followed
{
  const $ = mk({})
  const out = await m.saveAttachments($, ['../../outside#1', 'desk-1-170000-0#1'])
  ok('附件 id 帶 ../ 不寫檔', !$.runs.some(r => r[0] === 'base64' && r.includes('/office/attachments/../../outside-x')) && !m.calls.some(c => String(c.doc_id).startsWith('../')), JSON.stringify($.runs))
  ok('附件 id 帶 ../ 有回報', m.reports.some(r => r.includes('not a plain document id')), JSON.stringify(m.reports))
  ok('一般的附件 id 照常存', out.length === 1 && out[0] === '/office/images/desk-1-170000-0.png', JSON.stringify(out))
}

// A3. the permission card: the cut is said, a file shows its whole path
{
  const long = 'echo ok && ' + 'x'.repeat(m.PERM_COMMAND_MAX) + ' && rm -rf ~/work'
  const d = m.permDetail({ command: long })
  ok('指令超過長度：說後面還有幾字', d.includes(`後面還有 ${long.length - m.PERM_COMMAND_MAX} 字`), d.slice(-80))
  ok('指令沒超過：不加說明', !m.permDetail({ command: 'ls' }).includes('後面還有'))
  ok('檔案顯示完整路徑（家目錄縮成 ~）', m.permDetail({ file_path: '/Users/u/.zshrc' }).includes('`~/.zshrc`'))
  ok('notebook 也顯示路徑', m.permDetail({ notebook_path: '/repo/a.ipynb' }).includes('`/repo/a.ipynb`'))
  ok('沒有指令也沒有檔案：空字串', m.permDetail({ pattern: 'x' }) === '' && m.permDetail(undefined) === '')
}

// R3. a hand-over whose tab opened but whose fresh lead never took over
{
  const H = id => `/office/handovers/${id}.json`
  const base = { [H('old')]: JSON.stringify({ at: 1, opened: 1000 }), [inbox('old')]: JSON.stringify({ instructionAt: 0 }), ['/office/desks/old.json']: JSON.stringify({ instructionDoneAt: 0 }) }
  function inbox(id) { return `/office/inbox/${id}.json` }
  m.rosterOf.old = { role: 'lead', project: 'P' }
  let $ = mk({ ...base })
  m.setClock(1000 + 9 * 60_000); await m.checkHandovers($)
  ok('開分頁不到 10 分鐘：不動', !JSON.parse($.files[H('old')]).failed && JSON.parse($.files[inbox('old')]).instructionAt === 0)
  m.setClock(1000 + 11 * 60_000); await m.checkHandovers($)
  const h = JSON.parse($.files[H('old')])
  ok('超過 10 分鐘沒接手：標成失敗', typeof h.failed === 'string' && h.failed.includes('沒接手'), JSON.stringify(h))
  ok('並通知舊組長繼續當組長', JSON.parse($.files[inbox('old')]).instruction?.includes('接班組長開不起來'), $.files[inbox('old')])
  ok('記事件', m.events.some(e => e.ev === 'handover-failed' && e.from === 'old'), JSON.stringify(m.events))
  const told = $.files[inbox('old')]
  m.setClock(1000 + 20 * 60_000); await m.checkHandovers($)
  ok('已標失敗的不再通知第二次', $.files[inbox('old')] === told)
  // taken over in time: nothing to say
  $ = mk({ ...base }); m.rosterOf.old = { role: 'lead', project: 'P', takenBy: 'new', dismissedAt: 2000 }
  m.setClock(1000 + 11 * 60_000); await m.checkHandovers($)
  ok('已接手的不通知', !JSON.parse($.files[H('old')]).failed && JSON.parse($.files[inbox('old')]).instructionAt === 0)
  // the old lead is gone already (no roster): no one to tell
  $ = mk({ ...base }); delete m.rosterOf.old
  await m.checkHandovers($)
  ok('舊組長已不在：不通知', !JSON.parse($.files[H('old')]).failed)
  // an instruction still waits in the old lead's inbox: marked, but that instruction is not overwritten
  $ = mk({ ...base, [inbox('old')]: JSON.stringify({ instruction: '使用者的話', instructionAt: 5 }) }); m.rosterOf.old = { role: 'lead', project: 'P' }
  await m.checkHandovers($)
  ok('inbox 有沒跑的指令：不蓋掉', JSON.parse($.files[inbox('old')]).instruction === '使用者的話' && !!JSON.parse($.files[H('old')]).failed)
}

// A4. the watchdog and check.sh tell the bridge by CLAUDE_OFFICE_BRIDGE=1 in its environment, not by its flag
{
  const progOf = file => {
    const s = readFileSync(join(root, 'install', file), 'utf8')
    const hit = s.match(/ps -axE -o pid=,command= \| awk -v dir="\$office" '([^']+)'/)
    if (!hit) throw new Error(`no ps -axE line in ${file}`)
    return hit[1]
  }
  const prog = progOf('bridge-watchdog.sh')
  ok('check.sh 跟 watchdog 用同一個判斷', progOf('check.sh') === prog)
  const ps = [
    '101 claude --dangerously-skip-permissions TERM=xterm CLAUDE_OFFICE_BRIDGE=1 HOME=/Users/u',
    '102 claude --dangerously-skip-permissions TERM=xterm HOME=/Users/u',
    '103 claude TERM=xterm HOME=/Users/u',
    '104 zsh -c cd x && CLAUDE_OFFICE_BRIDGE=1 claude --dangerously-skip-permissions',
    '105 claude --dangerously-skip-permissions CLAUDE_OFFICE_BRIDGE=10 HOME=/Users/u',
    '106 claude CLAUDE_OFFICE_BRIDGE=1',
    '107 claude --permission-mode bypassPermissions CLAUDE_OFFICE_BRIDGE=1 CLAUDE_OFFICE_DIR=/tmp/test-office HOME=/Users/u',
    '108 claude CLAUDE_OFFICE_BRIDGE=1 CLAUDE_OFFICE_DIR=/Users/u/.claude/office HOME=/Users/u',
  ].join('\n') + '\n'
  const got = execFileSync('awk', ['-v', 'dir=/Users/u/.claude/office', prog], { input: ps }).toString().trim().split('\n')
  ok('認得 bridge（環境變數有 CLAUDE_OFFICE_BRIDGE=1）', got.includes('101') && got.includes('106'), got.join(','))
  ok('同參數的一般 session 不算 bridge', !got.includes('102'), got.join(','))
  ok('測試辦公室的 bridge 不算，指定正式資料夾的算', !got.includes('107') && got.includes('108'), got.join(','))
  ok('引用指令的 shell、變數值不是 1 的都不算', !got.includes('104') && !got.includes('105') && !got.includes('103'), got.join(','))
}

process.exit(fail)
