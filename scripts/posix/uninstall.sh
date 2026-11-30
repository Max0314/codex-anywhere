#!/bin/sh
set -eu
base="${XDG_DATA_HOME:-$HOME/.local/share}/fribench-connector"
[ -n "$HOME" ] && [ "$HOME" != / ] && [ -f "$base/current/connector-release.json" ] || exit 1
exec 9>"$base/install.lock"
flock -n 9 || { echo "正在更新，请完成后再卸载。" >&2; exit 1; }
if systemctl --user is-active --quiet fribench-connector.service; then
  "$base/current/runtime/node" "$base/current/build/connector/owner-maintenance.js"
fi
systemctl --user disable --now fribench-connector.service
rm -f -- "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/fribench-connector.service" "$HOME/.local/bin/fribench-connector"
systemctl --user daemon-reload
rm -r -- "$base"
echo "Connector removed. Device credentials and tool history are kept."
