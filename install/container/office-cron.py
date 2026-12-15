#!/usr/bin/env python3
# Scheduled jobs in the container, from <config folder>/crontab on the host (OFFICE_CONFIG_DIR, mounted read-only by
# run.sh): the usual five fields and a command, read again every minute, so a change applies with no restart.
#   30 8 * * 1-5  node ~/.config/playwright-cli/site-login.mjs
# Fields: minute hour day-of-month month day-of-week (0 or 7 is Sunday); each takes *, a number, a range a-b, a step
# */n or a-b/n, and lists of those. When both day fields are set, either one matching runs the job (as cron does).
# Commands run with bash in your home folder, in the container's time zone (the host's, from run.sh), with the
# container's variables; what they print and how they end goes to ~/.claude/office/cron.log. The entrypoint starts it.
import datetime
import os
import subprocess
import sys
import time

RANGES = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)]


def field(text, lo, hi):
    values = set()
    for part in text.split(','):
        step = 1
        if '/' in part:
            part, s = part.split('/', 1)
            step = int(s)
            if step < 1:
                raise ValueError(f'step {s}')
        if part == '*':
            a, b = lo, hi
        elif '-' in part:
            a, b = (int(x) for x in part.split('-', 1))
        else:
            a = int(part)
            b = hi if step > 1 else a
        if not (lo <= a <= b <= hi):
            raise ValueError(f'{part} out of {lo}-{hi}')
        values.update(range(a, b + 1, step))
    return values


def parse(line):
    """(minute, hour, dom, month, dow sets, dom restricted, dow restricted, command), or None for blanks and comments."""
    line = line.strip()
    if not line or line.startswith('#'):
        return None
    parts = line.split(None, 5)
    if len(parts) < 6:
        raise ValueError('needs five fields and a command')
    sets = [field(p, lo, hi) for p, (lo, hi) in zip(parts[:5], RANGES)]
    if 7 in sets[4]:
        sets[4].add(0)
    return sets, parts[2] != '*', parts[4] != '*', parts[5]


def due(job, t):
    (mi, ho, dom, mon, dow), dom_set, dow_set, _ = job
    if t.minute not in mi or t.hour not in ho or t.month not in mon:
        return False
    d, w = t.day in dom, (t.isoweekday() % 7) in dow
    return (d or w) if (dom_set and dow_set) else (d and w)


def log(msg):
    print(f'{datetime.datetime.now().isoformat(timespec="seconds")} {msg}', flush=True)


_warned = set()


def jobs(path):
    """The jobs in the crontab; a bad line is logged once (again only after the file changes), not every minute."""
    out, warn = [], set()
    try:
        with open(path, encoding='utf-8') as f:
            for n, line in enumerate(f, 1):
                try:
                    job = parse(line)
                except ValueError as e:
                    msg = f'crontab line {n} skipped: {e}: {line.strip()}'
                    warn.add(msg)
                    if msg not in _warned:
                        log(msg)
                    continue
                if job:
                    out.append(job)
    except FileNotFoundError:
        pass
    _warned.clear()
    _warned.update(warn)
    return out


def main():
    conf = os.environ.get('OFFICE_CONFIG_DIR') or os.path.join(os.path.expanduser('~'), '.config', 'session-office')
    path = os.path.join(conf, 'crontab')
    logfile = os.path.join(os.path.expanduser('~'), '.claude', 'office', 'cron.log')
    while True:
        time.sleep(60 - time.time() % 60 + 0.5)
        now = datetime.datetime.now().replace(second=0, microsecond=0)
        for job in jobs(path):
            if due(job, now):
                cmd = job[3]
                log(f'start: {cmd}')
                with open(logfile, 'a') as out:
                    # a job ends on its own; its exit is logged by a wrapper so the loop never waits for it
                    subprocess.Popen(['bash', '-c', f'{cmd}\necho "$(date -Iseconds) exit $?: "{sh_quote(cmd)}'],
                                     cwd=os.path.expanduser('~'), stdout=out, stderr=subprocess.STDOUT,
                                     stdin=subprocess.DEVNULL, start_new_session=True)


def sh_quote(s):
    return "'" + s.replace("'", "'\\''") + "'"


if __name__ == '__main__':
    if sys.argv[1:2] == ['--check']:
        # office-cron --check <file>: the lines it would skip and why (exit 1 if any)
        bad = 0
        for n, line in enumerate(open(sys.argv[2], encoding='utf-8'), 1):
            try:
                parse(line)
            except ValueError as e:
                print(f'line {n}: {e}')
                bad = 1
        sys.exit(bad)
    main()
