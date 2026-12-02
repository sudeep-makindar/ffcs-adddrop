#!/usr/bin/env bash
# Packs dist/ffcs-adddrop-chrome.zip and dist/ffcs-adddrop-firefox.zip.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist/chrome dist/firefox
FILES=(background.js content lib data icons popup planner)
cp -r "${FILES[@]}" manifest.json dist/chrome/
cp -r "${FILES[@]}" dist/firefox/ && cp manifest.firefox.json dist/firefox/manifest.json
(cd dist/chrome && zip -qr ../ffcs-adddrop-chrome.zip .)
(cd dist/firefox && zip -qr ../ffcs-adddrop-firefox.zip .)
echo "Built dist/ffcs-adddrop-chrome.zip and dist/ffcs-adddrop-firefox.zip"
