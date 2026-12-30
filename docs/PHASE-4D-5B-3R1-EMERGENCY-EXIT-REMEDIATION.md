# Phase 4D-5B-3R1 — Emergency Exit Critical Design Remediation

> **Historical report — partly superseded.** Preserved as evidence. Section 5
> and the Fresh Branch material are superseded by
> `docs/PHASE-4D-5B-3R2-SNAPSHOT-SEQUENCE-CONSISTENCY-AUDIT.md`: the Fresh
> Branch is removed (`leaf_seq > state.seq` fails E40), and exit is
> permissionless with the wallet as a non-signer.

Status: **design and documentation only**. This document does not change
production code, tests, account layouts, PDA seeds, constants, configuration or
contract behavior. It is not a security approval and not permission to deploy or
move user money. The legal gate in `docs/SETTLEMENT-SPEC.md` Section 13
remains open.

This report is a remediation of `docs/PHASE-4D-5B-3-EMERGENCY-EXIT-ARCHITECTURE-AUDIT.md`
(Phase 4D-5B-3). It does not modify that report. It resolves the three
critical design concerns raised after that audit and restates the resulting
state machine, amendments, tests and acceptance criteria.

## 0. Branch and preflight

- Repository: `starliTrade/PULSAR-DUEL`.
- Worktree: `verify-worktree`.
- Branch: `verify/phase-4d-4-audit` (verified; not switched).
- Starting HEAD: `79be6c4c7a1b370bca2cb13b09ade9c31b2a0b2d` (verified).
- Tracked working tree before this task: clean; untracked build artifacts only
  (`.anchor/`, `target/`).
- Only documentation is changed by this task. No production code, test code,
  account layout, dependency, program ID or contract behavior is changed.

## 1. Executive decision

**Verdict: ACCEPT WITH EXPLICIT LIMITATIONS.**

The three critical concerns are resolved as follows:

1. **Claim PDA replay (same epoch, different leaf).** The proposed seed
   `["claim", 2, leaf_hash, wallet]` is **rejected**. It allows two distinct
   leaves for the same wallet and epoch to produce two different claim PDAs,
   which is an on-chain replay vulnerability that does not depend on the
   off-chain verifier. The adopted seed is `["claim", 2, epoch_le, wallet]`
   (Section 3). This closes the same-epoch double-claim on-chain: a second
   claim for the same wallet in the same epoch always fails `ClaimExists`
   (E30) before payout computation, regardless of leaf hash. The actual leaf
   hash is preserved in `Claim.id`. No account layout changes.
2. **Deposits during Exit Mode.** Two alternatives are evaluated (Section 4).
   Recommendation: **reject new deposits after Exit Mode activation**
   (Alternative B), subject to explicit product-owner approval, because it
   stops the post-anchor depositor set from growing and removes the need for a
   proof-free state-fallback path that would require a layout change. The
   current design (deposits allowed) is retained until approval.
3. **Fresh-leaf / reserved reconciliation.** The current guard
   (`leaf_seq > state.seq` requires `leaf_available >= state.available`) is
   **insufficient** when `leaf_reserved` differs from `state.reserved`. The
   guard is extended to also require `leaf_reserved >= state.reserved`
   (Section 5). This prevents a fresh leaf from committing less reserved
   stake than the on-chain state holds, which would otherwise make reserved
   stake unaccounted for after exit.

Explicit limitations that prevent a plain `ACCEPT`:

- L1: Specification contradictions C1-C10 from the Phase 4D-5B-3 audit remain
  and must be resolved by approval before implementation (leaf v3, available/
  reserved, claim ordering, freeze scope, legacy kind=0, economics checks,
  layout reconciliation).
- L2: A malformed root with two leaves for one wallet can still permit
  sequential exit payouts across epochs. This is a trust-boundary limitation:
  the on-chain state machine prevents stale re-claim (available = 0 after the
  first exit), but a later anchor that did not reflect the exit can still
  carry a fresh leaf with available > 0. The public verifier and tree builder
  must reject duplicate wallet keys. This is not a preventable on-chain
  replay for a single epoch; it is a data-integrity failure across epochs.
- L3: A wallet that deposits before Exit Mode opens but after the last anchor
  has no leaf in the latest root and cannot exit until the next anchor. If
  anchors stop permanently, that wallet depends on normal withdrawal.
- L4: Stake held in an open match (`reserved`) cannot be exited. If
  settlement cannot be produced, that stake stays locked. No permissionless
  cancel or refund instruction exists in v1.
- L5: Proof generation requires the published leaf set. If it is not
  published before the server disappears, inclusion proofs cannot be built.
- L6: Solvency, leaf-set correctness, fee accounting and ledger correctness
  are off-chain verifier obligations; the program does not check them at
  anchor or exit.
- L7: R5 legal holds block exit by design until `order_end` or a valid lift
  document.

The preventable on-chain replay vulnerability (two distinct leaves for the
same wallet in one epoch both claimable) is **not** classified as merely an
off-chain trust limitation. It is closed on-chain by the epoch-keyed claim
seed (Section 3.8).

## 2. Root-cause analysis

### 2.1 Concern 1 — Claim PDA replay

**Root cause.** The claim PDA seed includes the leaf hash:
`["claim", kind=2, leaf_hash, wallet]`. The leaf hash is a function of the
leaf fields, including `available`, `reserved`, `seq` and `epoch`. Two leaves
for the same wallet in the same epoch that differ in any of those fields
produce two different leaf hashes and therefore two different claim PDAs.
Both PDAs are unused, so both claims succeed and both pay. The on-chain
program cannot tell that the two leaves describe the same wallet in the same
epoch, because the seed binds the claim to the leaf, not to the wallet+epoch.

This is an on-chain defect: it does not depend on signer compromise or on
the off-chain verifier. Any party that can produce two valid inclusion proofs
for the same wallet in the same root (which requires a malformed tree, but
the on-chain program does not detect that) can claim twice. Even with an
honest tree builder, the seed design itself permits the double claim if a
duplicate leaf ever exists.

### 2.2 Concern 2 — Deposits during Exit Mode

