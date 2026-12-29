# Finding Traceability Matrix (Phase 4D-4)

## Legend
- FIXED: code change + test evidence.
- PARTIAL: some aspects fixed, others remain.
- ACCEPTED RISK: documented, no code change.
- UNRESOLVED: open, needs decision.

## Findings

| ID | Source file / function | Test name | CI job | Disposition | Rationale |
|---|---|---|---|---|---|
| A1 | programs/pulsar_settlement/src/lib.rs `create_pda_prefund_safe`, `validate_uninitialized_pda_target` | initialize_security: prefunded PDA tests | contract-integration job 1 | FIXED | 6 call sites use shared helper. |
| A2 | lib.rs `anchor_epoch`, `open_dispute`, `freeze` | dispute/freeze/epoch prefunded tests | contract-integration | FIXED | Manual paths refactored to use shared helper (this remediation). |
| A3 | lib.rs `exit` (relayer-only signer) | Phase2: relayer-only exit pays available | contract-integration | FIXED | numRequiredSignatures == 1. |
| A4 | lib.rs `exit` (destination validation) | Phase2: invalid destination/mint rejected | contract-integration | FIXED | ataOf(wallet) enforced. |
| A5 | lib.rs freeze/release | freeze_lifecycle R5 tests | contract-integration | FIXED | R5 release logic. |
| B2 | lib.rs `clear_freeze_fields` | freeze tests (preserved fields) | contract-integration | FIXED | Preserves dispute_id, risk window. |
| B3 | lib.rs freeze_state load | freeze_lifecycle tests | contract-integration | FIXED | Checked load. |
| B4 | lib.rs exit (claim PDA) | Phase2: duplicate exit claim E30 | contract-integration | FIXED | ClaimExists. |
| B5 | lib.rs exit (leaf_seq rule) | Phase2: future sequence mismatch E40; stale leaf test (new) | contract-integration | FIXED | leaf_seq > state.seq rejects; stale pays state.available. |
| B6 | lib.rs exit (payout zero) | Phase2: zero payout E41 | contract-integration | FIXED | PayoutZero. |
| B7 | lib.rs exit (missing AccountState) | Phase2: missing AccountState E46 | contract-integration | FIXED | AccountMissing. |
| M1 | lib.rs manual PDA paths | prefunded PDA tests (4 paths) | contract-integration | FIXED | Refactored to shared helper. |
| M2 | lib.rs anchor_epoch payer!=target | N/A (removed check) | N/A | ACCEPTED RISK | Documented in D16/D17; payer may equal target safely. |
| D16 | lib.rs exit destination | D16 doc + relayer test | N/A | RESOLVED | Doc: D16-EXIT-FEE-PAYER.md. |
| D17/B10 | lib.rs reserved handling | D17 doc | N/A | UNRESOLVED | Requires spec decision (Option A vs B). |
| Vault solvency | EpochRecord.total_liabilities, FeeLiability | VAULT-SOLVENCY.md | N/A | PARTIAL | Analysis complete; optional verify_solvency not implemented. |
| L1-L4 | test harness | N/A | N/A | ACCEPTED RISK | Harness limitations documented. |
| H1 | test harness blockhash | unit5_reserved_funds | contract-integration | FIXED | Reverted to connection default. |

## New tests added in this remediation
- `Phase2: stale leaf exit pays current available and preserves reserved (E40 branches)` — pulsar_settlement.ts
- `Phase2: wrong epoch (leaf_epoch != head) returns EpochNotLatest` — pulsar_settlement.ts
- Existing tests cover: exact payout of current available, reserved preservation, prefunded PDA paths (4), backup reviewer R5 release, guardian as R5 applicant, invalid side bits, rollback/replay.

## CI
- Workflow: `.github/workflows/contract-integration.yml` (3 jobs).
- Run IDs: pending (to be collected after push).
" instructions">
Traceability matrix.