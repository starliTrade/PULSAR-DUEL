# Phase 4D-5B-3R2 — Snapshot / Sequence Consistency Audit

Status: **design and documentation only**. This document does not change
production code, tests, account layouts, PDA seeds, constants, configuration or
contract behavior. It is not a security approval and not permission to deploy or
move user money. The legal gate in `docs/SETTLEMENT-SPEC.md` Section 13
remains open.

This report is a second remediation of
`docs/PHASE-4D-5B-3-EMERGENCY-EXIT-ARCHITECTURE-AUDIT.md` (Phase 4D-5B-3) and
supersedes the Fresh-branch and reserved-guard portions of
`docs/PHASE-4D-5B-3R1-EMERGENCY-EXIT-REMEDIATION.md` (Phase 4D-5B-3R1).
It does not modify either prior report. It records the correction and states
the resulting model.

## 0. Branch and preflight

- Repository: `starliTrade/PULSAR-DUEL`.
- Worktree: `verify-worktree`.
- Branch: `verify/phase-4d-4-audit` (verified; not switched).
- Starting HEAD: `85babbeb37431325a7da3e78d40d8afda9ef4bb4` (verified).
- Tracked working tree before this task: clean; untracked build artifacts only
  (`.anchor/`, `target/`).
- Only documentation is changed by this task. No production code, test code,
  account layout, dependency, program ID or contract behavior is changed.

## 1. Executive decision

**Verdict: ACCEPT WITH EXPLICIT LIMITATIONS.**

The Fresh Branch (`leaf_seq > state.seq`) is **unreachable for an existing
AccountState under honest operation**. It is reachable only for (a) an account
that does not exist on-chain and (b) a malformed or signer-compromised root.
Therefore the Fresh Branch is removed entirely (Section 4, Option C). The
reserved guard added in Phase 4D-5B-3R1 (`leaf_reserved >= state.reserved`) is
dead in practice and is also removed (Section 5). The stale and equal branches
cover every honest case.

Key decisions:

1. **Fresh Branch removed.** `exit` accepts only `leaf_seq <= state.seq`. A
   leaf that claims a higher sequence than the on-chain state is rejected
   (`LeafStateMismatch` / E40, or a dedicated code if approved). This closes
   the only path by which a malicious root could force a "fresh" payout and
   removes dead code.
2. **Absent accounts cannot exit.** An account that does not exist on-chain has
   no on-chain liability; a leaf claiming one for it fails (equal branch
   requires `available_leaf == 0`, so any positive available fails E40). No
   payout, no state write.
3. **Reserved guard from R1 removed.** It was meaningful only inside the Fresh
   Branch, which is removed. The equal branch keeps `leaf_reserved == state.reserved`
   (E40). The stale branch preserves `state.reserved` and ignores the leaf's
   reserved.
4. **Claim PDA seed (from R1) stands.** `[\"claim\", 2, epoch_le, wallet]`,
   epoch taken from the verified on-chain `EpochHead`. Not revisited here.
5. **Deposits during Exit Mode (from R1) stands.** Alternative B (reject
   deposits after activation) recommended, pending product-owner approval (U16).
   Current design retained until approval.
6. **Cross-epoch double pay (L2) remains a trust boundary**, not a preventable
   on-chain replay. Unchanged.

Limitations carried forward: L1–L7 from Phase 4D-5B-3R1, plus the new
limitation L8 (absent accounts cannot exit; a wallet whose state PDA is
missing has no recovery path in v1 — acceptable because no close/migration
exists in v1). Residual risks R-1 to R-10 from Phase 4D-5B-3R1 remain;
R-2 (cross-epoch) unchanged.

## 2. Source-level sequence inventory

Inspection scope: `programs/pulsar_settlement/src/lib.rs` on branch
`verify/phase-4d-4-audit` at HEAD `85babbe`. Every instruction that creates,
modifies, or initializes an `AccountState` is listed. `seq` is `AccountState.seq`
(u64). "Absent" means the AccountState PDA has no data (or is not supplied).

| Instruction | Creates AccountState? | Modifies seq? | Previous seq | New seq | Strictly increases? | available changes? | reserved changes? | Can be absent? | Can be recreated / reset? |
|---|---|---|---|---|---|---|---|---|---|
| `initialize` | No (creates Config, EpochHead) | No | — | — | — | — | — | — | — |
| `deposit` | Yes, if absent | Yes | absent: 0; existing: `s` | absent: 1; existing: `s + 1` | Yes (`checked_add(1)`) | `+ amount` | Unchanged | Yes (created) | Created once if absent; never reset |
| `withdraw` (credit_flag = 0) | No | Yes | `s` | `w_new_seq` (must be `> s`) | Yes (`w_new_seq > w_prev_seq == s`) | `- amount` | Unchanged | No (fails `AccountMissing` / E46) | No |
| `withdraw` (credit_flag = 1) | Yes, if absent | Yes | absent: 0; existing: `s` | absent: `w_new_seq` (>= 1); existing: `w_new_seq` (> `s`) | Yes (`w_new_seq > w_prev_seq`) | Credit then withdraw; net per receipt | Unchanged | Yes (created) | Created once if absent; never reset |
| `anchor_epoch` | No | No | — | — | — | — | — | — | — |
| `reserve_match` | No | Yes (both players) | `s_a`, `s_b` | `s_a + 1`, `s_b + 1` | Yes | `- stake` each | `+ stake` each | No (fails `AccountMissing` / E46) | No |
| `settle_match` | No | Yes (both players) | `s_a`, `s_b` | `s_a + 1`, `s_b + 1` | Yes | Credit winner/refund per result | `- stake` each | No (fails `AccountMissing` / E46) | No |
| `pause` / `unpause` | No | No | — | — | — | — | — | — | — |
| `set_exit_mode_test` (test-only) | No (Config only) | No | — | — | — | — | — | — | — |
| `set_account_reserved_test` (test-only) | No | No | `s` (unchanged) | `s` (unchanged) | No change | Unchanged | Overwritten to supplied value | No | Test-only; not in production builds |

