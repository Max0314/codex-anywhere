#!/bin/sh
set -eu
base="${XDG_DATA_HOME:-$HOME/.local/share}/fribench-connector"
if [ "${1:-}" = run ] && [ -L "$base/pending-previous" ]; then
  # A live installer verifies its own candidate. After interruption, start the last healthy version.
  exec 8>"$base/install.lock"
  if flock -n 8 && [ -L "$base/pending-previous" ]; then
    prior=$(readlink "$base/pending-previous")
    case "$prior" in "$base/versions/"*) ;; *) exit 1;; esac
    test -x "$prior/runtime/node"
    ln -s "$prior" "$base/.recover.$$"
    mv -Tf "$base/.recover.$$" "$base/current"
    rm -f -- "$base/pending-previous"
  fi
  exec 8>&-
fi
root="$base/current"
if [ "${1:-}" = uninstall ]; then exec "$root/uninstall.sh"; fi
exec "$root/runtime/node" "$root/build/connector/owner-cli.js" "$@"
