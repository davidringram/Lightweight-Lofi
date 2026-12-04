#!/bin/bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$HOME/Applications/VibeBar.app"

echo "Checking dependencies..."
for cmd in mpv yt-dlp bun swiftc; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing dependency: $cmd. Install via Homebrew / Xcode CLT first."
    exit 1
  fi
done

mkdir -p "$HOME/.local/bin" "$REPO_DIR/ambient" "$APP_DIR/Contents/MacOS"

echo "Compiling vibe CLI..."
bun build "$REPO_DIR/vibe.ts" --compile --outfile "$HOME/.local/bin/vibe"

echo "Compiling VibeBar.app..."
pkill -x VibeBar 2>/dev/null || true
swiftc -O -parse-as-library "$REPO_DIR/VibeBar.swift" -o "$APP_DIR/Contents/MacOS/VibeBar"

cat << 'PLIST' > "$APP_DIR/Contents/Info.plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>VibeBar</string>
    <key>CFBundleIdentifier</key><string>com.local.vibebar</string>
    <key>CFBundleName</key><string>VibeBar</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST

chmod +x "$REPO_DIR"/raycast/*.sh

echo "Launching VibeBar..."
open "$APP_DIR"
echo "Done. Vibe CLI and VibeBar.app are updated."