**Root cause.** The current design (Phase 4D-5B-3 Section 10) keeps
`deposit` allowed while `exit_mode == true`. A deposit after the last anchor
creates an `AccountState` with `available > 0` and `seq` advanced, but the
wallet has no leaf in the latest root. `exit` requires an inclusion proof
against the latest root, so that wallet cannot exit until the next anchor.
If anchors stop permanently, the deposit is reachable only through normal
withdrawal, which requires two threshold signers and a receipt — i.e. a
server. This is L3.

The audit explicitly rejected a proof-free state-fallback exit path (Section
8.1 of the audit) because combining it with the fresh-leaf rule creates a
double-payment path: a proof-free payout can consume `state.available` while
an already-anchored newer leaf still includes that balance and passes
`leaf_seq > state.seq` on a later claim. Preventing that needs an on-chain
per-epoch paid marker or a claim-shape change, which is a layout change (U9).

So the current design has an unresolved tension: freedom to deposit during
exit vs. safety of those deposits during a permanent outage.

### 2.3 Concern 3 — Fresh-leaf reserved reconciliation

**Root cause.** The exit payout rule (Phase 4D-5B-3 Section 4.4, step 15)
for the fresh branch (`leaf_seq > state.seq`) requires
`leaf_available >= state.available` but does not constrain `leaf_reserved`
against `state.reserved`. After exit, `reserved` is preserved unchanged
(`state.reserved`), while `available` becomes 0 and `seq` becomes
`leaf_seq`. If a malformed fresh leaf has `leaf_reserved < state.reserved`,
the leaf commits less reserved than the on-chain state holds. The exit then
preserves `state.reserved` (which is larger than the leaf committed), so the
on-chain reserved exceeds the committed liability for that wallet. This
makes reserved stake unaccounted for in the committed root, breaking the
solvency/completeness accounting (Section 7 of the audit) without any
on-chain failure.

Concretely, the invariant `Paid + state.available + state.reserved` is
preserved by the exit itself (payout = leaf_available >= state.available, so
Paid rises by at least available, available drops to 0, reserved unchanged),
but the *committed* total for the wallet can be lower than the on-chain
reserved, so a later verifier sees an unaccounted reserved amount.

## 3. Claim PDA replay / duplicate wallet leaves

### 3.1 Problem restatement

Claim PDA seeds today: `["claim", kind_u8, id, payee]`, where for exit
`kind = 2` and `id = leaf_hash`. Two different leaf hashes for the same
wallet in the same epoch yield two different claim PDAs. Both are unused, so
both exit claims succeed. The on-chain program cannot detect that the two
leaves describe the same wallet in the same epoch.

### 3.2 Alternatives evaluated

| Option | Seed | Replay protection | Notes |
|---|---|---|---|
| Current (rejected) | `["claim", 2, leaf_hash, wallet]` | Per leaf only. Two leaves for same wallet+epoch produce two claims. | On-chain replay vulnerability (2.1). |
| A — wallet only | `["claim", 2, wallet]` | One claim per wallet ever. | Too strong: a wallet that exits in epoch E could never exit again in epoch E+1 (e.g. after a new credit). Breaks the "exit again under a later latest root" behavior (O9, 8.6). Also makes cross-epoch exits impossible without a close instruction, which does not exist. |
| B — epoch + wallet (selected) | `["claim", 2, epoch_le, wallet]` | One claim per wallet per epoch. Different leaves in the same epoch share the claim PDA and the second fails E30. Across epochs, the claim PDA differs, so a later exit is allowed if the state permits. | Closes the same-epoch double claim on-chain. Preserves cross-epoch exit. No layout change. |
| C — epoch + wallet + seq | `["claim", 2, epoch_le, wallet, seq_le]` | Per wallet per epoch per seq. | Still allows two leaves with different seq in the same epoch to claim twice (seq differs). Does not close the vulnerability. Rejected. |
| D — global per-wallet marker | A new account/field marking "exited in epoch E". | One per wallet ever or per epoch depending on design. | Requires account layout change (new field or new PDA). Rejected for v1 (no layout changes without approval; U9/U11). |

### 3.3 Final recommendation

Adopt **Option B**: claim PDA seed for exit is
`["claim", 2, epoch_le_bytes(8), wallet]`.

- `epoch_le_bytes` is the 8-byte little-endian encoding of
  `epoch_head.epoch` (the latest epoch). It is taken from the on-chain
  `EpochHead`, not from instruction data, so the caller cannot choose a
  different epoch to mint a different PDA.
- The seed is derived inside the program from the verified latest epoch head
  and the wallet signer. The caller supplies no epoch bytes in the seed; the
  epoch comes from the account.
- `Claim.id` stores the actual `leaf_hash` (32 bytes) for audit and dispute
  purposes. The seed no longer contains the leaf hash, but the stored field
  preserves it. No account layout change: `Claim.id` already exists as
  `[u8; 32]`.
- `Claim.source_epoch` is set to `epoch_head.epoch` (as already specified).
- `Claim.kind = 2` (exit), unchanged.
- `Claim.payee = wallet`, unchanged.

This is a seed change only. It does not change the `Claim` struct, its
SIZE (107), or any field. It changes only how the PDA address is derived
for exit claims.

### 3.4 Deterministic error behavior for a second claim

Check order (from Phase 4D-5B-3 Section 4.4) already places the claim PDA
emptiness check (step 14) before the payout rule (step 15). With the new
seed:

1. First exit for wallet W in epoch E: claim PDA `["claim", 2, E, W]` is
   empty -> creation succeeds, payout proceeds.
2. Second exit for the same wallet W in the same epoch E (same or different
   leaf hash): claim PDA `["claim", 2, E, W]` already exists -> fail
   `ClaimExists` (E30) at step 14, before payout computation. No state
   write, no transfer, no event. Deterministic.
3. If the second attempt also has a stale leaf or zero payout, the claim
   check still fires first (E30), because step 14 precedes step 15. This
   resolves conflict C3 (claim-before-payout ordering) for the exit path.

The same-epoch double claim is therefore closed on-chain independently of
the off-chain verifier, the tree builder, or signer honesty. The program
does not need to know whether two leaves exist; it only needs the wallet and
the latest epoch, both of which are on-chain.

### 3.5 Behavior across subsequent epochs

- Epoch E+1: the claim PDA is `["claim", 2, E+1, W]`, a different address.
  A new claim is allowed if the state permits.
