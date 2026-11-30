#!/bin/sh
set -eu
base="${XDG_DATA_HOME:-$HOME/.local/share}/fribench-connector"
[ -n "$HOME" ] && [ "$HOME" != / ] && [ -f "$base/current/connector-release.json" ] || exit 1
systemctl --user disable --now fribench-connector.service
rm -f -- "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/fribench-connector.service" "$HOME/.local/bin/fribench-connector"
systemctl --user daemon-reload
rm -r -- "$base"
echo "Connector removed. Device credentials and tool history are kept."
