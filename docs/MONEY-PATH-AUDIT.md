# PULSAR-DUEL — Money-Path Audit

> **Historical audit — partly superseded.** This report describes the source
> and specifications at the time of writing. Current behavior is defined by
> `docs/SETTLEMENT-SPEC.md`, `docs/SOLANA-CONTRACT-SPEC.md` and
> `programs/pulsar_settlement/src/lib.rs`. Superseded points: the credit prefix
> is removed (`credit_flag != 0` fails E24); the exit fresh branch is removed
> (`leaf_seq > state.seq` fails E40); exit is permissionless (the wallet does
> not sign); holds are enforced from `FreezeState` (`AccountState` freeze
> fields are reserved zero); release instructions exist; PDA creation is
> prefund-safe. The historical analysis is kept as evidence.

Audit of the locked money paths against `docs/SOLANA-CONTRACT-SPEC.md`
(Revision 1, with the `match_settlement` PDA addition) and
`docs/SETTLEMENT-SPEC.md` (Revision 3.2). This document is an audit, not a
security approval and not permission to hold or move user money. The legal
gate in `SETTLEMENT-SPEC.md` Section 13 still blocks a public real-money
launch.

Scope: six money paths — Deposit, Match, Win, Draw, Withdrawal, Emergency
Exit. Each path is checked for security, economic correctness, state
consistency, atomicity and edge cases. Findings are listed per path; cross-path
findings and a verdict follow.

## 0. Common invariants (from the spec)

- I1: USDC leaves the vault only through `withdraw` or `exit`.
- I2: `vault_after = vault_before + deposit - payout`.
- I8: `Paid(w) + state.balance(w) = C(w)` after every transition.
- Claim PDA `(kind, id, payee)` is created once and never closed.
- `match_settlement` binds the identity of a match on-chain (Section 4.5.1).
- "Latest root" is `epoch_head.liability_root`, cross-checked against the
  epoch record. `exit` requires `epoch == head.epoch`.
- Pause blocks `deposit` only. Freeze blocks payouts from one account only.
- Exit mode is one-way. It does not override an R5 legal hold.

## 1. Deposit

Flow: `wallet` signs `deposit(amount)`. Program transfers USDC from a token
account owned by `wallet` to the vault. No account state and no claim are
created. Emits `DepositEvent`.

Checks: not paused; `amount > 0`; source owner and mint correct; vault, mint
and token program match config.

Findings:

- No on-chain liability is created by `deposit`. Liability is created
  off-chain and anchored later (path 2). This is by design; solvency is
  checked at each anchor (SETTLEMENT 6.5).
- A direct USDC transfer to the vault without `deposit` emits no event and
  creates no liability. It is surplus and not recoverable in v1. Mitigation:
  the deposit registry check in the solvency verification.
- A frozen account can still deposit. This is intentional: a freeze blocks
  payouts, not deposits. It increases liability while the hold is active, but
  the hold prevents the matching payout.
- No rate limit and no amount cap on deposit. Consistent with
  Maximum Freedom; the only bound is the per-match payout bound (19.60 USDC).
- No pause bypass: pause blocks deposit only, as locked.

Verdict for this path: sound. No blocking defect.

## 2. Match (liability lifecycle)

No on-chain money movement occurs during a match. Stakes are off-chain
ledger liabilities against deposited funds.

Flow:

1. Players deposit (path 1).
2. Match engine runs player-versus-player only; stakes are locked as
   liability in the ledger.
3. On result, the ledger posts payouts: winner receives pool minus 2% fee;
   draw refunds both stakes.
4. The ledger credits balances with `credit` (seq increases).
5. `anchor_epoch` publishes the root with `total_liabilities`.
6. On-chain payout happens later through the Win or Draw path, using a
   signed receipt.

Checks on-chain: `anchor_epoch` requires two detached signatures from one
active set; `epoch == head.epoch + 1`; `prev_root` chains; `leaf_count <= 2^24`;
empty/non-empty tree rules.

Findings:

- Solvency (`total_liabilities <= vault balance`) is not enforced on-chain
  (SPEC 6.3). It is checked from public data at each anchor. If it fails,
  payouts fail at the token transfer. Operator reserve is an open item.
- If action-log checkpoints stop, signers must refuse to sign new
  transcripts (SETTLEMENT 7.5). If that stops anchors, the timeout opens
  exit mode. If anchors continue without usable checkpoints, that is a
  signer fault; the guardian can pause deposits and open exit mode.
- Match results are not trustless. Four cases can produce a signed wrong
  result (SPEC 7.4). Controls: published checkpoints, dispute process,
  operator reserve, independent adjudicator (open item).
- `credit` is not blocked by pause or freeze. This is intentional: it lets
  undisputed balances be credited even while deposits are paused.

Verdict for this path: sound as an off-chain liability lifecycle with an
on-chain anchor checkpoint. The trust assumptions are documented, not hidden.

## 3. Win

