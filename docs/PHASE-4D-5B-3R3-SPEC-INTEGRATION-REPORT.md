# Phase 4D-5B-3R3 — Emergency Exit Specification Integration

Status: **design and documentation only**. This document does not change
production code, tests, account layouts, PDA seeds, constants, configuration
or contract behavior. It is not a security approval and not permission to
deploy or move user money. The legal gate in `docs/SETTLEMENT-SPEC.md`
Section 13 remains open.

This report integrates the approved decision **U18 / Option C** (remove the
Fresh Branch entirely) into both official specifications and records every
remaining contradiction and unresolved policy/design issue. It does not
modify any prior report or any existing spec beyond the two authorized files.

## 0. Branch and preflight

- Repository: `starliTrade/PULSAR-DUEL`.
- Worktree: `verify-worktree`.
- Branch: `verify/phase-4d-4-audit` (verified; not switched).
- Starting HEAD: `74229e106ef6198ec6e562f2e47f20db8aa6242a` (verified).
- Tracked working tree before this task: clean; untracked build artifacts
  only (`.anchor/`, `target/`).
- Only documentation is changed by this task. No production code, test code,
  account layout, dependency, program ID or contract behavior is changed.
- Final HEAD: recorded in Section 7 after commit.

## 1. Executive decision

**Verdict: ACCEPT WITH EXPLICIT LIMITATIONS.**

Option C is integrated into both official specifications:

- `docs/SETTLEMENT-SPEC.md` Section 8.6 exit payout rule and State table.
- `docs/SOLANA-CONTRACT-SPEC.md` Section 7.7 `exit` checks and Order line.

The Fresh Branch (`leaf_seq > state.seq`) is removed. `exit` accepts only
`leaf_seq <= state.seq`; a leaf that claims a higher sequence is rejected
(`LeafStateMismatch` / E40). The equal branch now requires both
`balance_leaf == state.balance` and `reserved_leaf == state.reserved`. The
stale branch pays `state.balance` and preserves `state.reserved`. `seq` does
not increase on exit in either remaining branch (`new_seq = state.seq`).
Absent accounts cannot exit. The R1 reserved guard
(`leaf_reserved >= state.reserved`) is removed. O9 is amended to remove the
"anchor newer than state" sub-case.

Limitations L1-L8 and residual risks R-1 to R-11 from the prior reports
remain. The preventable on-chain replay (same-epoch double claim, closed by
the epoch-keyed claim seed, U17) is not reclassified. Phase 4D-5B-4 has not
started.

## 2. Scope and constraints honored

- No production code changed.
- No tests changed.
- No account layout or program behavior changed.
- No Emergency Exit implementation.
- No Phase 4D-5B-4 start.
- No merge, cherry-pick or product-branch touch.
- Work performed only on `verify/phase-4d-4-audit`.
- Only the two authorized specification files plus this report are modified.

## 3. Option C integration evidence

### 3.1 `docs/SETTLEMENT-SPEC.md` (Section 8.6)

Exit payout rule changed from three branches to two plus an explicit
rejection.

Before:
- If `seq_leaf > state.seq`: payout = `balance_leaf`; new state = `(seq_leaf, 0)`.
- If `seq_leaf = state.seq`: require `balance_leaf = state.balance`; payout = `balance_leaf`; new = `(state.seq, 0)`.
- If `seq_leaf < state.seq`: payout = `state.balance`; new = `(state.seq, 0)`.
- Reject when payout = 0.

After (Option C):
- If `seq_leaf > state.seq`: reject (`LeafStateMismatch` / E40). No payout, no state write, no transfer.
- If `seq_leaf = state.seq`: require `balance_leaf = state.balance` AND `reserved_leaf = state.reserved` (else E40); payout = `balance_leaf`; new = `(state.seq, 0, state.reserved)`.
- If `seq_leaf < state.seq`: payout = `state.balance`; new = `(state.seq, 0, state.reserved)`.
- Reject when payout = 0 (E41).

