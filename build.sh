#!/usr/bin/env bash
# Packs dist/ffcs-sniper-chrome.zip and dist/ffcs-sniper-firefox.zip.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist/chrome dist/firefox
FILES=(background.js content lib data icons popup planner)
cp -r "${FILES[@]}" manifest.json dist/chrome/
cp -r "${FILES[@]}" dist/firefox/ && cp manifest.firefox.json dist/firefox/manifest.json
(cd dist/chrome && zip -qr ../ffcs-sniper-chrome.zip .)
(cd dist/firefox && zip -qr ../ffcs-sniper-firefox.zip .)
echo "Built dist/ffcs-sniper-chrome.zip and dist/ffcs-sniper-firefox.zip"
