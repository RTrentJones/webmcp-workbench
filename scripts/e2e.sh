#!/usr/bin/env bash
# Headless end-to-end run of the golden path against the five local origins.
#
#   ./scripts/e2e.sh [path-to-chrome]
#
# Needs Chrome 149+ with WebMCP enabled. The flag is set by writing a Local State
# file into a throwaway profile, so your real Chrome profile is never touched.
# Results land in e2e-results.json (gitignored).
set -euo pipefail
cd "$(dirname "$0")/.."

CHROME="${1:-${CHROME:-}}"
if [ -z "$CHROME" ]; then
  for c in "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" \
           /usr/bin/google-chrome /usr/bin/google-chrome-stable \
           "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
    [ -x "$c" ] && CHROME="$c" && break
  done
fi
[ -n "$CHROME" ] || { echo "Chrome not found — pass its path as the first argument"; exit 1; }

# The profile carries the WebMCP flag. Under WSL the browser is a Windows binary and
# cannot read a Linux path, so the profile has to be staged on the Windows side and
# handed over as a Windows path -- otherwise Chrome silently starts with a default
# profile, the flag is absent, document.modelContext is undefined, and every check
# fails for a reason that looks nothing like the cause.
if [[ "$CHROME" == /mnt/c/* ]] && command -v wslpath >/dev/null 2>&1; then
  WIN_TMP="$(wslpath -u "$(powershell.exe -NoProfile -Command 'Write-Output $env:TEMP' 2>/dev/null | tr -d '\r')")"
  PROFILE="$WIN_TMP/wm-e2e-$$"
  mkdir -p "$PROFILE"
  PROFILE_ARG="$(wslpath -w "$PROFILE")"
else
  PROFILE="$(mktemp -d)/wm-e2e"
  mkdir -p "$PROFILE"
  PROFILE_ARG="$PROFILE"
fi
printf '{"browser":{"enabled_labs_experiments":["enable-webmcp-testing@1"]}}' > "$PROFILE/Local State"

node scripts/dev.mjs >/dev/null 2>&1 &
DEV=$!
trap 'kill $DEV 2>/dev/null || true' EXIT
sleep 2

rm -f e2e-results.json
timeout 120 "$CHROME" --user-data-dir="$PROFILE_ARG" --headless=new --disable-gpu \
  --no-first-run --no-default-browser-check \
  "http://localhost:8791/?e2e=1&autoApprove=1&hostile=1&add=http://localhost:8797" >/dev/null 2>&1 || true

[ -f e2e-results.json ] || { echo "no results — the harness never reported"; exit 1; }
node -e '
const d = JSON.parse(require("fs").readFileSync("e2e-results.json","utf8"));
const bad = d.results.filter(r => !r.ok);
for (const r of d.results) {
  console.log(`  ${r.id.padEnd(4)} ${(r.ok ? "PASS" : "FAIL").padEnd(5)} ${r.claim}`);
  console.log(`       ${r.detail}`);
}
console.log(`\n${d.results.length - bad.length}/${d.results.length} passed (stage: ${d.stage})`);
process.exit(bad.length ? 1 : 0);
'
