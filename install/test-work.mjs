#!/usr/bin/env node
// Checks the work list's pure parts in mod/hooks/register.tsx: applyWorkOp (what a session's or the page's change does
// to the list), mergeJira (what an import keeps and what it overwrites) and workParentsOf (what rootOf groups by).
// Pulls those out of register.tsx and runs them on Node's own TypeScript support (Node 23.6+). Exit status: the
// number of failed checks. OFFICE_MOD=<folder> checks another copy of the mod.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const mod = process.env.OFFICE_MOD || join(dirname(fileURLToPath(import.meta.url)), '..', 'mod')
const src = readFileSync(join(mod, 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('const WORK = '), to = src.indexOf('let workState')
const keyRe = src.slice(src.indexOf('const ISSUE_KEY_RE'), src.indexOf('\n', src.indexOf('const ISSUE_KEY_RE')) + 1)
const body = src.slice(from, to).replace(/^type JiraIssue.*$/m, '')
const dir = mkdtempSync(join(tmpdir(), 'work-check-'))
writeFileSync(join(dir, 'work.mts'), `const officeDir = '/x'\ntype JiraIssue = { key: string; summary: string; status: string; category: string; type: string; priority: string | null; updated: number; parent: string | null; project: string }\n${keyRe}${body}\nexport { applyWorkOp, mergeJira, workParentsOf, workInbox, WORK_STATUS, WORK_LINKS }\n`)
const { applyWorkOp, mergeJira, workParentsOf, workInbox, WORK_STATUS, WORK_LINKS } = await import(join(dir, 'work.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const op = (action, rest = {}, at = 1000) => ({ by: 'A', at, action, ...rest })
let r, items = []

// add
r = applyWorkOp(items, op('add', { key: 'PROJ-42', title: '舊後台搬新後台' }))
ok('add 進清單', !r.error && r.items.length === 1 && r.items[0].status === '待做' && r.items[0].statusBy === null, r.error)
items = r.items
r = applyWorkOp(items, op('add', { key: 'proj-42', title: '改標題' }, 1001))
ok('同 key 不分大小寫，add 變 update', !r.error && r.items.length === 1 && r.items[0].title === '改標題' && r.items[0].key === 'PROJ-42', r.error)
items = r.items
ok('add 沒標題被拒', applyWorkOp(items, op('add', { key: 'IT-1' })).error?.includes('title'))
ok('key 帶空白被拒', applyWorkOp(items, op('add', { key: 'IT 1', title: 'x' })).error?.includes('key'))
ok('key 帶斜線被拒', applyWorkOp(items, op('add', { key: 'a/b', title: 'x' })).error)
ok('自訂 key 可以', !applyWorkOp(items, op('add', { key: 'vm-upgrade', title: 'x' })).error)
ok('update 不存在的被拒', applyWorkOp(items, op('update', { key: 'IT-9', title: 'x' })).error?.includes('add it first'))

// status, waiting, parent, note
r = applyWorkOp(items, op('add', { key: 'PROJ-43', title: '子單', parent: 'proj-42', status: '等人', waiting: 'QA', note: '等 UAT' }))
items = r.items
const sub = items.find(i => i.key === 'PROJ-43')
ok('parent 對到清單上的大小寫', sub.parent === 'PROJ-42', JSON.stringify(sub))
ok('status 由人設', sub.status === '等人' && sub.statusBy === 'user' && sub.waiting === 'QA' && sub.note === '等 UAT')
r = applyWorkOp(items, op('update', { key: 'PROJ-43', status: '進行中' }))
ok('離開等人清掉 waiting', r.items.find(i => i.key === 'PROJ-43').waiting === null)
r = applyWorkOp(items, op('update', { key: 'PROJ-43', parent: '', note: '' }))
ok('空字串清掉 parent 與 note', r.items.find(i => i.key === 'PROJ-43').parent === null && r.items.find(i => i.key === 'PROJ-43').note === null)
ok('自己當自己的 parent 被拒', applyWorkOp(items, op('update', { key: 'PROJ-43', parent: 'PROJ-43' })).error)
ok('status 不在集合被拒', applyWorkOp(items, op('update', { key: 'PROJ-43', status: 'done' })).error?.includes(WORK_STATUS.join(', ')))
ok('沒給的欄位不動', (() => { const x = applyWorkOp(items, op('update', { key: 'PROJ-43', title: 'T2' })).items.find(i => i.key === 'PROJ-43'); return x.status === '等人' && x.waiting === 'QA' && x.parent === 'PROJ-42' })())

// parents → rootOf
ok('workParentsOf 只列有 parent 的', JSON.stringify(workParentsOf(items)) === JSON.stringify({ 'PROJ-43': 'PROJ-42' }), JSON.stringify(workParentsOf(items)))

// links
items = applyWorkOp(items, op('add', { key: 'PROJ-7', title: '後續票' })).items
r = applyWorkOp(items, op('link', { key: 'PROJ-43', to: 'PROJ-7', kind: '後續' }))
ok('link 兩邊都有、對方是反向', !r.error && r.items.find(i => i.key === 'PROJ-43').links[0].kind === '後續' && r.items.find(i => i.key === 'PROJ-7').links[0].kind === '前置' && r.items.find(i => i.key === 'PROJ-7').links[0].key === 'PROJ-43', r.error)
items = r.items
r = applyWorkOp(items, op('link', { key: 'PROJ-43', to: 'PROJ-7', kind: '後續' }))
ok('同一條 link 不重複', r.items.find(i => i.key === 'PROJ-43').links.length === 1)
r = applyWorkOp(items, op('link', { key: 'PROJ-43', to: 'PROJ-7', kind: '相關' }))
ok('相關是對稱的', r.items.find(i => i.key === 'PROJ-7').links.some(l => l.kind === '相關'))
ok('kind 不在集合被拒', applyWorkOp(items, op('link', { key: 'PROJ-43', to: 'PROJ-7', kind: 'blocks' })).error?.includes(Object.keys(WORK_LINKS).join(', ')))
ok('link 到不存在的被拒', applyWorkOp(items, op('link', { key: 'PROJ-43', to: 'IT-0', kind: '相關' })).error?.includes('add it first'))
ok('link 自己被拒', applyWorkOp(items, op('link', { key: 'PROJ-43', to: 'it-3596', kind: '相關' })).error)
r = applyWorkOp(items, op('unlink', { key: 'PROJ-7', to: 'PROJ-43' }))
ok('unlink 兩邊都拿掉', r.items.every(i => i.links.length === 0))

// remove
r = applyWorkOp(items, op('remove', { key: 'PROJ-42' }))
ok('remove 後子卡的 parent 清掉', r.items.length === 2 && r.items.find(i => i.key === 'PROJ-43').parent === null)
r = applyWorkOp(items, op('remove', { key: 'PROJ-7' }))
ok('remove 後別人指向它的 link 拿掉', r.items.find(i => i.key === 'PROJ-43').links.length === 0)
ok('未知 action 被拒', applyWorkOp(items, op('rename', { key: 'PROJ-43' })).error)

// Jira merge
const issue = (over = {}) => ({ key: 'PROJ-9', summary: 'Jira 摘要', status: '205-MR-Review', category: 'indeterminate', type: 'Enhance', priority: null, updated: 5, parent: 'PROJ-42', project: 'IT', ...over })
r = mergeJira([], 'PROJ-9', issue(), 2000, 'A')
ok('匯入新卡：標題用摘要、狀態照分類、parent 照 Jira', r[0].title === 'Jira 摘要' && r[0].status === '進行中' && r[0].statusBy === 'jira' && r[0].parent === 'PROJ-42' && r[0].source.status === '205-MR-Review')
let withUser = applyWorkOp(r, op('update', { key: 'PROJ-9', status: '等人', waiting: 'reviewer', title: '我的標題', note: 'N' }, 2001)).items
r = mergeJira(withUser, 'PROJ-9', issue({ summary: '新摘要', status: '210-Merged' }), 2002, 'A')
ok('人設的 status、title、note 匯入不蓋，只更新 source', r[0].status === '等人' && r[0].waiting === 'reviewer' && r[0].title === '我的標題' && r[0].note === 'N' && r[0].source.status === '210-Merged' && r[0].source.summary === '新摘要')
r = mergeJira(withUser, 'PROJ-9', issue({ category: 'done', status: '510-Deployed' }), 2003, 'A')
ok('Jira 完成類別一律轉完成', r[0].status === '完成' && r[0].statusBy === 'jira' && r[0].waiting === null)
let jiraSet = mergeJira([], 'PROJ-9', issue({ category: 'new' }), 2000, 'A')
ok('分類 new 是待做', jiraSet[0].status === '待做')
r = mergeJira(jiraSet, 'PROJ-9', issue({ category: 'indeterminate' }), 2004, 'A')
ok('沒人改過的 status 跟著 Jira 走', r[0].status === '進行中')
r = mergeJira(withUser, 'PROJ-9', 'gone', 2005, 'A')
ok('404 不刪卡，source.gone', r.length === 1 && r[0].source.gone === true && r[0].title === '我的標題')
ok('404 而且清單沒這張：不動', mergeJira([], 'IT-0', 'gone', 1, 'A').length === 0)
let parented = applyWorkOp([], op('add', { key: 'PROJ-9', title: 'x', parent: 'OTHER-1' })).items
r = mergeJira(parented, 'PROJ-9', issue(), 2006, 'A')
ok('人設的 parent 匯入不蓋', r[0].parent === 'OTHER-1')
r = mergeJira(applyWorkOp([], op('add', { key: 'it-3626', title: 'x' })).items, 'it-3626', issue(), 2007, 'A')
ok('匯入把 key 改成 Jira 的大小寫', r.length === 1 && r[0].key === 'PROJ-9')

// inbox: the query's issues not on the list, in the query's order, keys compared case-insensitively
{
  const q = [{ key: 'IT-1', summary: 'a' }, { key: 'IT-2', summary: 'b' }, { key: 'IT-3', summary: 'c' }]
  const items = [{ key: 'it-2', title: 'x' }]
  ok('inbox 濾掉已在清單上的（不分大小寫）、保持順序', workInbox(q, items).map(i => i.key).join(',') === 'IT-1,IT-3')
  ok('inbox 清單空時全列', workInbox(q, []).length === 3)
  ok('inbox 全在清單上時空', workInbox(q, q.map(i => ({ key: i.key, title: '' }))).length === 0)
}

console.log(fail ? `${fail} failed` : 'all passed')
process.exit(fail)
