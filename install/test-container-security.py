#!/usr/bin/env python3
"""Cases for install/container/security.py (secrets/ without a keychain) and office-cron.py (crontab).
python3 install/test-container-security.py; exit status: failed cases."""
import datetime, importlib.util, json, os, pty, select, stat, subprocess, sys, tempfile, time

sys.dont_write_bytecode = True  # importing office-cron.py must not leave __pycache__ in the repo
HERE = os.path.dirname(os.path.abspath(__file__))
SEC = os.path.join(HERE, 'container', 'security.py')
spec = importlib.util.spec_from_file_location('office_cron', os.path.join(HERE, 'container', 'office-cron.py'))
cron = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cron)

failed = ran = 0


def check(name, ok):
    global failed, ran
    ran += 1
    failed += not ok
    print(('PASS ' if ok else 'FAIL ') + name)


def sec(conf, *args, env=None, stdin=None):
    e = {k: v for k, v in os.environ.items() if not k.startswith('OFFICE_KC_')}
    e.update(OFFICE_CONFIG_DIR=conf, **(env or {}))
    return subprocess.run([sys.executable, SEC, *args], capture_output=True, text=True, env=e, input=stdin)


def sec_tty(conf, args, typed):
    """Runs it on a terminal and types the lines asked for (the hidden password prompts)."""
    pid, fd = pty.fork()
    if pid == 0:
        os.environ['OFFICE_CONFIG_DIR'] = conf
        os.execv(sys.executable, [sys.executable, SEC, *args])
    # a closed terminal can block a read on macOS instead of ending it: poll, and stop once the child is gone
    out, lines, status, seen = b'', list(typed), None, 0
    deadline = time.time() + 10
    while time.time() < deadline:
        if select.select([fd], [], [], 0.1)[0]:
            try:
                chunk = os.read(fd, 1024)
            except OSError:
                chunk = b''
            out += chunk
        prompts = out.count(b'item: ')
        if lines and prompts > seen:
            seen = prompts
            os.write(fd, (lines.pop(0) + '\n').encode())
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
    if status is None:
        os.kill(pid, 9)
        _, status = os.waitpid(pid, 0)
    os.close(fd)
    return os.waitstatus_to_exitcode(status), out.decode(errors='replace')


conf = tempfile.mkdtemp()
items = os.path.join(conf, 'secrets', 'items.json')

r = sec(conf, 'find-generic-password', '-s', 'svc.a', '-w')
check('nothing saved: not found, 44', r.returncode == 44 and 'could not be found' in r.stderr)

r = sec(conf, 'add-generic-password', '-s', 'svc.a', '-a', 'alice', '-w', 'pw one')
check('add with the password given', r.returncode == 0)
check('folder 0700, file 0600', stat.S_IMODE(os.stat(os.path.dirname(items)).st_mode) == 0o700
      and stat.S_IMODE(os.stat(items).st_mode) == 0o600)
r = sec(conf, 'find-generic-password', '-s', 'svc.a', '-w')
check('find -w gives the password', r.returncode == 0 and r.stdout == 'pw one\n')
r = sec(conf, 'find-generic-password', '-s', 'svc.a')
check('find without -w gives the account, not the password',
      '"acct"<blob>="alice"' in r.stdout and 'pw one' not in r.stdout + r.stderr)
r = sec(conf, 'find-generic-password', '-ws', 'svc.a')
check('flags together (-ws name)', r.stdout == 'pw one\n')
r = sec(conf, 'find-generic-password', '-s', 'svc.a', '-a', 'bob', '-w')
check('another account: not found', r.returncode == 44)

r = sec(conf, 'add-generic-password', '-s', 'svc.a', '-a', 'alice', '-w', 'pw two')
check('add again without -U: exists, 45, unchanged', r.returncode == 45
      and sec(conf, 'find-generic-password', '-s', 'svc.a', '-w').stdout == 'pw one\n')
r = sec(conf, 'add-generic-password', '-U', '-s', 'svc.a', '-a', 'alice', '-w', 'pw two')
check('-U replaces it, and the next find reads the new one (no restart)', r.returncode == 0
      and sec(conf, 'find-generic-password', '-s', 'svc.a', '-w').stdout == 'pw two\n')
check('-U keeps one item, not two', len(json.load(open(items))['items']) == 1)

