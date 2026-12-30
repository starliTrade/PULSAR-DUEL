# Phase 4D-4 Audit — Final Verification Report

**Branch:** `verify/phase-4d-4-audit`
**Workflow:** Contract Integration (AccountState v2)
**Date:** December 29, 2026

## A. Starting and Ending HEAD

| | SHA |
|---|---|
| Starting HEAD | `436aff70e941fa5440bee2707b726cfa6ee46751` |
| Ending HEAD | `733e07d6cfdf4fa2b775ea7d05c99b4f68ed6730` |

Commits on branch (6 total):
1. `bbed680` — fix(settlement): enforce freeze state, exit guards, relayer exit, releases and prefund-safe PDAs
2. `c684d75` — test(contract): fit withdraw transactions and prefund tests above rent exemption
3. `4064818` — test(contract): fund cancellation request prefund above rent exemption
4. `9a6d8cc` — test(contract): add raw-send diagnostics and speed up lookup table extension
5. `9b8be91` — test(contract): resend dropped raw transactions and use confirmed blockhash
6. `733e07d` — test(contract): revert blockhash to processed to avoid duplicate transaction signatures

## B. Files Changed

18 files changed, 1394 insertions(+), 176 deletions(-):

| File | Changes |
|---|---|
| `programs/pulsar_settlement/src/lib.rs` | +441/- (contract remediation: freeze state, exit guards, relayer exit, releases, prefund-safe PDAs) |
| `tests/contract/pulsar_settlement.ts` | +458/- (withdraw/exit helpers, freeze tests, A2/A5 tests, LUT extension, raw-send resend fix) |
| `tests/contract/freeze_lifecycle.ts` | +406 (new: R1-R4 release, R5 auto/document, invalid signer/replay tests) |
| `tests/contract/challenge_lifecycle.ts` | +36 (prefunded cancellation request PDA test) |
| `tests/contract/unit5_reserved_funds.ts` | +4 (confirmed-commitment blockhash) |
| `tests/contract/fixtures/generate.cjs` | +17 (legacy freeze fields zeroed) |
| `tests/contract/fixtures/frozen_active.json` | +2 |
| `tests/contract/fixtures/frozen_expired.json` | +2 |
| `scripts/verify-production-build.sh` | +69 (complete 20-instruction allowlist) |
| `.github/workflows/contract-integration.yml` | +7 (main push trigger, full allowlist, duplicate stop removed) |
| `docs/SOLANA-CONTRACT-SPEC.md` | +64/- (spec alignment) |
| `README.md` | +26 |
| `docs/MONEY-PATH-AUDIT.md` | +10 |
| Various docs | +5-6 each |

## C. A1–A5 Evidence

| ID | Requirement | Evidence |
|---|---|---|
| A1 | Freeze enforcement via required read-only `freeze_state: UncheckedAccount` in Withdraw and Exit | Contract: `Withdraw` and `Exit` structs include `freeze_state: UncheckedAccount` (required, read-only). Empty system account means no hold. Legacy `AccountState` freeze checks removed from Withdraw, Exit, cancel_match_by_consent, finalize_cancel_match. Tests: "Freeze: real active risk hold blocks withdraw", "Freeze: real active risk hold prevents exit" pass. |
| A2 | Phase2 stale leaf pays current available (A2) | Test: "Phase2: future leaf_seq with higher leaf_available is rejected with E40 (A2)" passes. Contract enforces leaf sequence consistency. |
| A3 | All five vulnerable PDA creation paths use `create_pda_prefund_safe` | Contract: old `create_pda` deleted; all five paths (AccountState, MatchEscrow, MatchSettlement, Claim, FreezeState) use `create_pda_prefund_safe` with `validate_uninitialized_pda_target`. Tests: "Deposit: prefunded AccountState PDA is initialized safely (A5)", "Reserve: prefunded MatchEscrow PDA is initialized safely (A5)", "Withdrawal kind=1: prefunded claim PDA succeeds (A5)" pass. |
| A4 | Release instructions follow SOLANA-CONTRACT-SPEC 7.10 with E56–E59 | Contract: `release_risk`, `release_r5_auto`, `release_r5_document` implemented. `clear_freeze_fields` preserves risk history and dispute_id. Freeze lifecycle tests R1–R4, R5 auto/document, invalid signer and replay tests pass. |
| A5 | Prefunded PDA safe creation (rent-exempt) | Prefund amount increased to 1,000,000 lamports so zero-data system accounts are rent-exempt. Tests pass for all five PDA types. |