- After a successful exit in epoch E: `state.available = 0`,
  `state.seq = max(leaf_seq, state.seq)`, `state.reserved` unchanged.
  In epoch E+1, if a leaf for W exists with `leaf_seq > state.seq` and
  `leaf_available >= state.available` (0) and `leaf_reserved >= state.reserved`
  (Section 5), the fresh branch pays `leaf_available`. If the leaf was
  updated to reflect the exit (available = 0), payout is 0 -> `PayoutZero`
  (E41). If the leaf was not updated (still shows available > 0), the
  claim pays again. This is the cross-epoch case (L2): it requires a
  subsequent anchor that did not reflect the exit, i.e. a data-integrity
  failure, not a single-epoch replay.
- The state machine (available = 0 after exit) means a stale leaf in a later
  epoch pays `state.available` = 0 -> E41. Only a fresh leaf (higher seq)
  with available > 0 can pay again, and that requires an anchor that
  advanced seq without zeroing available — a malformed or un-updated leaf
  set.

### 3.6 Adversarial scenarios (two distinct leaves for one wallet)

| Scenario | Setup | Transaction | Expected result | Protected invariant |
|---|---|---|---|---|
| A-CLAIM-1 | Exit mode open; root contains two leaves for W: L1=(seq s, avail a) and L2=(seq s+1, avail a') in the same epoch E. | W submits L1 proof. | Success; payout a (or a' per fresh rule); claim PDA `["claim",2,E,W]` created. | First spend. |
| A-CLAIM-2 | Same as A-CLAIM-1, after A-CLAIM-1 succeeded. | W submits L2 proof (different leaf hash). | Fail `ClaimExists` (E30) at claim check (step 14), before payout. No state change, no transfer, no event. | One claim per wallet per epoch, on-chain, independent of leaf hash. |
| A-CLAIM-3 | Same as A-CLAIM-1. | W submits L1 proof a second time. | Fail `ClaimExists` (E30). | Replay of identical leaf also blocked. |
| A-CLAIM-4 | Two leaves for W in epoch E; W exits with L1; epoch advances to E+1 with a leaf L3 for W showing available > 0 (un-updated). | W submits L3 proof in epoch E+1. | Success if L3 is fresh and passes guards; payout = L3.available. This is the cross-epoch double pay (L2) and requires a malformed/un-updated subsequent root. | State machine cannot prevent a fresh leaf in a later epoch; verifier must reject duplicate/un-updated leaves. |
| A-CLAIM-5 | Two leaves for W in epoch E; W exits with L1; epoch advances to E+1 with a leaf L3 showing available = 0. | W submits L3 proof. | Fail `PayoutZero` (E41). No double pay. | Updated leaf correctly reflects exit. |
| A-CLAIM-6 | W has no leaf in epoch E (omitted). | W submits any proof. | Fail `ProofInvalid` (E37). No claim, no transfer. | Missing liability cannot claim. |
| A-CLAIM-7 | Attacker A submits W's leaf proof and amounts, signed by A. | `exit` signed by A with W's data. | Fail `ProofInvalid` (E37) (leaf binds wallet W; recomputed hash uses W, not A) or `WalletMustSign` (E04) (A is not W). No claim. | Wallet binding; user binding. |
| A-CLAIM-8 | Prefunded claim PDA `["claim",2,E,W]` with 1 lamport by a third party. | W's valid exit. | Prefund-safe creation succeeds; excess retained; claim written. No denial of service. | Prefund-safe creation (2E-1R). |

### 3.7 Does this close the on-chain double-claim independently of the verifier?

**Same epoch: yes.** The claim PDA is now keyed by `(kind=2, epoch, wallet)`. The epoch comes from the verified on-chain `EpochHead`, not from instruction data. Two leaves for the same wallet in the same epoch produce the same claim PDA. The second claim fails E30 at step 14, before payout. The program does not need to inspect the leaf set, detect duplicates, or trust the verifier. This is a pure on-chain replay prevention.

**Cross epoch: no, not fully.** A later epoch with a leaf that did not reflect the exit can still pay. Preventing that requires either (a) the off-chain verifier/tree builder rejecting un-updated leaves (L2, L6), or (b) an on-chain per-epoch paid marker that records which wallets exited, which is a layout change (U9, U11). The state machine ensures that a *stale* leaf in a later epoch pays 0 (E41), so only a *fresh* (higher seq) un-updated leaf can double-pay. A fresh un-updated leaf means an anchor advanced `seq` without zeroing `available` — a data-integrity failure that the verifier must catch.

**Conclusion.** The epoch-keyed seed closes the preventable on-chain replay (same epoch, different leaf) that the audit's leaf-keyed seed left open. It does not close the cross-epoch data-integrity case, which is a genuine trust boundary already recorded as L2 and must not be misclassified as a preventable on-chain replay.

## 4. Deposits during Exit Mode

### 4.1 Current design

Phase 4D-5B-3 specifies `deposit` is not blocked by `exit_mode` (T-EXIT-DEPOSIT, Section 10). `deposit` is blocked only by `paused`. Exit mode blocks only `reserve_match` (E73). A post-anchor depositor has no leaf in the latest root and cannot exit until the next anchor (L3).

### 4.2 Alternative A — Continue allowing deposits + safe exit for post-anchor deposits

**Mechanism.** Keep `deposit` allowed during exit mode. Provide an exit path for wallets with no leaf in the latest root, e.g. a proof-free state-based payout or a per-epoch credit inclusion mechanism.

**Evaluation.**

- Maximum Freedom × Maximum Security: maximizes freedom (users can still deposit during a crisis). But the "safe exit for post-anchor deposits" half requires either (i) a proof-free payout path, which the audit explicitly rejected (Section 8.1) because it creates a double-payment path with the fresh-leaf rule, or (ii) an on-chain per-epoch paid marker / claim-shape change, which is a layout change (U9). Neither is available in v1 without approval.
- Server permanently unavailable: post-anchor deposits remain trapped (reachable only via normal withdrawal needing 2 signers). Freedom to deposit into a permanently unavailable system is freedom to lose access. This is a security failure for those depositors.
- Latest epoch permanently stale: same as above; new deposits have no leaf and cannot exit.
- New and existing wallets: existing wallets with leaves can exit. New wallets (post-anchor depositors) cannot. Asymmetric and surprising.
- Atomicity and replay protection: the fresh-leaf double-pay risk (audit 8.1) means a proof-free path is not safe without layout changes. A deposits-allowed design with no safe exit is worse than no deposits.
- Existing AccountState and Claim layouts: unchanged, but the safe-exit half cannot be implemented without a layout change (U9).
- Solvency and completeness: post-anchor deposits raise `total_liabilities` only if anchored; until then they are invisible to the verifier. Completeness checks fail for those wallets.
- No reliance on a central server: a post-anchor depositor in a permanent outage has no exit path under Alternative A. Violates the "no trapped funds" goal.