code, out = sec_tty(conf, ['add-generic-password', '-U', '-s', 'svc.b', '-a', 'carol', '-w'], ['s3cr"et\\ x', 's3cr"et\\ x'])
check('-w last: asked twice on the terminal, not shown', code == 0 and 's3cr' not in out
      and sec(conf, 'find-generic-password', '-s', 'svc.b', '-w').stdout == 's3cr"et\\ x\n')
code, out = sec_tty(conf, ['add-generic-password', '-s', 'svc.c', '-a', 'dan', '-w'], ['one', 'two'])
check('typed twice differently: not saved', code == 1 and 'do not match' in out
      and sec(conf, 'find-generic-password', '-s', 'svc.c').returncode == 44)
r = sec(conf, 'add-generic-password', '-s', 'svc.d', '-a', 'eve', '-w', stdin='')
check('-w last with no terminal: not saved, no hang', r.returncode != 0
      and sec(conf, 'find-generic-password', '-s', 'svc.d').returncode == 44)

r = sec(conf, 'find-generic-password', '-s', 'svc.k', '-w',
        env={'OFFICE_KC_' + 'svc.k\x1fkim'.encode().hex(): 'from-mac'})
check('keychain items run.sh handed over still answer', r.stdout == 'from-mac\n')

r = sec(conf, 'delete-generic-password', '-s', 'svc.b')
check('delete', r.returncode == 0 and sec(conf, 'find-generic-password', '-s', 'svc.b').returncode == 44
      and sec(conf, 'find-generic-password', '-s', 'svc.a', '-w').stdout == 'pw two\n')
r = sec(conf, 'delete-generic-password', '-s', 'svc.b')
check('delete what is not there: 44', r.returncode == 44)

ro = tempfile.mkdtemp()
os.makedirs(os.path.join(ro, 'secrets'))
os.chmod(os.path.join(ro, 'secrets'), 0o500)
r = sec(ro, 'add-generic-password', '-s', 'x', '-a', 'y', '-w', 'z')
os.chmod(os.path.join(ro, 'secrets'), 0o700)
check('read-only folder (the container): says to run it on the host', r.returncode == 1 and 'on the host' in r.stderr)
r = sec(conf, 'dump-keychain')
check('other commands: refused, 1', r.returncode == 1 and 'only' in r.stderr)

# office-cron
D = datetime.datetime
job = cron.parse('30 8 * * 1-5 node site-login.mjs')
check('cron: 08:30 on a Tuesday runs', cron.due(job, D(2026, 12, 15, 8, 30)))
check('cron: 08:31 does not', not cron.due(job, D(2026, 12, 15, 8, 31)))
check('cron: Saturday does not', not cron.due(job, D(2026, 12, 19, 8, 30)))
check('cron: the command keeps its spaces', job[3] == 'node site-login.mjs')
check('cron: */15', [m for m in range(60) if cron.due(cron.parse('*/15 * * * * x'), D(2026, 12, 15, 1, m))] == [0, 15, 30, 45])
check('cron: lists and ranges with a step', [h for h in range(24) if cron.due(cron.parse('0 1,9-17/4 * * * x'), D(2026, 12, 15, h, 0))] == [1, 9, 13, 17])
check('cron: 7 is Sunday too', cron.due(cron.parse('0 0 * * 7 x'), D(2026, 12, 20, 0, 0)))
both = cron.parse('0 0 1 * 1 x')
check('cron: both day fields set: either one', cron.due(both, D(2026, 12, 1, 0, 0)) and cron.due(both, D(2026, 12, 14, 0, 0))
      and not cron.due(both, D(2026, 12, 15, 0, 0)))
check('cron: comments and blanks', cron.parse('# x') is None and cron.parse('   ') is None)
for bad in ['61 * * * * x', '* * * * x', '*/0 * * * * x', '5-1 * * * * x']:
    try:
        cron.parse(bad)
        check(f'cron: "{bad}" refused', False)
    except ValueError:
        check(f'cron: "{bad}" refused', True)

import contextlib, io
tab = os.path.join(tempfile.mkdtemp(), 'crontab')
open(tab, 'w').write('* * * * * echo a\nbad line\n')
said = []
for _ in range(2):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        n = len(cron.jobs(tab))
    said.append((n, buf.getvalue().count('skipped')))
check('cron: a bad line is skipped and said once, not every minute', said == [(1, 1), (1, 0)])

# every case above ran (a crash halfway must not pass)
check('all cases ran', ran == 32)
sys.exit(failed)
