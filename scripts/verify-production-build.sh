#!/usr/bin/env bash
set -euo pipefail

IDL="target/idl/pulsar_settlement.json"
if [ ! -f "$IDL" ]; then
  echo "ERROR: production IDL not found at $IDL" >&2
  exit 1
fi

node - "$IDL" <<'NODE'
const fs = require("fs");
const idlPath = process.argv[2];
const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));

// Approved production instruction allowlist. Every entry must be present in
// the production IDL and no other instruction may be present.
const approved = [
  "initialize",
  "withdraw",
  "open_exit_mode",
  "exit",
  "anchor_epoch",
  "reserve_match",
  "settle_match",
  "cancel_match_by_consent",
  "request_cancel_match",
  "dispute_cancel_match",
  "finalize_cancel_match",
  "deposit",
  "pause",
  "unpause",
  "open_dispute",
  "close_dispute",
  "freeze",
  "release_risk",
  "release_r5_auto",
  "release_r5_document",
];

const actual = (idl.instructions ?? []).map((ix) => ix.name);
const actualSet = new Set(actual);
const approvedSet = new Set(approved);
const missing = approved.filter((name) => !actualSet.has(name));
const unexpected = actual.filter((name) => !approvedSet.has(name));

if (missing.length > 0 || unexpected.length > 0) {
  if (missing.length > 0) {
    console.error(
      "ERROR: approved production instructions missing from IDL: " +
        missing.join(", ")
    );
  }
  if (unexpected.length > 0) {
    console.error(
      "ERROR: unexpected instructions in production IDL: " +
        unexpected.join(", ")
    );
  }
  process.exit(1);
}
if (actual.length !== approved.length) {
  console.error("ERROR: production IDL instruction count mismatch");
  process.exit(1);
}
console.log(
  "Production IDL instructions match the approved allowlist (" +
    actual.length +
    " instructions)."
);
NODE

echo "Production build artifact:"
sha256sum target/deploy/pulsar_settlement.so
