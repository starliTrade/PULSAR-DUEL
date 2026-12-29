# Phase 4D-5B-2C — Pause / Unpause Authorization Report

> **Historical report.** Preserved as evidence for the commit named below.
> Statements that freeze/release, epoch anchoring or emergency exit are not
> implemented describe that commit. Those instructions now exist; see the
> current specifications and source.

## 1. Branch and HEAD

- Branch: `verify/phase-4d-4-audit`
- HEAD: `c97980c3b5619fa3e9cb74dcd3277a14aff6cec0`
- CI run: https://github.com/starliTrade/PULSAR-DUEL/actions/runs/51641837156 (success)

## 2. Files changed

- `programs/pulsar_settlement/src/lib.rs`
  - `pause` and `unpause` reimplemented with role-based authorization via transaction signers.
  - `Pause` / `Unpause` account structs no longer take a single `authority` signer; authorization uses remaining accounts.
  - Added `Paused` and `Unpaused` events.
- `tests/contract/pulsar_settlement.ts`
  - Updated pause/unpause call sites to new signer-set API.
  - Added Phase 5B-2C authorization matrix and scope tests.

## 3. Authorization algorithm

Pause:
- Reads `Config` (guardian, admin_keys).
- Iterates `ctx.remaining_accounts`; counts only accounts where `is_signer == true`.
- `guardian_present = true` if a signer pubkey equals `config.guardian`.
- Collects distinct admin signer pubkeys present in `config.admin_keys`.
- Authorized if `guardian_present OR admin_distinct.len() >= 3`.
- Financial signers, legal reviewer, guardian-as-admin (not possible due init), and arbitrary signers are ignored.
- Sets `config.paused = true`; emits `Paused`.

Unpause:
- Same signer collection, but only admin signers count.
- Authorized if `admin_distinct.len() >= 3`.
- Guardian alone, financial signers, legal reviewer, and arbitrary signers never count.
- Sets `config.paused = false`; emits `Unpaused`.

Signature rules enforced by Solana runtime: `is_signer` is set only for accounts that actually signed the transaction. Counts are deduplicated by pubkey. No caller-supplied counts/booleans are trusted.

## 4. Pause scope

Pause blocks:
- `deposit`
- `reserve_match`

Pause does not block:
- `settle_match`
- `withdraw`
- emergency exit (not implemented; no instruction exists)
- freeze/release (not implemented)
- epoch anchoring (not implemented)

Scope unchanged from prior behavior.

## 5. Tests

CI run 51641837156: all steps success.
- Pass 1: initialize security tests (18) — PASS.
- Pass 2: pulsar settlement tests (existing + new matrix) — PASS.

New tests added (pause/unpause matrix):
- Guardian alone pauses — PASS
- 3 distinct admins pause — PASS
- 2 admins fail — PASS
- 1 admin fails — PASS
- Guardian as non-signer fails — PASS
- Financial signer alone fails — PASS
- Legal reviewer alone fails — PASS
- Unauthorized signer fails — PASS
- Duplicate admin cannot satisfy 3-of-5 — PASS
- Already paused idempotent — PASS
- Failed unauthorized pause leaves state unchanged — PASS
- 3 distinct admins unpause — PASS
- 2 admins fail (unpause) — PASS
- 1 admin fails (unpause) — PASS
- Guardian alone fails (unpause) — PASS
- Financial signers alone fail (unpause) — PASS
- Legal reviewer alone fails (unpause) — PASS
- Unauthorized signers fail (unpause) — PASS
- Duplicate admin cannot satisfy 3-of-5 (unpause) — PASS
- Already unpaused idempotent — PASS
- Successful pause changes only paused state — PASS

Scope regression (existing tests):
- Deposit while paused fails — PASS
- Reserve while paused fails — PASS
- Settle while paused succeeds — PASS
- Withdraw while paused succeeds — PASS

## 6. NOT RUN / BLOCKED

- Emergency exit availability during pause: no emergency exit instruction exists in this codebase. NOT RUN.
- Freeze/release availability during pause: not implemented. NOT RUN.
- Epoch anchoring availability during pause: not implemented. NOT RUN.
- Event emission assertion (Paused/Unpaused): events added and emitted; tests did not assert event logs. NOT RUN for event content.
- Local SBF build and local validator integration tests: local toolchain/validator unavailable (environment limitation), as in prior phase. CI used instead.

## 7. Config v2 confirmation

- Config struct unchanged: 32 fields, 743 bytes; allocated account size 751 bytes (8 + 743). No fields added/reordered.
- `signer_overlap_secs` remains 86400; admin timelock remains 604800 minimum; exit delay unchanged.
- Initialization behavior unchanged.

## 8. Remaining open items

- Upgradeable Loader runtime validation (bootstrap authority).
- Multisig PDA bootstrap support (not supported; bootstrap_authority is a `Signer`).
- Emergency exit, freeze/release, epoch anchoring, fee sweep, governance execution, migration, and upgrade authority transfer remain out of scope.

## 9. Verdict

ACCEPT WITH EXPLICIT LIMITATIONS

NOT RUN items listed above are not claimed as verified.