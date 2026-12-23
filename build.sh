#!/bin/bash
# Builds Weiqi.app next to this script. Add --install to copy it into /Applications.
# Needs: KataGo (brew install katago) and Xcode's command line tools (swiftc).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$HERE/Weiqi.app"
RES="$APP/Contents/Resources"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

main_model=$(ls "$HERE"/engine/models/kata1-*.bin.gz | head -1)
human_model="$HERE/engine/models/b18c384nbt-humanv0.bin.gz"
[ -f "$main_model" ] && [ -f "$human_model" ] || { echo "Missing networks in engine/models (see README.md)"; exit 1; }
command -v /opt/homebrew/bin/katago >/dev/null || command -v katago >/dev/null || echo "Note: KataGo is not installed yet (brew install katago)."

echo "Building Weiqi.app…"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$RES/engine/models"

swiftc -O -o "$APP/Contents/MacOS/Weiqi" "$HERE/mac/main.swift" -framework Cocoa -framework WebKit

cp -R "$HERE/app" "$RES/web"
mkdir -p "$RES/server" && cp "$HERE/server/server.mjs" "$RES/server/"
cp "$HERE/engine/weiqi.cfg" "$RES/engine/"
cp "$main_model" "$RES/engine/models/main.bin.gz"
cp "$human_model" "$RES/engine/models/human.bin.gz"

# Icon
cp "$HERE/mac/icon.png" "$TMP/icon.png"   # drawn by mac/icon.html
mkdir -p "$TMP/Weiqi.iconset"
for s in 16 32 128 256 512; do
    sips -z $s $s "$TMP/icon.png" --out "$TMP/Weiqi.iconset/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$TMP/icon.png" --out "$TMP/Weiqi.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$TMP/Weiqi.iconset" -o "$RES/Weiqi.icns"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>Weiqi</string>
    <key>CFBundleDisplayName</key><string>Weiqi</string>
    <key>CFBundleIdentifier</key><string>com.nicoserenade.weiqi</string>
    <key>CFBundleExecutable</key><string>Weiqi</string>
    <key>CFBundleIconFile</key><string>Weiqi</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>1.0</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSMinimumSystemVersion</key><string>13.0</string>
    <key>LSApplicationCategoryType</key><string>public.app-category.board-games</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>NSHumanReadableCopyright</key><string>A quiet Go board. Opponent: KataGo.</string>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$APP" 2>/dev/null
echo "Built $APP"

if [ "${1:-}" = "--install" ]; then
    pkill -x Weiqi 2>/dev/null || true
    rm -rf /Applications/Weiqi.app
    cp -R "$APP" /Applications/
    echo "Installed in /Applications/Weiqi.app"
fi
