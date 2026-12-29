# Phase 4D-5B-3 — Emergency Exit Architecture Audit and Implementation-Ready Specification

> **Historical report — partly superseded.** Preserved as evidence. The
> Fresh Branch was removed (`leaf_seq > state.seq` fails E40); exit is
> permissionless; the credit prefix was removed; freeze, release and exit now
> exist on-chain. See `docs/PHASE-4D-5B-3R2-SNAPSHOT-SEQUENCE-CONSISTENCY-AUDIT.md`,
> the current specifications and source.

Status: **design and documentation only**. This document does not change
production code, tests, account layouts, PDA seeds, constants, configuration or
contract behavior. It is not a security approval and not permission to deploy or
move user money. The legal gate in `docs/SETTLEMENT-SPEC.md` Section 13 remains
open.

## 0. Branch and preflight

- Repository: `starliTrade/PULSAR-DUEL`.
- Worktree: `verify-worktree`.
- Branch: `verify/phase-4d-4-audit` (verified; not switched).
- Starting HEAD: `3d1efa885cc0eef4bd29b47d0ec840e9d464380b` (verified).
- Tracked working tree before this task: clean; untracked build artifacts only
  (`.anchor/`, `target/`).
- Only documentation is changed by this task.

## 1. Executive decision

**Verdict: ACCEPT WITH EXPLICIT LIMITATIONS.**

The Emergency Exit architecture is specified below to implementation level:
states, transitions, authorization, asset movements, canonical leaf, Merkle
algorithm, proof format, claim accounting, completeness/solvency checks, stale
epoch behavior and adversarial tests are all defined. Implementation must not
start until the policy items in Section 15 are explicitly approved, because
several of them resolve contradictions between the current specifications and
the current code.

Key architecture decisions:

1. **Exit mode is a one-way state.** `NORMAL -> EXIT_OPEN` only. There is no
   deactivation or reopening instruction in v1 (existing locked rule I14). Any
   future close is a new program version and requires a new policy decision.
2. **Exit pays only `available`, never `reserved`.** `reserved` is stake locked
   in an open `MatchEscrow`. Exit sets `available = 0` and leaves `reserved`
   unchanged. Settlement continues by normal rules and credits the resulting
   `available` at a new `seq`. This resolves the current specification conflict
   where 8.6/7.7 refer to one `balance` field while the implemented
   `AccountState` has `available` and `reserved` (Section 4, T5, T13).
3. **Canonical leaf is version 3** (Section 5). It binds prefix, program ID,
   config domain, wallet, `available`, `reserved`, checked `total_liability`,
   `seq` and `epoch`. The current v2 leaf binds only pubkey, one balance and
   `seq`, and does not bind program ID or domain. Since exit is not implemented
   and no production epoch exists, adopting v3 has no migration cost. Adoption
   requires a specification amendment to SETTLEMENT-SPEC 6.1 and
   SOLANA-CONTRACT-SPEC 4.8.
4. **Claim PDA uniqueness is checked before payout computation.** This
   resolves the conflict between SOLANA-CONTRACT-SPEC 7.7 (which lists the
   payout rule before the claim check) and mandatory test T2 (which expects
   E30 on replay of a used leaf). A used claim always fails E30.
5. **Fresh-leaf hardening:** when `leaf_seq > state.seq`, the instruction
   additionally requires `leaf_available >= state.available`. Without this
   check, a malformed fresh leaf could pay less than the on-chain committed
   balance and violate invariant I8. This is an explicit added check, not a
   silent policy change.
6. **Only the latest epoch is accepted.** `exit` requires
   `epoch_record.epoch == epoch_head.epoch > 0` and every committed field of
   the record to equal the head. Older epoch accounts fail E34.
7. **A root and a total prove neither completeness nor solvency.** Both are
   treated as commitments only. Completeness and solvency require public leaf
   sets, an independent verifier, the on-chain deposit/state registry, the
   vault balance at the anchor slot and `FeeLiability.total` (Section 7).
8. **Exit uses prefund-safe PDA creation** for the claim and account state.
   The existing `create_pda` helper does not handle prefunded accounts. Using
   it for exit would allow a third party to block a claim by prefunding the
   claim PDA (Section 12, step 2).
9. **Freeze blocks only outgoing payouts (`withdraw` and `exit`).** Pause does
   not block exit, `settle_match`, `withdraw`, `credit`, `anchor_epoch`,
   freeze, release or admin recovery. The current code contradicts this for
   `reserve_match` and `settle_match`; the specification remains authoritative
   and the code must be corrected in a separate implementation task.

Explicit limitations that prevent a plain `ACCEPT`:

- L1: Current specification contradictions listed in Section 2.3 must be
  resolved by approval before implementation (leaf v3, `available`/`reserved`,
  claim ordering, freeze scope, legacy `kind=0`, missing stake-tier and
  economics checks).
- L2: On-chain data cannot prove leaf-set completeness. A duplicate-leaf tree
  with two leaves for one wallet at different sequence numbers can permit two
  sequential exit payouts if signers anchor a malformed root. The public
  verifier and tree builder must reject duplicate wallet keys. This is a
  trust-boundary limitation (Section 3.8, Section 14).
- L3: A wallet that deposits after the last epoch and has no leaf in the
  latest root cannot use `exit` until the next anchor. If anchors stop
  permanently, that wallet depends on normal withdrawal or a future version.
  This is deterministic but is a real freedom gap (Section 8).
- L4: Stake held in an open match (`reserved`) cannot be exited. If settlement
  cannot be produced, that stake stays locked in the program. No
  permissionless cancel or refund instruction exists in v1.
- L5: Proof generation requires the published leaf set (or a cached proof).
  If the leaf set is not published before the server disappears, inclusion
  proofs cannot be built even though the root is on chain. Data availability
  is an off-chain obligation (Section 7).
- L6: Solvency, leaf-set correctness, fee accounting and ledger correctness
  are off-chain verifier obligations; the program does not check them at
  anchor or exit.
- L7: R5 legal holds block exit by design. Exit mode does not override a
  court order. The lift runbook is an operational dependency.

## 2. Source inspection and current-state inventory

### 2.1 Actual code inspected

`programs/pulsar_settlement/src/lib.rs` at HEAD
`3d1efa885cc0eef4bd29b47d0ec840e9d464380b` contains exactly these public
instructions:

- `initialize`
- `withdraw` (accepts `kind = 0` and `kind = 1`; `kind = 0` is the legacy
  match-payout path)
- `anchor_epoch`
- `reserve_match`
- `settle_match`
- `deposit`
- `pause`
- `unpause`
- test-only, compiled only with feature `test-instructions`:
  `set_previous_signers_test`, `set_exit_mode_test`,
  `set_account_reserved_test`

There is **no** `exit`, `open_exit_mode`, `credit`, `freeze`, `release_*`,
`open_dispute`, `close_dispute`, `schedule_admin`, `execute_admin`,
`cancel_admin` or signer-rotation instruction in the source.

Account structs present: `Config` (SIZE 743, version 2), `AccountState`
(SIZE 282, version 2), `Claim` (SIZE 107), `MatchSettlement` (SIZE 213),
`MatchEscrow` (SIZE 139), `FeeLiability` (SIZE 10), `EpochHead` (SIZE 106),
`EpochRecord` (SIZE 146).

Existing constants: `MAX_MATCH_PAYOUT = 19_600_000`,
`RECEIPT_CLOCK_TOLERANCE_SECS = 60`, `SIGNER_THRESHOLD = 2`, `EMPTY_ROOT`
(verified equal to `SHA-256("pulsar-empty-v1")` =
`0f81d6a33ff49ab50e4fce89e3e07959c28876411db850396b581f444ff6e61b`),
`MAX_LEAVES = 1 << 24`.

Existing tests inspected: `tests/contract/initialize_security.ts` (18 tests)
and `tests/contract/pulsar_settlement.ts` (126 tests at prior phase). The
tests use fixture-generated accounts for freeze state (`tests/contract/fixtures/generate.cjs`),
because no `freeze` instruction exists.

### 2.2 Inventory table

Classification is one of: Implemented, Implemented but not runtime-verified,
Specified but not implemented, Not specified, Contradictory. "Tested" below
means runtime-tested in the existing CI suite (144 passing tests, final CI run
`51689433993` at HEAD `3d1efa885cc0eef4bd29b47d0ec840e9d464380b` unless
stated otherwise).

