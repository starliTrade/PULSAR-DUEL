# Phase 4D-4 Final Evidence Report

## 1. Starting and ending HEAD

- Starting HEAD: `4899e2e64f18e8ae61524a52c0006d5d78d35243` (CI run 72, success).
- Ending HEAD: `9da3dea3bbebd46594d64eef258f4b0a8b387938`.

## 2. Changed-file list and diff summary

Code remediation (commit a98945b, pushed):

- `programs/pulsar_settlement/src/lib.rs`: refactored 4 manual PDA paths (EpochRecord, Dispute, FreezeEvidence, FreezeState) to `create_pda_prefund_safe` with `validate_uninitialized_pda_target`; removed `payer != target` check with documented rationale.
- `tests/contract/pulsar_settlement.ts`: +53 lines (stale-leaf exit test, wrong-epoch exit test).

Documentation reconciliation (commits 0752833, 9da3dea, pushed):

- `docs/D16-EXIT-FEE-PAYER.md`: exit fee payer and rent sponsorship.
- `docs/D17-B10-RESERVED-FUNDS-RECOVERY.md`: corrected source-of-truth; mutual consent and settlement remain available after disputed=1; indefinite-lock scenarios.
- `docs/VAULT-SOLVENCY.md`: corrected winning-settlement accounting (`L' = L - f`, `F' = F + f`, `V' = V`); transition table; aggregate migration design with blocker.
- `docs/FINDING-TRACEABILITY-MATRIX.md`: original IDs and meanings restored; CI evidence.
- `docs/PHASE-4D-4-FINAL-EVIDENCE.md`: this report.

This reconciliation pass (documentation only, no contract code changes):

- `docs/VAULT-SOLVENCY.md`: corrected mathematics and migration design.
- `docs/D17-B10-RESERVED-FUNDS-RECOVERY.md`: D17 reconciliation.
- `docs/FINDING-TRACEABILITY-MATRIX.md`: disposition and CI updates.
- `docs/PHASE-4D-4-FINAL-EVIDENCE.md`: HEAD and CI corrections.

## 3. Finding dispositions

See `FINDING-TRACEABILITY-MATRIX.md`. Summary:

- FIXED: A1-A5, B2-B7, M1.
- ACCEPTED RISK: M2 (payer==target safe), L1-L4.
- RESOLVED (doc): D16.
- UNRESOLVED (needs spec decision): D17/B10 reserved-funds recovery.
- PARTIAL: Vault solvency (analysis complete; optional verify_solvency not implemented; migration not implementation-ready).

## 4. New test names and what each proves

- `Phase2: stale leaf exit pays current available and preserves reserved (E40 branches)` — stale leaf (seq < state.seq) pays current state.available, zeroes available, preserves reserved and seq.
- `Phase2: wrong epoch (leaf_epoch != head) returns EpochNotLatest` — epoch mismatch rejected.
- Existing tests cover: exact payout of current available, reserved preservation, 4 prefunded PDA paths, backup reviewer R5 release, guardian as R5 applicant, invalid side bits, rollback/replay.

## 5. Full test results

- Rust unit tests: 22 passed, 0 failed.
- Contract typecheck: passed (tsc --noEmit).
- Cargo check: passed (warnings only, no errors).
- CI: all recorded runs success.

## 6. CI run IDs, tested SHA, job conclusions

Code CI (all on SHA `a82754c`):

- Run 74: id `52499494613`, SHA `a82754c`, conclusion success. Jobs: Anchor contract tests success, Frontend build and tests success, Production build verification success.
- Run 75: id `52499502602`, SHA `a82754c`, conclusion success. Same 3 jobs success.
- Run 78: id `52504450989`, SHA `a82754c`, conclusion success. Same 3 jobs success.

Documentation HEAD CI:

- Run id `52509261312`, SHA `9da3dea`, conclusion success.

Code was tested at SHA `a82754c`, not at `9da3dea`. The documentation-only changes in `9da3dea` do not alter compiled code, but no code tests ran on `9da3dea`.

## 7. Remaining limitations / spec decisions

- D17/B10 reserved-funds recovery requires a spec decision (Option A vs B/C). Not implemented. Mutual consent cancellation and settlement remain available after a dispute; only unilateral finalization is blocked.
- Optional `verify_solvency` instruction not implemented (analysis only). Aggregate migration is not implementation-ready (admin-attested initial sum; see VAULT-SOLVENCY.md blocker).
- Harness limitations L1-L4 accepted as risk.

## 8. Verdict

CONDITIONAL PASS — all actionable code/test findings closed; D17/B10 and vault-solvency optional instruction remain open pending spec decision. Independent reviewer must re-inspect.