Flow: receipt `kind = 0` (match payout), `result = 0` or `1`, exactly one
payout with `reason = 1` (winner payout) to the winner, amount `> 0` and
`<= MAX_MATCH_PAYOUT` (19.60 USDC). `withdraw` runs:

1. Two-signer threshold over the receipt body plus the state transition.
2. The wallet does not need to sign (match payout).
3. `match_settlement` is created (first payout) or verified (later payout).
4. Claim PDA `[claim, 0, id, winner]` is created.
5. State transition applies (optional credit prefix, then withdrawal).
6. USDC transfers to the winner's associated token account.
7. The beneficiary's bit is set in `paid_bitmap`; `status` becomes 1.

Checks: freeze (active hold blocks the payout); no pause check; destination
is the USDC associated token account; vault and token program correct.

Findings:

- Winner frozen: payout fails with E45. Funds stay in the vault and state is
  unchanged. After the hold expires, the payout succeeds without a release
  instruction.
- Reissue works: a reissued receipt (new nonce, expiry, issued_at, epoch)
  with the same identity is accepted because `match_settlement` stores no
  timing. The claim PDA blocks a second payout to the same payee.
- `MAX_MATCH_PAYOUT` bounds one receipt, not a user's balance or
  withdrawal. It is a per-match bound, not a cap (locked decision).
- Fee correctness (2% of pool) is not checked on-chain. The two signers
  attest it; a public verifier checks it against the published transcript.
  This is consistent with the signer-attestation model.
- If the token transfer fails (for example a frozen destination), the whole
  transaction rolls back, including `match_settlement` creation and the
  claim. Covered by T5.
- `match_settlement` now closes the identity gap: a second receipt with
  changed players, stake, result, fee, ruleset, transcript or payout list is
  rejected (E70).

Verdict for this path: sound. No blocking defect.

## 4. Draw

Flow: receipt `kind = 0`, `result = 2`, exactly two payouts with
`reason = 2` (draw refund), one to `player_a` and one to `player_b`. Each
player calls `withdraw` once with the same receipt body. The first call
creates `match_settlement` with `status = 0` and sets bit 0. The second call
verifies identity, sets bit 1 and `status = 1`. Canonical order: `player_a`
first, then `player_b`.

Economic boundary: the contract checks the structure (two payouts, distinct
payees, one per player) but not that each amount equals `stake`. Amount
equality is a signer attestation and a public-verifier check.

Checks: no duplicate payee inside one receipt (E27); no beneficiary paid
twice (`paid_bitmap` bit and claim PDA).

Findings:

- A draw with only one payout in the receipt is rejected by E27. A draw
  with both payouts to the same payee is rejected by E27. A win receipt
  naming the loser as payee is rejected by E27.
- Incomplete draw: if only one player pays, `match_settlement.status`
  stays 0. This is not a safety problem: each beneficiary claims
  independently through its own claim PDA, and the unpaid player's balance
  still contains their refund. There is no cleanup or timeout for an
  incomplete draw; this is acceptable because no funds are trapped.
- A frozen player blocks only their own payout. The other player can still
  claim. This matches the targeted-freeze design.
- Draw fee is 0 (locked). The fee field is stored and identity-matched;
  signers attest `fee = 0`; a public verifier checks it.
- Reissue works the same as for Win.

Verdict for this path: sound. The "exactly two payouts" rule is now enforced
on-chain (E27 plus `paid_bitmap`).

## 5. Withdrawal (balance)

Flow: receipt `kind = 1` (withdrawal), `result = 255`, one payout with
`reason = 3`, amount `> 0` with no maximum, payee = wallet, id = random
32 bytes. The wallet must sign the transaction. An optional credit prefix
applies a credit and then the withdrawal in one atomic instruction.

Checks: freeze blocks the payout; no pause check; destination is the USDC
associated token account; wallet is a transaction signer.

Findings:

- Wallet signature requirement prevents a third party from forcing a
  withdrawal. A match payout does not need the wallet signature, but its
  payee is fixed by the receipt and funds go only to that wallet's associated
  token account.
- Replay protection uses the claim PDA `[claim, 1, id, wallet]`. Because the
  id is random and there is no match record for a withdrawal, a second valid
  receipt with the same id and a different payee would use a different claim
  PDA. The ledger must issue one receipt per id. This is a signer/ledger
  fault, not blocked on-chain. Documented as a residual (SPEC 14.1.7).
- Credit prefix is atomic: if the transfer fails, the credit rolls back too.
  Covered by T5.
- An absent account without a credit prefix fails (E46). With a credit
  prefix, the account is created.
- No amount cap (locked decision: full available balance, instant, no
  artificial cap). `MAX_MATCH_PAYOUT` does not apply.
- Random 32-byte ids make collisions negligible.

Verdict for this path: sound. The withdrawal residual (random id, no match
record) is documented and accepted.

## 6. Emergency Exit

Flow: `exit_mode == true`. `wallet` signs and supplies a Merkle inclusion
proof against the latest root (`epoch_head`). The program applies the
Settlement 8.6 payout rule:

