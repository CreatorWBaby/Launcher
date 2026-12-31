#!/bin/bash
# Macht aus der gebauten App die ZIP für Updates und das DMG zum ersten Installieren.
set -euo pipefail
APP="dist/mac-arm64/W-BABY Launcher.app"
codesign --verify --deep --strict "$APP"
ditto -c -k --keepParent "$APP" dist/W-BABY-Launcher-mac-arm64.zip
rm -rf dist/dmg
mkdir -p dist/dmg
ditto "$APP" "dist/dmg/W-BABY Launcher.app"
ln -s /Applications dist/dmg/Applications
hdiutil create -volname "W-BABY Launcher" -srcfolder dist/dmg -ov -format UDZO dist/W-BABY-Launcher-mac-arm64.dmg