Additional integrated text:
- State table: `exit` now writes `state := (seq', 0, state.reserved)` (reserved preserved).
- State definition: exit writes `seq = state.seq` (unchanged), `available = 0`, preserving `reserved`.
- Absent-account rule: an account with no `AccountState` (`S = (0, 0, 0)`) never exits.
- Reserved rule: `state.reserved` is always preserved; never overwritten by `leaf_reserved`; the R1 guard is removed.
- O9 amended: an anchor never captures a seq greater than the on-chain state for an existing account; state change after anchor -> stale branch; state change before anchor -> equal branch.

### 3.2 `docs/SOLANA-CONTRACT-SPEC.md` (Section 7.7 `exit`)

Checks changed:
- State load now `S = (state.seq, state.available, state.reserved)` or `(0, 0, 0)` if absent.
- Payout computation now:
  - `leaf_seq > S.seq`: reject (`LeafStateMismatch` / E40). No payout, no state write, no transfer.
  - `leaf_seq == S.seq`: require `leaf_balance == S.available` AND `leaf_reserved == S.reserved` (else E40); payout = `leaf_balance`; new = `(S.seq, 0, S.reserved)`.
  - `leaf_seq < S.seq`: payout = `S.available`; new = `(S.seq, 0, S.reserved)`.
- Reject `payout == 0` (E41); reject equal-seq mismatch in available or reserved (E40).
- Order line: write account state to `(S.seq, 0, S.reserved)` (reserved preserved).
- `seq` does not increase on exit in either remaining branch.

## 4. Cross-document consistency matrix

| Topic | SETTLEMENT-SPEC.md | SOLANA-CONTRACT-SPEC.md | Status after this integration |
|---|---|---|---|
| Exit payout branches | Two branches + reject (8.6) | Two branches + reject (7.7) | Consistent |
| Fresh Branch | Removed | Removed | Consistent |
| `leaf_seq > state.seq` | Reject E40 | Reject E40 | Consistent |
| Equal branch | Requires balance and reserved equality | Requires available and reserved equality | Consistent |
| Stale branch | Pays state.balance; preserves reserved | Pays S.available; preserves S.reserved | Consistent |
| Reserved handling | Preserved from state; leaf is check only | Preserved from state; leaf is check only | Consistent |
| R1 reserved guard | Removed | Removed (not present) | Consistent |
| Absent accounts | Cannot exit | Cannot exit (S = (0,0,0)) | Consistent |
| `new_seq` on exit | `state.seq` unchanged | `S.seq` unchanged | Consistent |
| O9 anchor ordering | Amended (no "anchor newer") | Referenced via Settlement 8.6 | Consistent |
| Claim seed (exit) | Not specified in detail | `[\"claim\", 2, leaf, wallet]` (U17 pending) | Pending U17; see Section 5 |
| Deposits during exit | Allowed (U16 pending) | Allowed (no exit-mode check on deposit) | Pending U16; see Section 5 |
| Leaf schema/version | v2 (balance, seq only) | v2 (balance, seq only) | Pending U1; see Section 5 |

## 5. Remaining contradictions and unresolved issues

Each item states the exact conflict, cites locations, explains the security or
accounting consequence, proposes a resolution, and marks the approval
requirement.

### 5.1 Liability leaf schema/version and exact fields (U1)

- Conflict: The exit rule (Section 3) now references `leaf_reserved` /
  `reserved_leaf`, but the liability leaf in `SETTLEMENT-SPEC.md` 6.1 is
  `SHA-256("pulsar-liability-v2" || pubkey(32) || balance_u64_le ||
  seq_u64_le)` and carries no reserved field. `SOLANA-CONTRACT-SPEC.md` 4.8
  and the `exit` Data line (`leaf_balance`, `leaf_seq`) match v2.
- Citations: `SETTLEMENT-SPEC.md` 6.1; `SOLANA-CONTRACT-SPEC.md` 4.8, 7.7
  Data line; `PHASE-4D-5B-3` C2; `PHASE-4D-5B-3R1` U1.
- Consequence: The equal-branch reserved equality check cannot be evaluated
  from a v2 leaf. Without v3, reserved cannot be validated against the
  committed root; only `state.reserved` (preserved) is authoritative.
- Proposed resolution: Adopt leaf v3 adding `reserved_u64_le` (and, per C2,
  domain/program/epoch binding) and amend 6.1 and 4.8. Until then, treat
  the reserved check as not applicable to the leaf and rely on
  `state.reserved`.
