#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$project_root"

for command in node npm npx git; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Required command is unavailable: %s\n' "$command" >&2
    exit 1
  }
done

skip_install=0
if [[ "${1:-}" == "--skip-install" ]]; then
  skip_install=1
elif [[ $# -gt 0 ]]; then
  printf 'Unknown argument\n' >&2
  exit 1
fi

if [[ $skip_install -eq 0 ]]; then
  npm ci --no-audit --no-fund
  npx --no-install playwright install --with-deps chromium
fi

node scripts/ci/run-gate.mjs