Findings:

- **No production instruction decreases `seq`.** Every write uses `checked_add(1)` or a value required to be strictly greater than the stored value (`w_new_seq > w_prev_seq`, `c_new_seq > c_prev_seq`, transition prev-checks in `settle_match`).
- **No production instruction resets `seq` to zero** except the initial value when an account is first created (absent -> present). Once created, `seq` never returns to 0.
- **No production instruction closes or reallocates an AccountState.** There is no `close` path for AccountState anywhere in the program. `set_account_reserved_test` is the only helper that edits a field without advancing `seq`, and it is compiled only under the `test-instructions` feature.
- **Consequence:** for a given AccountState PDA, `seq` is monotonically non-decreasing over the lifetime of that PDA. It starts at 0 (absent) and is >= 1 once the account exists, increasing by at least 1 on every state transition.

This monotonicity is the basis of the reachability proof in Section 3.

## 3. Epoch snapshot ordering

### 3.1 What an EpochRecord represents

An `EpochRecord` is a signer-committed snapshot of all wallet liabilities at a
point in time. The on-chain program does **not** read any `AccountState` during
`anchor_epoch`. It accepts a root, leaf count, total liabilities, event-log head
and epoch linkage, all signed by 2 of 3 threshold signers. The program checks
only structural validity (epoch is next, prev linkage matches, leaf count
bounds, non-empty root when leaves exist). The correctness of the committed
values is an off-chain verifier and signer obligation (L6).

Fields relevant here: `epoch`, `prev_epoch`, `liability_root`, `leaf_count`,
`total_liabilities`, `closed_at` (unix timestamp), `slot`.

### 3.2 Relationship between EpochRecord and AccountState mutations

- `anchor_epoch` is a single transaction at some slot `S`.
- AccountState mutations (`deposit`, `reserve_match`, `settle_match`,
  `withdraw`, `credit`) are separate transactions at their own slots.
- Solana serializes transactions; within one slot, the runtime orders them.
  A mutation either commits before or after the anchor transaction in that slot.
- The anchor records whatever the signers' off-chain view captured. Under
  honest operation the signers read the on-chain state at anchor time, so a
  leaf for wallet `W` carries `seq = state.seq` as of the anchor.

### 3.3 Can `leaf_seq` ever exceed `state.seq`?

**For an existing AccountState: no.** Proof:

1. At anchor time `T_a`, the leaf (if `W` is included) carries
   `leaf_seq = state.seq(T_a)` (honest signers read on-chain state).
2. After `T_a`, `state.seq` only increases (Section 2). It never decreases and
   never resets.
3. At claim time `T_c >= T_a`, `state.seq(T_c) >= state.seq(T_a) = leaf_seq`.
4. Therefore `leaf_seq <= state.seq(T_c)`.

Same-slot case: if the mutation transaction is ordered before the anchor
transaction in slot `S`, the anchor captures the post-mutation seq and
`leaf_seq = state.seq`. If the mutation is ordered after the anchor, the state
is newer and `state.seq > leaf_seq`. Either way `leaf_seq <= state.seq`.

**For an absent AccountState: yes, trivially.** An absent account has
`state.seq = 0`. A leaf for it (if signers committed one) may carry
`seq > 0`. This is the only honest-looking case, and it means the leaf claims
a liability for a wallet with no on-chain state.

**For a malformed root: yes.** 2-of-3 signers can commit any `seq`. This is the
signer-trust boundary (R-1), not a preventable on-chain replay.

### 3.4 Effects of transactions before, during and after anchor

| Timing | State vs leaf | Branch that applies (current spec) |
|---|---|---|
| Mutation before anchor | `state.seq` at anchor includes it; `leaf_seq = state.seq` at anchor | Equal at claim (if no later mutation) |
| Mutation after anchor | `state.seq > leaf_seq` | Stale branch pays `state.available` |
| Same slot, mutation before anchor tx | `leaf_seq = state.seq` | Equal |
| Same slot, mutation after anchor tx | `state.seq > leaf_seq` | Stale |
| Anchor with no later mutation | `leaf_seq = state.seq` | Equal |

There is no case where a later anchor produces `leaf_seq > state.seq` for an
existing account, because state only grows and a later anchor captures a
greater-or-equal seq.

### 3.5 Solana atomicity

A single transaction is atomic. `anchor_epoch` is one transaction; it does not
read or write any `AccountState`. State mutations are separate transactions.
There is no interleaving within a transaction. The claim PDA and `AccountState`
writes in `exit` are in one transaction, so a failed transfer rolls back the
claim creation and state write (prefund-safe creation returns rent).

## 4. Fresh Branch reachability proof

The Fresh Branch is the case `leaf_seq > state.seq` in the exit payout rule.
Each possible explanation is evaluated.

