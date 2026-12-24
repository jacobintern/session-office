#!/usr/bin/env python3
"""install/container/run.sh with a stand-in docker: which folders it lists, which parent folders it makes the user's
own (2026-12-24: ~/projects stayed root's and a session could not clone beside the project), --add keeping the old
folders, and the note for a folder that is not a git repository."""
import os, subprocess, sys, tempfile, pathlib

here = pathlib.Path(__file__).resolve().parent
run_sh = here / 'container' / 'run.sh'
fails = 0
def check(name, ok, detail=''):
    global fails
    print(('PASS ' if ok else 'FAIL ') + name + (('  ' + detail) if detail and not ok else ''))
    fails += 0 if ok else 1

with tempfile.TemporaryDirectory() as t:
    t = pathlib.Path(t).resolve()
    home = t / 'home'; bin_ = t / 'bin'; log = t / 'docker.log'
    for p in (home / 'projects' / 'a', home / 'projects' / 'b' / '.git', bin_):
        p.mkdir(parents=True)
    # the stand-in: logs each call; `docker exec ... test -f` says no (no wait), the rest succeed with no output
    (bin_ / 'docker').write_text('#!/bin/sh\necho "$*" >> "$DOCKER_LOG"\ncase "$1 $3" in "exec test") exit 1 ;; esac\nexit 0\n')
    (bin_ / 'docker').chmod(0o755)
    (bin_ / 'seq').write_text('#!/bin/sh\necho 1\n'); (bin_ / 'seq').chmod(0o755)
    conf = home / '.config' / 'session-office'; conf.mkdir(parents=True)
    (conf / 'tools').write_text('codex\n')
    env = {**os.environ, 'HOME': str(home), 'PATH': f'{bin_}:{os.environ["PATH"]}', 'DOCKER_LOG': str(log),
           'OFFICE_CONFIG_DIR': str(conf), 'OFFICE_OUTBOX': str(home / 'out')}
    def run(*args):
        log.write_text('')
        r = subprocess.run(['bash', str(run_sh), 'https://claude.ai/artifact/x', *args], env=env, cwd=home,
                           capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=60)
        return r, log.read_text()

    r, calls = run(str(home / 'projects' / 'a'))
    check('first start runs', r.returncode == 0, r.stderr[-400:])
    chown = next((l for l in calls.splitlines() if 'chown' in l), '')
    check('the project folder\'s parent is made the user\'s', f' {home}/projects ' in chown + ' ', chown)
    check('a folder with no repository gets the note', f'{home}/projects/a is not a git repository' in r.stdout, r.stdout[-400:])
    folders = (conf / 'session-office.folders').read_text().split()
    check('the folder list is the one given', folders == [str(home / 'projects' / 'a')], str(folders))

    r, calls = run('--add', str(home / 'projects' / 'b'))
    folders = (conf / 'session-office.folders').read_text().split()
    check('--add keeps the old folders', folders == [str(home / 'projects' / 'a'), str(home / 'projects' / 'b')], str(folders))
    check('a git repository gets no note', f'{home}/projects/b is not a git repository' not in r.stdout)

    r, calls = run('--add', str(home / 'projects' / 'b'))
    folders = (conf / 'session-office.folders').read_text().split()
    check('--add twice does not repeat a folder', len(folders) == 2, str(folders))

    # the Claude Code setup: read-only, or read-write with ~/.claude:rw in mounts; Codex's comes in the same way
    (home / '.claude' / 'hooks').mkdir(parents=True); (home / '.codex' / 'skills').mkdir(parents=True)
    r, calls = run()
    run_line = next((l for l in calls.splitlines() if l.startswith('run ') and ' -d ' in f' {l} '), '')
    check('the setup is read-only by default', f'{home}/.claude/hooks:ro' in run_line and f'{home}/.codex/skills:ro' in run_line, run_line[-300:])
    (conf / 'mounts').write_text('~/.claude:rw\n')
    r, calls = run()
    run_line = next((l for l in calls.splitlines() if l.startswith('run ') and ' -d ' in f' {l} '), '')
    check('~/.claude:rw makes it read-write', f'{home}/.claude/hooks:rw' in run_line and f'{home}/.codex/skills:rw' in run_line, run_line[-300:])
    check('~/.claude:rw is no mount of its own', f'{home}/.claude:{home}/.claude' not in run_line)

sys.exit(1 if fails else 0)
