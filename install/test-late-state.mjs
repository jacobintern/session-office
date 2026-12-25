#!/usr/bin/env node
// Checks newerFinalState in mod/hooks/register.tsx: which state a fresh copy of the mod takes over from the copy it
// replaces, when that copy's turn ended as the mod reloaded (2026-12-24: 工作中 stayed over 等你回覆). Pulls the function
// out of register.tsx and runs it on Node's own TypeScript support (Node 23.6+). Exit status: the number of failed
// checks. OFFICE_MOD=<folder> checks another copy of the mod.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const mod = process.env.OFFICE_MOD || join(dirname(fileURLToPath(import.meta.url)), '..', 'mod')
const src = readFileSync(join(mod, 'hooks', 'register.tsx'), 'utf8')
const from = src.indexOf('function newerFinalState'), to = src.indexOf('\n}\n', from) + 3
const dir = mkdtempSync(join(tmpdir(), 'late-state-'))
writeFileSync(join(dir, 'late.mts'), `type Desk = { pid: number | null; state: string; stateAt?: number; report?: string }\n${src.slice(from, to)}\nexport { newerFinalState }\n`)
const { newerFinalState } = await import(join(dir, 'late.mts'))

let fail = 0
const ok = (name, cond, info = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + info)); if (!cond) fail++ }
const me = { pid: 42, stateAt: 1000 }

ok('同 process、更新的 reporting 被接手', newerFinalState(me, [{ pid: 42, state: 'reporting', stateAt: 1020, report: 'R' }])?.report === 'R')
ok('idle 也接手', newerFinalState(me, [{ pid: 42, state: 'idle', stateAt: 1020 }])?.state === 'idle')
ok('working 不接手', newerFinalState(me, [{ pid: 42, state: 'working', stateAt: 1020 }]) === null)
ok('比自己舊的不接手', newerFinalState(me, [{ pid: 42, state: 'reporting', stateAt: 999 }]) === null)
ok('同時間的不接手', newerFinalState(me, [{ pid: 42, state: 'reporting', stateAt: 1000 }]) === null)
ok('別的 process 不接手', newerFinalState(me, [{ pid: 43, state: 'reporting', stateAt: 1020 }]) === null)
ok('沒有 stateAt 不接手', newerFinalState(me, [{ pid: 42, state: 'reporting' }]) === null)
ok('null 候選不炸', newerFinalState(me, [null, null]) === null)
ok('兩個都新時取最新', newerFinalState(me, [{ pid: 42, state: 'reporting', stateAt: 1020, report: 'A' }, { pid: 42, state: 'idle', stateAt: 1030, report: 'B' }])?.report === 'B')
ok('自己沒有 stateAt 時任何新的都接', newerFinalState({ pid: 42 }, [{ pid: 42, state: 'reporting', stateAt: 5 }])?.state === 'reporting')

console.log(fail ? `${fail} failed` : 'all passed')
process.exit(fail)