### 4.1 Candidate explanations

| # | Explanation | Reachable in current source? | Permitted by current specs? | Real user liability? | Unauthorized payout possible? | Correct deterministic behavior |
|---|---|---|---|---|---|---|
| A | AccountState does not exist | Yes | Yes (absent -> (0,0,0)) | No (absent means no on-chain deposit in v1) | Yes, if signers commit a leaf for a non-depositor | Reject: absent account cannot exit (pays 0 -> E41) |
| B | AccountState closed or recreated | No (no close path) | N/A | N/A | N/A | Not applicable in v1; revisit if close/migration is added |
| C | AccountState reset | No (seq only increases) | N/A | N/A | N/A | Not applicable |
| D | Snapshot newer than current state | No for existing accounts (Section 3.3) | Spec assumes it can happen (O9) | No | Only if signers fabricate | Remove the branch; the spec assumption is wrong |
| E | Signer committed malformed / inconsistent root | Yes (2-of-3 can commit anything) | Signers are trusted | Only if signers are honest | Yes (inflated seq with sufficient avail/reserved) | Trust boundary (R-1); guards reject under-commitment only |
| F | Program migration or recovery | No (no migration in v1) | N/A | N/A | N/A | Not applicable in v1 |
| G | Other legitimate scenario (credit, deposit, reserve, settle after anchor) | No (all advance seq; anchor captures <= current seq) | N/A | Yes, but handled by stale/equal branches | No | Stale branch pays `state.available` |

### 4.2 Conclusion of the proof

- For an **existing** AccountState under honest operation, `leaf_seq > state.seq`
  is unreachable. Every state transition advances `seq`; every anchor captures
  a seq <= the current seq. The only ways to get `leaf_seq > state.seq` are
  absent accounts (trivially, seq 0) and malformed roots (signer trust).
- The Phase 4D-5B-3 spec's O9 claim ("if it is newer, the first branch
  applies") rests on an incorrect assumption that an anchor can be newer than
  the state. It cannot, for existing accounts.
- Therefore the Fresh Branch is dead code for existing accounts. Its reserved
  guard (Phase 4D-5B-3R1 Section 5) never fires for existing accounts and
  trivially passes for absent accounts (`state.reserved = 0`). It provides no
  safety.

### 4.3 Evaluation of the three design options

**Option A — Reject `leaf_seq > state.seq` for existing AccountState.**
Treat it as invalid state/proof.

**Option B — Allow it only when AccountState is absent**, with a separately
defined proof and liability recovery rule.

**Option C — Remove the Fresh Branch entirely** and define a different recovery
mechanism if needed.

| Criterion | Option A (reject for existing) | Option B (allow only when absent) | Option C (remove entirely) |
|---|---|---|---|
| Safety | High for existing accounts; absent accounts still need a rule | Medium: absent path pays unbacked liabilities on signer trust | Highest: no fresh payout path at all |
| User fund recovery | Existing accounts recover via stale/equal branches; absent accounts blocked | Absent accounts can recover a fabricated liability (signer trust) | Absent accounts cannot exit (no on-chain liability in v1) |
| Replay protection | Stronger (rejects inflated seq) | Weaker (absent path pays leaf) | Strongest (no fresh path) |
| Account layout compatibility | No layout change | No layout change, but needs a recovery rule | No layout change |
| Solvency | Simpler (no fresh top-up) | Growing liabilities for absent accounts | Frozen liability set at last anchor |
| Implementation complexity | Low (one comparison + reject) | Medium (absent-only path + recovery rule) | Lowest (delete branch) |
| Dependence on off-chain services | Lower | Higher (recovery rule must be specified and verified) | Lowest |

### 4.4 Recommendation

**Adopt Option C: remove the Fresh Branch entirely.**

Rationale:

- The Fresh Branch is unreachable for existing accounts under honest operation,
  so removing it loses no legitimate functionality.
- It eliminates the only path by which a malformed root could force a "fresh"
  payout (inflated `seq` with sufficient `available`/`reserved`).
- It makes the exit rule depend only on `state.seq`, which is monotonic and
  on-chain authoritative. The remaining branches are:
  - **Equal** (`leaf_seq == state.seq`): require `leaf_available == state.available`
    and `leaf_reserved == state.reserved`; payout = `leaf_available`; new state
    `(state.seq, 0, state.reserved)`.
  - **Stale** (`leaf_seq < state.seq`): payout = `state.available`; new state
    `(state.seq, 0, state.reserved)`. Leaf amounts are ignored for payout.
- Absent accounts: `state.seq = 0`. A leaf with `seq = 0` and `available > 0`
  fails the equal branch (`0 != 0`? equal requires `leaf_available == state.available == 0`;
  positive available fails). A leaf with `seq > 0` is rejected (no fresh
  branch). So absent accounts never exit. This is correct: an absent account has
  no on-chain liability in v1 (no close, no migration), so there is nothing to
  recover.
- `seq` does not increase on exit (already documented as the one exception).
  With the Fresh Branch removed, `new_seq = state.seq` always.
- No account layout change. No new error code required (reuse E40).

This supersedes Phase 4D-5B-3R1 Section 5 (fresh-leaf reserved guard) and the
fresh-branch portions of Phase 4D-5B-3 Sections 4.4 and 8 (O9). The prior
reports are not modified; this report records the correction.

### 4.5 Consequence for O9