**Verdict for A:** maximizes freedom in name only; in a permanent outage it traps new depositors and cannot provide a safe exit without a layout change. Not recommended for v1.

### 4.3 Alternative B — Reject new deposits after Exit Mode activation

**Mechanism.** `deposit` fails with a new error (e.g. `ExitModeActive` / reuse `ExitModeActive` E73 or a dedicated `DepositsDisabledInExitMode`) when `config.exit_mode == true`. No new funds enter the vault after exit mode opens. All wallets with `available > 0` at the moment exit mode opens are either (a) in the latest root (if their last transition was anchored) or (b) post-anchor depositors (L3). The set of post-anchor depositors stops growing.

**Evaluation.**

- Maximum Freedom × Maximum Security: restricts freedom to deposit during an emergency. Justification: exit mode is an emergency state; depositing into a system that is shutting down (anchors may have stopped, signers may be unavailable) is not a freedom that protects the depositor. The restriction cites a security reason (preventing trapped funds and insolvency growth), satisfying the principle.
- Server permanently unavailable: no new deposits enter the trap. Post-anchor depositors who already deposited before exit mode opened still face L3, but the problem does not grow. Normal withdrawal (if signers available) remains a path.
- Latest epoch permanently stale: same; the stale set is frozen at exit-mode-open time.
- New and existing wallets: existing wallets can still exit via Merkle proof. New wallets (created by deposit) cannot be created during exit mode, so no new trapped wallets. Asymmetric but safe: no one enters the trap after shutdown begins.
- Atomicity and replay protection: no new deposit transitions, so no new `seq` advances during exit mode from deposits. Exit claims serialize on account state. No interaction complexity added.
- Existing AccountState and Claim layouts: unchanged. No new fields needed.
- Solvency and completeness: `total_liabilities` stops growing at exit-mode-open time (no new deposits to anchor). The verifier checks the last anchored state. Simpler accounting.
- No reliance on a central server: consistent. Exit mode itself is the serverless path; blocking deposits prevents new server-dependent obligations.

**Verdict for B:** safer, simpler, no layout change, no double-pay risk, stops the trap from growing. Costs freedom to deposit during an emergency, which is a freedom that harms the depositor in a permanent outage. Recommended.

### 4.4 Comparison

| Criterion | Alternative A (allow + safe exit) | Alternative B (reject deposits) |
|---|---|---|
| Freedom to deposit during exit | Yes | No |
| Safe exit for post-anchor depositor | Requires layout change (U9) — not available in v1 | Not needed (no new post-anchor depositors after exit opens) |
| Permanent outage safety | Traps new depositors | No new traps |
| Layout changes required | Yes (per-epoch paid marker) | No |
| Double-pay risk | High (unless layout change) | None (no new deposits) |
| Solvency accounting | Growing, complex | Frozen at exit-open time |
| Implementation complexity | High | Low (one check) |
| Fits locked principle | Freedom without safety | Safety justifies restriction |

### 4.5 Recommendation

Recommend **Alternative B**: reject new deposits after Exit Mode activation, pending explicit product-owner approval. Until approval, the current design (deposits allowed) remains in force and L3 applies.

Rationale: Alternative A's "safe exit for post-anchor deposits" cannot be implemented safely in v1 without a layout change (U9) that is not approved. Allowing deposits without a safe exit actively harms depositors in a permanent outage. Alternative B removes the harm at the cost of a freedom that is only valuable while the system is healthy — and during an emergency the system is not healthy.

### 4.6 Policy decision requiring product-owner approval

This is a **locked-policy change** if adopted. The Phase 4D-5B-3 audit and the current spec treat deposits as allowed during exit mode ("by design"). Switching to Alternative B requires:

- Product-owner approval to amend `SETTLEMENT-SPEC` 8.5/8.6 and `SOLANA-CONTRACT-SPEC` 4.4 (deposit precondition) and the audit's T-EXIT-DEPOSIT expectation.
- A decision on whether `reserve_match` should also be re-checked (it is already blocked by exit mode, E73).
- A decision on whether a deposit attempted during exit mode should fail with a dedicated error code or reuse `ExitModeActive` (E73). Recommendation: dedicated `DepositsDisabledInExitMode` (new error, e.g. E76) for clarity, or reuse E73. This needs error-table approval.

Do not silently change the locked policy. Record the decision in Section 10 (U16) before implementation.

## 5. Fresh leaf / reserved reconciliation

### 5.1 Why the current guard is insufficient

Current guard (Phase 4D-5B-3 Section 4.4, step 15, fresh branch):

- `leaf_seq > state.seq`: require `leaf_available >= state.available`; else E40.
  Payout = `leaf_available`; new_seq = `leaf_seq`.
- Reserved is not constrained and is preserved (`state.reserved` unchanged).

Counterexample (unaccounted reserved):

- State S = (seq=5, available=10, reserved=10). Total = 20.
- Leaf L = (seq=6, available=12, reserved=3). Total = 15.
- Guard: leaf_available(12) >= state.available(10) -> passes.
- Exit pays 12. New state = (seq=6, available=0, reserved=10). Total = 10.
- Paid rose by 12; available dropped by 10; reserved unchanged at 10. Paid+balance
  changed by +2, violating "no decrease" is not violated (it increased), but the
  committed total (15) is less than the on-chain reserved (10) + paid increase...
  More precisely: the leaf committed only 3 reserved, but state holds 10
  reserved. The 7 reserved difference is unaccounted for in the committed root.
  Solvency/completeness checks see a mismatch: on-chain reserved > committed
  reserved. No on-chain error fires. This is a silent accounting defect.

So the guard prevents underpaying *available* but not under-committing *reserved*.

