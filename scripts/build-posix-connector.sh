#!/bin/sh
# Run on the target architecture after npm ci, with a native Node 24.
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
out=${1:?new external output directory}
pub=${2:?update public key}
version=${VERSION:-0.6.0-fribench.1}
channel=${CHANNEL:-pilot}
seq=${RELEASE_SEQUENCE:-5}
test -f "$pub" && test ! -e "$out"
mkdir "$out"
out=$(cd "$out" && pwd)
case "$out/" in "$repo/"*) echo "Use an external build directory" >&2; exit 1;; esac
target=$(node -p 'process.platform+"-"+process.arch')
case "$target" in
darwin-x64|darwin-arm64) app="$out/Fribench Connector.app"; payload="$app/Contents/Resources/connector";mkdir -p "$app/Contents/MacOS";;
linux-x64|linux-arm64) payload="$out/fribench-connector";;
*) echo "Unsupported native target: $target" >&2; exit 1;;
esac
mkdir -p "$payload/runtime" "$payload/scripts"
node "$repo/scripts/bundle-owner-connector.mjs" "$payload"
cp "$(node -p 'process.execPath')" "$payload/runtime/node"
cp "$pub" "$payload/release.pub"
cp "$repo/LICENSE" "$payload/LICENSE"
cp "$repo/scripts/posix-update.mjs" "$payload/scripts/"
sha=$(git -C "$repo" rev-parse HEAD)
node -e 'const [version,seq,platform,channel,sourceSha,path]=process.argv.slice(1);if(!/^[0-9][a-z0-9.-]*$/i.test(version)||!Number.isSafeInteger(+seq)||+seq<1||!["pilot","stable"].includes(channel))process.exit(2);require("fs").writeFileSync(path,JSON.stringify({version,releaseSeq:+seq,platform,channel,sourceSha,protocol:5}))' "$version" "$seq" "$target" "$channel" "$sha" "$payload/connector-release.json"
"$payload/runtime/node" -e 'require(process.argv[1]+"/node_modules/sharp")' "$payload"
if [ "${target#linux-}" != "$target" ]; then
    cp "$repo/scripts/posix/install.sh" "$repo/scripts/posix/uninstall.sh" "$repo/scripts/posix/linux-command.sh" "$payload/"
    chmod +x "$payload/install.sh" "$payload/uninstall.sh"
    tar -C "$out" -czf "$out/Fribench-Connector-$target.tar.gz" fribench-connector
    exit 0
fi
export MACOSX_DEPLOYMENT_TARGET=14.0
cp "$repo/scripts/posix/uninstall-mac.sh" "$payload/uninstall.sh"
cp "$repo/scripts/posix/mac-agent.sh" "$payload/scripts/mac-agent.sh"
chmod 700 "$payload/uninstall.sh"
swiftc "$repo/scripts/posix/manager.swift" -o "$app/Contents/MacOS/FribenchConnector" -framework AppKit
swiftc "$repo/scripts/posix/keychain.swift" -o "$payload/runtime/fribench-keychain" -framework Security
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>cn.fribench.connector</string>
<key>CFBundleName</key><string>Fribench Connector</string>
<key>CFBundleExecutable</key><string>FribenchConnector</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$seq</string>
<key>CFBundleShortVersionString</key><string>${version%%-*}</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
identity=${DEVELOPER_ID_APPLICATION:--}
if [ "$identity" = "-" ] && [ "${TEST_BUILD:-0}" != 1 ]; then echo "Developer ID required" >&2; exit 1; fi
ent="$out/node-entitlements.plist"
echo '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>' > "$ent"
sign() {
    if [ "$identity" = "-" ]; then codesign --force --sign - "$@"
    else codesign --force --timestamp --options runtime --sign "$identity" "$@"; fi
}
find "$payload/node_modules" -type f \( -name '*.node' -o -name '*.dylib' \) -print | while IFS= read -r binary; do sign "$binary"; done
sign --entitlements "$ent" "$payload/runtime/node"
sign "$payload/runtime/fribench-keychain"
sign "$app"
codesign --verify --deep --strict "$app"
dmg="$out/Fribench-Connector-$target.dmg"
image="$out/image"
mkdir "$image"
ditto "$app" "$image/Fribench Connector.app"
hdiutil create -quiet -srcfolder "$image" -format UDZO -volname 'Fribench Connector' "$dmg"
if [ "$identity" != "-" ]; then
    sign "$dmg"
    xcrun notarytool submit "$dmg" --keychain-profile "${NOTARY_PROFILE:?required}" --wait
    xcrun stapler staple "$dmg"
    xcrun stapler validate "$dmg"
fi