- Approval required: Yes (U1).

### 5.2 Freeze scope and freeze/release semantics (U5, C4)

- Conflict: `SETTLEMENT-SPEC.md` 8.4 and `SOLANA-CONTRACT-SPEC.md` 4.4 state
  a freeze blocks only outgoing payouts (`withdraw`, `exit`) and must not
  block `reserve_match` or `settle_match`. The implementation blocks
  `reserve_match` and `settle_match` (test "Reserve: frozen player rejected").
- Citations: `SETTLEMENT-SPEC.md` 8.4; `SOLANA-CONTRACT-SPEC.md` 4.4 Freeze
  scope; `PHASE-4D-5B-3` C4; `lib.rs` reserve/settle paths.
- Consequence: A frozen player in an open match cannot settle, which can
  trap stake (L4) and contradict the spec's "settlement continues" rule.
- Proposed resolution: Remove freeze checks from `reserve_match` and
  `settle_match`; keep them in `withdraw` and `exit`; invert the affected
  test expectation.
- Approval required: Yes (U5).

### 5.3 Legacy `withdraw` kind=0 behavior (U6, C5)

- Conflict: `SOLANA-CONTRACT-SPEC.md` 14.1 note 9 says `withdraw` must not
  accept `kind = 0` in production, but the current build accepts it always.
- Citations: `SOLANA-CONTRACT-SPEC.md` 4.5.1, 14.1.9; `PHASE-4D-5B-3` C5.
- Consequence: Legacy match-payout path can run in production, bypassing
  `settle_match` economics and single-spend assumptions.
- Proposed resolution: Add a production build gate (compile-time feature or
  runtime rejection) for `kind = 0`; keep regression coverage test-gated.
- Approval required: Yes (U6).

### 5.4 Emergency Exit vs ordinary withdrawal authorization (U3, C3)

- Conflict: `SOLANA-CONTRACT-SPEC.md` 7.7 lists the payout computation and
  zero-payout rejection before the claim PDA emptiness check, while
  `PHASE-4D-5B-3R1` requires the claim check (E30) to fire before payout
  computation so a replay fails E30 deterministically.
- Citations: `SOLANA-CONTRACT-SPEC.md` 7.7 check list;
  `PHASE-4D-5B-3R1` Section 3.4; `PHASE-4D-5B-3` C3.
- Consequence: A replayed claim could surface E40/E41 instead of E30,
  breaking deterministic error expectations and test T2.
- Proposed resolution: Reorder 7.7 checks so claim PDA emptiness (E30) is
  evaluated before payout computation.
- Approval required: Yes (U3) (design-level; implementation task).

### 5.5 Stake-tier and fee/payout economics enforcement (U7, C6)

- Conflict: `SOLANA-CONTRACT-SPEC.md` 5.1/7.6.1 and `SETTLEMENT-SPEC.md` 5.1
  state that `reserve_match` enforces stake tiers and `settle_match`
  enforces the Section 5.1 economics on-chain, but the code only checks
  `stake > 0` and trusts receipt fee/payout within the max.
- Citations: `SOLANA-CONTRACT-SPEC.md` 5.1, 7.6, 7.6.1;
  `SETTLEMENT-SPEC.md` 5.1; `PHASE-4D-5B-3` C6.
- Consequence: Incorrect fee or stake from settlement can land on-chain;
  verifier detects it later, but exit solvency reporting would assume
  checks that do not exist.
- Proposed resolution: Implement E74/E75 checks in `reserve_match` and
  `settle_match` before mainnet.
- Approval required: Yes (U7).

### 5.6 Account layout and serialization compatibility (U8, C7, C1)

- Conflict 1 (C7): `SOLANA-CONTRACT-SPEC.md` 4.4 states
  `AccountState::SIZE = 312` (320 bytes incl. discriminator), but the
  implementation defines `AccountState::SIZE = 282`
  (`programs/pulsar_settlement/src/lib.rs`). Config version/layout also
  differs between docs and code.
- Conflict 2 (C1): `SETTLEMENT-SPEC.md` 8.6 uses a single `balance`
  field, while the implemented `AccountState` has `available` + `reserved`;
  exit settles `available` only. (Partially addressed by this integration,
  which now uses `available`/`reserved` in the SOLANA 7.7 rule.)