### 5.2 Exact safe conditions

Let S = (seq_s, avail_s, res_s) be the on-chain AccountState (absent account
treated as (0, 0, 0)). Let L = (seq_l, avail_l, res_l) be the leaf fields
from the verified inclusion proof. Let total_l = avail_l + res_l (checked,
overflow fails E22). Epoch E is the latest.

The exit payout rule, with the added reserved guards:

**Fresh branch** (`seq_l > seq_s`):
- Require `avail_l >= avail_s` (E40 otherwise). [existing]
- Require `res_l >= res_s` (E40 otherwise). [NEW]
- Payout = `avail_l`.
- New state: seq = `seq_l`, available = 0, reserved = `res_s` (preserved,
  unchanged). Freeze fields preserved.
- Rationale: the leaf must commit at least as much available and at least as
  much reserved as the on-chain state holds. The leaf is a newer snapshot; it
  may commit more (credits/reservations that advanced seq), but never less.
  Reserved is preserved from state (not overwritten by the leaf) because
  reserved is tied to actual MatchEscrow PDAs; the leaf's reserved is a
  commitment check, not a write source.

**Equal branch** (`seq_l == seq_s`):
- Require `avail_l == avail_s` (E40 otherwise). [existing]
- Require `res_l == res_s` (E40 otherwise). [existing]
- Payout = `avail_l`.
- New state: seq = `seq_s`, available = 0, reserved = `res_s` (unchanged).

**Stale branch** (`seq_l < seq_s`):
- Payout = `avail_s`.
- New state: seq = `seq_s`, available = 0, reserved = `res_s` (unchanged).
- Leaf fields for amount are ignored for payout. No reserved check against the
  leaf (the leaf is older; its reserved is superseded by state). Proof must
  still verify against the latest root.

**All branches:**
- `payout == 0` fails `PayoutZero` (E41).
- `total_l = avail_l + res_l` must be computed with checked addition (E22 on
  overflow).
- `seq_l == 0` with `total_l > 0` is invalid (Contract Spec 4.4: a leaf with
  total > 0 must have seq > 0). Fail E37 (proof invalid) or a dedicated check.

Additional invariant enforced: after exit, `Paid + state.available + state.reserved`
does not decrease, and `state.reserved` never exceeds the committed reserved
of the latest leaf that was fresh (when the fresh branch was used). When the
stale branch is used, state.reserved is unchanged and already backed by a
prior fresh/equal leaf or by the deposit/reservation history.

### 5.3 Why reserved is preserved, not overwritten

Reserved stake is locked in open `MatchEscrow` PDAs. The authoritative
reserved amount is the on-chain `state.reserved`, which is updated by
`reserve_match` and `settle_match`. Overwriting it with `leaf_reserved` (from
an anchored snapshot) could create phantom reserved (if leaf_reserved >
state.reserved) or erase real reserved (if leaf_reserved < state.reserved,
but that is now blocked by the guard). Preserving state.reserved is the
conservative choice and keeps reserved tied to actual escrows. The guard
ensures the leaf at least covers state.reserved, so no reserved is
unaccounted for.

### 5.4 Adversarial examples

| ID | State S | Leaf L | Branch | Guard result | Payout | New state | Notes |
|---|---|---|---|---|---|---|---|
| R-1 | (5, 10, 10) | (6, 12, 10) | Fresh | pass (12>=10, 10>=10) | 12 | (6, 0, 10) | Credit scenario; reserved equal. |
| R-2 | (5, 10, 10) | (6, 12, 3) | Fresh | fail E40 (3 < 10) | none | unchanged | Unaccounted reserved blocked. |
| R-3 | (5, 10, 10) | (6, 8, 12) | Fresh | fail E40 (8 < 10) | none | unchanged | Underpay available blocked. |
| R-4 | (5, 10, 10) | (6, 8, 8) | Fresh | fail E40 (both) | none | unchanged | Both under. |
| R-5 | (5, 10, 10) | (6, 12, 12) | Fresh | pass | 12 | (6, 0, 10) | More reserved in leaf; state reserved preserved (10). Guard passes. |
| R-6 | (5, 10, 10) | (5, 10, 10) | Equal | pass | 10 | (5, 0, 10) | Exact match. |
| R-7 | (5, 10, 10) | (5, 10, 9) | Equal | fail E40 (res mismatch) | none | unchanged | Reserved mismatch. |
| R-8 | (5, 10, 10) | (5, 9, 10) | Equal | fail E40 (avail mismatch) | none | unchanged | Available mismatch. |
| R-9 | (5, 10, 10) | (4, 99, 99) | Stale | n/a (no guard) | 10 | (5, 0, 10) | Stale leaf ignored; pays state.available. No underpay. |
| R-10 | (5, 0, 10) | (6, 5, 10) | Fresh | pass (5>=0, 10>=10) | 5 | (6, 0, 10) | Post-settlement credit; exit pays new available. |
| R-11 | (5, 0, 10) | (5, 0, 10) | Equal | pass | 0 -> E41 | unchanged | Zero payout rejected. |
| R-12 | (0, 0, 0) (absent) | (1, 5, 0) | Fresh | pass (5>=0, 0>=0) | 5 | (1, 0, 0) | New wallet first anchor then exit. |
| R-13 | (5, 10, 10) | (6, 10, 10) with total overflow (avail+res > u64::MAX) | Fresh | fail E22 | none | unchanged | Checked arithmetic. |
| R-14 | (5, 10, 10) | (6, 10, 10) but seq_l=0 with total>0 | Fresh | fail E37 (seq must be >0 for total>0) | none | unchanged | Seq validity. |

Expected invariant for all rows: `Paid + state.available + state.reserved` never
decreases; `state.reserved` after exit <= committed reserved of the leaf used
(in fresh/equal branches); no reserved becomes unaccounted.

## 6. Full duplicate-leaf state-machine audit

This section re-evaluates the scenarios from the Phase 4D-5B-3 threat model
(Section 3) and state machine (Section 4) under the two changes above: the
epoch-keyed claim seed and the extended reserved guard. Outcomes that differ
from the prior audit are marked.

### 6.1 Scenario outcomes