| # | Component / invariant | Specified behavior | Implemented behavior | Runtime-tested behavior | Missing behavior | Security consequence | Class |
|---|---|---|---|---|---|---|---|
| 1 | Bootstrap `initialize`, roles, domain, vault | Bootstrap authority = ProgramData upgrade authority; roles pairwise disjoint; config/epoch head/vault created; mint decimals 6 | Implemented with all listed checks | 18 init tests pass, including prefunded EpochHead and failed-init rollback | Multisig PDA bootstrap unsupported | Restricted bootstrap; documented limitation | Implemented |
| 2 | Config layout and version | Contract spec 4.1: version 1; field table omits `previous_signer_set_version`, `governance_version`, `proposal_nonce`, `pending_admin_action_type`, `pending_admin_expiry_ts`, `fee_liabilities` | Code: version 2, 32 fields, SIZE 743; tests assert version 2 and 743/751 bytes | Yes (init test) | Doc/table reconciliation | Audit/decoder mismatch risk | Contradictory |
| 3 | EpochHead initial state | epoch 0, EMPTY_ROOT, counts 0, zero event head, closed_at/slot = init | Implemented in `initialize` | Yes (`initialize_security.ts`: prefunded PDA, exact fields, reinit unchanged) | None | None known | Implemented |
| 4 | EpochHead prefund safety | Prefunded system-owned zero-data PDA must initialize | Implemented via Anchor `init` | Yes | None | None known | Implemented |
| 5 | `anchor_epoch` authorization, sequence, linkage, empty/non-empty rules, prefund-safe creation | 2-of-3 active signers; `epoch = head+1`; `prev_epoch`/`prev_root`; leaf limits; exact 208-byte message | Implemented; prefund-safe allocate/assign path | Yes (`pulsar_settlement.ts` epoch tests, event test, auth/internal tests) | None for anchoring | Root content not validated (see #8) | Implemented |
| 6 | `EpochAnchored` event | Listed fields | Implemented and emitted after writes | Yes (exact fields asserted) | None | None known | Implemented |
| 7 | Anchor not blocked by pause / exit mode | Always succeeds | No pause/exit/freeze checks | Pause: yes; exit mode: yes via test helper | Real exit mode is not implemented; test helper is test-only | Test-only flag path cannot be used in production build | Implemented (with test-only exit-mode driver) |
| 8 | Anchor validates Merkle root, leaf sum, completeness, solvency | Not an on-chain invariant (trust boundary); public verifier obligation | Only structural checks: count limit, empty/non-empty, non-EMPTY_ROOT, total>0 | Structural rejection tests pass | No on-chain proof of completeness, sum, duplicate keys or solvency | Compromised signers can anchor malformed/insolvent root | Specified but not implemented (by design) |
| 9 | `event_log_head` correctness | Anchors ledger event-log chain head | Opaque 32 bytes accepted and stored | Field round-trip tested | No on-chain or repo verifier | Off-chain ledger tamper detection depends on verifier | Specified but not implemented |
| 10 | Latest-root rule for exit | Exit accepts only `epoch_head.epoch` and matching record | No `exit` instruction | None | Whole exit path | No emergency exit exists | Specified but not implemented |
| 11 | `exit` instruction | 7.7: proof, 8.6 payout rule, kind-2 claim, frozen check, ATA destination, no pause/signer | Not implemented. `Claim.kind` exists but only 0/1 accepted; `Claim.source_epoch` always 0 | None | Instruction, account context, errors, event, tests | Users cannot exit without server | Specified but not implemented |
| 12 | `open_exit_mode` | Mode 0 timeout (permissionless), mode 1 guardian, mode 2 three admins; sets opened fields; event | Not implemented. Config fields exist. `set_exit_mode_test` toggles flag with one signer (feature-gated) | Reserve-blocked-by-exit-mode test uses helper; anchor during exit uses helper | Instruction, delay check, authorization, event, one-way enforcement | Exit mode cannot be opened in production | Specified but not implemented |
| 13 | Exit activation timestamp/slot/by | Set from Clock and caller/role signer | Fields exist; `exit_opened_at/slot/by` remain 0/default except real init | Init fields tested | Setter absent | Auditing/trigger record absent | Specified but not implemented |
| 14 | Exit completion / deactivation / reopen | One-way; no close in v1; completion not defined on-chain | No close instruction; no completion flag | None | Explicit completion semantics; future-version close policy | Unclear operational end state | Not specified (completion) / Contradictory (spec asks recovery transitions but v1 forbids close) |
| 15 | Exit vs `available`/`reserved` | 8.6/7.7 use one `state.balance`; 4.4 says total liability = `available + reserved`; Claim `new_balance` 0 for exit | No exit. AccountState has separate `available` and `reserved`; no single balance field | None | Deterministic rule for which field exit pays | Ambiguous payout base; risk of paying reserved stake or trapping it | Contradictory |
| 16 | Claim check vs payout-zero ordering | 7.7 lists payout rule before claim; T2 expects E30 on repeat | No exit; withdraw checks claim before state | None | Exact check order | Non-deterministic error codes on replay | Contradictory |
| 17 | Exit event (`ExitEvent`) | Name and partial fields in 7.7 | Not implemented | None | Exact field list/serialization | Audit trail gap | Not specified fully |
| 18 | Prefund-safe creation for claim/account_state | 2E-1R recommends prefund-safe routine for all PDAs | Only `anchor_epoch` handles prefunded PDAs. `create_pda` uses `create_account` only and fails if target has lamports | Epoch prefunding tested; others not | Prefund-safe helper for claim, account_state, escrow, settlement, fee PDA | Third party can grief claim/state/escrow creation by sending 1 lamport to future PDA | Implemented for epoch only; gap elsewhere |
| 19 | `deposit` | Atomic transfer, `available += amount`, `seq += 1`, `reserved` unchanged, paused check only, no freeze/exit check | Implemented | Yes (multiple deposit tests, atomic rollback, pause, frozen source) | No exit-mode block (also not required by spec) | New deposits allowed in exit mode (by design; see Section 10) | Implemented |
| 20 | `reserve_match` | Both signers, stake tier {1,2,5,10} USDC, not paused, exit false, `available >= stake`, **no freeze check**, move to reserved, `seq += 1`, escrow create | Code checks stake `> 0` only (no tier check, no E75); checks active freeze for both players; exit-mode check present; no pause/exit for settle | Reserve tests pass including tier-valid stakes, pause, exit mode, frozen player rejection | Missing stake-tier check; wrong freeze check (blocks frozen player) | Off-spec freeze trap; unvalidated stakes affect fee/solvency | Contradictory |
| 21 | `settle_match` | Economics independently enforced (pool=2S, fee=floor(2%), payout=pool-fee, E74); **no freeze check**; no pause/exit check; reserved sufficiency; terminal escrow | Code checks receipt structure/max payout, escrow identity, prev states, reserved >= stake, frozen check for both players. Does **not** compute/compare fee or payout formula; no `EconomicsMismatch`/`StakeTierInvalid` errors | Winner/draw/expiry/duplicate/reserved/rollback tests pass; economics-mismatch test absent | Missing economics enforcement; wrong freeze check | Signers can set arbitrary fee/payout within max; frozen player blocks settlement | Contradictory |
| 22 | `withdraw` kind=1 | Wallet signer, 2-of-3 receipt+transition, freeze blocks active payout, pause does not block, claim PDA, ATA destination, full/partial amount, no cap | Implemented | Yes (withdraw, freeze fixture, previous signer overlap, atomic rollback, event, duplicate) | Freeze uses fixture state (no freeze instruction) | None beyond off-chain receipt trust | Implemented |
| 23 | Legacy `withdraw` kind=0 | Contract spec 5.3/7.6: not production-callable; regression only | Enabled in all builds; no `cfg` or runtime gate | Extensively tested (win/draw/legacy E2E) | Production gating | Production program would still accept legacy match payouts | Contradictory |
| 24 | Standalone `credit` | Contract spec 7.5 instruction with `pulsar-credit-v1` auth | Not implemented; only credit prefix inside `withdraw` | Credit prefix tested inside withdraw | Separate instruction | Ledger credits require a withdrawal receipt path | Specified but not implemented |
| 25 | `FeeLiability` | Accumulates computed fee on settlement; never decreases; no sweep in v1 | Implemented accumulation of receipt `fee` only; no formula check; no sweep | Winner/draw settlement checks total; no separate sweep test | Fee formula enforcement; sweep (separate) | Fee total can be inflated by signers; solvency check must include it | Implemented but partial / Contradictory with 7.6.1 |
| 26 | Pause / unpause | Guardian or 3-of-5 admins pause; 3-of-5 unpause; blocks deposit+reserve only | Implemented via remaining signer accounts; events | Full auth matrix + scope tests pass | None | None known | Implemented |
| 27 | Freeze / release / dispute instructions | R1-R5 codes, evidence PDA, bounds, release rules, dispute marker | Not implemented. AccountState freeze fields exist; fixture generator creates frozen accounts | Withdraw frozen/expired fixture test; reserve/settle frozen tests use fixtures | All freeze/release/dispute instructions; renewal/time accounting | No real freeze path; exit interaction cannot be tested on-chain | Specified but not implemented |
| 28 | Admin governance, rotation, timelock | 3-of-5 schedule/execute/cancel, 7-day timelock, signer overlap 24h, action whitelist | Not implemented. Pending fields and `previous_signers` exist; test helper sets previous signers | Previous signer accept/reject/mixed/expired tests pass via helper | All admin instructions, rotation, timelock | Signer rotation cannot occur on-chain | Specified but not implemented |
| 29 | Previous signer overlap | 24h overlap; same-set requirement; current-only for admins | Withdraw/settle/anchor check current or previous set; init hardcodes 86,400; no rotation | Yes via test helper | Rotation instruction; init parameter mismatch (spec lists `signer_overlap_secs` as input) | None for exit; config immutable today | Implemented for auth / Contradictory for init input |
| 30 | Completeness/solvency verifier, leaf publication, transaction journal | Mandatory public leaf set, verifier, data availability, deposit registry, solvency check | Not present in this repository (off-chain obligation) | None | Verifier, publisher, journal spec implementation | Exit proof generation and solvency are unverifiable today | Specified but not implemented |
| 31 | Empty root / max leaves constants | Locked values | Implemented and tested | Yes | None | None known | Implemented |
| 32 | Exit delay parameter | Locked 3,600s; init takes value; admin may update positively | Init requires `1..=2_592_000`; stored in Config; no admin update | Init rejects 0 and 2,592,001 | Admin action 5; range mismatch with "positive" wording | Delay could not be set above 30 days at init | Contradictory (minor) |
| 33 | AccountState layout | Spec 4.4: SIZE 312, account 320, `r5_market_hash [32]` | Code SIZE 282, account 290, `r5_market u16`; tests use 290 | Init/fixture decode reflects code layout | Doc/code layout reconciliation | External verifier could misparse accounts | Contradictory |
| 34 | Exit errors E34, E37-E44 and settlement E74/E75 | Listed in Contract Spec Section 11 | Not present in ErrorCode enum | None | Error variants | Implementer must add; error-name tests cannot exist yet | Specified but not implemented |

### 2.3 Specification conflicts found (must be resolved before implementation)

| ID | Conflict | Authoritative rule proposed for exit implementation |
|---|---|---|
| C1 | 8.6/7.7 single `balance` vs implemented `available` + `reserved` | Exit settles `available` only; `reserved` unchanged; leaf commits both (Section 5). Requires amendment to SETTLEMENT-SPEC 8.6 and SOLANA-CONTRACT-SPEC 7.7/4.5 wording. |
| C2 | Leaf v2 binds only pubkey/balance/seq; does not bind domain, program, reserved or epoch | Adopt leaf v3 (Section 5/6); amendment to SETTLEMENT-SPEC 6.1 and SOLANA-CONTRACT-SPEC 4.8. |
| C3 | 7.7 check order lists payout before claim; T2 expects E30 on replay | Check claim PDA empty (E30) before payout computation (Section 4, E0). |
| C4 | Freeze scope: spec says freeze blocks only `withdraw` and `exit`; code blocks `reserve_match` and `settle_match` | Spec is authoritative: remove freeze checks from `reserve_match` and `settle_match`; keep in `withdraw` and new `exit`. Existing test "Reserve: frozen player rejected" must be inverted in the implementation task. |
| C5 | Contract spec says legacy `kind=0` is not production-callable; code accepts it always | Add a production build gate (compile-time feature or runtime rejection) in an implementation task; keep test coverage explicitly gated. |
| C6 | Contract spec 5.1/7.6.1 says on-chain economics and stake tiers are enforced; code lacks `ALLOWED_STAKES` and fee/payout formula checks | Add on-chain checks (E74/E75) in a separate implementation task; exit solvency reporting must not assume they exist today. |
| C7 | Config version/layout and AccountState layout differ between docs and code | Reconcile documentation or version fields in a separate task; exit design uses the implemented account fields and must not change layouts. |
| C8 | `init` spec lists `signer_overlap_secs` input; code hardcodes 86,400 | Keep hardcoded 86,400 for exit audit; document as existing deviation. |
| C9 | Exit delay "positive" in 7.12 vs init range 1..=2,592,000 in code | Keep current init range; exit mode 0 arithmetic must use checked `i64` arithmetic for any stored value. |
| C10 | Claim struct `source_epoch` is specified "latest epoch for exit; 0 for others"; withdraw always sets 0 (correct); exit must set epoch | Exit sets `source_epoch = epoch_head.epoch`. |

## 3. Emergency exit threat model

Each item states scenario, required invariant, on-chain enforcement,
off-chain dependency, expected transaction result, residual risk and the
required adversarial test (test IDs in Section 11).

### 3.1 Complete server outage
- **Scenario:** All backend services stop; on-chain program and RPC continue.
- **Invariant:** Users can withdraw against the latest anchored root without server.
- **On-chain:** After `now_ts >= epoch_head.closed_at + exit_delay_secs`,
  any signer calls `open_exit_mode(0)`; `exit` needs wallet signature + proof.
- **Off-chain:** Published last leaf set/proof (or cached proof) must exist.
- **Expected result:** Mode 0 succeeds; valid exit succeeds; no signer or admin needed.
- **Residual risk:** Missing leaf publication blocks proof generation; post-anchor depositors absent from leaf (Section 8).
- **Required tests:** T-EXIT-VALID, T-EXIT-MODE0-THRESHOLD, T-DATA-UNAVAILABLE (operational check), T-POST-EPOCH-DEPOSIT.

### 3.2 Permanent server unavailability
- **Scenario:** Server, ledger and signer service never return.
- **Invariant:** Exit mode becomes open permissionlessly and stays open.
- **On-chain:** Timeout trigger; no close instruction; latest root stays at last anchor.
- **Off-chain:** Leaf set/proof availability; no new anchors means no fresh credits.
- **Expected result:** Available balances exit via stale/equal rule; reserved stakes cannot exit.
- **Residual risk:** Leaf data loss; open match escrow trapped; new deposits after last anchor have no leaf.
- **Required tests:** T-EXIT-STALE, T-OPEN-MATCH, T-POST-EPOCH-DEPOSIT, T-MISSING-LEAF.

### 3.3 Malicious or compromised server
- **Scenario:** Server lies about balances, withholds proofs, or submits false proofs.
- **Invariant:** Server cannot move funds without wallet or threshold signatures; only latest root accepted.
- **On-chain:** Proof verification; wallet signer; claim PDA; state `seq`; no server role in `exit`.
- **Off-chain:** Users and verifiers check leaf set against root, deposit registry and vault balance.
- **Expected result:** False proof fails E37; old epoch fails E34; duplicate fails E30; user's valid claim still succeeds.
- **Residual risk:** Server can withhold data; can omit wallets from next root (detectable).
- **Required tests:** T-INVALID-PROOF, T-WRONG-USER, T-OLD-EPOCH, T-MISSING-LEAF, T-DUPLICATE-CLAIM.

### 3.4 Compromised financial signers (2-of-3)
- **Scenario:** Two signer keys sign arbitrary roots or settlement receipts.
- **Invariant:** A root is a threshold commitment, not proof of correctness; exit cannot be tricked into paying a user more than the committed leaf/state rule.
- **On-chain:** 2-of-3 auth; latest epoch; leaf proof; claim and state rules.
- **Off-chain:** Public verifier, solvency check, disputes, monitoring, operator reserve.
- **Expected result:** Malformed root can be anchored; exit claims against it are processed by the locked rule.
- **Residual risk:** Signers can inflate a leaf for an attacker, anchor an insolvent root, or settle fake matches (existing model); duplicate-leaf double payout is possible (3.8).
- **Required tests:** T-SIGNER-THRESHOLD (existing), T-INCORRECT-TOTAL, T-DUPLICATE-LEAF, T-COMPLETENESS (verifier).

### 3.5 Compromised admin quorum (3-of-5)
- **Scenario:** Three admins act maliciously.
- **Invariant:** Admins cannot set roots, balances, claims or freeze; cannot close exit mode; cannot move funds.
- **On-chain:** No admin instruction touches epoch, state, claim, freeze or exit mode except opening exit early; exit mode one-way.
- **Off-chain:** Public monitoring of admin actions and timelock.
- **Expected result:** Admins can unpause, pause, open exit mode early, or rotate roles after timelock; cannot block exit claims or alter roots.
- **Residual risk:** Early exit mode halts new matches; pause blocks deposits/reserve; compromised admins plus signers worsen 3.4.
- **Required tests:** T-MODE2-AUTH, T-MODE2-2-ADMINS, T-REPEAT-ACTIVATION, T-ADMIN-NO-ROOT (existing init/role tests).

### 3.6 Incorrect or stale epoch
- **Scenario:** Caller supplies old epoch record, mismatched record/head, or epoch 0.
- **Invariant:** Exit only against latest head epoch > 0 and matching immutable record.
- **On-chain:** PDA seed `["epoch", u64_le(epoch)]`; owner/version; every field equals head; instance epoch equals head epoch.
- **Off-chain:** None for this check.
- **Expected result:** E34/E33; no claim, no state change, no transfer.
- **Residual risk:** Latest epoch itself may be stale relative to post-anchor state; handled by stale rule (Section 8).
- **Required tests:** T-WRONG-EPOCH, T-EPOCH0, T-RECORD-MISMATCH, T-OLD-EPOCH.

### 3.7 Missing user liability leaf
- **Scenario:** Wallet absent from latest root (omitted or post-anchor deposit).
- **Invariant:** Inclusion proof cannot verify for a leaf not in root.
- **On-chain:** Proof verification against root fails.
- **Off-chain:** Verifier compares depositor registry and account states to leaf set; non-inclusion + earlier inclusion/deposit is dispute evidence.
- **Expected result:** E37; no payout.
- **Residual risk:** Post-anchor depositor cannot exit until next anchor; omitted user loses exit access until corrected epoch; depends on off-chain detection.
- **Required tests:** T-MISSING-LEAF, T-POST-EPOCH-DEPOSIT, T-WRONG-USER.

### 3.8 Duplicate user liability leaf
- **Scenario:** Root/tree builder includes two leaves for one wallet (different seq/balance).
- **Invariant:** Canonical leaf set has strictly ascending unique wallet keys; on-chain claim and seq must prevent double pay for the same state.
- **On-chain:** Claim PDA keyed by leaf hash and state rule prevent replay of the same leaf, but **cannot detect two different leaves for one wallet in a malformed root**.
- **Off-chain:** Verifier must reject duplicate wallet keys; tree builder must assert uniqueness; publishers cross-check.
- **Expected result:** Verifier rejects root as malformed. If such root is anchored and signers are compromised, sequential fresh claims can pay twice; documented residual.
- **Residual risk:** Critical trust-boundary limitation (L2); cannot be closed on-chain without a full leaf set or extra commitment.
- **Required tests:** T-DUPLICATE-LEAF-VERIFIER (must reject), T-DUPLICATE-LEAF-ONCHAIN (documents double-pay under malformed root), T-DUPLICATE-CLAIM (same leaf fails E30).

### 3.9 Incorrect liability amount
- **Scenario:** Caller alters `leaf_available`, `leaf_reserved` or `leaf_total` in the proof.
- **Invariant:** Leaf hash binds exact amounts.
- **On-chain:** Recompute leaf hash from instruction fields; proof fails.
- **Off-chain:** None.
- **Expected result:** E37; rollback.
- **Residual risk:** None beyond 3.4/3.8.
- **Required tests:** T-ALTERED-AMOUNT, T-ALTERED-RESERVED, T-ALTERED-TOTAL.

### 3.10 Incorrect liability root
- **Scenario:** Caller presents proof against a different root or mutates root in record.
- **Invariant:** Root is taken from immutable latest `EpochRecord` and equals `EpochHead.liability_root`.
- **On-chain:** Record/head cross-check; proof computed root must equal record root.
- **Off-chain:** None.
- **Expected result:** E33 if record/head differ; E37 if proof mismatches.
- **Residual risk:** Signers can anchor an arbitrary root (3.4).
- **Required tests:** T-RECORD-MISMATCH, T-OLD-EPOCH, T-INVALID-PROOF, T-WRONG-DOMAIN.

### 3.11 Replayed inclusion proof
- **Scenario:** Same proof submitted again, directly, later, or after an epoch change.
- **Invariant:** One claim per leaf; state rule blocks repaying same balance.
- **On-chain:** Claim PDA `[claim, 2, leaf, wallet]` never closed; latest-epoch check; equal-seq balance check; payout-zero rejection.
- **Off-chain:** None.
- **Expected result:** E30 (same leaf claim exists), E34 (old epoch), E40/E41 (state mismatch/zero) as deterministic per order.
- **Residual risk:** Different leaf for same wallet in malformed new root (3.8 / 3.4).
- **Required tests:** T-DUPLICATE-CLAIM, T-REPLAY-AFTER-RECOVERY, T-OLD-LEAF-AFTER-TRANSITIONS.

### 3.12 Concurrent duplicate claims
- **Scenario:** Two transactions submit the same valid proof in the same slot.
- **Invariant:** At most one succeeds; no double payout.
- **On-chain:** Solana account lock serializes on claim PDA and account state; first creates claim, second fails E30.
- **Off-chain:** None.
- **Expected result:** One success; one E30 failure; one transfer.
- **Residual risk:** None inside program.
- **Required tests:** T-CONCURRENT-CLAIM, T-CONCURRENT-WITHDRAW-EXIT.

### 3.13 Claims during active matches
- **Scenario:** Wallet has `available > 0` and `reserved > 0` (open match) when it exits.
- **Invariant:** Exit pays `available` only; `reserved` remains backing the open escrow; no double pay at settlement.
- **On-chain:** Exit rule uses `available`; sets `available = 0`; leaves `reserved`; claim covers the leaf; `seq = max(leaf_seq, state.seq)`.
- **Off-chain:** None for asset safety.
- **Expected result:** Payout = available per rule; state `reserved` unchanged; later `settle_match` succeeds if not frozen and credits new available with `seq + 1`.
- **Residual risk:** User cannot exit reserved stake; if settlement never happens, stake stays locked (L4).
- **Required tests:** T-ACTIVE-MATCH, T-SETTLE-AFTER-EXIT, T-RESERVED-PRESERVED, T-WITHDRAW-AFTER-EXIT.

### 3.14 Open or unsettled MatchEscrow
- **Scenario:** Exit mode active while `MatchEscrow.status == 0` for wallet.
- **Invariant:** Exit does not change escrow; settlement remains available; no double payment.
- **On-chain:** Exit does not read escrow; settle requires escrow open, reserved >= stake, and (per spec) no freeze check.
- **Off-chain:** Signer must produce settle receipt; if server gone, settlement may never happen.
- **Expected result:** Exit succeeds for available; escrow remains open; settlement later works.
- **Residual risk:** Pending refund / locked stake; no permissionless cancellation.
- **Required tests:** T-OPEN-MATCH, T-PENDING-SETTLEMENT, T-RESERVED-PRESERVED.

### 3.15 Frozen user account
- **Scenario:** Wallet has active R1-R4 or R5 freeze and calls exit.
- **Invariant:** Freeze blocks only outgoing payouts for the affected account; other accounts unaffected.
- **On-chain:** Active freeze check in exit returns E45 before claim/state/transfer.
- **Off-chain:** Freeze reason/evidence and release rules; R5 lift runbook.
- **Expected result:** E45; no state change; after R1-R4 expiry exit succeeds without release; R5 blocks until order_end or lift; R5 never auto-released if order_end=0.
- **Residual risk:** R5 can block exit indefinitely; legal hold override is by design (L7).
- **Required tests:** T-FROZEN-EXIT, T-R5-FROZEN-EXIT, T-FREEZE-EXPIRY, T-FREEZE-OTHER-ACCOUNT.

### 3.16 Pause active when Exit Mode begins
- **Scenario:** `paused == true` and `exit_mode` opens or user claims.
- **Invariant:** Pause never blocks exit, anchor, settle, withdraw, freeze, release or admin recovery.
- **On-chain:** `exit` and `open_exit_mode` have no pause check.
- **Off-chain:** None.
- **Expected result:** Exit mode opens and claims succeed while paused; `deposit` and `reserve_match` fail E15.
- **Residual risk:** None for exit.
- **Required tests:** T-PAUSE-EXIT, T-PAUSE-OPEN-EXIT, T-PAUSE-DEPOSIT-RESERVE (existing + new exit).

### 3.17 Exit activation during in-flight settlement
- **Scenario:** `open_exit_mode` and `settle_match` or `withdraw` in same slot/transaction.
- **Invariant:** Runtime serializes on config/account PDAs; outcomes equal one order or the other; no double pay.
- **On-chain:** Config lock for activation; account state/escrow for settlement; exit reads state after serialization.
- **Off-chain:** None.
- **Expected result:** Either open first (settle still succeeds, exit uses updated state) or settle first (exit sees updated state); total paid unchanged.
- **Residual risk:** None inside program.
- **Required tests:** T-EXIT-ACTIVATION-RACE, T-CONCURRENT-WITHDRAW-EXIT, T-SETTLE-AFTER-EXIT.

### 3.18 Insufficient vault liquidity
- **Scenario:** `payout > vault token balance` at exit transfer.
- **Invariant:** Atomic rollback; no claim consumed; no state write; no partial transfer.
- **On-chain:** `transfer_checked` CPI failure aborts instruction; claim/state creation roll back.
- **Off-chain:** Solvency monitoring; stop new matches; reserve.
- **Expected result:** E66/token error; claim PDA absent; state unchanged; exit retry possible when funded.
- **Residual risk:** Existing shortfall stays; insolvency not prevented on-chain.
- **Required tests:** T-INSUFFICIENT-VAULT, T-CLAIM-ROLLBACK, T-VAULT-FROZEN.

### 3.19 Incorrect FeeLiability accounting
- **Scenario:** `FeeLiability.total` not equal sum of fees, or fee field does not follow 2% formula.
- **Invariant:** Fee liability increases only by computed fee from settlement; never decreases in v1; solvency includes it.
- **On-chain:** Current code adds receipt `fee` without formula check (C6); `FeeLiability` has no admin setter and no sweep.
- **Off-chain:** Verifier recomputes fees from escrows/stakes; solvency check `sum(user liabilities) + FeeLiability.total <= vault balance at anchor slot`; flags mismatch.
- **Expected result:** Incorrect fee from settlement can currently land (C6); verifier detects; exit does not change fee liability.
- **Residual risk:** Fee inflation by signers; revenue/solvency accounting integrity depends on verifier and future E74 fix.
- **Required tests:** T-FEE-MISMATCH (verifier + future on-chain E74), T-SOLVENCY-FEE, T-INCORRECT-TOTAL.

### 3.20 Epoch anchoring permanently stops
- **Scenario:** No anchor for longer than `exit_delay_secs`; server/signers absent.
- **Invariant:** Permissionless timeout opens exit mode; anchor not required to exit.
- **On-chain:** `open_exit_mode(0)` checks `now_ts >= head.closed_at + exit_delay_secs`; exit uses latest root.
- **Off-chain:** Proof/leaf data availability (L5).
- **Expected result:** Mode 0 succeeds; valid exit claims succeed against latest root.
- **Residual risk:** Data availability; post-anchor depositors and reserved stakes limitations (L3/L4); old root may omit ledger credits after last anchor.
- **Required tests:** T-MODE0-THRESHOLD, T-MODE0-BEFORE-DELAY, T-EXIT-STALE, T-EPOCH-STOPPED.

### 3.21 AccountState differs from latest committed snapshot
- **Scenario:** State `seq` newer or older than the leaf `seq`, or equal `seq` with different balance/reserved.
- **Invariant:** I8: no transition decreases `Paid + state.balance`; stale leaf never lowers state; equal seq must match snapshot; fresh leaf must not underpay.
- **On-chain:** `leaf_seq > state.seq` -> payout `leaf_available` (require `>= state.available`), new `(leaf_seq, 0)`; equal -> require `leaf_available == state.available` and `leaf_reserved == state.reserved`; stale -> payout `state.available`, new `(state.seq, 0)`; payout 0 fails.
- **Off-chain:** Journal reconciliation explains deltas; verifier checks next leaf.
- **Expected result:** Deterministic payout; no under/over payment for honest data; equal-seq mismatch fails E40.
- **Residual risk:** Malformed fresh leaf lower than state is rejected by added hardening; duplicate-leaf double pay remains (3.8).
- **Required tests:** T-STALE-LEAF, T-EQUAL-SEQ-MISMATCH, T-FRESH-LEAF-UNDERPAY, T-OLD-LEAF-AFTER-TRANSITIONS, T-ALREADY-PAID-ZERO.

### 3.22 Available and reserved balances exist simultaneously
- **Scenario:** Wallet has `available > 0` and `reserved > 0` at exit.
- **Invariant:** Exit only releases free balance; locked stake remains backing its match; total accounting conserved.
- **On-chain:** Exit zeroes `available`, preserves `reserved`, keeps/raises `seq` to max; settlement later `reserved -= stake`, credits `available`, `seq += 1`.
- **Off-chain:** Match settlement receipt must still be produced; verifier checks `available + reserved` liability.
- **Expected result:** Exit payout = available; state `(seq', 0, reserved)`; no double pay.
- **Residual risk:** If settlement never happens, `reserved` is stuck; no refund instruction.
- **Required tests:** T-RESERVED-PRESERVED, T-ACTIVE-MATCH, T-SETTLE-AFTER-EXIT, T-DOUBLE-PAY-INVARIANTS.

## 4. Complete exit state machine

### 4.1 States

Global flags and state:

- `paused` in `Config`: `false` (OPEN) or `true` (PAUSED).
- `exit_mode` in `Config`: `false` (NORMAL) or `true` (EXIT_OPEN). One-way; no
  instruction sets it back to `false`.
- `epoch_head.epoch`: `0` (no anchor) or `n > 0`, with `liability_root`,
  `leaf_count`, `total_liabilities`, `event_log_head`, `closed_at`, `slot`.
- Per-wallet `AccountState`: absent (equivalent to `seq=0, available=0,
  reserved=0`), or existing with freeze kind 0/1/2 and computed
  `frozen = (freeze_kind==1 && now_ts < frozen_until) || (freeze_kind==2 &&
  (order_end==0 || now_ts < order_end))`.
- Exit claim state per wallet: no exit claim yet, or one or more used claim
  PDAs `["claim", 2, leaf_hash, wallet]`.

A wallet is **exit-eligible** only when all hold: `config.exit_mode == true`;
`epoch_head.epoch > 0`; the wallet is a transaction signer; the wallet is not
`frozen`; `leaf_count > 0`; the supplied proof verifies against the latest
epoch root; computed payout > 0; and the claim PDA is unused.

No transition exists other than those listed in 4.3. Any instruction in a
state not listed is rejected with no state change.

### 4.2 Exit activation parameters

- `exit_opened_at = Clock::unix_timestamp` (i64 Unix seconds).
- `exit_opened_slot = Clock::slot` (u64).
- `exit_opened_by`: mode 0 = caller signer; mode 1 = configured guardian;
  mode 2 = the first distinct admin signer in deterministic account order
  (caller if caller is an admin, then remaining accounts in order).
- Timeout condition (mode 0): `now_ts >= epoch_head.closed_at +
  config.exit_delay_secs`. Compute with checked arithmetic: widen both to
  `i128`, add; if the sum is out of `i64` range or `delay` is negative, fail
  E43/InvalidParameter (E08) rather than wrapping. Equality is allowed.
  `closed_at` is set at `initialize` (epoch 0) and at each anchor, so the
  timeout also works if no epoch was ever anchored.
- Exit delay value: configured at init in `1..=2_592_000`; changing it via a
  future admin action must preserve a positive value and must not shorten an
  already-open exit or close exit mode.

### 4.3 Deterministic transitions

Existing transitions (for completeness; behavior unchanged by this design):

| ID | Transition | Actor / signatures and threshold | Preconditions | State changes | Asset movement | Failure conditions | Events | Replay protection |
|---|---|---|---|---|---|---|---|---|
| T0 | `initialize` | Bootstrap authority signer = ProgramData upgrade authority; payer signer | Program/ProgramData valid; roles distinct/non-zero/disjoint; domain non-zero; exit delay range; timelock >= 604800; mint decimals 6; config/epoch head PDAs absent | Creates Config v2, EpochHead (epoch 0, EMPTY_ROOT, zero counts, zero event head, clock fields), vault authority, vault | None (rent only) | All init errors; no partial accounts | None specified | Anchor `init` fails if already initialized |
| T1 | `deposit(w, amount)` | Wallet signer | Not paused; amount > 0; mint/vault/source/token program valid | `available += amount`; `reserved` unchanged; `seq += 1`; creates state if absent | USDC from wallet source to vault | E15, E16, E09-E12, E22, E66, E67 | `DepositEvent` | `seq` increment; atomic transfer rollback |
| T2 | `reserve_match(match, s)` | Both player wallets sign; payer signer | Not paused; exit_mode false; match_id non-zero; stake in valid tier (spec; code currently only >0); players distinct/non-zero; both state exist; available >= s; **no freeze check** (spec; code currently checks) | Both players `available -= s`, `reserved += s`, `seq += 1`; creates open MatchEscrow | None | E15, E73, E08, E16, E72, E03, E46, E45 (code only; must be removed per C4), E21, E22 | `MatchReserved` | Escrow PDA creation; `seq` increment; state prev implicit |
| T3 | `settle_match(match)` | 2 distinct detached signers from one active 3-key set | Escrow exists and open; identity matches; receipt valid/unexpired; reserved >= stake for both; **no freeze check; no pause/exit check**; economics per spec (code missing C6) | Both `reserved -= stake`, credits to `available` per result, `seq += 1`; FeeLiability += computed fee; escrow terminal | None | E69, E05, E26, E70, E72, E21, E22, E74/E75 (spec; code missing), E45 (code only; must be removed per C4) | `MatchSettled` | Escrow status 0->1; prev-state checks; duplicate fails E72 |
| T4 | `withdraw(w)` kind=1 | Wallet signer + 2 detached signers from one active set | Receipt valid (version, mint, expiry, structural); wallet is payee; claim `[claim,1,id,w]` unused; state prev matches; not frozen; amount = prev_bal-new_bal > 0; no pause check; no max cap | Creates claim, writes state `(new_seq, new_available, reserved unchanged)`, pays ATA | USDC vault -> wallet ATA | E69, E05, E24-E30, E17-E22, E45, E12, E66 | `WithdrawEvent` | Claim PDA; prev-state check; seq increases |
| T5 | `anchor_epoch` | 2 detached signers from one active set; payer signer | Epoch = head+1; prev_epoch/root match; PDA empty/creatable prefund-safe; leaf rules; exact message; no pause/exit/freeze check | Creates immutable EpochRecord; overwrites EpochHead fields | None (rent from payer) | E69, E05, E32, E33, E35, E36, E22, E66 | `EpochAnchored` | Strictly increasing epoch; epoch PDA unique; replay fails E32 |
| T6 | `pause` | Guardian OR >=3 distinct current admins (remaining signer accounts) | Config roles configured | `paused = true` | None | E04 | `Paused` | Idempotent |
| T7 | `unpause` | >=3 distinct current admins | Role keys configured | `paused = false` | None | E04 | `Unpaused` | Idempotent |
| T8 | `freeze` R1-R4 | One active signer (first); renewal 2 signers, one non-applicant | Evidence hash non-zero and unused; duration 1..72h; no active R5; no active risk hold; renewal needs expired prior, open dispute PDA, 2 signers, 144h cap | Writes active risk freeze fields and counters; evidence PDA created | None | E47-E55, E04, E05, E22, E66 | `FreezeEvent` | Evidence PDA; counters; dispute PDA; expiry |
| T9 | `freeze` R5 | One active signer OR guardian | Evidence non-zero/unused; non-zero market/basis hashes; order_end 0 or > now; cannot shorten active R5 | Writes R5 fields; ends active risk hold early; evidence PDA | None | E47-E55 | `FreezeEvent` | Evidence PDA; no-shorten rule |
| T10 | `release_risk` / `release_r5_auto` / `release_r5_document` | Per 7.10: one different signer; permissionless at order end; 2 signers (one non-applicant) + legal reviewer | Matching hold kind and release rule; lift doc non-zero and != basis | Clears active freeze fields; time accounting rules | None | E58, E59, E56, E57, E04 | `ReleaseEvent` | State/role checks |
| T11 | `open_dispute` / `close_dispute` | Wallet signer for own dispute | Non-zero unique ID; open/closed transition | Creates/updates dispute marker | None | E60, E61, E04 | `DisputeOpened`/`DisputeClosed` | Unique PDA; closed cannot reopen |
| T12 | Admin schedule/execute/cancel, rotation | 3 distinct current admins; timelock for execute | Single pending action; hash/action match; ETA reached; whitelist action types; role disjointness | Pending fields; whitelisted config/role updates; rotation sets previous overlap | None | E06, E63, E64, E62, E65, E08, E07 | `Admin*` | Pending hash; timelock; single-pending |

New exit transitions:

| ID | Transition | Actor / signatures and threshold | Preconditions | State changes | Asset movement | Failure conditions | Events | Replay protection |
|---|---|---|---|---|---|---|---|---|
| E-A0 | `open_exit_mode(0)` timeout | Caller signer; no role, no threshold | `config.exit_mode == false`; `now_ts >= epoch_head.closed_at + exit_delay_secs` (checked, equality allowed) | `exit_mode = true`; opened_at/slot/by = clock / caller | None | E44 if already open; E43 if delay not met; E22/E08 on arithmetic | `ExitModeOpened { mode:0, opened_at, opened_slot, opened_by }` | `exit_mode == false`; no close instruction |
| E-A1 | `open_exit_mode(1)` guardian | Configured guardian must be a signer account (caller or remaining) | `config.exit_mode == false`; guardian signer present and equals `config.guardian` | `exit_mode = true`; opened_by = guardian; clock fields | None | E44; E04 if not guardian | `ExitModeOpened { mode:1, ... }` | Same |
| E-A2 | `open_exit_mode(2)` admins | Caller signer + at least 3 distinct current admin signers in caller/remaining accounts | `config.exit_mode == false`; count distinct admin signers >= 3 (duplicates count once; non-admins ignored; guardian/signers/legal reviewer ignored) | `exit_mode = true`; opened_by = first distinct admin in account order; clock fields | None | E44; E04 if fewer than 3 distinct admins | `ExitModeOpened { mode:2, ... }` | Same |
| E-C | `exit` claim | Wallet signer; payer signer (may equal wallet); no receipt, no signer threshold, no admin/guardian | Check order exactly as 4.4 below: config version; exit_mode true; wallet signer; epoch head/record latest and fields equal; epoch > 0; leaf epoch == head epoch; leaf hash v3 recompute; proof <=24 and valid against root; leaf_count > 0; state load/owner/version/wallet; not frozen; claim PDA empty; payout rule and guards; payout > 0; destination ATA/mint/vault/token program valid | Creates claim `[claim,2,leaf,wallet]` with `{kind:2,id:leaf,payee:wallet,amount:payout,new_seq,new_balance:0,source_epoch:epoch,slot:now_slot}`; creates/writes AccountState: `seq = max(leaf_seq, state.seq)`, `available = 0`, `reserved` unchanged, freeze fields preserved | USDC vault -> wallet ATA for `payout` | E42, E04, E34, E33, E37, E38, E40, E41, E45, E30, E02, E09-E12, E66, E22 | `ExitEvent { wallet, epoch, leaf, payout, new_seq, new_available:0, reserved, slot, ts }` | Claim PDA; state `seq`/available zeroing; latest epoch; leaf binds domain/program/epoch; no close |
| T-EXIT-SETTLE | `settle_match` while exit mode open (existing T3) | Same as T3 | Same as T3; exit mode is not a precondition failure | Same as T3: reduces `reserved`, credits `available`, `seq += 1` | None | Same as T3 | `MatchSettled` | Same as T3 |
| T-EXIT-WITHDRAW | `withdraw` while exit mode open (existing T4) | Same as T4 | Same as T4; exit mode is not a precondition failure | Same as T4 | USDC payout | Same as T4 | `WithdrawEvent` | Same as T4 |
| T-EXIT-DEPOSIT | `deposit` while exit mode open (existing T1) | Wallet signer | Not paused only (exit mode does not block deposit per locked scope) | Same as T1 | Deposit into vault | Same as T1 | `DepositEvent` | Same as T1 |
| T-EXIT-ANCHOR | `anchor_epoch` while exit mode open (existing T5) | Same as T5 | Same as T5; exit mode does not block | Head advances; exit then uses the new latest root | None | Same as T5 | `EpochAnchored` | Same as T5 |
| T-EXIT-PAUSE | `pause`/`unpause` while exit mode open (T6/T7) | Same | Same | Flag changes; exit unaffected | None | Same | Same | Same |
| T-EXIT-FREEZE | `freeze`/`release` while exit mode open (T8-T10) | Same | Same | Freeze fields change; exit for that wallet blocked/unblocked | None | Same | Same | Same |
| T-EXIT-COMPLETE | Completion (no instruction) | None | A wallet is complete when `available == 0` and `reserved == 0` and no claim remains | None | None | Not an on-chain transition | None | No global completion flag |
| T-EXIT-DEACTIVATE | Deactivation / close / reopen | **None in v1** | Not allowed | None | None | No instruction exists; no failure code needed unless a future version adds one | None | One-way (I14) |

### 4.4 Exact `exit` check order and guards

The order is part of the specification so error codes are deterministic:

1. `config.version == 2`, owner is program, PDA `["config"]`.
2. `config.exit_mode == true`; else `ExitModeInactive` (E42).
3. `wallet.is_signer`; else `Unauthorized`/`WalletMustSign` (E04).
4. `epoch_head` account is program-owned, `version == 1`, PDA `["epoch_head"]`,
   bump matches.
5. `epoch_head.epoch > 0`; else `EpochNotLatest` (E34).
6. `epoch_record` account is the canonical PDA `["epoch", hop.epoch_le]`,
   program-owned, `version == 1`, bump matches.
7. Every committed field of `epoch_record` equals `epoch_head`: `epoch`,
   `liability_root`, `leaf_count`, `total_liabilities`, `event_log_head`,
   `closed_at`, `slot`; else `EpochHeadMismatch` (E33).
8. `leaf_epoch == epoch_head.epoch`; else `EpochNotLatest` (E34).
9. Compute `total = leaf_available.checked_add(leaf_reserved)`; overflow
   fails `MathOverflow` (E22). Recompute the v3 leaf hash with
   `program_id = crate::ID`, `domain = config.domain`, `wallet`, fields.
10. `proof_len <= 24`; else `ProofTooDeep` (E38). Unused bits of `side_bits`
    at or above `proof_len` must be zero; else `ProofInvalid` (E37).
11. Verify proof to `epoch_record.liability_root`; else `ProofInvalid` (E37).
    `leaf_count == 0` is rejected with `EpochNotLatest` (E34) (an empty tree
    cannot contain a leaf).
12. Load `account_state` PDA `["account", wallet]`: if absent, use
    `(seq=0, available=0, reserved=0, freeze fields zero)`; if present, check
    owner is program, `version == 2`, `wallet == wallet`; else `InvalidPda`
    (E03) / `BadVersion` (E01) / `WalletMismatch` (E67).
13. Active freeze check with current `now_ts`; active hold fails `Frozen`
    (E45).
14. Derive claim PDA `["claim", &[2u8], leaf_hash, wallet]`; require its
    account is empty (owner system/zero data, or uncreated). If it already
    exists fail `ClaimExists` (E30) **before** computing payout. This
    implements T2 replay expectation and resolves C3.
15. Payout rule on `available` only:
    - `leaf_seq > S.seq`: require `leaf_available >= S.available` (added
      hardening, C2/I8); else `LeafStateMismatch` (E40). `payout =
      leaf_available`; `new_seq = leaf_seq`.
    - `leaf_seq == S.seq`: require `leaf_available == S.available` and
      `leaf_reserved == S.reserved`; else `LeafStateMismatch` (E40).
      `payout = leaf_available`; `new_seq = S.seq`.
    - `leaf_seq < S.seq`: `payout = S.available`; `new_seq = S.seq`. Leaf
      fields for amount are ignored for payout (stale leaf never lowers the
      on-chain balance); proof must still verify against the latest root.
    - `payout == 0` fails `PayoutZero` (E41).
16. Validate vault, vault authority, mint, token program, destination ATA of
    `wallet` (same checks as `withdraw`; E09-E12, E03).
17. Create claim PDA prefund-safe (allow system-owned zero-data prefunded
    account; top up rent if needed, allocate, assign); write Claim with
    `source_epoch = epoch_head.epoch`, `new_balance = 0`.
18. Create AccountState if absent (prefund-safe), then write:
    `seq = new_seq`, `available = 0`, `reserved` unchanged, all freeze and
    risk fields preserved, wallet/version unchanged.
19. `transfer_checked` `payout` from vault to destination ATA.
20. Emit `ExitEvent` after successful transfer.

Any failure in steps 1-20 aborts the instruction; all writes, claim/state
creations and transfers revert. A failed exit never consumes a claim.

### 4.5 Exit states and recovery

- `NORMAL` (`exit_mode=false`): normal operations. `reserve_match` allowed if
  not paused. No `exit` claim allowed (E42).
- `EXIT_OPEN` (`exit_mode=true`): reached only by E-A0/E-A1/E-A2. `exit`
  allowed; `reserve_match` fails E73; deposit (unless paused), withdraw,
  settle, anchor, pause/unpause, freeze/release continue by their rules.
- There is **no** `EXIT_CLOSED` state and no transition back to `NORMAL` in
  v1. "Recovery" means continuing normal payment and settlement paths while
  exit mode stays open; it does not close exit mode.
- `open_exit_mode` when already open always fails E44; repeated activation is
  not idempotent (unlike `pause`).
- Completion of an individual wallet is observable on-chain (`available == 0`,
  `reserved == 0`). System-wide completion has no on-chain flag; it is an
  operational determination when all committed liabilities are paid and
  solvency is verified. Exit mode remains open after completion.

## 5. Canonical liability model

### 5.1 Requirements

A liability leaf must bind: version, domain separator, program ID, user
public key, account identity, `available`, `reserved`, `total_liability`,
`seq` and epoch/snapshot version. `AccountState` identity is the PDA
`["account", wallet]`, which is uniquely determined by wallet and program ID;
including wallet/program ID in the hash binds it. `total_liability` is the
checked sum `available + reserved` (u64, micro-USDC) and is included
explicitly so independent verifiers and aggregators use one canonical total.

### 5.2 Alternatives compared

| Option | Fields | Security reasoning | Decision |
|---|---|---|---|
| v2 as specified | `"pulsar-liability-v2" || pubkey || balance_u64_le || seq_u64_le` | Simple, but does not bind program ID or domain (cross-program/deployment proof reuse if same wallet/balance/seq appears), no reserved field, ambiguous meaning of balance, no epoch binding | Reject |
| v2 with `balance = available + reserved` | Same 2 fields, total only | Leaves `available`/`reserved` indistinguishable; exit cannot know how much free balance vs locked stake; allows reserved-stake payout ambiguity | Reject |
| v3 explicit components | Prefix v3, version implicit in prefix, program ID, domain, wallet, available, reserved, total, seq, epoch | Binds deployment, program, user, full state and snapshot; supports proof-path hardening; redundant total catches malformed encoding; 155-byte preimage fits transaction limits | **Select** |
| v3 with Merkle-sum internal nodes | Adds sums to node hashes | Helps verifier compute sum, but does not prove completeness; changes node hash semantics and on-chain verification; no on-chain rollout | Reject for v1 (keep simple node hash; sum recomputed off-chain from leaf set) |

### 5.3 Canonical leaf v3

Exact preimage (all integers little-endian, fixed width, no padding, no NUL):

| Offset | Field | Width (bytes) | Rule |
|---|---|---|---|
| 0 | `LEAF_PREFIX` | 19 | ASCII `"pulsar-liability-v3"` |
| 19 | `program_id` | 32 | Current program ID (`crate::ID`), raw bytes |
| 51 | `domain` | 32 | `config.domain` |
| 83 | `wallet` | 32 | Wallet public key raw bytes (AccountState PDA seed) |
| 115 | `available` | 8 | u64 LE, micro-USDC |
| 123 | `reserved` | 8 | u64 LE, micro-USDC |
| 131 | `total_liability` | 8 | u64 LE, must equal checked `available + reserved` |
| 139 | `seq` | 8 | u64 LE, AccountState sequence snapshot |
| 147 | `epoch` | 8 | u64 LE, epoch number of the snapshot |
| 155 | end | | Total preimage length 155 bytes |

`leaf_hash = SHA-256(preimage)` (32 bytes). Construction fails if
`available + reserved` overflows u64 or if `epoch == 0` (epoch 0 has no
leaves; empty tree only). A leaf with `total_liability > 0` must have
`seq > 0` (Contract Spec 4.4). A leaf with `total_liability == 0` is not
published in the canonical set (locked "balance > 0" rule); the verifier
checks absent wallets separately.

Leaf set membership rule: one leaf per wallet with `total_liability > 0`
(`available + reserved > 0`) at the epoch snapshot; sorted by `wallet` bytes
ascending; strictly ascending (no duplicate wallet); count = `leaf_count`;
sum of `total_liability` = `total_liabilities`.

Adoption requirement: SETTLEMENT-SPEC 6.1 and SOLANA-CONTRACT-SPEC 4.8 must
be amended from `pulsar-liability-v2` to `pulsar-liability-v3` with the field
list above. Legacy v2 roots must never be accepted by the new exit
instruction; exit is implemented only after this amendment is approved and
deployed with the new version. No production root exists today.

## 6. Merkle specification

### 6.1 Hash functions and domains

- Hash: SHA-256, 32-byte digest.
- `LEAF_PREFIX = b"pulsar-liability-v3"` (19 bytes).
- `NODE_PREFIX = b"pulsar-node-v1"` (14 bytes).
- `EMPTY_PREFIX = b"pulsar-empty-v1"` (15 bytes).
- `EMPTY_ROOT = SHA-256(b"pulsar-empty-v1")` =
  `0f81d6a33ff49ab50e4fce89e3e07959c28876411db850396b581f444ff6e61b`.
  This matches the existing `EMPTY_ROOT` constant.
- `leaf_hash` = SHA-256(155-byte preimage in 5.3).
- `node_hash(left, right)` = SHA-256(`b"pulsar-node-v1" || left[32] ||
  right[32]`), 78-byte preimage. Left/right order is positional, never
  sorted by hash.

Domain separation: distinct prefixes for leaf, node and empty root prevent
type confusion and second-preimage tricks across tree roles. Program ID and
config domain inside the leaf prevent replay across programs and deployments.

### 6.2 Tree construction

Input: canonical leaf list sorted by `wallet` bytes ascending, strictly
ascending, length `n` (`1 <= n <= 2^24`). Leaf hashes are `L[0..n]` in that
order (positions are by wallet order, not by leaf hash value).

```
level = [leaf_hash(i) for i in 0..n]
while level.len() > 1:
    next = []
    for i in 0, 2, 4, ...:
        if i + 1 < level.len():
            next.push(node_hash(level[i], level[i+1]))
        else:
            next.push(level[i])          # odd node promoted unchanged
    level = next
root = level[0]
```

Odd node is promoted unchanged and never duplicated. Empty tree (`n = 0`)
root is `EMPTY_ROOT`; `leaf_count = 0` and `total_liabilities = 0`.

Sorting by wallet pubkey (not leaf hash) is selected because it makes
non-inclusion proofs a compact adjacent-leaf bracket (Settlement 6.3) and
makes duplicate detection a simple strictly-ascending check. Sorting by leaf
hash would randomize positions and make non-inclusion require the full set.

### 6.3 Inclusion proof format

Instruction data for `exit` (little-endian):

| Field | Type | Rule |
|---|---|---|
| `leaf_available` | u64 | Available balance asserted |
| `leaf_reserved` | u64 | Reserved balance asserted |
| `leaf_seq` | u64 | Sequence asserted |
| `leaf_epoch` | u64 | Must equal `epoch_head.epoch` |
| `proof_len` | u8 | 0..=24 |
| `siblings` | `[u8; 32 * proof_len]` | Bottom-up order |
| `side_bits` | u32 | Bit `i` = 0 if current node is left child, 1 if right child; bits `>= proof_len` must be 0 |

`leaf_total` is not passed separately; it is computed as checked
`leaf_available + leaf_reserved`.

Verification:

```
current = leaf_hash_v3(program_id, domain, wallet, leaf_available,
                       leaf_reserved, leaf_total, leaf_seq, leaf_epoch)
for i in 0..proof_len:
    s = siblings[i]
    if (side_bits >> i) & 1 == 0:
        current = node_hash(current, s)
    else:
        current = node_hash(s, current)
require current == epoch_record.liability_root
```

`proof_len` must be <= `MAX_PROOF_DEPTH` (24). Odd promoted nodes produce no
step at that level; proof length equals the number of pair-merge levels
actually traversed from the leaf to the root. A tree of at most `2^24` leaves
has height at most 24, so every honest proof fits. No leaf index is passed;
the position is fully determined by `side_bits`. Malleability is limited to
finding SHA-256 collisions; extra/unused side bits and depth >24 are rejected.

Non-inclusion is not used on-chain by `exit`; it is a verifier/dispute
primitive: using sorted wallet order, prove absence by adjacent leaves
bracketing the wallet with two Merkle paths (or the boundary case), as
Settlement 6.3 requires.

## 7. Completeness and solvency model

### 7.1 What the root proves and does not prove

A valid inclusion proof proves only that one leaf hash is under
`epoch_record.liability_root`. A signed root + `total_liabilities` proves
only that two threshold signers committed to those values. Neither proves
that every liability is present, that no wallet is duplicated, that the sum
is correct, that the ledger events sum to the leaves, or that the vault can
pay. Those are verification obligations, not on-chain properties.

### 7.2 Mandatory per-epoch publication and artifacts

For every anchored epoch E, publish before the next epoch closes (and retain
permanently):

1. Full canonical leaf set (all leaves with `total_liability > 0`, in
   canonical binary encoding: sorted by wallet, 32-byte wallet + fields
   needed to rebuild v3 leaf preimage), content-addressed by its SHA-256.
2. `liability_root`, `leaf_count`, `total_liabilities`, `event_log_head`,
   `epoch`, `prev_root`, `slot`, `closed_at` from the on-chain record.
3. Per-wallet inclusion proof (and non-inclusion proof when absent) for
   every wallet with a known interest, downloadable without a server account.
4. The ledger event journal/hash chain from genesis to `event_log_head`, or
   enough chained entries to verify it, with signed receipt and match
   artifacts needed to reconstruct balances.
5. A copy of the open-source verifier (same hash function and rules as
   this section) that runs offline from artifacts 1-4 plus on-chain reads.
6. Publication through at least two independent publishers/copies (for
   example app endpoint, content-addressed mirror, public repository/archival
   endpoint). Multiple publishers improve availability only; they are not
   independent truth sources if they copy the same signed data. Cross-check
   that all copies have the same content hash.

The on-chain state registry is the program's `AccountState` PDAs and the
event logs (`DepositEvent`, `WithdrawEvent`, `MatchReserved`,
`MatchSettled`, `EpochAnchored`, future `ExitEvent`), plus `MatchEscrow` and
`FeeLiability` PDAs. Any indexer may reconstruct it with `getProgramAccounts`
and transaction history.

### 7.3 Independent verification algorithm

For epoch E with only public data:

1. Read `EpochHead` and `EpochRecord(E)` on chain; verify record PDA,
   owner/version and every field equals the head; verify `prev_root` chains to
   E-1 (or `EMPTY_ROOT` for E=1) and epoch numbers are consecutive from 1.
2. Download leaf-set artifact; verify its content hash; check strict
   ascending wallet order (no duplicate wallet), `leaf_count == number of
   leaves`, `leaf_count <= 2^24`.
3. Recompute every v3 leaf hash and the tree root with Section 6; compare
   root with record/head. Recompute `sum(total_liability)` and compare with
   `total_liabilities`. Any mismatch is a finding.
4. Read the vault USDC token account balance at E's `slot` (or the closest
   banked slot; if unavailable, fail closed for solvency claims and record the
   gap). Read `FeeLiability.total` (0 if PDA absent).
