#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
OUT_ZIP="$DIST_DIR/chrome-reader.zip"

mkdir -p "$DIST_DIR"
rm -f "$OUT_ZIP"

cd "$ROOT_DIR"

# Strict whitelist of runtime extension files only (never bundles tests/, demo/, .env, .git/, scripts/)
zip -rq "$OUT_ZIP" \
  manifest.json \
  rules.json \
  background.js \
  edge-direct.js \
  shared \
  content \
  popup \
  pdf-viewer \
  vendor \
  icons \
  -x "*.DS_Store" "*__MACOSX*"

echo "Packed extension to: $OUT_ZIP"
