#!/bin/sh
# Logins kept only in the macOS keychain, for the container: copy to ~/.config/session-office/env.sh and
# chmod +x it. run.sh runs it on each start and hands each KEY=value line it prints to the container as a
# variable; nothing is written to a file. Print nothing for a login that is not there.
# glab keeps its token in the keychain on a Mac, under "glab:<host>:token"; GITLAB_TOKEN is what glab reads in the container
# (stored as "go-keyring-base64:<base64>"); and in env, GITLAB_HOST=<host> instead of mounting the Mac's glab config,
# which says to read the keychain
t=$(security find-generic-password -s "glab:gitlab.example.com:token" -w 2>/dev/null) || exit 0
case $t in go-keyring-base64:*) t=$(printf %s "${t#go-keyring-base64:}" | base64 -d) ;; esac
[ -n "$t" ] && echo "GITLAB_TOKEN=$t"
