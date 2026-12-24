#!/usr/bin/env python3
# `security` without the macOS keychain: the few `security` commands skills and scripts use, so they work unchanged in
# the container, and on a Linux host (link it as `security` on your PATH). Items come from two places:
#   <config folder>/secrets/items.json   OFFICE_CONFIG_DIR, default ~/.config/session-office; the folder 0700, the file
#                                        0600. Read at every call, so a password changed on the host applies at once,
#                                        with no restart. run.sh mounts the config folder read-only in the container.
#   OFFICE_KC_<hex of "service\x1faccount">  in the container only: the keychain items run.sh read on a Mac at start
#                                        (~/.config/session-office/keychain)
#   security find-generic-password [-s service] [-a account] [-w | -g]
#   security add-generic-password [-U] -s service -a account -w [password]   -w last: asked twice, hidden, as macOS does
#   security delete-generic-password -s service [-a account]
# Writing works where the folder is writable (the host); in the container it says to run the same command on the host.
import errno
import fcntl
import getpass
import json
import os
import sys

NOT_FOUND = 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'
EXISTS = 'security: SecKeychainItemCreateFromContent (<default>): The specified item already exists in the keychain.'
# options of these commands that take a value (macOS getopt): only -s and -a are used, the rest are skipped with theirs
VALUED = set('sacCDGjlrTt')


def secrets_dir():
    conf = os.environ.get('OFFICE_CONFIG_DIR') or os.path.join(os.path.expanduser('~'), '.config', 'session-office')
    return os.path.join(conf, 'secrets')


def load():
    try:
        with open(os.path.join(secrets_dir(), 'items.json'), encoding='utf-8') as f:
            data = json.load(f)
        return [(i['service'], i['account'], i['secret']) for i in data.get('items', [])]
    except FileNotFoundError:
        return []


def env_items():
    for name, secret in os.environ.items():
        if not name.startswith('OFFICE_KC_'):
            continue
        try:
            service, account = bytes.fromhex(name[len('OFFICE_KC_'):]).decode('utf-8').split('\x1f', 1)
        except ValueError:
            continue
        yield service, account, secret


def parse(args, valued_w=False):
    """Options as macOS getopt reads them: flags may come together (-ws name), the last one may take the next word.
    valued_w: -w takes the next word as the password when there is one (add-generic-password)."""
    opts, i = {}, 0
    while i < len(args):
        arg = args[i]
        i += 1
        if not arg.startswith('-') or arg == '-':
            continue
        for j, flag in enumerate(arg[1:]):
            rest = arg[2 + j:]
            if flag in VALUED or (flag == 'w' and valued_w):
                if rest:
                    opts[flag] = rest
                elif i < len(args) and not (flag == 'w' and args[i].startswith('-')):
                    opts[flag] = args[i]
                    i += 1
                else:
                    opts[flag] = None
                break
            opts[flag] = True
    return opts


def find(args):
    o = parse(args)
    service, account = o.get('s'), o.get('a')
    for s, a, secret in list(load()) + list(env_items()):
        if (service is None or s == service) and (account is None or a == account):
            if o.get('w'):
                print(secret)
            else:
                home = os.environ.get('HOME', '')
                print(f'keychain: "{home}/Library/Keychains/login.keychain-db"\nclass: "genp"\nattributes:\n    "acct"<blob>="{a}"\n    "svce"<blob>="{s}"')
                if o.get('g'):
                    print(f'password: "{secret}"', file=sys.stderr)
            return 0
    print(NOT_FOUND, file=sys.stderr)
    return 44


def change(fn):
    """Runs fn(items) -> (items, exit status) under a lock, and writes the result back (0600, replaced in one step)."""
    d = secrets_dir()
    try:
        os.makedirs(d, mode=0o700, exist_ok=True)
        with open(os.path.join(d, '.lock'), 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            items, status = fn(load())
            if status:
                return status
            tmp = os.path.join(d, '.items.json.tmp')
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump({'items': [{'service': s, 'account': a, 'secret': p} for s, a, p in items]}, f, ensure_ascii=False, indent=2)
                f.write('\n')
            os.replace(tmp, os.path.join(d, 'items.json'))
            return 0
    except OSError as e:
        if e.errno in (errno.EROFS, errno.EACCES, errno.EPERM):
            print(f'security: {d} is read-only here (in the container): run the same command on the host, '
                  'where it applies at once', file=sys.stderr)
            return 1
        raise


def add(args):
    o = parse(args, valued_w=True)
    service, account = o.get('s'), o.get('a')
    if not service or not account:
        print('security: add-generic-password needs -s service and -a account', file=sys.stderr)
        return 2
    secret = o.get('w')
    if not isinstance(secret, str):
        # asked on the terminal, never as an argument (it would stay in the shell history and the process list)
        try:
            secret = getpass.getpass('password data for new item: ')
            if getpass.getpass('retype password for new item: ') != secret:
                print('security: passwords do not match', file=sys.stderr)
                return 1
        except (EOFError, KeyboardInterrupt):
            print('', file=sys.stderr)
            return 1
    if not secret:
        print('security: an empty password is not saved', file=sys.stderr)
        return 1

    def put(items):
        same = [x for x in items if x[0] == service and x[1] == account]
        if same and not o.get('U'):
            print(EXISTS, file=sys.stderr)
            return items, 45
        return [x for x in items if x not in same] + [(service, account, secret)], 0
    return change(put)


def delete(args):
    o = parse(args)
    service, account = o.get('s'), o.get('a')
    if not service:
        print('security: delete-generic-password needs -s service', file=sys.stderr)
        return 2

    def drop(items):
        # macOS deletes the first match only
        for k, (s, a, _) in enumerate(items):
            if s == service and (account is None or a == account):
                return items[:k] + items[k + 1:], 0
        print(NOT_FOUND, file=sys.stderr)
        return items, 44
    return change(drop)


def main(args):
    commands = {'find-generic-password': find, 'add-generic-password': add, 'delete-generic-password': delete}
    if not args or args[0] not in commands:
        print('security: only ' + ', '.join(commands) + f' are available here (items in {secrets_dir()}/items.json)', file=sys.stderr)
        return 1
    return commands[args[0]](args[1:])


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