Settlement Spec O9 ("Anchor beside a state change") is amended: the "anchor
newer than the state" sub-case no longer applies. An anchor never captures a
seq greater than the on-chain state at claim time for an existing account. If a
state change lands after the anchor, the state is newer and the stale branch
applies. If the state change lands before the anchor, the anchor captures it and
the equal branch applies.

## 5. Reserved accounting conclusion

### 5.1 The R1 reserved guard is dead

Phase 4D-5B-3R1 added `leaf_reserved >= state.reserved` to the Fresh Branch.
With the Fresh Branch removed (Section 4), that guard has no home:

- For existing accounts, the Fresh Branch never fired, so the guard never fired.
- For absent accounts, `state.reserved = 0`, so `leaf_reserved >= 0` always
  passed.

The guard provided no safety in any reachable case. It is removed.

### 5.2 Final reserved handling

| Branch | Condition | Reserved rule | Payout | New state |
|---|---|---|---|---|
| Equal | `leaf_seq == state.seq` | Require `leaf_reserved == state.reserved` (E40 otherwise) | `leaf_available` | `(state.seq, 0, state.reserved)` |
| Stale | `leaf_seq < state.seq` | None (leaf is older; state wins) | `state.available` | `(state.seq, 0, state.reserved)` |
| Rejected | `leaf_seq > state.seq` | — (branch removed) | Fail E40 | Unchanged |

Reserved is **always preserved from `state.reserved`**, never overwritten by
`leaf_reserved`. Rationale: reserved stake is locked in open `MatchEscrow` PDAs.
`state.reserved` is updated only by `reserve_match` and `settle_match`, which
also advance `seq`. Overwriting it with an anchored snapshot could create
phantom reserved or erase real reserved. The leaf's reserved is a commitment
check (equal branch only), not a write source.

### 5.3 Should equality be required? Greater-than allowed?

- **Equal branch: equality required.** At the same seq, the committed leaf must
  match the on-chain state exactly, including reserved. Any mismatch (available
  or reserved) fails E40. This is the only point where the leaf and state are
  expected to agree, so equality is the correct test.
- **Greater-than in the leaf is not a separate allowed case.** There is no
  branch where `leaf_reserved > state.reserved` is accepted while
  `leaf_reserved != state.reserved`. In the removed Fresh Branch, greater-than
  was the (dead) pass condition. With Fresh removed, greater-than reserved in a
  leaf at the same seq fails equality (E40); at a lower seq it is ignored.

### 5.4 Should reserved always come from AccountState?

Yes. `AccountState.reserved` is the authoritative reserved amount. It is tied to
actual `MatchEscrow` PDAs through `reserve_match` / `settle_match`. The leaf's
reserved is a commitment that the verifier checks against the state at equal seq,
but it never overwrites the state.

### 5.5 Is MatchEscrow enumeration necessary?

No, not on-chain in v1. Enumerating open escrows per wallet to recompute
reserved would be expensive and is not required for the exit rule (reserved is
preserved, not recomputed). The off-chain verifier is responsible for checking
that `state.reserved` equals the sum of open `MatchEscrow` stakes for that
wallet (completeness check, L6). The program trusts `state.reserved` as it is
updated atomically by `reserve_match` and `settle_match`.

### 5.6 Can the latest epoch root safely validate reserved liabilities?

Only partially, and only in the equal branch:

- **Equal seq:** the root's leaf reserved must equal `state.reserved` (E40
  otherwise). This is a meaningful check: the committed snapshot matches the
  on-chain state at the same sequence point.
- **Stale leaf:** the leaf is older than the state; its reserved is superseded.
  The root cannot validate the current reserved; `state.reserved` wins.
- **Removed fresh case:** no check.
- **Absent account:** no exit, so no reserved validation needed.

Conclusion: the latest root can validate reserved only when seq matches. It
cannot validate reserved for accounts that have advanced beyond the anchor,
which is the common case after activity. This is an inherent limitation of
snapshot-based recovery and is acceptable because reserved is preserved, not
paid, by exit.

## 6. Adversarial test matrix

Expected error codes: E30 `ClaimExists`, E33 `EpochHeadMismatch`, E34 (epoch
mismatch / stale epoch), E37 `ProofInvalid`, E40 `LeafStateMismatch`,
E41 `PayoutZero`, E42 `ExitModeInactive`, E45 `Frozen`, E46 `AccountMissing`,
E22 `MathOverflow`, E66 `TokenTransferFailed`. `E?` denotes a code to be
assigned if a dedicated code is approved (none required by this report).

