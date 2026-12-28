#!/usr/bin/env bash
set -euo pipefail

IDL="target/idl/pulsar_settlement.json"
if [ ! -f "$IDL" ]; then
  echo "ERROR: production IDL not found at $IDL" >&2
  exit 1
fi

if grep -Eq 'set_(previous_signers|exit_mode|account_reserved)_test' "$IDL"; then
  echo "ERROR: test-only instructions are present in the production IDL" >&2
  grep -Eo 'set_(previous_signers|exit_mode|account_reserved)_test' "$IDL" >&2
  exit 1
fi

echo "Production IDL contains no test-only instructions."
echo "Production build artifact:"
sha256sum target/deploy/pulsar_settlement.so