| Scenario | Setup | Expected outcome | Changed by this remediation? |
|---|---|---|---|
| Two leaves for one wallet, one epoch | Root has L1, L2 for W in epoch E; exit mode open. | First claim (either leaf) succeeds and creates claim PDA `["claim",2,E,W]`. Second claim (other leaf) fails E30 at claim check. **On-chain double claim closed.** | Yes — prior audit allowed both to pay (L2 on-chain). Now closed for same epoch. |
| Same wallet, different epochs | W exits in E; E+1 leaf for W shows available > 0 (un-updated). | Claim in E+1 succeeds if fresh and passes guards. Cross-epoch double pay (L2). Requires malformed subsequent root. | No change; this is the trust boundary. |
| Same wallet, different epochs (updated leaf) | W exits in E; E+1 leaf for W shows available = 0. | Claim in E+1 fails E41. No double pay. | No change. |
| Concurrent claims (same leaf) | Two txs submit identical valid proof in same slot. | Solana serializes on claim PDA + account state. First creates claim; second fails E30. One transfer. | No change. |
| Concurrent claims (two leaves, same epoch) | Two txs submit L1 and L2 for W in same epoch. | Serialized on claim PDA `["claim",2,E,W]`. First creates it; second fails E30. One transfer. **On-chain double claim closed.** | Yes — prior seed allowed both. |
| Claim replay after later epoch | First exit paid in E; later submit old proof/claim. | Old epoch fails E34 (if epoch differs); same claim PDA fails E30 (if same epoch). Stale state pays 0 -> E41. No double pay. | No change (state machine already covered). |
| Claim PDA prefunding | Third party sends 1 lamport to `["claim",2,E,W]`. | Prefund-safe creation succeeds; excess retained; claim written. No denial of service. | No change (already specified). |
| Failed token transfer rollback | Valid exit; destination ATA frozen or vault insufficient. | transfer_checked fails E66; claim PDA not created (or rolled back); state unchanged; no event; rent returned. | No change (already specified). |
| AccountState missing | Wallet never deposited; no AccountState PDA. | Treated as (0,0,0). Fresh leaf passes if avail_l >= 0 and res_l >= 0. Exit pays avail_l; creates state with seq=leaf_seq, available=0, reserved=0. | No change (already specified). |
| AccountState stale (older seq) | State seq < leaf seq (credit in flight). | Fresh branch (with reserved guard). Pays leaf_available. | Reserved guard added (Section 5). |
| AccountState newer (stale leaf) | State seq > leaf seq (post-anchor transition). | Stale branch pays state.available. Leaf ignored for amount. | No change. |
| Equal seq, mismatched available/reserved | State seq == leaf seq but avail or res differs. | Fail E40. No claim, no transfer. | Reserved equality already required; now explicit. |
| Exit followed by match settlement | W exits with available a, reserved r (open match). Later settle_match lands. | Exit: state (seq', 0, r), claim created, payout a. Settle: reserved -= stake, credits winner/refund to available, seq += 1. No double pay; settlement continues (no exit-mode check, no freeze check per spec). | No change (already specified; reserved guard ensures r accounted). |
| Exit followed by normal withdrawal | W exits (available 0). Later a credit raises available; withdrawal receipt submitted. | Exit writes (seq', 0). Withdrawal receipt built on old balance fails prev_* (E28). After a credit (seq'' > seq', available > 0), withdrawal succeeds from new state. | No change (already specified). |
| Exit with active R1-R4 freeze | Freeze active (now_ts < frozen_until). | Fail E45. No claim/state/transfer. After expiry, exit succeeds without release. | No change. |
| Exit with active R5 hold | freeze_kind=2, order_end future or 0. | Fail E45. After order_end passes, success; lift-document path tested separately. | No change. |
| Exit while paused | paused=true, exit_mode=true. | Success (no pause check in exit). | No change. |
| Open exit mode while paused | paused=true, exit_mode=false, delay met. | Success (no pause check in open_exit_mode). | No change. |
| Deposit during exit mode | exit_mode=true, not paused. | Currently success (T-EXIT-DEPOSIT). If Alternative B approved, fail DepositsDisabledInExitMode. | Conditional on approval (Section 4.6). |
| Anchor during exit mode | exit_mode=true, valid anchor. | Success; head advances; old proof now E34. | No change. |
| Reserve during exit mode | exit_mode=true. | Fail E73 (ExitModeActive). | No change. |
| Settle during exit mode | exit_mode=true, valid receipt. | Success (no exit-mode check). | No change. |

### 6.2 State invariants (unchanged, restated)

- I8 (from audit): no transition decreases `Paid + state.available + state.reserved`.
- Exit writes `available = 0`, `reserved` unchanged, `seq = max(leaf_seq, state.seq)`.
- One claim per leaf hash historically; now one claim per (epoch, wallet) for exit.
- `seq` never decreases (I4).
- Reserved is never paid by exit; reserved changes only via reserve/settle.

The reserved guard (Section 5) adds a committed-accounting invariant: in the
fresh branch, `res_l >= res_s`, so the leaf commits at least the on-chain
reserved. This keeps reserved from becoming unaccounted in the committed root.

## 7. Spec consistency — exact amendments

### 7.1 Affected files

| File | Sections affected | Amendment |
|---|---|---|
| `docs/SOLANA-CONTRACT-SPEC.md` | PDA table (Claim row): seed `["claim", kind_u8, id, payee]` with `id = leaf hash for exits` | Change exit claim seed to `["claim", 2, epoch_le, wallet]`. Keep `id = leaf_hash` stored in `Claim.id`. Add note: exit claim PDA is per (kind=2, epoch, wallet); the epoch is taken from the verified on-chain `EpochHead`, not from instruction data. |
| `docs/SOLANA-CONTRACT-SPEC.md` | Section 7.7 (exit instruction) check order / claim PDA | State claim PDA seeds for exit explicitly: `["claim", 2u8, epoch.to_le_bytes(), wallet]`. Keep `ClaimExists` (E30) before payout rule. |
| `docs/SOLANA-CONTRACT-SPEC.md` | Section 4.4 (AccountState) / exit payout rule | Add reserved guard to fresh branch: `leaf_seq > state.seq` requires `leaf_available >= state.available` AND `leaf_reserved >= state.reserved`. |
| `docs/SOLANA-CONTRACT-SPEC.md` | Error table (Section 11) | No new error code required for the reserved guard (reuse E40 `LeafStateMismatch`). If Alternative B approved, add `DepositsDisabledInExitMode` (recommended E76) or reuse E73. |
| `docs/SETTLEMENT-SPEC.md` | Section 6.1 (leaf) | Already amended to v3 by Phase 4D-5B-3 U1; no change from this remediation. |
| `docs/SETTLEMENT-SPEC.md` | Section 8.6 (Exit payout rule) | Add reserved guard to fresh branch. State that reserved is preserved from state, not overwritten by leaf. |
| `docs/SETTLEMENT-SPEC.md` | Section 8.5 (Emergency stop and exit) | If Alternative B approved: state that `deposit` is blocked when `exit_mode == true`. |
| `docs/SETTLEMENT-SPEC.md` | Section 8.6 (Claim PDA) | State exit claim PDA seed `["claim", 2, epoch, wallet]`; `Claim.id` stores leaf hash. |
| `docs/PHASE-4D-5B-3-EMERGENCY-EXIT-ARCHITECTURE-AUDIT.md` | Sections 4.1, 4.4, 13 | This remediation supersedes the claim seed and reserved guard in that report. The audit report itself is not modified; this report records the correction. Future implementation follows this report. |
| `programs/pulsar_settlement/src/lib.rs` | Claim PDA derivation (when exit is implemented) | Use epoch from verified EpochHead for exit claim seed, not leaf hash. (No code change in this phase.) |
| `programs/pulsar_settlement/src/lib.rs` | Exit payout rule (when implemented) | Add `leaf_reserved >= state.reserved` guard in fresh branch. (No code change in this phase.) |

### 7.2 Exact amendment text (proposed, for future implementation)

**Amendment A — Claim seed (SOLANA-CONTRACT-SPEC PDA table, Claim row):**

Replace:
> Claim | `["claim", kind_u8, id, payee]` | ... | `id`: `match_id` for match payouts, random 32-byte withdrawal ID for withdrawals, leaf hash for exits.

With:
> Claim | `["claim", kind_u8, id, payee]` | ... | `id`: `match_id` for match payouts, random 32-byte withdrawal ID for withdrawals, leaf hash for exits (stored in `Claim.id`). For exits (`kind = 2`), the PDA seed uses the latest epoch instead of the leaf hash: `["claim", 2u8, epoch.to_le_bytes(), wallet]`, where `epoch` is `EpochHead.epoch` verified on-chain. `Claim.id` still stores the leaf hash. This makes the claim PDA one per (kind=2, epoch, wallet), so two distinct leaves for the same wallet in one epoch cannot both be claimed.

**Amendment B — Exit payout rule (SETTLEMENT-SPEC 8.6 and SOLANA-CONTRACT-SPEC 7.7):**

In the fresh branch, change:
> If `seq_leaf > state.seq`: payout = `balance_leaf`; new state = `(seq_leaf, 0)`.

To:
> If `seq_leaf > state.seq`: require `available_leaf >= state.available` and
> `reserved_leaf >= state.reserved` (else `LeafStateMismatch` / E40); payout =
> `available_leaf`; new state = `(seq_leaf, 0, state.reserved)` (reserved
> preserved, not overwritten by the leaf).

**Amendment C — Deposits during exit (if Alternative B approved) (SETTLEMENT-SPEC 8.5, SOLANA-CONTRACT-SPEC 4.4):**

Add to `deposit` precondition: `exit_mode == false` (else `DepositsDisabledInExitMode`).
Add to Section 8.5: "When exit mode is active, new deposits are rejected.
Exit mode is an emergency state; no new funds enter the vault after it opens."

**Amendment D — Error table (SOLANA-CONTRACT-SPEC Section 11):**

If Alternative B approved, add:
> E76 | DEPOSITS_DISABLED_IN_EXIT_MODE | `deposit` called while `exit_mode == true` (if Alternative B approved; otherwise reuse E73).

## 8. Required future runtime tests

New tests added by this remediation (in addition to the Phase 4D-5B-3
Section 11 matrix):

| Test ID | Scenario | Expected |
|---|---|---|
| T-CLAIM-EPOCH-SEED | Two distinct leaves for same wallet in same epoch; claim with first then second. | First succeeds; second fails E30. Claim PDA address identical for both. |
| T-CLAIM-EPOCH-DIFF | Same wallet exits in epoch E; exits again in epoch E+1 with updated leaf (available=0). | Second fails E41. |
| T-CLAIM-EPOCH-PREFUND | Prefunded claim PDA `["claim",2,E,W]`. | Success; excess retained. |
| T-CLAIM-EPOCH-CROSS | Wallet exits in E; E+1 leaf un-updated (available>0). | Second pays (documents L2 cross-epoch double pay; verifier must reject un-updated leaf). |
| T-RESERVED-GUARD-PASS | Fresh leaf with reserved_l >= reserved_s. | Success. |
| T-RESERVED-GUARD-FAIL | Fresh leaf with reserved_l < reserved_s. | Fail E40; no change. |
| T-RESERVED-PRESERVED-AFTER-EXIT | Exit with reserved r; verify state.reserved == r after. | reserved unchanged. |
| T-DEPOSIT-EXIT-MODE (if B approved) | Deposit while exit_mode true. | Fail E76 (or E73). |
| T-DEPOSIT-EXIT-MODE-ALLOWED (if A retained) | Deposit while exit_mode true. | Success; state updated; no leaf; L3 applies. |
| T-CLAIM-SEED-NOT-CALLER-CHOSEN | Caller passes epoch bytes in instruction data attempting a different epoch. | Program uses EpochHead.epoch; mismatched/old epoch fails E34/E33. |

## 9. Remaining risks

| Risk | Severity | Description | Control |
|---|---|---|---|
| R-1 Compromised 2-of-3 signers | Critical (trusted) | Can anchor arbitrary roots; exit pays inflated leaves. | Verifier, solvency, monitoring, reserve. Unchanged (L1). |
| R-2 Duplicate wallet leaves (cross-epoch) | High | Un-updated leaf in a later epoch can pay again. | Verifier rejects duplicate/un-updated leaves; state machine blocks stale re-claim. On-chain limitation (L2). |
| R-3 Leaf/proof data unavailability | High | Missing publication blocks proof generation. | Publish per epoch, multiple publishers, cache. Unchanged (L5). |
| R-4 Post-last-anchor depositor has no leaf | High | Trapped until next anchor or normal withdrawal. | If Alternative B approved, no new traps after exit opens. Existing traps remain (L3). |
| R-5 Reserved stake in open match | High | Cannot exit reserved; trapped if settlement unavailable. | Settlement continues; future cancel/refund policy (U10). Unchanged (L4). |
| R-6 R5 legal hold blocks exit | Medium (legal) | order_end=0 or unresolved lift. | Legal lift procedure; runbook (L7). Unchanged. |
| R-7 Off-chain solvency/ledger correctness | High | Program does not enforce sum/completeness/fee. | Verifier, monitoring. Unchanged (L6). |
| R-8 Missing economic/stake checks in code | High | reserve_match accepts any stake >0; settle_match trusts fee. | Fix C6 before mainnet. Unchanged. |
| R-9 Freeze code blocks reserve/settle | Medium | Current code contradicts spec. | Fix C4. Unchanged. |
| R-10 Legacy kind=0 in production | Medium | Current build accepts legacy match payouts. | Fix C5. Unchanged. |

## 10. Explicit decisions requiring product-owner approval

| ID | Question | Recommended resolution | Blocks |
|---|---|---|---|
| U1 | Adopt leaf v3 | Adopt v3 (audit U1). | Leaf hash, proof verification. |
| U2 | Exit pays available only | Pay available only (audit U2). | Payout amount, state write. |
| U3 | Claim check vs payout-zero order | Claim first (E30), then payout (audit U3). | Deterministic errors. |
| U4 | Fresh-leaf underpayment guard | `avail_l >= avail_s` (audit U4). | I8. |
| U4a (NEW) | Fresh-leaf reserved guard | `res_l >= res_s` (this report, Section 5). | Reserved accounting. |
| U5 | Freeze scope code fix | Remove freeze checks from reserve/settle (audit U5). | Exit/freeze interaction. |
| U6 | Legacy kind=0 production gating | Build/runtime gate (audit U6). | Production risk. |
| U7 | Stake-tier and economics checks | Implement E74/E75 (audit U7). | Solvency. |
| U8 | Config/AccountState doc-code reconciliation | Reconcile docs to code or versioned change (audit U8). | Verifier layouts. |
| U9 | Post-anchor depositor with no leaf | Keep deterministic failure for v1 (audit U9). | L3. |
| U10 | Reserved stake trapped if settlement unavailable | Future permissionless refund policy or accept L4 (audit U10). | User freedom. |
| U11 | Exit completion and deactivation | One-way, no global flag (audit U11). | State machine. |
| U12 | Leaf-set publication requirement | Mandate publication before next epoch (audit U12). | Proof availability. |
| U13 | Exit event fields and E39 | Use specified ExitEvent fields; merge E39 into E37 (audit U13). | Event assertions. |
| U14 | Exit delay range and overlap input | Keep init range; document hardcoded overlap (audit U14). | Delay arithmetic. |
| U15 | Anchor dictatorial root content | Accept trust boundary (audit U15). | Scope. |
| U16 (NEW) | Deposits during Exit Mode (Alternative A vs B) | Alternative B (reject deposits) recommended (Section 4). | Deposit scope, L3 growth, error code. |
| U17 (NEW) | Exit claim seed change | `["claim", 2, epoch_le, wallet]` (Section 3). | Seed derivation, same-epoch replay closure. |

U17 is a seed change, not a layout change, so it does not require the
account-layout approval gate, but it does require explicit approval because
it changes the claim PDA derivation and the verifier's expected claim address.

## 11. Updated implementation acceptance criteria

In addition to the Phase 4D-5B-3 Section 13 criteria, the implementation is
acceptable only when all hold:

1. Exit claim PDA seed is `["claim", 2, epoch_le_bytes, wallet]`, with epoch
   taken from the verified on-chain `EpochHead`. `Claim.id` stores the leaf
   hash. No account layout change.
2. A second claim for the same wallet in the same epoch fails `ClaimExists`
   (E30) at step 14 (before payout computation), regardless of leaf hash.
   Verified by T-CLAIM-EPOCH-SEED and T-CONCURRENT-CLAIM.
3. Fresh-leaf branch requires both `leaf_available >= state.available` and
   `leaf_reserved >= state.reserved`. Verified by T-RESERVED-GUARD-PASS and
   T-RESERVED-GUARD-FAIL.
4. Reserved is preserved (not overwritten) on exit. Verified by
   T-RESERVED-PRESERVED and T-RESERVED-PRESERVED-AFTER-EXIT.
5. If Alternative B is approved: `deposit` fails when `exit_mode == true`.
   Verified by T-DEPOSIT-EXIT-MODE. If Alternative A is retained: L3 is
   documented and T-DEPOSIT-EXIT-MODE-ALLOWED passes.
6. Cross-epoch double pay (L2) is documented as a trust-boundary limitation,
   not misclassified as a preventable on-chain replay. The verifier rejects
   duplicate/un-updated leaves.
7. All Phase 4D-5B-3 Section 11 tests plus the new tests in Section 8 exist
   and pass in CI.
8. No artificial withdrawal caps, amount-based delays, match-count limits or
   manual exit approvals are introduced.
9. Only intended files change; no Config or account layout changes without
   separately approved spec revision.
10. CI is green for the exact commit with SBF build, typecheck and both test
    passes; report the exact CI URL and counts.

## 12. Final verdict

**ACCEPT WITH EXPLICIT LIMITATIONS.**

The three critical concerns are resolved at the design level:

- The preventable on-chain replay vulnerability (two distinct leaves for the
  same wallet in one epoch both claimable) is closed by the epoch-keyed
  claim seed. It is not classified as merely an off-chain trust limitation.
- The fresh-leaf reserved under-commitment is closed by the extended guard
  (`leaf_reserved >= state.reserved`).
- The deposits-during-exit tension is resolved by recommendation (Alternative
  B) with an explicit approval gate (U16); the current design is retained
  until approval.

Limitations L1-L7 and residual risks R-1 to R-10 remain and must be carried
into the implementation phase. No production code, test code, account layout,
dependency, program ID or contract behavior was changed by this remediation.
Phase 4D-5B-4 has not started.