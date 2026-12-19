#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
OUT_ZIP="$DIST_DIR/chrome-reader.zip"
MANIFEST_LIST="$ROOT_DIR/scripts/runtime-files.json"

if [ ! -f "$MANIFEST_LIST" ]; then
  echo "ERROR: Missing runtime file list: $MANIFEST_LIST" >&2
  exit 1
fi

mkdir -p "$DIST_DIR"
rm -f "$OUT_ZIP"

cd "$ROOT_DIR"

# Parse single-source-of-truth runtime entries & excludes from scripts/runtime-files.json
ENTRIES=()
while IFS= read -r entry; do
  [ -n "$entry" ] && ENTRIES+=("$entry")
done < <(node -e 'const cfg = require(process.argv[1]); for (const e of cfg.entries || []) console.log(e);' "$MANIFEST_LIST")

EXCLUDES=()
while IFS= read -r pattern; do
  [ -n "$pattern" ] && EXCLUDES+=("$pattern")
done < <(node -e 'const cfg = require(process.argv[1]); for (const x of cfg.exclude || []) console.log(x);' "$MANIFEST_LIST")

if [ "${#ENTRIES[@]}" -eq 0 ]; then
  echo "ERROR: No runtime entries found in $MANIFEST_LIST" >&2
  exit 1
fi

for required_entry in pdf-viewer vendor manifest.json; do
  if ! printf '%s\n' "${ENTRIES[@]}" | grep -Fxq "$required_entry"; then
    echo "ERROR: Missing required runtime entry in $MANIFEST_LIST: $required_entry" >&2
    exit 1
  fi
done

# Strict whitelist of runtime extension files only (never bundles tests/, demo/, .env, .git/, scripts/)
if [ "${#EXCLUDES[@]}" -gt 0 ]; then
  zip -rq "$OUT_ZIP" "${ENTRIES[@]}" -x "${EXCLUDES[@]}"
else
  zip -rq "$OUT_ZIP" "${ENTRIES[@]}"
fi

# Post-pack verification
ZIP_LIST="$(unzip -Z1 "$OUT_ZIP")"
for required in manifest.json background.js pdf-viewer/viewer.html; do
  if ! printf '%s\n' "$ZIP_LIST" | grep -Fxq "$required"; then
    echo "ERROR: Packed zip is missing required file: $required" >&2
    exit 1
  fi
done

if printf '%s\n' "$ZIP_LIST" | grep -Fq "UPSTREAM.md"; then
  echo "ERROR: Packed zip must not contain UPSTREAM.md" >&2
  exit 1
fi

echo "Packed extension to: $OUT_ZIP"
