#!/usr/bin/env bash
# Deploy every origin, then prove the two headers that decide whether WebMCP works.
#
# Requires CLOUDFLARE_API_TOKEN with Workers Scripts:Edit + Workers Routes:Edit +
# DNS:Edit on the rtrentjones.dev zone (custom_domain routes create their own DNS).
#
# Note: wrangler is invoked from the repo root with an explicit --config. Running it
# from inside origins/<name> does NOT work -- pnpm exec resets the working directory,
# wrangler then finds no config, falls back to assets-only mode and fails with
# "Could not detect a directory containing static files".
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -gt 0 ]; then ORIGINS=("$@"); else ORIGINS=(workbench air stay cover expense rogue example); fi

for o in "${ORIGINS[@]}"; do
  echo "── deploying $o ────────────────────────────────"
  ./node_modules/.bin/wrangler deploy --config "origins/$o/wrangler.jsonc"
done

echo
echo "── required headers ────────────────────────────"
for o in "${ORIGINS[@]}"; do
  h=$(curl -sSI "https://$o.rtrentjones.dev/" || true)
  oac=$(printf '%s' "$h" | grep -i '^origin-agent-cluster:' | tr -d '\r' || true)
  csp=$(printf '%s' "$h" | grep -i '^content-security-policy:' | tr -d '\r' || true)
  printf '%-10s %-28s %s\n' "$o" "${oac:-!! NO Origin-Agent-Cluster}" "${csp:-!! NO CSP}"
done
