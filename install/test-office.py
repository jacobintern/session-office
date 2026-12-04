#!/usr/bin/env python3
"""Runs one desk of a test office through the flows a mod change most often breaks, and checks its desk file.

Needs a test office running (CLAUDE.md, "Testing in a separate office") with one idle desk that loads this
repository's mod/. It talks to the desk through the office's inbox, so no page is needed. It appends a comment
to mod/hooks/register.tsx to make the desk reload, then puts the file back; any other session that loads this
repository's mod/ reloads too. About five minutes, a few cents of the desk's usage.

  python3 -I install/test-office.py [--office ~/.claude/office-test] [--desk <session id>]

Exit status: the number of failed checks.
"""
import argparse, json, os, re, sys, time, glob

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
ap.add_argument('--office', default=os.path.expanduser('~/.claude/office-test'), help='the test office folder (CLAUDE_OFFICE_DIR)')
ap.add_argument('--desk', help='the session id of the desk to drive; the only desk in the office when left out')
args = ap.parse_args()
OFF = os.path.expanduser(args.office).rstrip('/')
if os.path.realpath(OFF) == os.path.realpath(os.path.expanduser('~/.claude/office')):
    sys.exit('refusing to run in the office in use: point --office at a test office')
desks = [os.path.basename(p)[:-5] for p in glob.glob(f'{OFF}/desks/*.json')]
if args.desk:
    DESK_ID = args.desk
elif len(desks) == 1:
    DESK_ID = desks[0]
else:
    sys.exit(f'{len(desks)} desks in {OFF}/desks: name one with --desk')
DESK = f'{OFF}/desks/{DESK_ID}.json'
REPO_MOD = f'{REPO}/mod/hooks/register.tsx'
results = []

def desk():
    for _ in range(10):
        try:
            return json.load(open(DESK))
        except Exception:
            time.sleep(0.2)
    raise RuntimeError('desk file unreadable')

def send(text):
    with open(f'{OFF}/inbox/{DESK_ID}.json', 'w') as f:
        json.dump({'instruction': text, 'instructionAt': int(time.time() * 1000)}, f, ensure_ascii=False)

def wait(pred, timeout=120, step=0.3):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            d = desk()
            if pred(d):
                return d
        except Exception:
            pass
        time.sleep(step)
    return desk()

def turn(text, timeout=120):
    before = desk().get('reportedAt') or 0
    send(text)
    wait(lambda d: d['state'] == 'working', 30)
    return wait(lambda d: (d.get('reportedAt') or 0) > before and d['state'] in ('reporting', 'idle'), timeout)

def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({detail})' if detail else ''), flush=True)

def reload_mod():
    """Touch the repo mod with a comment, wait for the load event, restore it."""
    src = open(REPO_MOD).read()
    n0 = sum(1 for l in open(f'{OFF}/events.log') if '"ev":"load"' in l and DESK_ID[:8] in l)
    open(REPO_MOD, 'a').write('\n// reload test\n')
    try:
        t0 = time.time()
        while time.time() - t0 < 60:
            n = sum(1 for l in open(f'{OFF}/events.log') if '"ev":"load"' in l and DESK_ID[:8] in l)
            if n > n0:
                break
            time.sleep(1)
    finally:
        open(REPO_MOD, 'w').write(src)
    time.sleep(2)

# S0: a question the desk left open (a turn of an earlier run asked one) would take number 1 and shift S1's numbers
d = turn('回歸測試 S0：不用工具。之前問我的題目都不用處理了，回一句話，結尾寫「## 要你決定」和一行「（沒有）」。')
check('S0 （沒有） clears what an earlier run left open', not d.get('asked'), json.dumps(d.get('asked'), ensure_ascii=False)[:80])

