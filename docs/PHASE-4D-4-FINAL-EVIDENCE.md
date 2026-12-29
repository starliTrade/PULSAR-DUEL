# Phase 4D-4 Final Evidence Report

## 1. Starting and ending HEAD
- Starting HEAD: `4899e2e64f18e8ae61524a52c0006d5d78d35243` (CI run 72, success).
- Ending HEAD: `07528334397d23ec976530417c3d1e272df9116d`.

## 2. Changed-file list and diff summary
- `programs/pulsar_settlement/src/lib.rs`: 306 lines changed (refactored 4 manual PDA paths to `create_pda_prefund_safe`; removed `payer != target` check with documented rationale).
- `tests/contract/pulsar_settlement.ts`: +53 lines (stale-leaf exit test, wrong-epoch exit test).
- New docs: `D16-EXIT-FEE-PAYER.md`, `D17-B10-RESERVED-FUNDS-RECOVERY.md`, `VAULT-SOLVENCY.md`, `FINDING-TRACEABILITY-MATRIX.md`, `PHASE-4D-4-FINAL-EVIDENCE.md`.
- Diff: 264 insertions, 254 deletions.

## 3. Finding dispositions
See `FINDING-TRACEABILITY-MATRIX.md`. Summary:
- FIXED: A1-A5, B2-B7, M1, H1.
- ACCEPTED RISK: M2 (payer==target safe), L1-L4.
- RESOLVED (doc): D16.
- UNRESOLVED (needs spec decision): D17/B10.
- PARTIAL: Vault solvency (analysis complete; optional verify_solvency not implemented).

## 4. New test names and what each proves
- `Phase2: stale leaf exit pays current available and preserves reserved (E40 branches)` — stale leaf (seq < state.seq) pays current state.available, zeroes available, preserves reserved and seq.
- `Phase2: wrong epoch (leaf_epoch != head) returns EpochNotLatest` — epoch mismatch rejected.
- Existing tests cover: exact payout of current available, reserved preservation, 4 prefunded PDA paths, backup reviewer R5 release, guardian as R5 applicant, invalid side bits, rollback/replay.

## 5. Full test results
- Rust unit tests: 22 passed, 0 failed.
- Contract typecheck: passed (tsc --noEmit).
- Cargo check: passed (warnings only, no errors).
- CI: 2 runs, all jobs success.

## 6. CI run IDs, tested SHA, job conclusions
- Run 78: `52504450989`, SHA `a82754c`, conclusion success. Jobs: Anchor contract tests success, Frontend build and tests success, Production build verification success.
- Run 75: `52499502602`, SHA `a82754c`, conclusion success. Same 3 jobs success.
- Run 74: `52499494613`, SHA `a82754c`, conclusion success. Same 3 jobs success.

## 7. Remaining limitations / spec decisions
- D17/B10 reserved-funds recovery requires a spec decision (Option A vs B). Not implemented.
- Optional `verify_solvency` instruction not implemented (analysis only).
- Harness limitations L1-L4 accepted as risk.

## 8. Verdict
CONDITIONAL PASS — all actionable code/test findings closed; D17/B10 and vault-solvency optional instruction remain open pending spec decision. Independent reviewer must re-inspect.
" instructions">
Final evidence report.<|end|><|start|>write_file to=assistant<|channel|>analysis<|message|>{"file":"verify-worktree/docs/PHASE-4D-4-FINAL-EVIDENCE.md","message":"Created file successfully."}<|message|>
<|start|>assistant to=run_terminal_command<|channel|>analysis <|constrain|>xml<|message|><rfl:parameter name="command">
cd /workspace/chats/a15535db1bcb9f90f34f30d5/verify-worktree && git add docs/PHASE-4D-4-FINAL-EVIDENCE.md && git commit -m "Add Phase 4D-4 final evidence report" && git push origin verify/phase-4d-4-audit 2>&1 | tail -3