| # | Scenario | Setup | Transaction | Expected result | Error code | State changes | Asset movement | Replay implications |
|---|---|---|---|---|---|---|---|---|
| 1 | Existing account, same seq | State `(s, a, r)`; leaf `(s, a, r)` in latest root; exit mode open | `exit` with valid proof | Success; payout `a`; state `(s, 0, r)`; claim created | — | seq unchanged, available 0, reserved `r` | vault -> wallet ATA `a` | One claim per (epoch, wallet); second fails E30 |
| 2 | Existing account, state newer (stale leaf) | State `(s+1, a', r)`; leaf `(s, b, r')` in latest root; exit open | `exit` | Success; payout `a'` (state.available); state `(s+1, 0, r)` | — | seq `s+1`, available 0, reserved `r` | vault -> wallet ATA `a'` | Leaf amounts ignored; no underpay |
| 3 | Existing account, leaf claims higher seq (REJECTED) | State `(s, a, r)`; leaf `(s+1, b, r')` in latest root; exit open | `exit` | Fail; no claim, no state write, no transfer | E40 | None | None | Previously "fresh branch"; now closed. Malformed root cannot force fresh payout |
| 4 | Absent account, leaf seq = 0, available > 0 | No AccountState; leaf `(0, b>0, 0)` in latest root; exit open | `exit` | Fail (equal requires `b == 0`) | E40 | None | None | Absent account cannot exit |
| 5 | Absent account, leaf seq > 0 | No AccountState; leaf `(k>0, b, r)` in latest root; exit open | `exit` | Fail (no fresh branch) | E40 | None | None | Absent account cannot exit; fabricated leaf rejected |
| 6 | Absent account, leaf seq = 0, available = 0 | No AccountState; leaf `(0, 0, 0)` | `exit` | Fail (payout 0) | E41 | None | None | Zero payout rejected |
| 7 | Recreated account after deletion | N/A: no close path in v1 | — | Not applicable; if close is added later, revisit Section 3/4 | — | — | — | — |
| 8 | Equal seq, available mismatch | State `(s, a, r)`; leaf `(s, a+1, r)` | `exit` | Fail | E40 | None | None | No claim |
| 9 | Equal seq, reserved mismatch | State `(s, a, r)`; leaf `(s, a, r+1)` | `exit` | Fail | E40 | None | None | No claim (reserved equality) |
| 10 | Stale leaf ignored for reserved | State `(s+1, a, r)`; leaf `(s, b, 0)` | `exit` | Success; payout `a`; reserved `r` preserved | — | reserved `r` | vault -> wallet ATA `a` | Leaf reserved ignored; state wins |
| 11 | Deposit after anchor | Deposit lands after epoch E; state seq `s+1`, available `a+d`; leaf `(s, a, r)` in E | `exit` (stale) | Success; payout `a+d` | — | state available 0 | vault -> wallet ATA `a+d` | Post-anchor deposit recoverable via state (stale branch); no leaf needed for amount |
| 12 | Reserve after anchor | `reserve_match` after E; both available `-s`, reserved `+s`, seq `+1` | `exit` (stale) | Success; payout remaining available; reserved preserved | — | reserved includes new stake | vault -> wallet ATA (remaining) | Open match stake stays reserved; not exited |
| 13 | Settlement after anchor | `settle_match` after E; reserved `-stake`, winner credited, seq `+1` | `exit` (stale) | Success; payout includes credited winnings | — | reserved reduced by settled stake | vault -> wallet ATA | Settlement continues; no double pay |
| 14 | Withdrawal after anchor | `withdraw` after E; available `-W`, seq `+1` | `exit` (stale) | Success; payout `a-W` (or E41 if zero) | E41 if zero | available 0 | vault -> wallet ATA `a-W` | Total paid = original `a` |
| 15 | Multiple operations after anchor | Deposit then reserve then settle | `exit` (stale) | Success; payout final available | — | final state zeroed | vault -> wallet ATA final | seq monotonic; stale branch pays current |
| 16 | Same-slot anchor and state mutation (mutation before anchor tx) | Mutation then anchor in same slot | `exit` with leaf from that anchor | Equal branch; payout `leaf_available` | — | seq unchanged | vault -> wallet ATA | Anchor captures post-mutation seq |
| 17 | Same-slot anchor and state mutation (mutation after anchor tx) | Anchor then mutation in same slot | `exit` with leaf from that anchor | Stale branch; payout `state.available` | — | seq unchanged (state newer) | vault -> wallet ATA state.available | Leaf older; state wins |
| 18 | Malformed root with artificially high seq | 2-of-3 signers commit leaf seq `u64::MAX`, available `X`, reserved `Y` for W | `exit` | Fail (leaf_seq > state.seq rejected) | E40 | None | None | Previously could force fresh payout; now blocked |
| 19 | Malformed root, high seq but equal to state | Signers commit leaf seq = state.seq, available inflated | `exit` | Fail (equal requires available match) | E40 | None | None | Equal branch catches mismatch |
| 20 | Reserved mismatch, equal branch | State `(s, a, r)`; leaf `(s, a, r-1)` | `exit` | Fail | E40 | None | None | Reserved equality enforced |
| 21 | Reserved mismatch, stale branch | State `(s+1, a, r)`; leaf `(s, b, r-1)` | `exit` | Success (stale ignores leaf reserved); reserved `r` preserved | — | reserved `r` | vault -> wallet ATA `a` | Stale leaf cannot lower reserved |
| 22 | Zero payout, equal | State `(s, 0, r)`; leaf `(s, 0, r)` | `exit` | Fail | E41 | None | None | Zero payout rejected |
| 23 | Zero payout, stale | State `(s+1, 0, r)`; leaf `(s, b, r')` | `exit` | Fail | E41 | None | None | Zero payout rejected |
| 24 | Frozen account | State frozen, now_ts < frozen_until | `exit` | Fail | E45 | None | None | Freeze blocks exit |
| 25 | Exit mode inactive | exit_mode false | `exit` | Fail | E42 | None | None | Mode gate |
| 26 | Claim PDA prefunded | Third party sends lamports to claim PDA | `exit` (valid) | Success; excess retained; claim written | — | claim created | vault -> wallet ATA payout | Prefund-safe creation |
| 27 | Failed token transfer rollback | Destination ATA frozen / vault insufficient | `exit` (valid) | Fail | E66 | None (claim not created; state unchanged) | None | Rent returned; no partial |
| 28 | Second claim same wallet, same epoch (two leaves) | First exit succeeded with leaf L1 | Second exit with leaf L2 (different leaf hash) | Fail (claim PDA `[\"claim\",2,E,W]` exists) | E30 | None | None | Same-epoch double claim closed (R1 seed) |
| 29 | Second claim same wallet, next epoch, updated leaf | W exited in E; E+1 leaf shows available 0 | `exit` in E+1 | Fail (payout 0) | E41 | None | None | Updated leaf reflects exit |
| 30 | Second claim same wallet, next epoch, un-updated leaf | W exited in E; E+1 leaf shows available > 0 | `exit` in E+1 | Success (if passes guards); payout = leaf_available | — | state available 0 | vault -> wallet ATA | Cross-epoch double pay (L2); verifier must reject un-updated leaf |
| 31 | Cross-epoch stale re-claim | W exited in E; E+1 leaf shows available 0 but state newer | `exit` in E+1 | Fail (payout 0) | E41 | None | None | Stale leaf pays 0 |
| 32 | AccountState missing, fabricated leaf in latest root | No state; leaf for W with available > 0 | `exit` | Fail | E40 | None | None | Fabricated liability blocked (no fresh branch) |
| 33 | Math overflow in total | Leaf avail + reserved > u64::MAX | `exit` | Fail | E22 | None | None | Checked arithmetic |
| 34 | seq = 0 with total > 0 | Leaf seq 0, available > 0 | `exit` | Fail (equal requires avail == 0; leaf_seq 0 == state 0 but avail mismatch) | E40 | None | None | Seq validity enforced by equality |
| 35 | Exit while paused | paused true, exit mode true | `exit` | Success (no pause check in exit) | — | state zeroed | vault -> wallet ATA | Pause does not block exit |
| 36 | Deposit during exit mode (if Alternative B approved) | exit_mode true, not paused | `deposit` | Fail | E73 or E76 | None | None | No new traps (conditional) |
| 37 | Deposit during exit mode (if A retained) | exit_mode true, not paused | `deposit` | Success; state updated; no leaf; L3 applies | — | available +amount, seq +1 | wallet source -> vault | Post-anchor depositor has no leaf |
| 38 | Anchor during exit mode | exit_mode true, valid anchor | `anchor_epoch` | Success; head advances; old proof now fails E34 | — | epoch head updated | None | Old proof rejected |
| 39 | Reserve during exit mode | exit_mode true | `reserve_match` | Fail | E73 | None | None | Reserve blocked by exit mode |
| 40 | Settle during exit mode | exit_mode true, valid receipt | `settle_match` | Success | — | reserved -= stake, available credited, seq +1 | None | Settlement continues |