5. Solvency: require
   `total_liabilities + FeeLiability.total <= vault_balance`, and separately
   `total_liabilities <= vault_balance`. Surplus =
   `vault_balance - total_liabilities - FeeLiability.total` must be >= 0.
   (Settlement 6.5 states `total_liabilities <= vault_balance`; including
   `FeeLiability.total` is the stricter canonical solvency rule proposed
   here because fees remain in the vault as an accounted liability.)
6. Completeness against the on-chain registry:
   - Enumerate wallets with `available + reserved > 0` from `AccountState`
     PDAs/events at the snapshot; each must have a leaf with matching
     available/reserved/seq/epoch; or a journal-documented transition after
     the anchor that explains the difference.
   - Enumerate all wallets that ever deposited (deposit events/transactions);
     for each wallet absent from the leaf set, require on-chain evidence of
     zero liability (state absent or `available + reserved == 0`, with
     withdrawal/exit/settlement history) or a non-inclusion proof plus a
     recorded finding. Absence without zero-liability evidence is an omitted
     liability finding.
   - Verify `sum(FeeLiability)` equals sum of computed fees from settlement
     history/stakes; verify `FeeLiability.total` has no unexplained increase.
   - Verify event-log hash chain to `event_log_head` and ledger entries
     against match/receipt artifacts; report any break.
