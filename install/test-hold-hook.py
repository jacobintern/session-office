#!/usr/bin/env python3
"""Tests for office-hook.sh's report hold (Stop): python3 -I install/test-hold-hook.py. Exit status: failed checks."""
import json, os, subprocess, tempfile, time

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'office-hook.sh')
fails = 0
off = tempfile.mkdtemp()
os.makedirs(off + '/desks')
now = int(time.time() * 1000)

def desk(id, **kw):
    json.dump({'id': id, 'seenAt': now, **kw}, open(f'{off}/desks/{id}.json', 'w'))

def run(sid, msg, bg=(), active=False):
    ev = {'session_id': sid, 'hook_event_name': 'Stop', 'stop_hook_active': active, 'last_assistant_message': msg, 'background_tasks': list(bg)}
    env = {**os.environ, 'CLAUDE_OFFICE_DIR': off, 'OFFICE_HOOK_DIR': off + '/hook'}
    return subprocess.run(['/bin/zsh', HOOK, 'stop'], input=json.dumps(ev, ensure_ascii=False), capture_output=True, text=True, env=env).stdout

def ok(name, cond, info=''):
    global fails
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else ' :: ' + info))
    fails += 0 if cond else 1

REPORT = '做完了。\n\n## 待處理\n\n其餘 2 條沒變'
ASKS = REPORT + '\n\n## 要你決定\n\n1. 要合併嗎？\n   - (a) 合併（建議）\n   - (b) 先不要'
WAIT = '等成員「實作 1」回報。'
desk('lead1', role='lead', title='組長A', state='working')
desk('m1', role='member', lead='組長A', title='實作 1', state='working')
desk('m2', role='member', lead='組長A', title='查證 2', state='idle')
desk('m3', role='member', lead='組長B', title='別組', state='working')

ok('組長有成員在做不由 hook 擋（mod 的 3 分鐘 hold 負責）', run('lead1', REPORT) == '')
BG = [{'type': 'shell', 'status': 'running', 'description': 'Run tests'}]
ok('只寫一行等待不擋', run('lead1', WAIT, bg=BG) == '')
ok('stop_hook_active 不擋', run('lead1', REPORT, bg=BG, active=True) == '')
ok('只清空問題（沒有）不擋', run('lead1', '好。\n\n## 要你決定\n\n（沒有）', bg=BG) == '')
ok('程式碼框裡的標題不算', run('lead1', '格式長這樣：\n```\n## 要你決定\n1. x\n```', bg=BG) == '')

desk('s1', state='working')
ok('沒有背景工作的桌照常回報', run('s1', REPORT) == '')
out = run('s1', REPORT, bg=[{'type': 'shell', 'status': 'running', 'description': 'Run tests'}])
ok('自己的背景工作還在跑時回報會擋', '"block"' in out and 'Run tests' in out, out)
ok('artifact 監看不算', run('s1', REPORT, bg=[{'type': 'monitor', 'status': 'running', 'description': 'live updates for artifact X'}]) == '')
ok('已結束的背景工作不算', run('s1', REPORT, bg=[{'type': 'shell', 'status': 'completed', 'description': 'x'}]) == '')
ok('有要你決定的題目不擋（題目現在就要給使用者）', run('s1', ASKS, bg=[{'type': 'shell', 'status': 'running', 'description': 'Run tests'}]) == '')
ok('sleep 計時器不算背景工作', run('s1', REPORT, bg=[{'type': 'shell', 'status': 'running', 'description': 'sleep 11700; echo "17:1x 叫驗收 3"'}]) == '')
ok('python time.sleep 計時器不算', run('s1', REPORT, bg=[{'type': 'shell', 'status': 'running', 'description': 'python3 -c "import time; time.sleep(900)"'}]) == '')
ok('短 sleep 接著跑的工作照算', '"block"' in run('s1', REPORT, bg=[{'type': 'shell', 'status': 'running', 'description': 'sleep 5; npm test'}]))
ok('不在辦公室的 session 沒有桌卡也不出錯', run('nodesk', REPORT) == '')

# a reply that points back to an earlier report while some sit unread (the page folds them away) is sent back once
os.makedirs(off + '/unread', exist_ok=True)
def unread(sid, n):
    json.dump([{'at': now - i, 'task': 't'} for i in range(n)], open(f'{off}/unread/{sid}.json', 'w'))
unread('u1', 2)
out = run('u1', '這一輪的內容同上一則：DEV 實測正常。2 題還在等你回。')
ok('有未讀時寫「同上一則」會擋', '"block"' in out and '2 則' in out and '同上' in out, out)
ok('「見上一則」也擋', '"block"' in run('u1', '細節見上一則回報。'))
ok('英文 same as the last report 也擋', '"block"' in run('u1', 'Same as the last report: nothing new.'))
ok('寫完整的現況不擋', run('u1', 'PROJ-12 在等你回第 1 題；三張票驗收都過了。\n\n## 要你決定\n\n1. 要開 MR 嗎？\n   - (a) 開（建議）\n   - (b) 不開') == '')
ok('stop_hook_active 時不再擋', run('u1', '內容同上。', active=True) == '')
ok('程式碼框裡的字不算', run('u1', '範例：\n```\n同上一則\n```\n其他都寫完了。') == '')
unread('u2', 0)
ok('沒有未讀時寫「同上一則」不擋', run('u2', '內容同上一則。') == '')
ok('沒有未讀檔時不擋', run('u3', '內容同上一則。') == '')
unread('u4', 1)
out = run('u4', '同上一則。\n\n## 待處理\n\n其餘 2 條沒變', bg=[{'type': 'shell', 'status': 'running', 'description': 'Run tests'}])
ok('背景工作的提醒優先，只出一個', out.count('"block"') == 1 and 'Run tests' in out, out)
raise SystemExit(fails)