## 7. Spec consistency — exact amendments

This report does not modify any existing spec. The following amendments are
required in a future implementation phase. They supersede the Fresh-branch and
reserved-guard content of Phase 4D-5B-3R1 and the Fresh-branch content of
Phase 4D-5B-3.

### 7.1 Affected files

| File | Sections affected | Amendment |
|---|---|---|
| `docs/SOLANA-CONTRACT-SPEC.md` | 7.7 `exit` payout rule | Remove the fresh branch. Only equal and stale branches remain. Reject `leaf_seq > state.seq` (E40). `new_seq = state.seq` always. Remove `leaf_reserved >= state.reserved` guard. |
| `docs/SOLANA-CONTRACT-SPEC.md` | 7.7 `exit` check list | Remove "fresh-leaf guard" bullet. Keep equal-branch equality for available and reserved. |
| `docs/SOLANA-CONTRACT-SPEC.md` | 4.4 AccountState / exit payout rule | Same as above. |
| `docs/SOLANA-CONTRACT-SPEC.md` | PDA table, Claim row | Keep R1 amendment: exit claim seed `[\"claim\", 2, epoch_le, wallet]` (epoch from verified EpochHead). |
| `docs/SOLANA-CONTRACT-SPEC.md` | 8 (ordering) / O9 | Remove "anchor newer than state" sub-case. Anchor never captures seq > on-chain state for existing accounts. |
| `docs/SOLANA-CONTRACT-SPEC.md` | Section 11 error table | No new code required. E40 covers rejected fresh and mismatches. E41 zero payout. |
| `docs/SETTLEMENT-SPEC.md` | 8.6 Exit payout rule | Remove fresh branch. Keep equal and stale. State that reserved is preserved from state. Remove `leaf_seq > state.seq` first bullet. |
| `docs/SETTLEMENT-SPEC.md` | 8.6 O1-O10 | Amend O9: remove "anchor newer than state" first-branch case. |
| `docs/SETTLEMENT-SPEC.md` | 8.5 | Keep R1 Alternative B deposit policy pending approval (U16). |
| `docs/PHASE-4D-5B-3-EMERGENCY-EXIT-ARCHITECTURE-AUDIT.md` | 4.4, 8, 13 | This report supersedes the fresh-branch and O9 content. Audit report not modified. |
| `docs/PHASE-4D-5B-3R1-EMERGENCY-EXIT-REMEDIATION.md` | 5 (fresh-leaf reserved), 6 (fresh branch rows), 8 (T-RESERVED-GUARD-*), 10 (U4, U4a) | This report supersedes those sections. R1 report not modified. |
| `programs/pulsar_settlement/src/lib.rs` | Exit implementation (not yet present) | When implemented: no fresh branch; reject `leaf_seq > state.seq` (E40); equal requires available and reserved equality; stale pays state.available and preserves reserved; new_seq = state.seq. |