7. For a specific wallet: verify inclusion proof against root and compare
   leaf fields with the on-chain state at the anchor slot and with the
   user's receipts. If a wallet has no leaf but has deposited and has not
   proven zero, report missing liability. If two leaves have the same wallet,
   fail verification (duplicate finding).
8. If any check fails: open dispute with the artifacts; publish finding.
   Solvency failure or missing/duplicate liability requires operational stop
   (pause new deposits/reservations, guardian escalation, no new matches).

### 7.4 Approaches compared

| Approach | What it can prove | Trust assumptions / attack surface | Decision |
|---|---|---|---|
| Public sorted liability leaf set + root + sum | Root/sum reproducibility; membership for each wallet; duplicate/missing detection with deposit registry | Requires data availability and an independent verifier; leaf set can be withheld or incomplete; duplicate leaves must be checked; publisher could serve different copies (content hash detects) | **Required** |
| Merkle-sum tree | Same as Merkle tree plus per-node sums; root can commit internal sums | Does not prove completeness; adds node-hash complexity and on-chain proof cost; still needs full leaf set for missing/duplicate checks | Rejected for v1; sum recomputed from leaves |
| Signed aggregate totals (by signers) | Attests a total; equals `total_liabilities` if same signers | Only as honest as 2-of-3 signers; omits users silently; cannot prove inclusion; no completeness | Not sufficient alone |
| On-chain aggregate commitment (`EpochHead.total_liabilities`) | Tamper-evident commitment bound to root; total cannot change after anchor | Signers can commit a wrong total; no on-chain sum check; does not prove completeness | Used as commitment, not proof |
| Independent transcript reconstruction | Can reconstruct match results/payouts from signed moves/action logs | Needs action-log checkpoints and transcripts; does not cover all wallets or non-match transfers | Required for dispute/match correctness, not completeness |
| Multiple independent data publishers | Availability/redundancy for leaf sets/proofs | All copies may share the same wrong source; not independent truth without diversity and cross-check | Required for availability, not truth |

