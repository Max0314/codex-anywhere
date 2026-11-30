#!/bin/sh
set -eu
umask 077
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
base="${XDG_DATA_HOME:-$HOME/.local/share}/fribench-connector"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
bin="$HOME/.local/bin"
version=$("$src/runtime/node" -p 'require(process.argv[1]).version' "$src/connector-release.json")
case "$version" in ''|*[!a-zA-Z0-9.-]*|.*) echo "Invalid version" >&2; exit 1;; esac
mkdir -p "$base/versions" "$units" "$bin"
old=$(readlink "$base/current" || true)
stage=$(mktemp -d "$base/versions/$version.XXXXXX")
switched=0
recover() {
  result=$?
  trap - EXIT
  [ "$result" -ne 0 ] || exit 0
  if [ "$switched" -eq 1 ]; then
    if [ -n "$old" ] && [ -d "$old" ]; then
      ln -s "$old" "$base/.rollback.$$"; mv -Tf "$base/.rollback.$$" "$base/current"
      systemctl --user restart fribench-connector.service
    else
      systemctl --user disable --now fribench-connector.service || true
      rm -f -- "$base/current" "$units/fribench-connector.service" "$bin/fribench-connector"
      systemctl --user daemon-reload || true
    fi
  fi
  rm -rf -- "$stage"
  exit "$result"
}
trap recover EXIT
cp -R "$src/." "$stage/"
ln -s "$stage" "$base/.current.$$"
if [ -n "$old" ] && systemctl --user is-active --quiet fribench-connector; then
  "$base/current/runtime/node" "$base/current/build/connector/owner-maintenance.js" prepare
fi
switched=1
mv -Tf "$base/.current.$$" "$base/current"
cat > "$bin/fribench-connector" <<'WRAPPER'
#!/bin/sh
root="${XDG_DATA_HOME:-$HOME/.local/share}/fribench-connector/current"
if [ "${1:-}" = uninstall ]; then exec "$root/uninstall.sh"; fi
exec "$root/runtime/node" "$root/build/connector/owner-cli.js" "$@"
WRAPPER
chmod 700 "$bin/fribench-connector"
cat > "$units/fribench-connector.service" <<'UNIT'
[Unit]
Description=Fribench Connector
After=network.target
[Service]
Type=simple
ExecStart="%h/.local/bin/fribench-connector" run
Restart=on-failure
RestartSec=4
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable fribench-connector.service
systemctl --user restart fribench-connector.service
i=0
while [ "$i" -lt 30 ]; do
  if "$bin/fribench-connector" status 2>/dev/null | "$src/runtime/node" -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{process.exitCode=JSON.parse(s).version===process.argv[1]?0:1}catch{process.exitCode=1}})' "$version"; then
    echo "Connector $version ready. Run ~/.local/bin/fribench-connector login"
    exit 0
  fi
  i=$((i+1)); sleep 1
done
echo "Connector startup check failed" >&2
exit 1
