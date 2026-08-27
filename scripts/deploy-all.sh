#!/usr/bin/env bash
# Deploy every origin. Order matters only in that the workbench should exist before
# the panes are framed by it; in practice they are independent Workers.
#
# Requires CLOUDFLARE_API_TOKEN with Workers Scripts:Edit + Workers Routes:Edit +
# DNS:Edit on the rtrentjones.dev zone (custom_domain routes create their own DNS).
set -euo pipefail
cd "$(dirname "$0")/.."

ORIGINS=("${@:-}")
if [ -z "${ORIGINS[*]}" ]; then ORIGINS=(workbench air stay cover expense); fi

for o in "${ORIGINS[@]}"; do
  echo "── deploying $o ────────────────────────────────"
  (cd "origins/$o" && pnpm exec wrangler deploy)
done

echo
echo "── verifying required headers ──────────────────"
for o in "${ORIGINS[@]}"; do
  url="https://$o.rtrentjones.dev/"
  oac=$(curl -sSI "$url" | grep -i '^origin-agent-cluster:' | tr -d '\r' || true)
  csp=$(curl -sSI "$url" | grep -i '^content-security-policy:' | tr -d '\r' || true)
  printf '%-10s %s | %s\n' "$o" "${oac:-MISSING Origin-Agent-Cluster}" "${csp:-MISSING CSP}"
done