# S1: two questions, answer one by number: the task line stays, the other stays open (renumbered from 1 when the reply
# writes a new list, under its old number when the open list is the one the mod kept)
d = turn('回歸測試 S1：不用工具。回一句話，最後用「## 要你決定」列兩題：1. 顏色？(a) 紅（建議）(b) 藍；2. 形狀？(a) 圓（建議）(b) 方。')
task1 = d['task']
check('S1 questions open after the report', d.get('asked') and '2.' in d['asked']['report'])
d = turn('1. a')
check('S1 an answer keeps the task line', d['task'] == task1, d['task'][:40])
left = (d.get('asked') or {}).get('report', '')
section = left.split('要你決定', 1)[-1]
check('S1 the other item stays open', '形狀' in section and '顏色' not in section and re.search(r'^\s*[12][.、]\s*形狀', section, re.M), left.replace('\n', ' ')[:80])

# S2: 按照建議 settles everything
d = turn('按照建議')
check('S2 按照建議 clears the open questions', not d.get('asked'), json.dumps(d.get('asked'), ensure_ascii=False)[:80])

# S3: pause gives the stopped turn its own report
# a turn that cannot end on its own before the pause lands (a fast model wrote 2000 characters in under 10 s;
# Claude Code refuses a long foreground `sleep`)
t_s3 = time.time()
send('回歸測試 S3：用 Bash 前景跑 `python3 -c "import time; time.sleep(60)"`（不要放背景），跑完回一句「好了」。')
wait(lambda d: d['state'] == 'working', 30)
time.sleep(6)
send('/office pause')
d = wait(lambda d: d['state'] == 'idle', 30)
check('S3 pause stops the desk', d['activity'] == '已暫停', d['activity'])
check('S3 paused turn has its own report', '暫停' in d['report'], d['report'][:30])
check('S3 previous report kept in history', len(d.get('history') or []) >= 2 and '暫停' not in d['history'][-2]['report'])

# S4: an idle desk keeps its activity across a reload
reload_mod()
d = desk()
check('S4 idle desk keeps its activity after reload', d['state'] == 'idle' and d['activity'] == '已暫停', f"{d['state']} {d['activity']}")

# S5: a reload right at the end of a turn keeps the report
# a pause may leave S3's sleep running in the background (Claude Code moves it there): its notification starts a turn
# of its own, so let it land and that turn end first, or it was still running when S5 looked (2026-12-04)
time.sleep(max(0, t_s3 + 70 - time.time()))
wait(lambda d: d['state'] != 'working', 90)
time.sleep(3)
src = open(REPO_MOD).read()
before = desk().get('reportedAt') or 0
send('回歸測試 S5：不用工具，寫約 500 字的台灣小吃介紹。')
wait(lambda d: d['state'] == 'working', 30)
time.sleep(3)
open(REPO_MOD, 'a').write('\n// reload test\n')
try:
    d = wait(lambda d: (d.get('reportedAt') or 0) > before and d['state'] != 'working', 120)
    time.sleep(8)    # the reload lands right after the turn
finally:
    open(REPO_MOD, 'w').write(src)
d = desk()
check('S5 report survives a reload at turn end', d['state'] == 'reporting', f"{d['state']} {d['activity']}")
time.sleep(4)

# S6: background work left running sends the desk back to work within seconds
d = turn('回歸測試 S6：用 Bash 的 run_in_background 背景跑 `sleep 15`，開好就回一句「已開」，不用等。')
t_rep = d.get('reportedAt') or 0
d = wait(lambda d: d['state'] == 'working' and (d.get('bg') or {}).get('n'), 10, 0.2)
check('S6 background work sends it back to work', d['state'] == 'working' and (d.get('bg') or {}).get('n'),
      f"{d['state']} {d['activity']} after {round(time.time() - t_rep / 1000, 1)}s")
d = wait(lambda d: d['state'] == 'reporting' and (d.get('reportedAt') or 0) > t_rep, 60)
check('S6 it reports once the work lands', d['state'] == 'reporting', d['activity'])

# S7: the desk file is whole and alone
check('S7 no temp files beside the desks', not glob.glob(f'{OFF}/desks/*.tmp'))
check('S7 repo mod restored', '// reload test' not in open(REPO_MOD).read())

fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} passed')
sys.exit(len(fails))
