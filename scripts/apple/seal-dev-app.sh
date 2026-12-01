#!/bin/bash
# Development-only: ad-hoc seal a freshly built (CODE_SIGNING_ALLOWED=NO) app AFTER all resources
# are final, then verify it strictly. Ad-hoc is NOT Developer ID and NOT notarization: Gatekeeper
# still treats a downloaded copy as unnotarized. Production signing stays in package-macos.sh.
#
# Why: an unsigned Xcode build still carries the arm64 linker's ad-hoc ("linker-signed") signature
# on each Mach-O, but no bundle seal (Contents/_CodeSignature/CodeResources). macOS then reports
# "code has no resources but signature indicates they must be present" and calls the app damaged.
#
# Usage: seal-dev-app.sh <path/to/staged.app>
# Operate only on a copy staged from this checkout's build output, never on a downloaded app.
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo 'macOS required.' >&2; exit 1; }
arg="${1:?usage: seal-dev-app.sh App.app}"
test -d "$arg" || { echo "Missing $arg" >&2; exit 1; }
app="$(cd "$arg" && pwd -P)"
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
entitlements="$repo/apple/Mac.entitlements"
test -f "$entitlements" || { echo "Missing $entitlements" >&2; exit 1; }
plist="$app/Contents/Info.plist"
main_exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$plist")"
test -f "$main_exe" || { echo "Missing main executable $main_exe" >&2; exit 1; }

# 1. Inside-out: sign nested Mach-O code (e.g. Xcode 16+ Debug *.debug.dylib / __preview.dylib in
#    Contents/MacOS, anything in Frameworks/PlugIns) before the bundle. Deepest paths first.
nested=0
while IFS= read -r f; do
  [[ "$f" == "$main_exe" ]] && continue
  if file -b "$f" | grep -q 'Mach-O'; then
    codesign --force --sign - --timestamp=none "$f"
    echo "signed nested: ${f#"$app"/}"
    nested=$((nested + 1))
  fi
done < <(find "$app/Contents" -type f \( -path '*/Contents/MacOS/*' -o -path '*/Contents/Frameworks/*' \
  -o -path '*/Contents/PlugIns/*' -o -path '*/Contents/Library/*' -o -path '*/Contents/XPCServices/*' \) \
  | awk '{ print length($0) "\t" $0 }' | sort -rn | cut -f2-)
echo "nested Mach-O signed: $nested"

# 2. Seal the bundle (main executable + CodeResources over every resource, incl. WebAssets).
#    No --deep (nested code is already signed above) and no hardened runtime: library validation
#    would reject ad-hoc nested dylibs in a Debug build. Entitlements match the Xcode target.
codesign --force --sign - --timestamp=none --entitlements "$entitlements" "$app"

# 3. Fail closed.
test -f "$app/Contents/_CodeSignature/CodeResources" \
  || { echo 'FAIL: CodeResources missing after sealing' >&2; exit 1; }
details="$(codesign -dvvv "$app" 2>&1)"
if grep -q 'linker-signed' <<<"$details"; then
  echo "$details" >&2
  echo 'FAIL: main executable still has only a linker-generated signature' >&2
  exit 1
fi
grep -Eq '^Sealed Resources version=[0-9]+ rules=[0-9]+ files=[0-9]+' <<<"$details" \
  || { echo "$details" >&2; echo 'FAIL: signature does not seal resources' >&2; exit 1; }
codesign --verify --deep --strict --verbose=4 "$app"
echo "$details" | grep -E '^(Identifier|Format|CodeDirectory|Signature|Sealed Resources|TeamIdentifier)'
echo "Sealed (ad-hoc, development only) and verified: $app"
