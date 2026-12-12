#!/usr/bin/env node
// Checks the local-file check in mod/hooks/register.tsx (localFilesIn): which paths in a reply count as sending the
// user to a file on this computer. Pulls the function out of register.tsx and runs it on Node's own TypeScript support
// (Node 23.6+). Exit status: the number of failed checks.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mod', 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('const LOCAL_FILE_RE'), fn = src.indexOf('function localFilesIn'), to = src.indexOf('\n}\n', fn) + 3
const dir = mkdtempSync(join(tmpdir(), 'local-file-'))
writeFileSync(join(dir, 'lf.mts'), `${src.slice(from, to)}\nexport { localFilesIn }\n`)
const { localFilesIn } = await import(join(dir, 'lf.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const OUT = ['/Users/u/SessionOffice/交件', '~/SessionOffice/交件']
const got = text => localFilesIn(text, OUT)

// shaped after real replies (2026-12-12)
let r = got('完整表格在 `/Users/u/.claude/office/handoffs/proj-files/MR留言盤點.md`。')
ok('handoff 檔要抓', r.length === 1 && r[0].endsWith('盤點.md'), JSON.stringify(r))
r = got('Excel 也放到了 `~/Downloads/members.xlsx`，方便你附加。')
ok('~/Downloads 的 Excel 要抓', r[0] === '~/Downloads/members.xlsx', JSON.stringify(r))
r = got('暫存在 /private/tmp/claude-502/x/scratchpad/rebase-try/notes.md 裡')
ok('scratchpad 要抓', r.length === 1, JSON.stringify(r))
// the container edition
r = got('報告在 /work/report.md，log 在 /home/node/out/summary.txt')
ok('容器路徑兩個都抓', r.length === 2, JSON.stringify(r))

// allowed
ok('交件資料夾不抓', got('放在 `~/SessionOffice/交件/名單.xlsx`').length === 0)
ok('交件資料夾的完整路徑不抓', got('/Users/u/SessionOffice/交件/a.csv').length === 0)
ok('CLAUDE.md 不抓', got('改了 `~/.claude/CLAUDE.md` 的回應語言段').length === 0)
ok('專案裡的 CLAUDE.md 也不抓', got('/Users/u/Projects/x/CLAUDE.md').length === 0)
ok('~/.claude 底下的 skill 不抓', got('~/.claude/skills/commit-guard/references/verifying-guards.md').length === 0)
ok('相對路徑（repo 檔案）不抓', got('改了 `docs/container-edition.md` 和 mod/hooks/register.tsx:1681').length === 0)
ok('程式檔不抓', got('~/.config/playwright-cli/site-login.mjs 和 ~/Library/Logs/site-login.log').length === 0)
ok('網址不抓', got('https://example.com/tmp/a.md').length === 0)
ok('同一個路徑只算一次', got('~/a/b.md 和 ~/a/b.md').length === 1)
ok('沒有路徑就空', got('沒有檔案，結論是 3 筆。').length === 0)

process.exit(fail)
