#!/usr/bin/env node
// Checks the note a turn's report gets when auto mode's classifier blocked a step (a mod cannot turn that block
// into a prompt: the engine's sec-default overrules it), and the permission prompt helpers (重試, 永遠允許).
// Pulls the code out of register.tsx and runs it on Node's own TypeScript support (Node 23.6+).
// Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'mod', 'hooks', 'register.tsx'), 'utf8')
const fn = name => { const a = src.indexOf(`function ${name}`), b = src.indexOf('\n}\n', a); if (a < 0 || b < 0) throw new Error(`${name} not found`); return src.slice(a, b + 3) }
const dir = mkdtempSync(join(tmpdir(), 'judge-'))
writeFileSync(join(dir, 'm.mts'), `${fn('blockedStep')}\n${fn('withBlocks')}\n${fn('permStepOf')}\n${fn('retryPrompt')}\n${fn('alwaysRules')}\nexport { blockedStep, withBlocks, permStepOf, retryPrompt, alwaysRules }\n`)
const { blockedStep, withBlocks, permStepOf, retryPrompt, alwaysRules } = await import(join(dir, 'm.mts'))

let failed = 0
const ok = (c, msg) => { if (c) console.log(`PASS ${msg}`); else { failed++; console.log(`FAIL ${msg}`) } }
ok(blockedStep('Bash', { command: 'python3 reopen.py PROJ-1\necho done' }) === 'python3 reopen.py PROJ-1', 'Bash：取指令第一行')
ok(blockedStep('Write', { file_path: '/a/b.py' }) === 'Write /a/b.py', '寫檔：工具加路徑')
ok(blockedStep('Bash', { command: 'echo `x`' }) === "echo 'x'", '反引號換掉，不打破程式碼標記')
ok(blockedStep('Bash', { command: 'x'.repeat(300) }).length === 160, '太長截到 160 字')
ok(withBlocks('done', []) === 'done', '沒被擋：回覆不動')
const wb = withBlocks('做了一半\n\n## 待處理\n- x\n\n## 要你決定\n1. q', ['cmd a', 'cmd a'])
ok(wb.indexOf('auto mode 擋下') < wb.indexOf('## 待處理') && wb.split('`cmd a`').length === 2, '提示插在待處理之前，同一步只列一次')
ok(withBlocks('只有內文', ['c']).startsWith('只有內文\n\n> 這輪被 auto mode 擋下'), '沒有標題：接在最後')
ok(withBlocks('', ['c']).startsWith('> 這輪被 auto mode 擋下'), '沒有文字回覆也留下提示')

// 重試: the step the desk's permission notice names goes back to the session as it was
const notice = '### 等你確認權限\n\n執行指令：`gh pr merge 12`\n```\ngh pr merge 12 --squash\n```\n\n_在下面按允許或拒絕，或到它的 terminal 分頁回答。_'
const step = permStepOf(notice)
ok(step.startsWith('執行指令') && step.includes('gh pr merge 12 --squash') && !step.includes('在下面按'), '從桌卡的權限通知取出那一步，去掉標題和按鈕說明')
ok(permStepOf('') === '', '沒有通知：空字串')
const p = retryPrompt(step)
ok(p.includes('原樣重跑') && p.includes('gh pr merge 12 --squash'), '重試提示：要它原樣重跑，附上那一步')
ok(!retryPrompt('').includes('那一步：'), '取不到那一步時不附空段落')

// 允許 = 永遠允許: the rules the prompt offers, as the desk shows them and as office-hook.sh sends them back
const sugg = [
  { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' },
  { type: 'addDirectories', directories: ['/tmp/x'], destination: 'session' },
  { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
  { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm x' }], behavior: 'deny', destination: 'localSettings' },
]
ok(JSON.stringify(alwaysRules(sugg)) === JSON.stringify(['Bash(npm test)', '資料夾 /tmp/x']), '桌卡列出要存的規則：只有放行的規則和資料夾')
ok(alwaysRules(null).length === 0 && alwaysRules([]).length === 0, '沒附選項：不列')
const withAlways = notice.replace('\n\n_在下面按允許', '\n\n按「永遠允許」會同時存下：`Bash(npm test)`，以後同樣的不再問。\n\n_在下面按永遠允許')
ok(!permStepOf(withAlways).includes('永遠允許') && permStepOf(withAlways).includes('gh pr merge 12 --squash'), '重試取那一步時去掉永遠允許的說明')
const hook = readFileSync(join(root, 'install', 'office-hook.sh'), 'utf8')
const py = hook.match(/^always_allow='\n([\s\S]*?)\n'$/m)[1]
const run = ev => JSON.parse(execFileSync('python3', ['-I', '-c', py], { input: JSON.stringify(ev) }).toString()).hookSpecificOutput.decision
const d1 = run({ permission_suggestions: sugg })
ok(d1.behavior === 'allow' && d1.updatedPermissions.length === 2 && d1.updatedPermissions.every(u => u.type !== 'setMode' && u.behavior !== 'deny'), '允許：帶回放行的規則和資料夾，不帶換模式、不帶拒絕規則')
const d2 = run({ permission_suggestions: null })
ok(d2.behavior === 'allow' && !('updatedPermissions' in d2), '沒附選項（ask 規則、auto mode 擋下）：只放行這一次')
process.exit(failed)
