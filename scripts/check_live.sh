#!/usr/bin/env bash
# Is the live site showing the version we shipped? Like phoning the shop to ask if the delivery arrived.
# Usage: scripts/check_live.sh [seconds to keep trying, default 0]     Exit 0 = live matches, 1 = it does not.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
URL="${LIVE_URL:-https://hamba-nami-backend.fragrant-frog-1e5f.workers.dev}"
WANT="${WANT_VERSION:-$(cat VERSION)}"
END=$((SECONDS + ${1:-0}))
while :; do
  GOT=$(curl -fsS -m 8 "$URL/version.json?t=$(date +%s)" 2>/dev/null | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p')
  if [ "$GOT" = "$WANT" ]; then
    echo "LIVE OK: the site is on v$GOT"
    exit 0
  fi
  [ "$SECONDS" -ge "$END" ] && break
  sleep 15
done
if [ -z "$GOT" ]; then
  echo "LIVE UNKNOWN: could not read the version from $URL" >&2
else
  echo "LIVE BEHIND: the site is on v$GOT but v$WANT was shipped. Look at Cloudflare > Workers & Pages > hamba-nami-backend > Deployments." >&2
fi
exit 1