### 7.5 Insolvency behavior

The program does not check solvency at anchor or exit. A root may be anchored
while insolvent; an exit transfer then fails at `transfer_checked` (E66) and
rolls back. Off-chain verification must detect the gap and trigger the Section
11 failure conditions (stop new deposits/reservations, public notice,
incident log). Existing shortfall stays unless operator reserve/dispute
resolution supplies funds. `FeeLiability` is not decreased in v1 (no sweep).

## 8. Stale epoch and active-match handling

Let E be the latest anchored epoch and S the current on-chain AccountState
(`seq`, `available`, `reserved`).

| Situation after E | On-chain state effect | Relation to leaf | Exit result under this spec | Notes / limitation |
|---|---|---|---|---|
| User deposits after E | `available += d`, `seq += 1`, `reserved` unchanged | New wallet may have no leaf; existing wallet has leaf with older seq | New wallet with no leaf: proof cannot be built for latest root -> E37 (deterministic failure). Existing wallet: stale branch pays `S.available` (includes deposit) if wallet was in latest leaf and proof verifies; if wallet absent, E37 | Post-last-anchor new depositors depend on next anchor or normal withdrawal (L3). Journal does not add a leaf to an already anchored root. |
| User withdraws after E | `available -= W`, `seq += 1` | Leaf older/stale | Stale branch pays `S.available`; if fully withdrawn, S.available = 0 -> E41; no double pay | Total paid equals pre-existing balance: W + S.available |
| Match reserved after E | both `available -= s`, `reserved += s`, `seq += 1` | Leaf older | Stale branch pays remaining `S.available`; `reserved` unchanged; open escrow remains | User cannot exit locked stake; settlement later frees it |
| Match settled after E | `reserved -= s`, winner/draw creds to `available`, `seq += 1` | Leaf older | Stale branch pays `S.available` (includes credited winnings) | No double pay; settlement remains canonical |
| Match remains unsettled when exit mode opens | `reserved > 0`, escrow status 0 | Leaf may or may not include reserved in leaf total, but exit does not pay reserved | Exit pays `available` only; escrow stays open; `settle_match` can still run (no exit-mode check) | If no signer receipt ever arrives, reserved is stuck (L4). No permissionless cancel in v1. |
| Refund pending (draw/unsettled) | `reserved` holds stake; no credit yet | Not in `available` | Exit does not pay reserved; refund requires `settle_match` (needs 2 signers) | Same L4 limitation |
| Player frozen | Freeze fields active; `available`/`reserved`/`seq` unchanged | Leaf can still verify | Active freeze -> E45; no claim/state/transfer. After R1-R4 expiry exit succeeds without release; R5 blocks until `order_end` or lift document | R5 can block exit indefinitely (L7) |
| Latest epoch incomplete or disputed | On-chain head/record still latest; freeze/pause may be set | Leaf set/off-chain data may be disputed | On-chain exit uses latest head/record; a dispute does not block exit unless a target freeze is active; an incomplete/invalid leaf set is an off-chain verifier finding | No on-chain notion of "disputed epoch"; public findings and freeze/pause are the controls |
| Epoch anchors stopped | Head/root stay at E | Same as above | Mode 0 opens after delay; exit uses E | Proof data availability (L5) |

