#!/bin/bash
# @raycast.schemaVersion 1
# @raycast.title Vibe: Play
# @raycast.mode compact
# @raycast.icon 🎧
# @raycast.packageName Vibe
# @raycast.argument1 { "type": "text", "placeholder": "e.g. lofi, rainy cyberpunk jazz" }
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
vibe "$1"
