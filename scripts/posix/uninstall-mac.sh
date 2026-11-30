#!/bin/sh
set -eu
app="$HOME/Applications/Fribench Connector.app"
service="$HOME/Library/LaunchAgents/cn.fribench.connector.plist"
[ -n "$HOME" ] && [ "$HOME" != / ] && [ -f "$app/Contents/Resources/connector/connector-release.json" ] || exit 1
root="$app/Contents/Resources/connector"
if /bin/launchctl print "gui/$(id -u)/cn.fribench.connector" 2>/dev/null | /usr/bin/grep -q 'state = running'; then
  "$root/runtime/node" "$root/build/connector/owner-maintenance.js"
fi
/bin/launchctl bootout "gui/$(id -u)/cn.fribench.connector" 2>/dev/null || true
rm -f -- "$service"
rm -f -- "$HOME/Library/Application Support/Fribench/Connector/launch-agent.sh"
rm -r -- "$app"
echo "Connector removed. Keychain credentials, tool history and projects are retained."