### 8.1 Last committed epoch plus post-epoch journal: sufficiency

The on-chain AccountState and instruction/event history are the authoritative
post-epoch journal for applied on-chain changes (deposits, reserves,
settlements, withdrawals, exits). The off-chain ledger journal is needed to
explain fresh credits and to verify completeness and event-log continuity.
The on-chain exit instruction can verify only:

- the latest root membership (for a leaf),
- current on-chain state fields,
- the 8.6-style relation between `leaf_seq` and `state.seq`.

It cannot verify that an off-chain journal is complete. Therefore:

- A wallet with a valid latest-root leaf can always rely on on-chain state
  for stale-branch payout without server help, provided it has the proof.
- A wallet with no leaf in the latest root cannot exit, even if its
  `AccountState.available > 0`; this is the deterministic failure behavior.
- If journal completeness cannot be proven (missing leaf set, missing event
  chain, unexplained state deltas), the system must fail closed for
  verification claims: report a finding, flag affected wallets, pause new
  deposits/reservations, and not assert solvency. Exit-mode claims that do
  not depend on the unproven data (stale state payouts with a valid latest
  root proof) still execute by the locked rule. No on-chain mechanism can
  restore an omitted leaf; the next signed anchor that includes it can.
- **Explicit non-implementation of a state-only fallback:** this spec does
  not add a proof-free exit path. A state-only path would let a post-anchor
  depositor exit, but combining it with the fresh-leaf rule creates a
  double-payment path: a proof-free payout can consume `state.available`
  while an already-anchored newer leaf still includes that balance and
  passes `leaf_seq > state.seq` on a later claim. Preventing that needs an
  on-chain per-epoch paid marker or a claim-shape change not present in the
  locked account layouts. This is recorded as unresolved decision U9, not
  silently implemented.

## 9. Authorization and governance matrix

Locked rules preserved: financial authorization = 2 distinct signers from
one active 3-key set (current set, or previous set while
`now_ts < previous_valid_until_ts`; mixed sets rejected; duplicate keys never
count); previous signer overlap 24 hours; admin governance 3-of-5; pause =
Guardian OR 3-of-5 admins; unpause = 3-of-5 admins; immutable security
constants (72h per R1-R4 hold, 144h ranking cap, 30-day window, 60s receipt
tolerance, 24h overlap, 7-day admin timelock, 3600s exit delay) are not
weakened.

| Action | Required authorization | Not allowed to authorize | Notes |
|---|---|---|---|
| `open_exit_mode(0)` timeout | Any transaction signer (caller); no role, no threshold, no receipt | No privileged role needed; guardian/admin cannot bypass the delay except by modes 1/2 | Permissionless trigger; `exit_opened_by = caller` |
| `open_exit_mode(1)` guardian | Configured guardian as signer | Financial signers, admins, legal reviewer, wallet | Early open |
| `open_exit_mode(2)` admins | >=3 distinct current admins as signers (caller + remaining or all remaining); caller signer | Guardian alone, previous admins, financial signers, legal reviewer | `exit_opened_by` = first distinct admin in canonical account order; duplicates count once |
| `exit` claim | Wallet signer only; optional separate payer signer | No signer threshold, no admin, no guardian, no legal reviewer, no server | User claim is not an administrative act; admin cannot force a claim for a wallet |
| `anchor_epoch` | 2 detached signers from one active set | Guardian, admins, legal reviewer, wallet | Not blocked by pause/exit/freeze |
| `deposit` | Wallet signer | None | Blocked only by pause |
| `reserve_match` | Both player wallets sign | Signers/admins/guardian cannot reserve for a wallet | Blocked by pause or exit mode; no freeze check per spec |
| `settle_match` | 2 detached signers from one active set | No wallet signature needed; no admin/guardian | Not blocked by pause, exit mode, or freeze per spec |
| `withdraw` kind=1 | Wallet signer + 2 detached signers from one active set | Admin/guardian cannot replace threshold or receipt | Wallet signature prevents third-party forced withdrawal |
| `withdraw` kind=0 legacy | 2 detached signers (wallet signer not required) | Must be production-disabled per C5 | Regression path only |
| `credit` | 2 detached signers from one active set | Admin/guardian | Not implemented as standalone; not blocked by pause/freeze |
| `pause` | Guardian OR 3 distinct current admins | Financial signers, legal reviewer, previous admins | Idempotent |
| `unpause` | 3 distinct current admins | Guardian, financial signers, legal reviewer | Idempotent |
| R1-R4 freeze first | 1 active financial signer | Admin/guardian (guardian only for R5) | Evidence hash, duration <=72h |
| R1-R4 renewal | 2 signers from one active set, one not `last_risk_freeze_by` | Single signer, duplicate | Expired prior hold; open dispute; 144h cap |
| R5 freeze | 1 active financial signer OR guardian | Admin quorum alone | Non-zero market/basis hashes; no shortening |
| R5 lift | 2 signers (one not applicant) + configured legal reviewer | Guardian alone; legal reviewer alone; one signer | Lift doc non-zero and != basis; no single-signer fallback |
| Dispute open/close | Wallet signer for own dispute | Admin/guardian cannot open for a wallet | No fee; no freeze power |
| Admin schedule/execute/cancel/rotate | 3 distinct current admins; timelock for execute | Guardian, signers, legal reviewer | No admin action sets root, epoch, state, claim, freeze or closes exit mode |
| Program upgrade | External upgrade multisig + timelock (not a program instruction) | Program roles cannot enforce timelock internally | Immutable target after audit |
| Exit mode close / reopen normal | **No actor in v1** | Everyone | One-way; future version only |

## 10. Pause, freeze, release and settlement interactions

| Context / instruction | Pause active | Exit mode active | Active freeze on wallet | Open active match | Pending settlement / refund | Governance timelock | Recovery |
|---|---|---|---|---|---|---|---|
| `deposit` | Blocked E15 | Allowed (not blocked by spec) | Allowed (no freeze check) | Allowed (adds available; existing reserved unaffected) | Allowed | Unaffected | Allowed |
| `reserve_match` | Blocked E15 | Blocked E73 | **Spec: allowed; code currently blocks E45 -> fix C4** | Allowed for a new match_id while existing match open | Allowed | Unaffected | Allowed |
| `settle_match` | Allowed | Allowed | **Spec: allowed; code currently blocks E45 -> fix C4** | Closes matching escrow; credits available | Settles pending match/refund | Unaffected | Allowed |
| `withdraw` kind=1 | Allowed | Allowed | Blocked E45 while hold active; allowed after R1-R4 expiry; R5 blocked until end/lift | Allowed from available; reserved untouched | Allowed | Unaffected | Allowed |
| `exit` | Allowed (no pause check) | Allowed if exit_mode true (E42 otherwise) | Blocked E45 while active; R1-R4 auto-clears; R5 needs end/lift | Allowed: pays available only; reserved stays | Allowed: pays available; pending refund needs settle | Unaffected | Allowed |
| `anchor_epoch` | Allowed | Allowed | Allowed | Allowed | Allowed | Unaffected | Allowed |
| `credit` (future) | Allowed | Allowed | Allowed | Allowed | Allowed | Unaffected | Allowed |
| `freeze` / `release` | Allowed | Allowed | Allowed (subject to hold rules) | Allowed | Allowed | Unaffected | Allowed |
| `open_exit_mode` | Allowed | Fails E44 if already open | Allowed | Allowed | Allowed | Unaffected | Allowed |
| `pause` / `unpause` | Allowed/idempotent | Allowed | Allowed | Allowed | Allowed | Unaffected | Allowed |
| Admin execution | Allowed | Allowed | Allowed | Allowed | Allowed | Requires ETA reached | Allowed |
| `open_dispute` / `close_dispute` | Allowed | Allowed | Allowed | Allowed | Allowed | Unaffected | Allowed |

Explicit conflict resolutions:

- **Freeze scope (C4):** The authoritative Settlement 8.4 / Contract 4.4 rule
  is that freeze blocks only `withdraw` and `exit`. Current code's freeze
  checks in `reserve_match` and `settle_match` are defects relative to the
  spec and must be removed in the implementation task. Until removed, a
  frozen player can block match settlement, which conflicts with the exit
  guarantee that settlement continues independently of freeze.
- **Exit vs open match (C1):** Exit pays `available` only. `reserved` is not
  paid and remains required by `settle_match`. This means a player can exit
  free funds and still have a live match; settlement credits the result to
  `available` at a new `seq`, and the player can later withdraw normally or
  exit again under a later latest root (stale branch pays the new available).
  This is not double payment: total paid never exceeds committed available.
- **Pause:** Pause continues to block only deposit and reserve. It does not
  block exit, exit-mode activation, withdraw, settle, anchor, freeze, release
  or admin. Opening exit mode while paused is allowed.
- **R5 legal hold vs exit:** R5 blocks exit until `order_end` (if non-zero)
  or a valid lift document with 2 signers (one non-approver) + legal
  reviewer. An R5 with `order_end == 0` blocks exit until lifted. This is a
  legal override by design; a runbook is required (L7).
- **R1-R4 vs exit:** Auto-expires at `frozen_until`; exit then succeeds
  without any release instruction because freeze is computed from `now_ts`.
- **Settlement while exit mode open:** no exit-mode check; continues. If
  settlement lands after an exit, it credits available and increments seq;
  exit claims in progress serialize on the account state PDA.
- **Admin timelock:** only gates `execute_admin`; it never delays user exit,
  withdrawal or settlement. No admin action can close exit mode or set a
  root.
- **Recovery:** There is no administrative "recovery" instruction in v1 that
  can move funds. Recovery is limited to continuing normal deposit (unless
  paused), settlement, withdrawal, freeze/release and anchor paths.

## 11. Adversarial test matrix

All tests are required for the implementation task; none are run by this
audit. Each test asserts exact post-state, vault balance, claim presence and
error. Expected error names are the names to add/use in the implementation.

