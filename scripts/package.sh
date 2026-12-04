#!/usr/bin/env bash
# Build the Chrome Web Store upload: dist/multisession-<version>.zip
# Only runtime files are included (no store/, scripts/, docs).
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
OUT="dist/multisession-${VERSION}.zip"

FILES=(
  manifest.json
  background.js tab-isolation.js menus.js cookie-utils.js palette.js
  page-hook.js bridge.js
  popup.html popup.css popup.js
  options.html options.css options.js
  icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png
)

echo "Checking files..."
for f in "${FILES[@]}"; do
  [[ -f "$f" ]] || { echo "Missing: $f" >&2; exit 1; }
  if [[ "$f" == *.js ]] && command -v node >/dev/null; then
    node --check "$f"
  fi
done
python3 -m json.tool manifest.json >/dev/null

# Every .js/.html/.css at the top level must be packaged (catches new files that were not added above).
for f in *.js *.html *.css; do
  [[ " ${FILES[*]} " == *" $f "* ]] || { echo "Not in package list: $f (add it to FILES in $0)" >&2; exit 1; }
done

mkdir -p dist
rm -f "$OUT"
zip -q -X "$OUT" "${FILES[@]}"
echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
