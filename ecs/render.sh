#!/bin/bash
# Fills in the <PLACEHOLDERS> of a task definition template and prints the result.
# The GitHub workflows use it, and so can you when you create the services.
#
# Usage: ACCOUNT_ID=... REGION=... ./ecs/render.sh ecs/web-taskdef.json > web.json
set -euo pipefail

content=$(cat "$1")
for name in $(grep -oE '<[A-Z0-9_]+>' "$1" | tr -d '<>' | sort -u); do
  value="${!name:-}"
  if [ -z "$value" ]; then
    echo "$1: $name is not set" >&2
    exit 1
  fi
  content="${content//"<$name>"/"$value"}"
done
printf '%s\n' "$content"
