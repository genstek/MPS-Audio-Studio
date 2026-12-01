#!/bin/bash
# Record the code-signature state of a built app for evidence. Never modifies the app and always
# exits 0, so CI can capture the state of the raw (pre-seal) Xcode output that LAS-58 / #124 is about.
# Usage: diagnose-app-signature.sh <App.app> [label]
set -uo pipefail
app="${1:?usage: diagnose-app-signature.sh App.app [label]}"
label="${2:-app}"
echo "== signature diagnostics: $label =="
echo "path: $app"
if [[ ! -d "$app" ]]; then echo "missing: $app"; exit 0; fi
plist="$app/Contents/Info.plist"
exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$plist" 2>/dev/null)"
echo "-- Contents/_CodeSignature:"
ls -la "$app/Contents/_CodeSignature" 2>&1 || true
echo "-- Contents/MacOS:"
ls -la "$app/Contents/MacOS" 2>&1 || true
echo "-- lipo:"
lipo -detailed_info "$exe" 2>&1 | grep -E 'architecture|cputype' || true
echo "-- codesign -dvvv (bundle):"
codesign -dvvv "$app" 2>&1 || true
for a in arm64 x86_64; do
  echo "-- codesign -dvvv --arch $a (main executable):"
  codesign -dvvv --arch "$a" "$exe" 2>&1 | grep -E 'CodeDirectory|flags|Signature|Sealed|Info.plist' || true
done
echo "-- nested Mach-O:"
find "$app/Contents" -type f \( -path '*/Contents/MacOS/*' -o -path '*/Contents/Frameworks/*' -o -path '*/Contents/PlugIns/*' \) \
  ! -path "$exe" -print 2>/dev/null | while IFS= read -r f; do
  if file -b "$f" | grep -q 'Mach-O'; then
    echo "${f#"$app"/}: $(codesign -dv "$f" 2>&1 | grep -E 'flags' | tr '\n' ' ')"
  fi
done
echo "-- codesign --verify --deep --strict --verbose=4:"
if codesign --verify --deep --strict --verbose=4 "$app" 2>&1; then
  echo "verify: PASS"
else
  echo "verify: FAIL (recorded only)"
fi
echo "-- spctl --assess --type execute (Gatekeeper policy; recorded only):"
spctl --assess --type execute -vv "$app" 2>&1 || true
exit 0
