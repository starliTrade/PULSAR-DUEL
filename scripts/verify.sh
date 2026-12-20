#!/usr/bin/env bash
# PULSAR-DUEL — single verification entrypoint.
#
# Runs the typecheck + lint and the unit test suite. Exits non-zero if any
# gate fails.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if command -v npm >/dev/null 2>&1; then
  RUN="npm run"
elif command -v bun >/dev/null 2>&1; then
  RUN="bun run"
else
  echo "verify: neither npm nor bun is installed" >&2
  exit 1
fi

FAIL=0

echo "==> lint (tsc --noEmit + eslint)"
$RUN lint || FAIL=1

echo "==> unit tests (vitest)"
$RUN test:unit || FAIL=1

if [ "$FAIL" -ne 0 ]; then
  echo "verify: FAILED"
  exit 1
fi
echo "verify: OK"
