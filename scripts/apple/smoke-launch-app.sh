#!/bin/bash
# Launch smoke for a development app copy built from this checkout (never a downloaded app).
# Passes only if, within the timeout, the app process is running, it has opened its loopback asset
# server (LocalAssetServer listens on 127.0.0.1, which happens after the window appears), it is still
# alive afterwards, and no new crash report for it exists. This proves the bundle launches; it is not
# functional, audio or UI QA. CI cannot disable networking, so this is not the offline-launch gate.
# Usage: smoke-launch-app.sh <App.app> [timeout-seconds]
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo 'macOS required.' >&2; exit 1; }
arg="${1:?usage: smoke-launch-app.sh App.app [timeout-seconds]}"
timeout="${2:-60}"
test -d "$arg" || { echo "Missing $arg" >&2; exit 1; }
app="$(cd "$arg" && pwd -P)"
exe_name="$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")"
exe="$app/Contents/MacOS/$exe_name"
reports="$HOME/Library/Logs/DiagnosticReports"
marker="$(mktemp)"
pid=''
cleanup() {
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    sleep 2
    kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$marker"
}
trap cleanup EXIT

pgrep -f "$exe" >/dev/null && { echo "FAIL: $exe is already running" >&2; exit 1; }
open -n "$app"

listening=''
for ((i = 0; i < timeout; i++)); do
  sleep 1
  [[ -n "$pid" ]] || pid="$(pgrep -nf "$exe" || true)"
  [[ -n "$pid" ]] || continue
  kill -0 "$pid" 2>/dev/null || { echo "FAIL: process $pid exited during launch" >&2; break; }
  listening="$(lsof -nP -a -p "$pid" -iTCP@127.0.0.1 -sTCP:LISTEN 2>/dev/null | tail -n +2 || true)"
  [[ -n "$listening" ]] && break
done

status=0
if [[ -z "$pid" ]]; then
  echo "FAIL: no $exe_name process appeared within ${timeout}s" >&2; status=1
elif [[ -z "$listening" ]]; then
  echo "FAIL: $exe_name (pid $pid) did not open its loopback asset server within ${timeout}s" >&2; status=1
else
  echo "loopback listener: $listening"
  sleep 5
  kill -0 "$pid" 2>/dev/null || { echo "FAIL: process $pid exited after opening its server" >&2; status=1; }
fi

crashes="$(find "$reports" -newer "$marker" -name "${exe_name}*" 2>/dev/null || true)"
if [[ -n "$crashes" ]]; then
  echo "FAIL: crash report(s) for $exe_name:" >&2
  echo "$crashes" >&2
  while IFS= read -r c; do head -n 60 "$c" >&2; done <<<"$crashes"
  status=1
fi
log show --last 2m --style compact --predicate "process == \"$exe_name\"" 2>/dev/null | tail -n 40 || true
[[ "$status" -eq 0 ]] && echo "Launch smoke PASS: $app (pid $pid)"
exit "$status"
