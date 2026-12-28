// Two permission prompts of one turn, raised at once: node install/test-perm-queue.mjs. Exit status: failed checks.
// The hook under test is install/office-hook.sh (permission); OFFICE_HOOK_DIR points it at a temp folder.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const hook = new URL('./office-hook.sh', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'office-hook-'))
const sid = 'test-sid'
let fails = 0
const ok = (name, got, want) => { const pass = got === want; console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass ? '' : ` :: got ${got}, want ${want}`)); fails += pass ? 0 : 1 }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const run = tool => new Promise(res => {
  const p = spawn('/bin/zsh', [hook, 'permission'], { env: { ...process.env, OFFICE_HOOK_DIR: dir } })
  let out = ''; p.stdout.on('data', d => { out += d })
  p.on('close', code => res({ code, out }))
  p.stdin.end(JSON.stringify({ session_id: sid, tool_name: tool, tool_input: {} }))
})
const permAt = () => JSON.parse(readFileSync(join(dir, `perm-${sid}.json`), 'utf8')).at
const a = run('A'); await sleep(150); const b = run('B'); await sleep(400)
const first = permAt()
ok('兩個同時問：檔案裡是其中一個', typeof first, 'number')
// the page allows the one it sees
writeFileSync(join(dir, `answer-${sid}.json`), JSON.stringify({ for: first, behavior: 'allow' }))
await sleep(800)
ok('看得到的那個：hook 回 allow', (await Promise.race([a, b, sleep(2000).then(() => ({ out: '' }))])).out.includes('"allow"'), true)
// the call ran and returned: the mod marks the session settled now
writeFileSync(join(dir, `settled-${sid}`), String(Date.now()))
await sleep(1200)
const second = permAt()
ok('另一個接著問：檔案換成新的請求', second > first, true)
ok('新請求的時間在 settled 之後', second > Number(readFileSync(join(dir, `settled-${sid}`), 'utf8')), true)
writeFileSync(join(dir, `answer-${sid}.json`), JSON.stringify({ for: second, behavior: 'deny' }))
const [ra, rb] = await Promise.all([a, b])
ok('第二個：hook 回 deny', [ra.out, rb.out].some(o => o.includes('"deny"')), true)
ok('兩個 hook 都結束', ra.code === 0 && rb.code === 0, true)
ok('answered 檔記的是最後答的請求', Number(readFileSync(join(dir, `answered-${sid}`), 'utf8')), second)
rmSync(dir, { recursive: true, force: true })
process.exit(fails)
