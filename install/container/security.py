#!/usr/bin/env python3
# The container's `security`: answers `security find-generic-password [-s service] [-a account] [-w]` the way macOS
# does, from the keychain items run.sh read on the Mac at start and handed over as variables (OFFICE_KC_<hex of
# "service\x1faccount">, listed in ~/.config/session-office/keychain). So skills and scripts that read a token from
# the keychain work unchanged in the container. Nothing else of the macOS command is here.
import os
import sys

NOT_FOUND = 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'


def items():
    for name, secret in os.environ.items():
        if not name.startswith('OFFICE_KC_'):
            continue
        try:
            service, account = bytes.fromhex(name[len('OFFICE_KC_'):]).decode('utf-8').split('\x1f', 1)
        except ValueError:
            continue
        yield service, account, secret


def main(args):
    if not args or args[0] != 'find-generic-password':
        print('security: only find-generic-password is available in the container (from ~/.config/session-office/keychain)', file=sys.stderr)
        return 1
    service = account = None
    show_secret = show_g = False
    rest = args[1:]
    i = 0
    while i < len(rest):
        arg = rest[i]
        i += 1
        # flags may come together (-ws name), as macOS's getopt takes them; the last one may take the next word
        if not arg.startswith('-') or arg == '-':
            continue
        for j, flag in enumerate(arg[1:]):
            if flag in 'sa':
                value = arg[2 + j:] or (rest[i] if i < len(rest) else None)
                if not arg[2 + j:]:
                    i += 1
                if flag == 's':
                    service = value
                else:
                    account = value
                break
            if flag == 'w':
                show_secret = True
            elif flag == 'g':
                show_g = True
    for s, a, secret in items():
        if (service is None or s == service) and (account is None or a == account):
            if show_secret:
                print(secret)
            else:
                home = os.environ.get('HOME', '')
                print(f'keychain: "{home}/Library/Keychains/login.keychain-db"\nclass: "genp"\nattributes:\n    "acct"<blob>="{a}"\n    "svce"<blob>="{s}"')
                if show_g:
                    print(f'password: "{secret}"', file=sys.stderr)
            return 0
    print(NOT_FOUND, file=sys.stderr)
    return 44


sys.exit(main(sys.argv[1:]))