| Test ID | Scenario | Initial state | Transaction | Expected result | Protected invariant |
|---|---|---|---|---|---|
| T-EXIT-VALID | Valid claim (fresh leaf) | exit_mode true; head epoch E>0; state `(s, a, r)` with leaf at seq `s+1`, available `a' >= a`, reserved `r`; proof valid; claim unused; not frozen; vault funded | `exit` signed by wallet with proof | Success; payout `a'`; state `(s+1, 0, r)`; claim `[claim,2,leaf,w]` exists with source_epoch E; vault -= `a'`; `ExitEvent` exact fields | One-spend, payout rule, reserved preserved, accounting |
| T-EXIT-EQUAL | Equal seq, exact balance | State `(s,a,r)`, leaf `(s,a,r)`, exit open | `exit` | Success; payout `a`; state `(s,0,r)`; claim; event | Equal branch, I8 |
| T-EXIT-STALE | Stale leaf | Leaf seq `s` balance `b`; state `(s+1,a,r)` newer; exit open; proof valid against latest root containing stale leaf | `exit` | Success; payout `state.available` (not leaf balance); state `(s+1,0,r)`; claim | Stale leaf never lowers/overpays; O1/O2 |
| T-INVALID-PROOF | Invalid proof | Valid leaf/state; flip one sibling bit or wrong sibling | `exit` | Fail `ProofInvalid` (E37); no claim/state/transfer | Proof soundness |
| T-WRONG-USER | Proof for wallet A submitted by wallet B | Valid leaf for A; B signer; B supplies A's amounts/proof | `exit` signed by B | Fail `ProofInvalid` (E37) (E39 not reachable under wallet-bound leaf); no change | User binding |
| T-WRONG-EPOCH | Caller passes older EpochRecord | Head epoch E; record E-1 account passed | `exit` | Fail `EpochNotLatest` (E34) or `InvalidPda` (E03) if PDA mismatch; no change | Latest-root rule |
| T-EPOCH0 | No anchor yet | head epoch 0, EMPTY_ROOT | `exit` | Fail `EpochNotLatest` (E34); no claim | No exit before first anchor |
| T-RECORD-MISMATCH | Record/head field mismatch | Head/record differ in root/count/total/event head/slot/closed_at | `exit` | Fail `EpochHeadMismatch` (E33); no change | Latest valid record cross-check |
| T-WRONG-PROGRAM | Leaf/proof built for another program ID | Exit open; valid root for this program; proof built with other program ID in leaf | `exit` | Fail `ProofInvalid` (E37); no change | Program/deployment binding |
| T-WRONG-DOMAIN | Leaf built with different domain | Exit open; proof built with wrong domain | `exit` | Fail `ProofInvalid` (E37); no change | Domain binding |
| T-ALTERED-AMOUNT | Mutate leaf_available | Valid proof; increase or decrease amount | `exit` | Fail `ProofInvalid` (E37); no change | Amount binding |
| T-ALTERED-RESERVED | Mutate leaf_reserved | Valid proof; alter reserved or total | `exit` | Fail `ProofInvalid` (E37); no change | Reserved/total binding |
| T-ALTERED-TOTAL | Overflow or inconsistent total | `available + reserved` overflows u64 | `exit` | Fail `MathOverflow` (E22); no change | Checked arithmetic |
| T-ALTERED-SEQ | Mutate leaf_seq | Valid proof; change seq | `exit` | Fail `ProofInvalid` (E37); no change | Sequence binding |
| T-ALTERED-EPOCH | Mutate leaf_epoch | Valid proof; leaf_epoch != head epoch | `exit` | Fail `EpochNotLatest` (E34) or `ProofInvalid` (E37); no change | Epoch binding |
| T-PROOF-DEEP | proof_len 25 | Valid tree; proof_len 25 | `exit` | Fail `ProofTooDeep` (E38) | Depth bound |
| T-SIDE-BITS | Non-zero unused side bits | Valid proof; set bit >= proof_len | `exit` | Fail `ProofInvalid` (E37) | Canonical proof encoding |
| T-DUPLICATE-CLAIM | Duplicate same leaf | First exit succeeded; replay same proof | `exit` second time | Fail `ClaimExists` (E30) (claim check precedes payout rule) | One claim per leaf |
| T-CONCURRENT-CLAIM | Concurrent duplicate claim | Two identical `exit` tx in same slot | Both submitted | Exactly one succeeds; other E30; one transfer; one claim | Serialization/no double pay |
| T-CONCURRENT-WITHDRAW-EXIT | Withdraw and exit race | Valid withdrawal receipt and valid exit proof; same account | Both submitted | Serialized; either withdraw then stale exit pays remaining state, or exit then withdrawal fails prev-state; total = balance; one claim per path | One spent state, O1-O4 |
| T-OLD-LEAF-AFTER-TRANSITIONS | Old anchor leaf after transitions | Old leaf proof; head advanced or state advanced | `exit` with old epoch / stale leaf | Old epoch E34; stale branch pays state.available; full withdrawal -> E41 | O10, no old-root revival |
| T-ALREADY-PAID-ZERO | State balance 0 | State `(s,0,r)`; leaf `(s,0,r)` or stale `(s-1,b)` | `exit` | Fail `PayoutZero` (E41) (if claim unused) | Payout > 0 |
| T-MISSING-LEAF | Wallet absent from root | exit open; wallet has state available >0 or deposit after last anchor but no leaf; no valid proof | `exit` with any proof | Fail `ProofInvalid` (E37); deterministic failure; no claim/transfer | Missing liability cannot claim; limitation L3 |
| T-DUPLICATE-LEAF-VERIFIER | Tree/root with duplicate wallet leaves | Leaf set has two entries same wallet different seq; anchor root built over it | Off-chain verifier runs Section 7.3 | Verifier rejects duplicate-wallet root; no solvency sign-off | Completeness/duplicate detection |
| T-DUPLICATE-LEAF-ONCHAIN | Malformed root with two leaves for same wallet | Signers anchor root with leaves (s,a) and (s+1,b) for same wallet; exit open | Wallet submits first then second proof | Both can pay in current rule (documented residual); test records the double-pay boundary; must not be treated as safe | Trust-boundary limitation L2 |
| T-INCORRECT-TOTAL | Wrong aggregate total | Anchor with root from leaf set but `total_liabilities` altered | Anchor + verifier | Anchor structurally succeeds (on-chain does not sum); verifier detects sum mismatch; solvency report fails | Total is commitment, not proof |
| T-INSUFFICIENT-VAULT | Vault shortfall at transfer | Valid exit proof; payout > vault balance | `exit` | Fail token transfer E66; claim/state unchanged; vault unchanged; no event | Atomic rollback, T5 |
| T-VAULT-FROZEN | Frozen destination | Valid exit; destination ATA frozen | `exit` | Fail E66; rollback claim/state/rent | Atomic rollback |
| T-FROZEN-EXIT | Active R1-R4 freeze | State frozen until future; exit open; valid proof | `exit` | Fail `Frozen` (E45); no claim/state/transfer | Freeze blocks only payout |
| T-FREEZE-EXPIRY | Expired R1-R4 freeze | State freeze_kind 1, `now_ts >= frozen_until`; exit open; valid proof | `exit` | Success without release instruction; state zeroed | Auto-expiry |
| T-R5-FROZEN-EXIT | Active R5 hold | freeze_kind 2, order_end future or 0; exit open; valid proof | `exit` | Fail `Frozen` (E45); after order_end passes success; lift document path tested separately | Legal hold overrides exit |
| T-FREEZE-OTHER-ACCOUNT | Another wallet frozen | Wallet B frozen; wallet A valid proof | A's `exit` | A succeeds; B's state unchanged; B's exit fails E45 | Per-account scope |
| T-PAUSE-EXIT | Exit while paused | paused true; exit_mode true; valid proof | `exit` | Success | Pause does not block exit |
| T-PAUSE-OPEN-EXIT | Open exit mode while paused | paused true; exit_mode false; delay met | `open_exit_mode(0)` or guardian/admin | Success; exit mode true | Pause does not block activation |
| T-ACTIVE-MATCH | Exit with open match | State available a>0, reserved s>0; open MatchEscrow; exit open; valid proof | `exit` | Payout a; state `(seq',0,s)`; escrow still status 0; claim exists | Reserved preserved |
| T-PENDING-SETTLEMENT | Settlement after exit | Same as active match; after exit, valid settle receipt | `settle_match` | Succeeds (no exit-mode check; no freeze check per spec); `reserved -= s`, credit winner/refund, `seq += 1`; available credited | Settlement continues; no double pay |
| T-RESERVED-PRESERVED | Exit does not zero reserved | State a>0, r>0; leaf | `exit` | New state available 0, reserved r; total liability accounting `Paid + state` preserved | C1 resolution, I8 |
| T-FRESH-LEAF-UNDERPAY | Fresh leaf lower than state available | Leaf seq > state.seq; leaf_available < state.available; valid proof | `exit` | Fail `LeafStateMismatch` (E40) (added hardening); no change | I8 no decrease |
| T-EQUAL-SEQ-MISMATCH | Equal seq different balance/reserved | Leaf seq == state.seq; available or reserved differs | `exit` | Fail `LeafStateMismatch` (E40); no change | Snapshot equality |
| T-EXIT-MODE-INACTIVE | Exit before activation | exit_mode false; valid proof | `exit` | Fail `ExitModeInactive` (E42); no change | Mode gate |
| T-MODE0-THRESHOLD | Timeout boundary | exit_mode false; head epoch 0 or E; `now_ts == closed_at + delay`; then test one second before | `open_exit_mode(0)` before and at boundary | Before: E43; at boundary: success; opened_at/slot/by correct | Delay boundary; permissionless |
| T-MODE0-BEFORE-DELAY | Early mode 0 | now_ts < closed_at + delay | `open_exit_mode(0)` | Fail `ExitDelayNotMet` (E43); exit_mode unchanged | Delay enforcement |
| T-MODE1-AUTH | Guardian early open | exit_mode false; guardian signer vs non-guardian | `open_exit_mode(1)` both | Guardian success; non-guardian E04; opened_by guardian | Guardian auth |
| T-MODE2-AUTH | 3 admins early open | exit_mode false; 3 distinct admin signers (duplicates + non-admins included) | `open_exit_mode(2)` | Success; opened_by deterministic first admin; duplicates/non-admins do not count toward 3 | 3-of-5 admin auth |
| T-MODE2-2-ADMINS | Only 2 admins | exit_mode false; 2 admin signers + arbitrary signers | `open_exit_mode(2)` | Fail `Unauthorized` (E04); exit_mode unchanged | Admin threshold |
| T-REPEAT-ACTIVATION | Repeated activation | exit_mode already true | `open_exit_mode` any mode | Fail `ExitAlreadyOpen` (E44); opened fields unchanged | One-way, no reset |
| T-OVERFLOW | Delay/seq arithmetic overflow | Crafted huge closed_at/delay or seq near u64::MAX; leaf minted at max seq state | `open_exit_mode(0)` / `exit` | Fail `MathOverflow` (E22)/`ExitDelayNotMet`; no wrap; no change | Checked arithmetic |
| T-ACCOUNT-CLOSURE | Account closure/recreation attempt | Wallet has exit claim/state; try nonexistent close or new deposit after exit | Any instruction | No close instruction; state/claim PDAs remain; new deposit creates `available` with `seq+1`; old exit replay fails E30/E40/E41 | No account close; no resurrection |
| T-REPLAY-AFTER-RECOVERY | Replay after later anchors/operation | First exit paid; later epochs/credits; submit old proof/claim | `exit` | Old epoch E34; same leaf E30; malformed/stale state E40/E41; no double pay | Replay protection persists |
| T-EVENT-FIELDS | Exit event exactness | Valid exit | `exit` | `ExitEvent` fields equal tx slot/blockTime, wallet, epoch, leaf, payout, new_seq, reserved; emitted once after transfer | Audit trail |
| T-PREFUND-CLAIM | Prefunded claim/state PDA | System-owned zero-data claim PDA prefunded above rent; valid exit | `exit` via prefund-safe creation | Success; excess retained; claim written; no DoS | Prefund-safe creation |
| T-CLAIM-ROLLBACK | Failure after claim creation | Valid exit; force token transfer failure (frozen destination/insufficient vault) | `exit` | Fail E66; claim absent; account state unchanged; rent returned; no event | Atomicity T5 |
| T-DESTINATION | Non-ATA/wrong owner destination | Valid exit; pass other token account | `exit` | Fail `BadDestination` (E12); no change | Funds only to wallet ATA |
| T-WRONG-OWNER-VERSION | Exit accounts with wrong owner/version | Wrong epoch/account/claim owner or version | `exit` | Fail E02/E01/E03; no change | Account validation |
| T-FEE-SOLVENCY | Fee accounting in solvency | Leaf total + FeeLiability; vault balance cases | Verifier Section 7.3 | Pass iff `total_liabilities + FeeLiability.total <= vault_balance`; else finding | Solvency includes fee liability |
| T-OPEN-MATCH-TRAPPED | Unsettled reserved after server loss | Exit open; state available 0, reserved > 0; no settle receipt | `exit` repeated | PayoutZero E41 (no available); reserved stays; documented limitation L4 | Honest accounting; cannot exit reserved |
| T-POST-EPOCH-DEPOSIT | Deposit after last anchor | Deposit succeeds after E; exit mode opens; wallet new | `exit` with no leaf | Proof impossible -> E37; wallet waits for next anchor; documented L3 | Stale epoch behavior |
| T-ANCHOR-DURING-EXIT | Anchor while exit open | exit_mode true; valid anchor | `anchor_epoch` | Succeeds; head advances; old proof now E34; new proof uses new root | Anchors not blocked |
| T-EXIT-MODE-BLOCK-RESERVE | Reserve while exit open | exit_mode true; both players funded | `reserve_match` | Fail `ExitModeActive` (E73); states unchanged | Exit mode blocks new stakes |
| T-DEPOSIT-IN-EXIT | Deposit while exit open | exit_mode true; not paused | `deposit` | Success; available increases; seq+1 | Deposit freedom/scope |
| T-SETTLE-FROZEN-SPEC | Frozen player settlement (spec reconciliation) | Player A active freeze; open escrow; valid settle receipt | `settle_match` | Must succeed under spec (code currently fails E45; test asserts correct behavior after C4 fix) | Freeze blocks only payout |
| T-RESERVE-FROZEN-SPEC | Frozen player reserve (spec reconciliation) | Player A active freeze; available >= stake | `reserve_match` | Must succeed under spec (code currently fails E45; after C4 fix) | Freeze blocks only payout |

