#!/usr/bin/env node
// Checks that the task tool no longer says 「updated」 for a task number this desk's copy of the list does not have
// (taskMissing in mod/hooks/register.tsx), and says nothing extra when the number is there or no copy is synced yet.
// Pulls the code out of register.tsx and runs it on Node's own TypeScript support (Node 22.6+). Exit status: failures.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const cut = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end, a); if (a < 0 || b < 0) throw new Error(`not found: ${start}`); return src.slice(a, b) }
const dir = mkdtempSync(join(tmpdir(), 'task-missing-'))
writeFileSync(join(dir, 'm.mts'), `type Task = any\n${cut('function taskMissing', 'const tasksText')}\nexport { taskMissing }\n`)
const { taskMissing } = await import(join(dir, 'm.mts'))

let failures = 0
const ok = (name, cond, got = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : `  (got ${got})`}`); if (!cond) failures++ }
const list = { items: [{ no: 3 }, { no: 4 }, { no: 7 }] }

ok('有這個編號：照常回已更新', taskMissing(4, list) === '')
const r = taskMissing(9, list)
ok('沒有這個編號：說副本上沒有、有哪些編號，並說幾秒內沒出現就是沒改到', r.includes('#9') && r.includes('#3–#7') && r.includes('nothing changes'), r)
ok('清單是空的：說清單是空的', taskMissing(1, { items: [] }).includes('empty'))
ok('還沒同步到清單：不多說，交給橋接判斷', taskMissing(1, null) === '')
ok('清單檔壞掉（沒有 items）：不多說', taskMissing(1, {}) === '')
process.exit(failures)
