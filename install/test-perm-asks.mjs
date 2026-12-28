// Checks permAsks in mod/hooks/register.tsx: whether the permission request file's prompt is for the call that just
// returned (same tool, same input), so a call that never asked does not mark the dialog settled. Exit status: the
// number of failed checks. OFFICE_MOD=<folder> checks another copy of the mod.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const mod = process.env.OFFICE_MOD || join(dirname(fileURLToPath(import.meta.url)), '..', 'mod')
const src = readFileSync(join(mod, 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('function permAsks'), to = src.indexOf('\n}\n', from) + 3
const dir = mkdtempSync(join(tmpdir(), 'perm-asks-'))
writeFileSync(join(dir, 'asks.mts'), `${src.slice(from, to)}\nexport { permAsks }\n`)
const { permAsks } = await import(join(dir, 'asks.mts'))

let fail = 0
const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fail++ }
const req = { at: 1, event: { tool_name: 'mcp__claude-artifacts__delete_artifact', tool_input: { slug: 'a', artifact_title: 'T' } } }

ok('同工具同輸入：是它問的', permAsks(req, { tool: 'mcp__claude-artifacts__delete_artifact', slug: 'a', artifact_title: 'T' }))
ok('欄位順序不同也算', permAsks(req, { tool: 'mcp__claude-artifacts__delete_artifact', artifact_title: 'T', slug: 'a' }))
ok('同工具、另一個 artifact：不是', !permAsks(req, { tool: 'mcp__claude-artifacts__delete_artifact', slug: 'b', artifact_title: 'T' }))
ok('同一輪的 shell 指令回來：不是', !permAsks(req, { tool: 'Bash', command: 'sha256sum x' }))
ok('沒有請求檔：不是', !permAsks(null, { tool: 'Bash', command: 'ls' }))
ok('請求檔沒有輸入、呼叫也沒有：是', permAsks({ at: 1, event: { tool_name: 'X' } }, { tool: 'X' }))
process.exit(fail)