- Citations: `SOLANA-CONTRACT-SPEC.md` 4.4; `lib.rs` AccountState::SIZE;
  `PHASE-4D-5B-3` C1, C7.
- Consequence: Verifier layouts and rent/size assumptions may not match the
  deployed program; integration tests that assume 312 bytes would fail.
- Proposed resolution: Reconcile documentation to the implemented sizes and
  field names (or make a versioned layout change) in a separate task. Exit
  design uses implemented fields and must not change layouts.
- Approval required: Yes (U8).

### 5.7 Deposits and other balance mutations during exit mode (U16)

- Conflict: `SETTLEMENT-SPEC.md` 8.5/8.6 and `SOLANA-CONTRACT-SPEC.md` 7.3
  keep `deposit` allowed while `exit_mode == true` (T-EXIT-DEPOSIT). R1
  recommends Alternative B (reject deposits after activation) to stop the
  post-anchor depositor set from growing, but the current design is retained
  until approval.
- Citations: `SETTLEMENT-SPEC.md` 8.5, 8.6; `SOLANA-CONTRACT-SPEC.md` 7.3;
  `PHASE-4D-5B-3R1` Section 4; U16.
- Consequence: Under the current design, post-anchor depositors have no leaf
  in the latest root and cannot exit until the next anchor; if anchors stop
  permanently, those deposits are trapped (L3). Under Alternative B, no new
  traps are created after exit opens.
- Proposed resolution: Approve either Alternative A (allow + safe exit, needs
  layout change) or Alternative B (reject deposits, no layout change). R1
  recommends Alternative B.
- Approval required: Yes (U16). Not silently decided by this integration.

### 5.8 Reserved balances and open MatchEscrow positions (U10, L4)

- Conflict: `state.reserved` is preserved by exit (Section 3) but cannot be
  exited while a match is open; `settle_match` continues during exit mode.
  There is no permissionless cancel or refund instruction.
- Citations: `SETTLEMENT-SPEC.md` 8.4, 8.6; `SOLANA-CONTRACT-SPEC.md` 7.6.1;
  `PHASE-4D-5B-3` L4; U10.
- Consequence: If settlement cannot be produced, reserved stake stays locked
  even though exit mode is open.
- Proposed resolution: Accept L4 for v1, or add a future permissionless
  refund policy (U10).
- Approval required: Yes (U10).

### 5.9 Accounts without AccountState (L8, resolved in part)

- Conflict (resolved by Option C): Before this integration, an absent account
  could exit via the Fresh Branch (leaf with `seq > 0`), paying a fabricated
  liability. With Option C, absent accounts cannot exit.
- Citations: `PHASE-4D-5B-3R2` Section 4.1 (explanation A);
  `SETTLEMENT-SPEC.md` 8.6 (absent-account rule added).
- Consequence: A wallet whose `AccountState` PDA is missing has no recovery
  path in v1. Acceptable because v1 has no close or migration path, so an
  absent account has no on-chain liability.
- Proposed resolution: Keep as-is for v1; revisit if close/migration is added
  (new U).
- Approval required: No new approval (follows from U18).

### 5.10 Legal holds and emergency exits (L7)

- Conflict: R5 legal hold blocks exit by design until `order_end` or a valid
  lift document. The lift-document route needs two signers (one
  non-applicant) plus the `legal_reviewer` key. The reviewer key holder,
  backup and lift-document checking are unresolved.
- Citations: `SETTLEMENT-SPEC.md` 8.4 (R5); `SOLANA-CONTRACT-SPEC.md` 4.4,
  4.6; `PHASE-4D-5B-3` L7; open item 10.
- Consequence: An R5 hold can outlast the emergency; there is no
  single-signer fallback if the legal reviewer is unavailable.
- Proposed resolution: Keep the current rule; resolve reviewer custody/backup
  in Phase 4D-5D.
- Approval required: Yes (open item 10).

### 5.11 Epoch selection and Claim PDA uniqueness/replay protection (U17, L2)

