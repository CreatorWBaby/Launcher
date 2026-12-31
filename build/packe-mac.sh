#!/bin/bash
# Macht aus der gebauten App die ZIP für Updates und das DMG zum ersten Installieren.
# Aufruf: packe-mac.sh arm64|x64
set -euo pipefail
ARCH="$1"
ORDNER="dist/mac-$ARCH"
if [ "$ARCH" = x64 ]; then ORDNER=dist/mac; fi
APP="$ORDNER/W-BABY Launcher.app"
codesign --verify --deep --strict "$APP"
lipo -archs "$APP/Contents/MacOS/W-BABY Launcher" | grep -qx "${ARCH/x64/x86_64}"
ditto -c -k --keepParent "$APP" "dist/W-BABY-Launcher-mac-$ARCH.zip"
rm -rf dist/dmg
mkdir -p dist/dmg
ditto "$APP" "dist/dmg/W-BABY Launcher.app"
ln -s /Applications dist/dmg/Applications
hdiutil create -volname "W-BABY Launcher" -srcfolder dist/dmg -ov -format UDZO "dist/W-BABY-Launcher-mac-$ARCH.dmg"