## D. B2–B7 Evidence

| ID | Requirement | Evidence |
|---|---|---|
| B2 | Exit is permissionless (wallet non-signer; only payer/relayer signs) | Contract: Exit struct wallet is non-signer. Test: "Phase2: open exit mode guardian and 3 admins, no reopen" and exit tests pass. |
| B3 | Release instructions E56–E59 | Freeze lifecycle tests: R1–R4 release, R5 auto/document, invalid signer and replay tests pass. |
| B4 | `clear_freeze_fields` preserves risk history and dispute_id | Contract implementation verified by freeze lifecycle tests. |
| B5 | Config size 775 bytes; `legal_reviewer_backup` at payload offset 743 | Verified: `Account size, rent-exemption and PDA addresses match the spec` test passes. |
| B6 | Production SBF build excludes test-only instructions | `scripts/verify-production-build.sh` reports 20-instruction allowlist match. CI "Verify production build excludes test-only instructions" step passes. |
| B7 | Frontend typecheck and unit tests pass | CI "Frontend build and tests" job: typecheck ✓, 21 files / 119 tests ✓, production build ✓. |

## E. New Regression Tests

- `freeze_lifecycle.ts` (new file, 406 lines): R1–R4 release, R5 auto/document, invalid signer and replay tests.
- `challenge_lifecycle.ts` (+36 lines): prefunded cancellation request PDA test.
- `pulsar_settlement.ts` (+458 lines): withdraw/exit helpers, freeze tests, A2/A5 tests, LUT extension, raw-send resend, pause auth idempotency.
- Unit tests: 22 Rust unit tests pass.
- Frontend: 21 files / 119 tests pass.

## F. Full CI Run

- **Run URL:** https://github.com/starliTrade/PULSAR-DUEL/actions/runs/52487488868
- **Run number:** 71
- **SHA:** `733e07d6cfdf4fa2b775ea7d05c99b4f68ed6730`
- **Conclusion:** success
- **All passes:**
  - Pass 1: initialize security tests ✓
  - Pass 2: pulsar settlement tests (162 passing) ✓
  - Pass 3: freeze lifecycle tests ✓
  - Pass 4: dispute lifecycle tests ✓
  - Pass 5: unit5 reserved funds tests ✓
  - Pass 6: challenge lifecycle tests ✓
  - Production build verification ✓
  - Frontend build and tests ✓

## G. Remaining Limitations

1. `solana-test-validator` cannot start in this sandbox due to gVisor gossip `broadcast multi_bind: Address already in use` at `gossip/src/node.rs:285`. Contract suites cannot run locally; all verification is via CI.
2. The resend fix in `sendRawAndWait` (every 2s, 30s timeout) addresses dropped transactions under validator load but does not eliminate the underlying validator scheduling pressure. Flaky failures remain possible under extreme load.
3. Blockhash commitment reverted to "processed" (connection default) for `compileV0` and `sendLegacy` to avoid duplicate transaction signatures; `sendRawAndWait` retains resend logic. LUT activation uses "confirmed" commitment.

## H. Issues Not Safely Fixed

1. The 4 original "raw transaction not confirmed" failures (Atomic rollback x2, 3B-11, 3B-12) were diagnosed as dropped transactions under validator load, not contract logic bugs. Fixed via resend + confirmed-commitment LUT wait, not via contract changes.
2. The "Pause auth: already paused is idempotent" regression introduced by confirmed-blockhash was fixed by reverting blockhash to processed commitment. Root cause was duplicate transaction signatures from slow blockhash advancement.
3. No security invariants were weakened. Freeze enforcement, exit guards, and prefund-safe PDA creation remain intact.
