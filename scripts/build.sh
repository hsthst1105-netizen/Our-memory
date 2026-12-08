#!/usr/bin/env bash
# Copies only the files the app needs into dist/ (what Firebase Hosting publishes).
# Anything not listed here (photos, rules, notes, other branches' files) is never published.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist
mkdir -p dist
cp index.html app.js cloud.js firebase-config.js styles.css sw.js manifest.webmanifest icon.svg dist/
cp -r icons dist/icons
echo "dist/ ready: $(ls dist | tr '\n' ' ')"