### 7.2 Exact amendment text (proposed, for future implementation)

**Amendment E — Remove Fresh Branch (SETTLEMENT-SPEC 8.6 and SOLANA-CONTRACT-SPEC 7.7):**

Replace the three-branch rule:

> - If `seq_leaf > state.seq`: payout = `balance_leaf`; new state = `(seq_leaf, 0)`.
> - If `seq_leaf = state.seq`: require `balance_leaf = state.balance`; payout = `balance_leaf`; new = `(state.seq, 0)`.
> - If `seq_leaf < state.seq`: payout = `state.balance`; new = `(state.seq, 0)`.

With the two-branch rule:

> - If `seq_leaf > state.seq`: reject (`LeafStateMismatch` / E40). No payout, no state write, no transfer.
> - If `seq_leaf = state.seq`: require `balance_leaf = state.balance` and
>   `reserved_leaf = state.reserved`; payout = `balance_leaf`; new = `(state.seq, 0, state.reserved)`.
> - If `seq_leaf < state.seq`: payout = `state.balance`; new = `(state.seq, 0, state.reserved)`.
> - Reject when payout = 0.

And state `seq` does not increase on exit in either remaining branch.

**Amendment F — Remove R1 reserved guard (SETTLEMENT-SPEC 8.6 and SOLANA-CONTRACT-SPEC 7.7):**

Delete the R1 addition `leaf_reserved >= state.reserved` from the fresh branch
(which no longer exists). Keep equal-branch equality `leaf_reserved == state.reserved`.

**Amendment G — O9 (SETTLEMENT-SPEC 8.6 and SOLANA-CONTRACT-SPEC Section 8):**

Replace:

> O9 | Anchor beside a state change | The anchor records `(seq, balance)` and moves no money. If it is older, the third branch above applies. If it is newer than the state, the first branch applies and any pending transition is rebuilt on the new state.

With:

> O9 | Anchor beside a state change | The anchor records `(seq, balance)` and moves no money. An anchor never captures a seq greater than the on-chain state for an existing account. If the state change lands after the anchor, the state is newer and the stale branch applies. If the state change lands before the anchor, the anchor captures it and the equal branch applies.

**Amendment H — Error table (SOLANA-CONTRACT-SPEC Section 11):**

No new error code. E40 (`LeafStateMismatch`) covers the removed fresh branch
rejection and all equality mismatches. If a dedicated code is preferred for
"seq too high", it would be a new E-number requiring error-table approval (not
recommended; reuse E40).

**Amendment I — Claim seed (carried from R1, unchanged):**

Exit claim PDA seed `[\"claim\", 2, epoch.to_le_bytes(), wallet]`, epoch from
verified on-chain `EpochHead`. `Claim.id` stores leaf hash. (No change from R1.)

**Amendment J — Deposits during exit (carried from R1, conditional):**

If Alternative B approved: `deposit` precondition gains `exit_mode == false`
(else `DepositsDisabledInExitMode` / E73). (No change from R1.)

## 8. Remaining risks

| Risk | Severity | Description | Control |
|---|---|---|---|
| R-1 Compromised 2-of-3 signers | Critical (trusted) | Can anchor arbitrary roots; exit pays leaves that pass guards | Verifier, solvency, monitoring, reserve. Unchanged (L1) |
| R-2 Duplicate wallet leaves (cross-epoch) | High | Un-updated leaf in a later epoch can pay again | Verifier rejects duplicate/un-updated leaves; state machine blocks stale re-claim. Trust boundary (L2) |
| R-3 Leaf/proof data unavailability | High | Missing publication blocks proof generation | Publish per epoch, multiple publishers, cache. Unchanged (L5) |
| R-4 Post-last-anchor depositor has no leaf | High | Trapped until next anchor or normal withdrawal | If Alternative B approved, no new traps after exit opens. Existing traps remain (L3) |
| R-5 Reserved stake in open match | High | Cannot exit reserved; trapped if settlement unavailable | Settlement continues; future cancel/refund policy (U10). Unchanged (L4) |
| R-6 R5 legal hold blocks exit | Medium (legal) | order_end=0 or unresolved lift | Legal lift procedure; runbook (L7). Unchanged |
| R-7 Off-chain solvency/ledger correctness | High | Program does not enforce sum/completeness/fee | Verifier, monitoring. Unchanged (L6) |
| R-8 Missing economic/stake checks in code | High | reserve_match accepts any stake >0; settle_match trusts fee | Fix C6 before mainnet. Unchanged |
| R-9 Freeze code blocks reserve/settle | Medium | Current code contradicts spec | Fix C4. Unchanged |
| R-10 Legacy kind=0 in production | Medium | Current build accepts legacy match payouts | Fix C5. Unchanged |
| R-11 Absent-account recovery removed | Medium | A wallet whose AccountState PDA is missing cannot exit in v1 | Acceptable: no close/migration in v1; absent means no on-chain liability. If migration is added, revisit (new U) |

## 9. Implementation acceptance criteria

In addition to the Phase 4D-5B-3 Section 13 and Phase 4D-5B-3R1 Section 11
criteria, the implementation is acceptable only when all hold:

