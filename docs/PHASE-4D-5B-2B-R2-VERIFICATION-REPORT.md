# Phase 4D-5B-2B-R2 Targeted Verification / Security Audit — Final Report

> **Historical report.** Preserved as evidence for the commit named below. It
> records the source at that time (Config payload 743 bytes; AccountState
> freeze fixtures). Current HEAD enforces holds from `FreezeState` and uses
> Config 775 bytes with `legal_reviewer_backup`; see the current specifications
> and source.

## Summary

- **Branch:** `verify/phase-4d-4-audit`
- **HEAD commit:** `0c9ff7347cd8b89b2a7fa4d6ad631ef288466f4b`
- **CI run:** #24 (`51632635728`) — conclusion: **success** (all steps green)
- **Scope:** Config v2 (743-byte payload + 8-byte discriminator = 751 bytes), secure bootstrap, role separation, reinitialization protection. No governance, rotation execution, timelock execution, Epoch Head, freeze/release, dispute, fee sweep, migration, upgrade authority transfer, or deployment work.
- **Verdict: ACCEPT**

## Checks performed

| Check | Result |
|---|---|
| `cargo test` (programs/pulsar_settlement) — size test + id test | PASS (2 passed, 0 failed) |
| `cargo check` | PASS (warnings only) |
| `anchor build -- --features test-instructions` (CI step 10) | PASS |
| TypeScript typecheck `tsc --noEmit -p tsconfig.contract.json` | PASS (local + CI) |
| CI step 13 — Run initialize security tests (pass 1) | PASS |
| CI step 16 — Run pulsar settlement tests (pass 2) | PASS |

## Source-level verification

- Config struct: 32 fields, 743 bytes; `Config::SIZE = 743`; init allocates `8 + Config::SIZE = 751`.
- `signer_overlap_secs` set exactly once in `initialize` to `86_400`; no production instruction mutates it.
- Program/ProgramData validation via `bpf_loader_upgradeable::UpgradeableLoaderState::try_deserialize_unchecked`.
- Bootstrap authority is a `Signer`; multisig PDA bootstrap is **not** supported this phase (no CPI signing path) — documented limitation.
- Loader-account-dependent checks (wrong program/ProgramData PDA) are not externally triggerable beyond the rejection tests; documented as NOT RUN for runtime loader checks.

## Test results

### initialize_security.ts (pass 1) — 18 tests

- `Init: wrong Program account rejected (InvalidPda)` — PASS
- `Init: wrong ProgramData PDA rejected (InvalidPda)` — PASS
- `Init: incorrect bootstrap signer rejected (InitAuthority)` — PASS
- `Init: default signer pubkey rejected (BadSigners)` — PASS
- `Init: duplicate financial signers rejected (BadSigners)` — PASS
- `Init: default admin pubkey rejected (BadAdmins)` — PASS
- `Init: duplicate admin keys rejected (BadAdmins)` — PASS
- `Init: default guardian rejected (BadGuardian)` — PASS
- `Init: default legal reviewer rejected (BadLegalReviewer)` — PASS
- `Init: guardian overlapping signer rejected (RoleConflict)` — PASS
- `Init: legal reviewer overlapping admin rejected (RoleConflict)` — PASS
- `Init: bootstrap signer overlapping operational role rejected (RoleConflict)` — PASS
- `Init: invalid exit delay 0 rejected (InvalidParameter)` — PASS
- `Init: invalid exit delay above max rejected (InvalidParameter)` — PASS
- `Init: timelock below 604800 rejected (AdminTimelock)` — PASS
- `Init: zero domain rejected (BadDomain)` — PASS
- `Init: valid independent roles succeed and config is correct` — PASS
- `Init: reinitialization rejected` — PASS

### pulsar_settlement.ts (pass 2) — 74 tests

