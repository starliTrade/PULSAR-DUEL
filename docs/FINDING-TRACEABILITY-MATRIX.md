# Finding Traceability Matrix (Phase 4D-4)

Original finding IDs preserved. No renumbering.

## A findings

| ID | Meaning | Source function | Regression test name | CI job | Tested SHA | Disposition |
|---|---|---|---|---|---|---|
| A1 | Canonical FreezeState enforcement in Withdraw/Exit | `programs/pulsar_settlement/src/lib.rs` `Withdraw`, `Exit`, `load_freeze_state_checked` | "Freeze: real active risk hold blocks withdraw", "Freeze: real active risk hold prevents exit" | Anchor contract tests | a82754c | FIXED |
| A2 | Future leaf sequence rejection (leaf_seq > state.seq) | `exit` (payout rule) | "Phase2: future sequence mismatch returns E40" | Anchor contract tests | a82754c | FIXED |
| A3 | Permissionless Emergency Exit (wallet non-signer) | `exit` (A3 signer count) | "Phase2: relayer-only exit pays available and preserves reserved" | Anchor contract tests | a82754c | FIXED |
| A4 | Risk/R5 release authorization | `release_risk`, `release_r5_auto`, `release_r5_document` | freeze_lifecycle R1-R5 tests, "release_r5_document: backup reviewer works" | Anchor contract tests | a82754c | FIXED |
| A5 | Prefunded PDA initialization safety | `create_pda_prefund_safe`, `validate_uninitialized_pda_target` | "Deposit: prefunded AccountState PDA is initialized safely", "opens a prefunded dispute PDA", "initializes a prefunded FreezeState PDA" | Anchor contract tests | a82754c | FIXED |

## B findings

| ID | Meaning | Source function | Regression test name | CI job | Tested SHA | Disposition |
|---|---|---|---|---|---|---|
| B2 | Exit permissionless (wallet non-signer, only payer signs) | `exit` | "Phase2: relayer-only exit pays available and preserves reserved" | Anchor contract tests | a82754c | FIXED |
| B3 | Release instructions E56-E59 | `release_risk`, `release_r5_auto`, `release_r5_document` | freeze_lifecycle R1-R5 tests | Anchor contract tests | a82754c | FIXED |
| B4 | `clear_freeze_fields` preserves risk history and dispute_id | `clear_freeze_fields` | freeze lifecycle tests | Anchor contract tests | a82754c | FIXED |
| B5 | Config size 775 bytes; legal_reviewer_backup offset 743 | `init_config` / Config layout | "Account size, rent-exemption and PDA addresses match the spec" | Anchor contract tests | a82754c | FIXED |
| B6 | Production SBF build excludes test-only instructions | build allowlist | CI "Verify production build excludes test-only instructions" | Production build verification | a82754c | FIXED |
| B7 | Frontend typecheck and unit tests | frontend | CI "Frontend build and tests" | Frontend build and tests | a82754c | FIXED |

## Other items

| ID | Meaning | Disposition | Notes |
|---|---|---|---|
| M1 | Manual PDA paths not using shared helper | FIXED | Refactored in a98945b. |
| M2 | payer != target check | ACCEPTED RISK | Removed; rationale in D16 doc. |
| D16 | Exit fee payer and rent | RESOLVED | Doc: D16-EXIT-FEE-PAYER.md (updated with rent analysis). |
| D17/B10 | Reserved funds recovery | UNRESOLVED | Needs spec decision. See D17-B10 doc. |
| Vault solvency | Live aggregate design | PARTIAL | Analysis/design only; optional instruction not implemented; migration not implementation-ready (admin-attested initial sum). |
| L1-L4 | Harness limitations | ACCEPTED RISK | Documented. |

## New tests added (this remediation)
- `Phase2: stale leaf exit pays current available and preserves reserved (E40 branches)` — pulsar_settlement.ts
- `Phase2: wrong epoch (leaf_epoch != head) returns EpochNotLatest` — pulsar_settlement.ts
- `D17.1 request_cancel_match and dispute_cancel_match sets disputed=1 with reserved unchanged` — d17_disputed_consent_recovery.ts
- `D17.2 cancel_match_by_consent on disputed match decreases reserved, increases available, increments seq` — d17_disputed_consent_recovery.ts
- `D17.3 replay of consent cancel fails` — d17_disputed_consent_recovery.ts
- `D17.4 settlement fails after consent cancel (escrow not open)` — d17_disputed_consent_recovery.ts

## CI evidence
- Run 78: id 52504450989, SHA a82754c, conclusion success. Jobs: Anchor contract tests success, Frontend build and tests success, Production build verification success.
- Run 75: id 52499502602, SHA a82754c, conclusion success (same 3 jobs).
- Run 74: id 52499494613, SHA a82754c, conclusion success (same 3 jobs).
- Documentation HEAD CI run: id 52509261312, SHA 9da3dea, conclusion success.
- Current PR HEAD (observed by independent review): 595e4d8a1145fc0b8a093e91591a8ca8b7593dae (documentation commit identical to local working tree changes from prior pass).
" instructions">
Corrected traceability matrix.