- Conflict: R1 adopted an epoch-keyed claim seed `[\"claim\", 2, epoch_le,
  wallet]` to close the same-epoch double claim on-chain, but
  `SOLANA-CONTRACT-SPEC.md` 3 (PDA table) and 7.7 still specify the
  leaf-keyed seed `[\"claim\", 2, leaf, wallet]`. The on-chain program cannot
  tell that two leaves describe the same wallet in one epoch under the
  leaf-keyed seed.
- Citations: `SOLANA-CONTRACT-SPEC.md` 3, 7.7; `PHASE-4D-5B-3R1` Section 3;
  U17.
- Consequence: Under the current spec, two distinct leaves for one wallet in
  one epoch can both be claimed (on-chain replay). Cross-epoch double pay
  (L2) remains a trust boundary in either case.
- Proposed resolution: Adopt the epoch-keyed seed (U17), which is a seed
  change only, no layout change. Until approved, the spec retains the
  leaf-keyed seed and the vulnerability persists.
- Approval required: Yes (U17). Not silently decided by this integration.

### 5.12 Documentation vs source behavior (C8, C9, C10, and others)

- C8 (init overlap): `SETTLEMENT-SPEC.md` 7.1 lists `signer_overlap_secs`
  as an input; code hardcodes 86,400. Keep hardcoded; document deviation.
- C9 (exit delay range): spec 7.12 says "positive"; code init range is
  1..=2,592,000. Keep init range; use checked `i64` arithmetic.
- C10 (source_epoch): `Claim.source_epoch` must be set to `epoch_head.epoch`
  on exit; withdraw sets 0. Exit implementation must set it.
- C1 (partly): balance vs available naming (Section 5.6).
- Consequence: Minor documentation/code drift; affects verifier assumptions
  and exit arithmetic.
- Proposed resolution: Reconcile docs to code per U8/U14; keep locked values.
- Approval required: Yes (U8, U14).

### 5.13 Exit completion and deactivation (U11)

- Conflict: No global "exit complete" flag is defined; exit mode is one-way.
  Repeated anchors and exits interact with stale leaves (L2).
- Citations: `PHASE-4D-5B-3` U11; `SETTLEMENT-SPEC.md` 8.5.
- Consequence: Without a completion marker, a wallet can exit again in a
  later epoch if an un-updated leaf exists (L2 trust boundary).
- Proposed resolution: Keep one-way, no global flag for v1; rely on leaf
  publication discipline (U12) and verifier rejection of un-updated leaves.
- Approval required: Yes (U11).

### 5.14 Leaf-set publication requirement (U12)

- Conflict: Exit requires the published leaf set to build inclusion proofs.
  If publication stops before the server disappears, users cannot exit.
- Citations: `SETTLEMENT-SPEC.md` 6.6; `PHASE-4D-5B-3` U12, L5.
- Consequence: Proof unavailability blocks exit even in exit mode.
- Proposed resolution: Mandate publication before the next epoch closes;
  multiple publishers and caching.
- Approval required: Yes (U12).

### 5.15 Exit event fields and E39 (U13)

- Conflict: `ExitEvent` fields and E39 (proof/verifier error) are not fully
  settled; R1 proposes merging E39 into E37.
- Citations: `SOLANA-CONTRACT-SPEC.md` 7.7; `PHASE-4D-5B-3` U13.
- Consequence: Event assertions and error-code tests cannot be finalized.
- Proposed resolution: Use the specified `ExitEvent` fields; merge E39 into E37.
- Approval required: Yes (U13).

### 5.16 Exit delay range and overlap input (U14)

- Conflict: Hardcoded overlap (86,400 s) and init delay range are documented
  inconsistently (C8, C9).
- Citations: `SOLANA-CONTRACT-SPEC.md` 7.12, 14.1; `PHASE-4D-5B-3` U14.
- Consequence: Delay arithmetic and admin updates may behave unexpectedly.
- Proposed resolution: Keep init range; document hardcoded overlap.
- Approval required: Yes (U14).

### 5.17 Anchor dictatorial root content (U15)

- Conflict: Signers can commit any root (2-of-3 threshold); exit pays leaves
  that pass guards. This is a trust boundary, not a preventable on-chain
  replay.