- `leaf_seq > state.seq`: payout = `leaf_balance`; new state = `(leaf_seq, 0)`.
- `leaf_seq == state.seq`: require `leaf_balance == state.balance`; payout =
  `leaf_balance`; new state = `(state.seq, 0)`.
- `leaf_seq < state.seq`: payout = `state.balance`; new state =
  `(state.seq, 0)`.
- Reject `payout == 0`. Reject equal seq with different balance (E40).

Then the claim PDA `[claim, 2, leaf, wallet]` is created, the account state is
written to `(max(leaf_seq, state.seq), 0)`, and USDC transfers to the
wallet's associated token account.

Checks: exit mode active (E42); wallet is a transaction signer; head and
epoch record agree and the epoch is the latest; proof valid against the root;
`leaf` pubkey equals the wallet; account not frozen; destination is the
associated token account.

Findings:

- Only the latest root is accepted (E34). If the root advanced, the user
  must recompute the proof. An old leaf cannot pay against a new root.
- Stale leaf pays the state balance. This implements the escape hatch: if
  the Merkle state is older than the chain state, the user is paid
  `state.balance`, not the old leaf balance. This matches the locked
  requirement.
- Claim PDA is keyed by the leaf hash. A later epoch with a new leaf allows
  a new claim, but the seq logic prevents a double spend.
- Freeze blocks exit (E45). An R5 legal hold can therefore trap an account
  even in exit mode. This is by design: a court order is not overridden by
  exit mode. The hold can be lifted only by two signers (one not the
  applicant) plus the legal reviewer. Operators need a documented lift
  procedure for the exit-mode case. This is a runbook item, not a spec
  defect.
- Pause does not block exit (locked).
- Exit mode is one-way and has no close instruction in v1.
- `seq` does not increase on exit at equal or stale leaf. This is the
  documented exception (SPEC 14.1.2). Invariant I4 reflects it.
- Token transfer failure rolls back the claim and the state write (T5).

Verdict for this path: sound. The R5-versus-exit-mode interaction is a
documented design choice that needs an operational runbook.

## 7. Cross-path findings

1. `match_settlement` closes the match identity gap on-chain for match
   payouts: a second receipt with changed identity is rejected (E70). It does
   NOT validate the correctness of the first result. If two signers attest a
   wrong result and it lands first, it becomes canonical. This is an
   independent signer/trust risk (SPEC 14.1.8). The withdrawal residual
   (random id, no match record) remains a signer/ledger fault and is
   documented.
2. Fee sweep is still absent. Fees stay in the vault. Revenue operations are
   blocked until a committed fee field and a safe sweep instruction are
   designed and audited. Consistent with the user's decision to keep it
   separate.
3. Pause scope is consistent: deposit only. No pause check on credit,
   withdraw, exit, anchor, freeze, release or admin.
4. Atomicity holds across all paths: single-instruction operations with
   checks-effects-interactions; CPI failure rolls back claim, state and
   transfer. Covered by T5.
5. Freeze is targeted, evidence-based and time-bounded for risk (R1-R4:
   72 hours per hold, 144 hours per 30-day window). R5 is bounded by its
   order end or a lift document. Freeze moves no money.
6. Solvency is not an on-chain invariant. It is checked from public data at
   each anchor. Operator reserve and insolvency handling are open items.

## 8. Acceptance criteria mapping

Additional recommended checks for the Implementation Test Audit:
- Canonical order: Draw payouts hashed as `player_a` then `player_b`.
- First result wrong: a later contradictory result is rejected (E70); the
  first (wrong) result stays canonical.
- Economic boundary: a Draw receipt whose amounts do not equal `stake` is
  structurally accepted by the contract (signer/verifier responsibility).
- Concurrency: two simultaneous first payouts for one `match_id` do not both
  create the PDA.
- Rent: `match_settlement` is never closed; rent cost per match is locked.

Existing tests T1-T5 cover the core state-machine and failure cases. The
`match_settlement` addition requires these additional checks:

- T3 (updated): contradictory payment with a changed identity is rejected
  (E70); duplicate claim is rejected (E30); incomplete draw leaves
  `status = 0`; reissue after expiry pays once and a second call fails E30.
- New checks recommended:
  - Draw with one payout in the receipt is rejected (E27).
  - Draw with both payouts to the same payee is rejected (E27).
  - Win receipt naming the loser as payee is rejected (E27).
  - Exit with a stale leaf where state is newer pays `state.balance`.
  - Exit blocked by an active R5 hold (E45) even in exit mode.
  - Deposit while paused fails (E15).

## 9. Verdict

With the `match_settlement` PDA addition, the six money paths are coherent,
economically consistent and implementable as specified. No new blocking
defect was found in this document review. This is not a security approval and
not a statement of real-money readiness; the legal gate in SETTLEMENT-SPEC
Section 13 still blocks a public real-money launch. The remaining open items
are unchanged: fee sweep (revenue operations), independent adjudicator, legal
classification and licensing, operator reserve and insolvency handling, and
the exit-mode-versus-R5 operational runbook. The money paths are ready for
implementation testing once the legal gate clears.