- `,` — PASS
- `Win: payout succeeds, state/claim/settlement written, replay fails E30` — PASS
- `E70: conflicting identity for same match_id is rejected with no transfer` — PASS
- `Draw: two independent payouts, status completes only after both, third call rejected` — PASS
- `Receipt structure: invalid draw/win receipts are rejected (E27/E28/E29/E26)` — PASS
- `Reissue: expired receipt rejected; reissued identity pays once; later reissue fails E30` — PASS
- `Atomic rollback: failed token transfer leaves no settlement/claim/state/rent change` — PASS
- `Atomic rollback: failed custom check after PDA creation leaves no account behind` — PASS
- `Concurrent first payment (same draw identity): two payouts succeed, one settlement completes` — PASS
- `Concurrent first payment (conflicting identities): exactly one lands, the other fails E70` — PASS
- `Withdrawal kind=1: wallet-signed withdrawal succeeds and invalid cases are rejected` — PASS
- `Freeze: active AccountState freeze blocks payout; expired freeze allows payout` — PASS
- `E70: changing player_a alone is rejected; BadVersion on existing settlement is rejected` — PASS
- `Ed25519: non-local instruction indices are rejected as BadAuthData` — PASS
- `BadDestination and InvalidPda are rejected` — PASS
- `Account size, rent-exemption and PDA addresses match the spec` — PASS
- `Ed25519 authorization rejects bad signer sets, bad layout and tampered messages` — PASS
- `State transition: invalid credit/withdraw transitions rejected, valid existing-balance withdraw succeeds` — PASS
- `Deposit: valid from ATA` — PASS
- `Deposit: valid from non-ATA token account` — PASS
- `Deposit: multiple deposits cumulative vault balance` — PASS
- `Deposit: zero amount rejected` — PASS
- `Deposit: wrong source owner rejected` — PASS
- `Deposit: wrong source mint rejected` — PASS
- `Deposit: wrong vault address/mint/authority rejected` — PASS
- `Deposit: wrong mint and decimals rejected` — PASS
- `Deposit: wrong token program rejected (E10)` — PASS
- `Deposit: frozen source transfer failure` — PASS
- `Deposit: insufficient source balance rejected` — PASS
- `Deposit: paused rejection` — PASS
- `Deposit: authorized unpause then successful deposit` — PASS
- `Deposit: unauthorized pause/unpause rejected` — PASS
- `Deposit: wallet with existing AccountState remains unchanged` — PASS
- `Deposit: no Claim or MatchSettlement created` — PASS
- `Deposit: two deposits in one transaction` — PASS
- `Deposit: existing AccountState remains completely unchanged` — PASS
- `3B-1: previous signer accepted during overlap` — PASS
- `3B-2: previous signer rejected after overlap` — PASS
- `3B-3: mixed current/previous signers rejected` — PASS
- `3B-4: previous_valid_until_ts = 0 rejected` — PASS
- `3B-8: invalid vault authority rejected` — PASS
- `3B-10: WithdrawEvent emitted on success` — PASS
- `3B-11: frozen destination rollback` — PASS
- `3B-12: insufficient vault balance rollback` — PASS
- `3B-13: duplicate withdrawal rejected` — PASS
- `3B-14: invalid wallet signer rejected` — PASS
- `3B-15: two withdrawals with different IDs from the same initial sequence` — PASS
- `Reserve: successful two-player reservation` — PASS
- `Reserve: atomic rollback when player B insufficient` — PASS
- `Reserve: zero stake rejected` — PASS
- `Reserve: duplicate match ID rejected` — PASS
- `Reserve: same wallet for both players rejected` — PASS
- `Reserve: invalid MatchEscrow PDA rejected` — PASS
- `Reserve: invalid AccountState PDA rejected` — PASS
- `Reserve: missing signer rejected` — PASS
- `Reserve: insufficient available balance rejected` — PASS
- `Reserve: paused rejected` — PASS
- `Reserve: exit mode rejected` — PASS
- `Reserve: frozen player rejected` — PASS
- `Settle: valid winner settlement` — PASS
- `Settle: draw refund` — PASS
- `Settle: duplicate settlement rejected (already terminal)` — PASS
- `Settle: insufficient reserved balance rejected` — PASS
- `Settle: receipt expiry rejected` — PASS
- `Settle: invalid signer rejected` — PASS
- `Settle: invalid PDA rejected` — PASS
- `Settle: atomic rollback on invalid second-player state` — PASS
- `Audit E2E 1: deposit -> reserve -> winner settle -> partial and full withdraw` — PASS
- `Audit E2E 2: deposit -> reserve -> draw settle -> both players withdraw` — PASS
- `Audit E2E 3: partial withdraw -> reserve remaining available -> settle` — PASS
- `Audit E2E 4: failed settlement leaves state unchanged, then valid settlement retries` — PASS
- `Audit E2E 5: pause blocks deposit only; settle and withdraw remain available` — PASS
- `Audit E2E 6: canonical settle and legacy match-payout withdraw share one spent state` — PASS
- `Audit E2E 7: concurrent settle_match and legacy match-payout withdraw: exactly one lands` — PASS

## Not run / limitations

- Multisig PDA bootstrap: unsupported this phase (bootstrap_authority is `Signer`); NOT RUN.
- Loader-account-dependent runtime checks beyond triggerable rejections: NOT RUN (documented).
- Pause/unpause authorization changes deferred to Phase 5B-2C: NOT IN SCOPE (unchanged behavior preserved).

## Verdict

**ACCEPT** — All triggerable rejection and success tests pass; CI green on commit `0c9ff7347cd8b89b2a7fa4d6ad631ef288466f4b`.
