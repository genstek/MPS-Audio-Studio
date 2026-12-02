#!/bin/bash
# Verify a development DMG the way a user receives it: image integrity, then copy the app out of
# the read-only mounted image and check its seal (strict codesign), architectures, minimum macOS
# and bundled WebAssets. Exits non-zero on any problem.
# Usage: verify-dev-dmg.sh <file.dmg> [keep-dir]
#   keep-dir: if given, the extracted app is kept at <keep-dir>/MPS Audio Studio.app (e.g. for a
#   launch smoke); otherwise it is deleted.
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo 'macOS required.' >&2; exit 1; }
dmg="${1:?usage: verify-dev-dmg.sh file.dmg [keep-dir]}"
keep="${2:-}"
app_name='MPS Audio Studio.app'
hdiutil verify "$dmg"
work="$(mktemp -d)"; mnt="$work/mnt"; mkdir "$mnt"
cleanup() { hdiutil detach "$mnt" -quiet 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT
hdiutil attach "$dmg" -readonly -nobrowse -noverify -mountpoint "$mnt" -quiet
test -d "$mnt/$app_name" || { echo "FAIL: '$app_name' not at DMG root" >&2; ls -la "$mnt" >&2; exit 1; }
test -L "$mnt/Applications" || echo 'WARN: no /Applications link in DMG'
codesign --verify --deep --strict --verbose=4 "$mnt/$app_name"
mkdir "$work/out"
ditto "$mnt/$app_name" "$work/out/$app_name"
app="$work/out/$app_name"

# The copy must verify too (ditto preserves the seal; a broken seal would fail here).
codesign --verify --deep --strict --verbose=4 "$app"
test -f "$app/Contents/_CodeSignature/CodeResources" || { echo 'FAIL: CodeResources missing' >&2; exit 1; }
details="$(codesign -dvvv "$app" 2>&1)"
if grep -q 'linker-signed' <<<"$details"; then
  echo "$details" >&2; echo 'FAIL: only a linker-generated signature (no bundle seal)' >&2; exit 1
fi
grep -Eq '^Sealed Resources version=[0-9]+ rules=[0-9]+ files=[0-9]+' <<<"$details" \
  || { echo "$details" >&2; echo 'FAIL: signature does not seal resources' >&2; exit 1; }

exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")"
archs="$(lipo -archs "$exe")"
for a in arm64 x86_64; do
  [[ " $archs " == *" $a "* ]] || { echo "FAIL: DMG app lacks $a (has: $archs)" >&2; exit 1; }
done
for a in arm64 x86_64; do
  m="$(otool -arch "$a" -l "$exe" | awk '/LC_BUILD_VERSION/{f=1} f&&/minos/{print $2; exit}')"
  [[ "$m" == 13.0 ]] || { echo "FAIL: $a minos '$m' != 13.0" >&2; exit 1; }
done
test -f "$app/Contents/Resources/WebAssets/index.html" || { echo 'FAIL: WebAssets/index.html missing' >&2; exit 1; }
echo "$details" | grep -E '^(Identifier|Format|CodeDirectory|Signature|Sealed Resources|TeamIdentifier)'
echo '-- entitlements:'
codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -p - 2>/dev/null || true

if [[ -n "$keep" ]]; then
  mkdir -p "$keep"
  test ! -e "$keep/$app_name" || { echo "FAIL: $keep/$app_name already exists" >&2; exit 1; }
  ditto "$app" "$keep/$app_name"
  codesign --verify --deep --strict "$keep/$app_name"
  echo "kept extracted app: $keep/$app_name"
fi
echo "DMG verified: $dmg (archs: $archs)"
