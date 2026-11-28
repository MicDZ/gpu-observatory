#!/bin/sh
# Builds "GPU Observatory.app" (menu bar client) into macos/build/.
# Usage: macos/scripts/build-app.sh [--install]   (--install copies it to ~/Applications)
set -eu
cd "$(dirname "$0")/.."
ROOT=$(pwd)
APP="$ROOT/build/GPU Observatory.app"
VERSION=$(node -p "require('../package.json').version" 2>/dev/null || echo 1.0.0)

swift build -c release
BIN=$(swift build -c release --show-bin-path)

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/GPUBar" "$APP/Contents/MacOS/GPUBar"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>GPU Observatory</string>
  <key>CFBundleDisplayName</key><string>GPU Observatory</string>
  <key>CFBundleIdentifier</key><string>io.gpu-observatory.menubar</string>
  <key>CFBundleExecutable</key><string>GPUBar</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleLocalizations</key><array><string>zh_CN</string><string>en</string></array>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHumanReadableCopyright</key><string>GPU Observatory</string>
</dict></plist>
PLIST

# Icon from the dashboard's 512 px PNG.
ICONSET=$(mktemp -d)/AppIcon.iconset
mkdir -p "$ICONSET"
SRC="$ROOT/../public/icons/app-512.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$SRC" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2)); [ $d -le 512 ] && sips -z $d $d "$SRC" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
cp "$SRC" "$ICONSET/icon_512x512@2x.png"
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$(dirname "$ICONSET")"

codesign --force --sign - --timestamp=none "$APP" >/dev/null
echo "Built $APP"

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  pkill -x GPUBar 2>/dev/null || true
  rm -rf "$HOME/Applications/GPU Observatory.app"
  cp -R "$APP" "$HOME/Applications/"
  echo "Installed to $HOME/Applications/GPU Observatory.app"
fi
