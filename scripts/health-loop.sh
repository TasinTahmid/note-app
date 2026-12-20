#!/bin/bash
# Requests a URL every 0.2s and prints a timestamp and the status code.
# Run it during a deploy to see whether users would notice anything.
# Stop it with Ctrl+C to get a summary.
#
# Usage: ./scripts/health-loop.sh [url]
url="${1:-http://localhost:8080/healthz}"
total=0
bad=0

summary() {
  echo
  echo "Requests: $total, not 200: $bad"
  # Exit code 1 if anything failed, so scripts can use it too.
  [ "$bad" -eq 0 ]
  exit
}
trap summary INT TERM

while true; do
  # 000 means there was no HTTP response at all (refused or timed out).
  code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url")
  total=$((total + 1))
  if [ "$code" = 200 ]; then
    echo "$(date +%T) $code"
  else
    bad=$((bad + 1))
    echo "$(date +%T) $code  <-- not 200 ($bad so far)"
  fi
  sleep 0.2
done
