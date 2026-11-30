#!/bin/sh
set -eu
app="$HOME/Applications/Fribench Connector.app"
state="$HOME/Library/Application Support/Fribench/Connector"
pending="$state/pending-update"
if [ -f "$pending" ]; then
  { IFS= read -r updater; IFS= read -r staging; } < "$pending"
  case "$updater" in ''|*[!0-9]*) exit 1;; esac
  case "$staging" in "$HOME/Applications/.fribench-update-"*) ;; *) exit 1;; esac
  test "$(dirname "$staging")" = "$HOME/Applications"
  # The installer launches this agent to check the candidate while it still owns the update.
  command=$(ps -p "$updater" -o command= 2>/dev/null || true)
  case "$command" in
    *"/apply.mjs "*) ;;
    *)
      if [ -d "$staging/previous.app" ]; then
        if [ -e "$app" ]; then
          failed=$(mktemp -d "$staging/interrupted.XXXXXX")
          mv "$app" "$failed/"
        fi
        mv "$staging/previous.app" "$app"
      fi
      test -x "$app/Contents/Resources/connector/runtime/node"
      rm -f -- "$pending"
      ;;
  esac
fi
root="$app/Contents/Resources/connector"
exec "$root/runtime/node" "$root/build/connector/owner-cli.js" run
