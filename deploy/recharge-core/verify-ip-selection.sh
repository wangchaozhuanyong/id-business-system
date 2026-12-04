#!/usr/bin/env bash
# Pre-acceptance gate for the recharge IP-selection change.
#
# The upstream parity check verifies Unix mode bits, so it only passes on a
# Linux host or container. Run this there, not on a Windows checkout: NTFS has
# no 0o111 bit and 30 of the 203 pinned files are mode 100755.
#
#   bash deploy/recharge-core/verify-ip-selection.sh
#   IP_CANARY_PROXIES=/path/proxies.txt IP_CANARY_ENGINE=/app \
#     bash deploy/recharge-core/verify-ip-selection.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

echo "== selection logic =="
node --test modules/recharge/codexdaichong/native-routing.test.mjs \
           modules/recharge/codexdaichong/ip-canary.test.mjs

echo "== upstream parity and patch chain =="
node --test test/codexdaichong-upstream-parity.test.mjs

echo "== routing integration =="
node --test test/recharge-plan-routing-integration.test.mjs

if [[ -n "${IP_CANARY_PROXIES:-}" ]]; then
  echo "== live pool canary =="
  # Read-only: sends Cloudflare trace requests through the pool and prints the
  # numbers that decide whether the pool or the probe window must change.
  node modules/recharge/codexdaichong/ip-canary.mjs \
    --country "${IP_CANARY_COUNTRY:-PH}" \
    --proxies "$IP_CANARY_PROXIES" \
    --engine "${IP_CANARY_ENGINE:-/app}"
else
  echo "== live pool canary skipped (set IP_CANARY_PROXIES to run it) =="
fi