## 12. Implementation sequence

No implementation is performed by this phase. The future implementation task
must follow this order and must not combine policy changes with exit code
without review.

1. **Policy and spec approval.** Approve the decisions in Section 15,
   especially v3 leaf, `available`-only exit payout, claim-before-payout
   ordering, fresh-leaf `leaf_available >= state.available` guard, and freeze
   scope. Amend SETTLEMENT-SPEC 6.1/8.6 and SOLANA-CONTRACT-SPEC 4.8/7.7/7.8
   accordingly.
2. **Prefund-safe PDA helper.** Extend or add a prefund-safe creation routine
   for all PDA creations used by exit (claim, account state) and the other
   PDA paths. It must: re-derive canonical PDA/bump; reject program-owned
   (E13) and unexpected owners (E02); require zero data (E13); compute rent
   from `Rent::get()`; reject `payer == target` when prefunded; top up when
   below rent; `create_account` when zero lamports; otherwise `transfer`
   (if needed) + `allocate` + `assign` signed by PDA seeds; write after
   success. Add prefund tests for claim and account state.
3. **Constants, errors and leaf helper.** Add `LEAF_PREFIX_V3`, exit errors
   (`ExitModeInactive` E42, `ExitDelayNotMet` E43, `ExitAlreadyOpen` E44,
   `EpochNotLatest` E34, `ProofInvalid` E37, `ProofTooDeep` E38,
   `LeafStateMismatch` E40, `PayoutZero` E41; keep `EMPTY_ROOT`, `MAX_LEAVES`,
   `MAX_PROOF_DEPTH = 24`). Implement the v3 leaf hash helper exactly as
   Section 5.3. Do not change existing account layouts, Config or Claim
   fields.
4. **Existing behavior reconciliation (separate change, after approval).**
   Fix C4 freeze checks in `reserve_match` and `settle_match`; fix C5 legacy
   `kind=0` production gating; fix C6 stake-tier and fee/payout economics
   checks; reconcile C7 documentation/layout notes and C8 init parameter.
   These changes are prerequisites for correct exit/freeze/settlement
   interactions and need their own tests. Do not hide them inside the exit
   instruction commit.
5. **`open_exit_mode`.** Add account context (`caller` signer, `config`,
   `epoch_head`, remaining signer accounts), data `mode u8`, checks of E-A0,
   E-A1, E-A2, Clock-based fields, `ExitModeOpened` event, and tests for
   modes, thresholds, delay boundary, overflow, repeated activation, pause
   interaction.
6. **`exit` instruction.** Add account context, data layout from 6.3, exact
   check order from 4.4, v3 leaf/proof verification, claim-before-payout,
   payout rule on `available`, claim/state writes, prefund-safe creation,
   ATA transfer, `ExitEvent`, and tests T-EXIT-VALID through T-CLAIM-ROLLBACK.
   Use existing `withdraw` token/vault/destination validation helpers.
7. **Off-chain verifier and publication tooling (separate deliverable).**
   Implement the Section 7.3 verifier, canonical leaf-set encoder/publisher,
   per-wallet proof generator, duplicate/missing-liability checks, solvency
   checker including `FeeLiability.total`, event-journal reconciliation and
   multiple-publication workflow. This tooling is required for mainnet
   readiness and for the adversarial verifier tests.
8. **Adversarial and state-machine test suite.** Implement the full matrix
   in Section 11, plus a state-machine fuzzer covering O1-O10 and random
   interleavings of `deposit`, `reserve_match`, `settle_match`, `withdraw`,
   `exit`, `anchor_epoch`, `freeze`, `release`, `pause`/`unpause` and
   `open_exit_mode` on one and two wallets. Enforce the invariant
   `Paid(w) + state.available(w) + state.reserved(w) = C(w)` where `C(w)` is
   the highest committed total from applied credits and the latest anchored
   leaf (with the duplicate-leaf limitation tested explicitly).
9. **Independent review and CI.** Run SBF build with and without
   `test-instructions`; verify production build does not expose test
   helpers; run Rust size tests, TypeScript typecheck, full contract suite in
   both passes, new exit tests, and repository-required checks. Update this
   report with exact CI URL, counts and results.
10. **No mainnet, no upgrade, no fee sweep, no governance execution** in this
    sequence. Those remain separate gated tasks.

## 13. Acceptance criteria for the future implementation

The implementation is acceptable only when all hold:

1. Every transition in Section 4.3 exists exactly as specified, or is
   explicitly absent (close/reopen); no implicit state change exists.
2. `exit` requires `exit_mode == true`, wallet signature, latest epoch
   record equal to head, epoch > 0, leaf epoch equal to head epoch, valid v3
   proof, active-freeze absence, unused claim and payout > 0.
3. Check order matches Section 4.4; in particular a used claim fails E30
   before payout-zero.
4. Exit pays `available` only; `reserved` is preserved; state becomes
   `seq = max(leaf_seq, state.seq)`, `available = 0`; no other field changes
   except claim/state writes and counter updates required by existing rules.
5. Fresh-leaf guard (`leaf_available >= state.available`), equal-seq exact
   match (`available` and `reserved`), stale branch state payout, and
   payout-zero rejection are implemented and tested.
6. `open_exit_mode` implements modes 0/1/2 with exact auth, checked delay
   arithmetic, clock fields, event and E44 rejection on repeat; no close
   path exists.
7. Pause does not block exit/open/anchor/settle/withdraw; exit mode blocks
   only `reserve_match` (E73); freeze blocks only `withdraw` and `exit`
   (code freeze checks in reserve/settle removed; C4 tests updated).
8. Claim and account-state creation use the prefund-safe routine; prefunded
   claim/state accounts cannot cause denial of service; failed creation and
   failed token transfer roll back completely.
9. Exit event fields are exact and emitted only after successful transfer.
10. Completeness/solvency artifacts and verifier exist and reject: wrong
    root, wrong count, wrong sum, duplicate wallet leaves, unsorted leaves,
    missing depositor liability without zero evidence, fee mismatch, and
    `total_liabilities + FeeLiability.total > vault_balance`.
11. The canonical leaf is v3 with exact 155-byte preimage, SHA-256, sorted
    by wallet, odd promotion, and 78-byte node preimage; `EMPTY_ROOT` matches
    `SHA-256("pulsar-empty-v1")`; proof depth <= 24; unused side bits zero.
12. All Section 11 tests exist and pass in CI; T2 ordering and O1-O10
    invariants pass; concurrent claim/withdraw/settle/exit races are covered.
13. No artificial withdrawal caps, amount-based delays, match-count limits or
    manual exit approvals are introduced.
14. Only intended files change for the implementation phase; no Config or
    account layout changes without separately approved spec revision.
15. CI is green for the exact commit with SBF build, typecheck and both test
    passes; report the exact CI URL and counts.
16. Explicit limitations L1-L7 are either resolved by approved policy or
    restated in the final implementation report.

## 14. Explicit residual risks

| Risk | Severity | Description | Existing control / required control |
|---|---|---|---|
| R-1 Compromised 2-of-3 signers | Critical (trusted) | Can anchor arbitrary roots and settle fake matches; exit can pay inflated leaves to attacker wallets | 2-of-3 separation, public verifier, solvency check, monitoring, operator reserve, dispute, legal recourse; cannot be solved on-chain |
| R-2 Duplicate wallet leaves | High | Two leaves for one wallet with increasing seq can pay twice under a malformed root; on-chain exit cannot detect | Canonical tree builder strict unique sort, verifier rejection, publisher cross-check, signer audit; on-chain limitation (L2) |
| R-3 Leaf/proof data unavailability | High | If leaf set/proofs are not published before server loss, users cannot build exit proofs | Publish per epoch, content-address, multiple publishers, cache own proofs, pinning; verify artifact hash |
| R-4 Post-last-anchor depositor has no leaf | High | New wallet after last anchor cannot exit until next anchor; permanent outage leaves funds reachable only via normal withdrawal | Keep anchors running; document L3; future state-fallback design requires new policy (U9) |
| R-5 Reserved stake in open match | High | Exit does not pay `reserved`; without settlement/refund the stake stays locked | Settlement continues; signer availability; future cancel/refund policy (U10) |
| R-6 R5 legal hold blocks exit indefinitely | Medium (legal) | `order_end == 0` or unresolved lift keeps account blocked from exit | Legal lift procedure with two signers + legal reviewer; runbook; no single-signer fallback (L7) |
| R-7 Off-chain solvency/ledger correctness | High | Program does not enforce sum, completeness, fee formula or vault coverage | Public verifier, independent publications, monitoring, pause/reserve stop rules, operator reserve |
| R-8 Missing economic/stake checks in current code | High | `reserve_match` accepts any stake >0; `settle_match` trusts receipt fee/payout within max | Fix C6 before mainnet; until then exit solvency data may be wrong; verifier recomputes from rules |
| R-9 Freeze code blocks reserve/settle | Medium | Current code contradicts spec and can trap a match when a player is frozen | Fix C4 before launch; spec remains authoritative |
| R-10 Legacy kind=0 in production | Medium | Current build accepts legacy match payouts | Fix C5 build/runtime gate; not exit-specific but affects single-spend assumptions |
| R-11 Upgrade authority compromise | Critical (external) | Can replace program logic; program cannot enforce upgrade timelock | External multisig + timelock; immutable target after audit |
| R-12 Test-instructions feature misuse | Medium | Test helpers (including `set_exit_mode_test`) exist when built with the feature; production must not include feature | CI must build production SBF without `test-instructions` where tests are not running; review build config |
| R-13 Arithmetic/time edge cases | Medium | Exit delay uses i64 `closed_at` + u64 delay; seq/amount arithmetic | Checked arithmetic/widening; tests T-OVERFLOW, T-ALTERED-TOTAL |
| R-14 Proof data availability at anchor | Medium | On-chain anchor cannot enforce leaf publication before/at anchor | Operational publication requirement; publish before next epoch and retain |

## 15. Unresolved decisions (approval required before implementation)

| ID | Question | Recommended resolution | Why it blocks implementation |
|---|---|---|---|
| U1 | Adopt leaf v3 versus keep v2 | Adopt v3 (Section 5.3); amend SETTLEMENT-SPEC 6.1 and SOLANA-CONTRACT-SPEC 4.8; no v2 roots accepted by exit | Leaf hash defines proof verification, claim ID and verifier |
| U2 | Does exit pay single `balance` or `available` only? | Pay `available` only; preserve `reserved`; amend 8.6/7.7/Claim wording | Payout amount, state write and double-pay safety depend on it |
| U3 | Claim check vs payout-zero order | Claim PDA check first (E30), then payout rule | T2 expects E30; deterministic errors required |
| U4 | Fresh-leaf underpayment guard | Require `leaf_available >= state.available` when `leaf_seq > state.seq`; else E40 | Preserves I8; added check needs approval |
| U5 | Freeze scope code fix | Remove freeze checks from `reserve_match` and `settle_match`; update existing test expectation | Spec vs code conflict C4; affects exit/freeze interaction |
| U6 | Legacy `kind=0` production gating | Build/runtime gate so production rejects kind 0; keep regression path test-gated | Spec vs code C5; affects production risk review |
| U7 | Stake-tier and on-chain economics checks | Implement E74/E75 checks in `reserve_match`/`settle_match` before mainnet | Spec vs code C6; needed for solvency/fee accounting |
| U8 | Config/AccountState doc-code reconciliation | Decide whether to amend docs to v2/282-byte code or plan a versioned layout change; exit uses current fields | External verifiers and tests must know exact layouts |
| U9 | Post-anchor depositor with no leaf | Keep deterministic failure (wait for next anchor) for v1; design a state-fallback exit with an on-chain paid marker as a future version if policy requires | No safe state-fallback fits locked layouts without new accounting (Section 8.1) |
| U10 | Reserved stake trapped if settlement unavailable | Add a future permissionless match-timeout/refund policy or accept explicit limitation L4 | User freedom principle; no instruction exists today |
| U11 | Exit completion and future deactivation | v1 stays one-way with no global completion flag; future close only via new program version + admin timelock + policy decision | State machine completeness/recovery requirement |
| U12 | Leaf-set publication requirement | Mandate publication before next epoch (operational), multiple independent publishers, content hashes; accept that on-chain cannot enforce | Exit proof availability (L5) |
| U13 | Exit event exact field set and `E39` | Use `ExitEvent { wallet, epoch, leaf, payout, new_seq, new_available, reserved, slot, ts }`; treat E39 as merged into E37 for wallet-bound leaf (or remove E39) | Event assertions/tests need exact fields; error list consistency |
| U14 | Exit delay range/change and init overlap input | Keep init range 1..=2_592_000; future admin update preserves positive and does not close exit; document hardcoded 86,400 overlap | Spec/code mismatch C8/C9 |
| U15 | Anchor dictatorial root content | Accept trust boundary: anchor verifies structure only; completeness/solvency are verifier obligations; no on-chain rollout | Prevents scope creep and matches locked design |

## 16. Final verdict

**ACCEPT WITH EXPLICIT LIMITATIONS.**

This report is implementation-ready for the exit path once U1-U5 and U8/U13
are approved because it defines every transition, authorization, asset
movement, leaf/Merkle byte format, proof encoding, check order, claim
accounting, completeness/solvency procedure, stale-epoch behavior and test
matrix. It does not claim that the exit path is implemented or runtime
tested: `exit`, `open_exit_mode`, freeze/release, admin execution and the
public verifier do not exist in the current source. It records the current
specification/code contradictions found during inspection (C1-C10) without
changing code or tests. Limitations L1-L7 and residual risks R-1 to R-14
remain and must be carried into the implementation phase. No production code,
test code, account layout, dependency, program ID or contract behavior was
changed by this audit. Phase 4D-5B-4 has not started.
