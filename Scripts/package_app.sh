#!/usr/bin/env bash
# Assemble Technoblade.app à partir de l'exécutable SwiftPM (macOS uniquement).
set -euo pipefail

CONFIGURATION="${1:-release}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> Compilation ($CONFIGURATION)"
swift build -c "$CONFIGURATION" --product TechnoBlade

BIN_PATH="$(swift build -c "$CONFIGURATION" --show-bin-path)"
APP_DIR="$ROOT/dist/Technoblade.app"

echo "==> Assemblage de $APP_DIR"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cp "$BIN_PATH/TechnoBlade" "$APP_DIR/Contents/MacOS/Technoblade"
cp "$ROOT/Resources/Info.plist" "$APP_DIR/Contents/Info.plist"

# Les ressources SwiftPM (corpus.json, persona_fr.md, blocks.json) vivent dans un bundle.
for bundle in "$BIN_PATH"/*.bundle; do
    [ -e "$bundle" ] || continue
    cp -R "$bundle" "$APP_DIR/Contents/Resources/"
done

chmod +x "$APP_DIR/Contents/MacOS/Technoblade"

if command -v codesign >/dev/null 2>&1; then
    echo "==> Signature ad hoc"
    codesign --force --deep --sign - "$APP_DIR" || echo "signature ignorée"
fi

echo "==> Archive"
mkdir -p "$ROOT/dist"
ditto -c -k --sequesterRsrc --keepParent "$APP_DIR" "$ROOT/dist/Technoblade.zip"
echo "OK : $ROOT/dist/Technoblade.zip"