1. The exit payout rule has only two branches (equal, stale) plus an explicit
   rejection of `leaf_seq > state.seq` (E40). No fresh branch. Verified by
   T-EXIT-EQUAL, T-EXIT-STALE, T-FRESH-REJECTED (new).
2. `state.reserved` is preserved (never overwritten) on exit. Verified by
   T-RESERVED-PRESERVED and T-RESERVED-PRESERVED-AFTER-EXIT.
3. Equal branch requires `leaf_available == state.available` AND
   `leaf_reserved == state.reserved`. Verified by T-EXIT-EQUAL-AVAIL-MISMATCH
   and T-EXIT-EQUAL-RESERVED-MISMATCH.
4. Absent accounts cannot exit: T-ABSENT-NO-EXIT (new) passes (E40 or E41).
5. `new_seq == state.seq` on every exit (no seq increase). Verified by
   state inspection in all exit tests.
6. Claim PDA seed remains `[\"claim\", 2, epoch_le, wallet]` (epoch from
   verified EpochHead). Verified by T-CLAIM-EPOCH-SEED.
7. Same-epoch double claim fails E30. Verified by T-CLAIM-EPOCH-SEED and
   T-CONCURRENT-CLAIM.
8. Cross-epoch double pay (L2) documented as trust boundary, not preventable
   on-chain replay. Verifier rejects duplicate/un-updated leaves.
9. If Alternative B approved: `deposit` fails when `exit_mode == true`
   (T-DEPOSIT-EXIT-MODE). If retained: L3 documented and
   T-DEPOSIT-EXIT-MODE-ALLOWED passes.
10. O9 amended: no "anchor newer than state" case. Verified by review of spec
    text and test removal of T-FRESH-* success cases.
11. All Phase 4D-5B-3 Section 11 tests (minus removed fresh-success cases)
    plus the new tests in Section 6 pass in CI.
12. No artificial withdrawal caps, amount-based delays, match-count limits or
    manual exit approvals are introduced.
13. Only intended files change; no Config or account layout changes without a
    separately approved spec revision.
14. CI is green for the exact commit with SBF build, typecheck and both test
    passes; report the exact CI URL and counts.

## 10. Explicit decisions requiring product-owner approval

| ID | Question | Recommended resolution | Blocks |
|---|---|---|---|
| U1 | Adopt leaf v3 | Adopt v3 (audit U1) | Leaf hash, proof verification |
| U2 | Exit pays available only | Pay available only (audit U2) | Payout amount, state write |
| U3 | Claim check vs payout-zero order | Claim first (E30), then payout (audit U3) | Deterministic errors |
| U4 | Fresh-leaf underpayment guard | Moot: fresh branch removed (this report) | — |
| U4a | Fresh-leaf reserved guard | Moot: fresh branch removed (this report) | — |
| U5 | Freeze scope code fix | Remove freeze checks from reserve/settle (audit U5) | Exit/freeze interaction |
| U6 | Legacy kind=0 production gating | Build/runtime gate (audit U6) | Production risk |
| U7 | Stake-tier and economics checks | Implement E74/E75 (audit U7) | Solvency |
| U8 | Config/AccountState doc-code reconciliation | Reconcile docs to code or versioned change (audit U8) | Verifier layouts |
| U9 | Post-anchor depositor with no leaf | Keep deterministic failure for v1 (audit U9) | L3 |
| U10 | Reserved stake trapped if settlement unavailable | Future permissionless refund policy or accept L4 (audit U10) | User freedom |
| U11 | Exit completion and deactivation | One-way, no global flag (audit U11) | State machine |
| U12 | Leaf-set publication requirement | Mandate publication before next epoch (audit U12) | Proof availability |
| U13 | Exit event fields and E39 | Use specified ExitEvent fields; merge E39 into E37 (audit U13) | Event assertions |
| U14 | Exit delay range and overlap input | Keep init range; document hardcoded overlap (audit U14) | Delay arithmetic |
| U15 | Anchor dictatorial root content | Accept trust boundary (audit U15) | Scope |
| U16 | Deposits during Exit Mode (Alternative A vs B) | Alternative B (reject deposits) recommended (R1 Section 4) | Deposit scope, L3 growth, error code |
| U17 | Exit claim seed change | `[\"claim\", 2, epoch_le, wallet]` (R1 Section 3) | Seed derivation, same-epoch replay closure |
| U18 (NEW) | Remove Fresh Branch entirely | Adopt Option C (this report Section 4) | Exit payout rule, O9, T-FRESH-* tests, reserved guard |

U18 is a design change, not a layout change. It removes a branch and a guard.
It requires explicit approval because it changes the exit payout rule and the
expected test outcomes (T-FRESH-* success cases are removed or converted to
rejection cases).

## 11. Final verdict

**ACCEPT WITH EXPLICIT LIMITATIONS.**

The Fresh Branch is unreachable for existing AccountState under honest operation
and is removed (Option C). The R1 reserved guard is dead and is removed. The
remaining exit rule (equal + stale) is simpler, safer and matches actual
on-chain state-transition and snapshot semantics. Limitations L1–L8 and residual
risks R-1 to R-11 remain and must be carried into the implementation phase.
The preventable on-chain replay (same-epoch double claim) remains closed by the
epoch-keyed claim seed (R1, U17) and is not reclassified. No production code,
test code, account layout, dependency, program ID or contract behavior was
changed by this audit. Phase 4D-5B-4 has not started.