- Citations: `SETTLEMENT-SPEC.md` 6.2; `PHASE-4D-5B-3` U15, L1, L6.
- Consequence: A compromised signer set can anchor inflated liabilities.
- Proposed resolution: Accept as trust boundary; rely on verifier, solvency
  checks and monitoring.
- Approval required: Yes (U15).

### 5.18 Init parameters and admin timelock constants

- Conflict: Exit-delay, admin-timelock, overlap and clock-tolerance values
  are locked (Phase 4D-5B-0). Any change needs an explicit new policy
  decision. R8/R9/R10 risks remain.
- Citations: `SETTLEMENT-SPEC.md` 2; `SOLANA-CONTRACT-SPEC.md` 14.2.6.
- Consequence: Low; constants are fixed but must not drift.
- Proposed resolution: No change without explicit policy decision.
- Approval required: Yes for any change.

## 6. Explicit user-approval requirements

The following items require explicit product-owner approval before
implementation. None are silently decided by this integration:

| ID | Item | Recommended resolution | Status |
|---|---|---|---|
| U1 | Adopt leaf v3 (reserved + domain/program/epoch binding) | Adopt v3 | Pending |
| U3 | Claim check vs payout-zero order | Claim first (E30), then payout | Pending |
| U5 | Freeze scope code fix | Remove freeze checks from reserve/settle | Pending |
| U6 | Legacy kind=0 production gating | Build/runtime gate | Pending |
| U7 | Stake-tier and economics checks | Implement E74/E75 | Pending |
| U8 | Config/AccountState doc-code reconciliation | Reconcile docs to code | Pending |
| U9 | Post-anchor depositor with no leaf | Keep deterministic failure for v1 | Pending |
| U10 | Reserved stake trapped if settlement unavailable | Future refund policy or accept L4 | Pending |
| U11 | Exit completion and deactivation | One-way, no global flag | Pending |
| U12 | Leaf-set publication requirement | Mandate publication before next epoch | Pending |
| U13 | Exit event fields and E39 | Specified fields; merge E39 into E37 | Pending |
| U14 | Exit delay range and overlap input | Keep init range; document hardcoded overlap | Pending |
| U15 | Anchor dictatorial root content | Accept trust boundary | Pending |
| U16 | Deposits during Exit Mode (A vs B) | Alternative B (reject deposits) | Pending |
| U17 | Exit claim seed change | `[\"claim\", 2, epoch_le, wallet]` | Pending |
| U18 | Remove Fresh Branch entirely | Adopt Option C | Approved and integrated by this report |

Additionally, the legal gate in `SETTLEMENT-SPEC.md` Section 13 remains open
and blocks real-money mode until cleared.

## 7. Commands and validation results

Commands run (in `verify-worktree`):

- `git status` — branch `verify/phase-4d-4-audit`, starting HEAD
  `74229e106ef6198ec6e562f2e47f20db8aa6242a`, clean tracked tree.
- `git diff --check` — passed (no whitespace errors).
- `git diff --stat` — only `docs/SETTLEMENT-SPEC.md` and
  `docs/SOLANA-CONTRACT-SPEC.md` modified prior to this report; report file
  added.
- `git diff --name-only` — confirms the two authorized spec files only
  (plus the new report).

Validation:
- No production code compiled or changed.
- No tests run (documentation-only phase).
- No account layout or program behavior changed.

Final HEAD: this commit (recorded by git rev-parse HEAD after commit). Starting HEAD was
`74229e106ef6198ec6e562f2e47f20db8aa6242a`.

## 8. Final verdict

**ACCEPT WITH EXPLICIT LIMITATIONS.**

Option C is integrated into both official specifications. The Fresh Branch is
removed, `leaf_seq > state.seq` is rejected (E40), the equal branch requires
available/balance and reserved equality, the stale branch preserves reserved,
absent accounts cannot exit, and O9 is amended. Limitations L1-L8 and
residual risks R-1 to R-11 remain. Items U1, U3, U5, U6, U7, U8, U9, U10,
U11, U12, U13, U14, U15, U16, U17 remain pending explicit approval. The
legal gate remains open. Phase 4D-5B-4 has not started. A successful
documentation commit does not mean the Emergency Exit architecture is
approved.
