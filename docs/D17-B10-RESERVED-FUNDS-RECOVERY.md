# D17 / B10 — Reserved Funds Recovery (Corrected Source-of-Truth)

## Source-of-truth verification (against lib.rs)

### settle_match (line 1179)

- Loads AccountState for both players; requires version 2.
- Checks prev_seq/avail/reserved equality (state snapshot binding).
- Requires reserved >= stake for both.
- Computes new available (winner gets payout), reserved -= stake, seq += 1.
- **Writes AccountState for both players (available, reserved, seq).** Mutates FeeLiability.total += fee.
- Sets escrow status = 1 (settled), reserved_a/reserved_b = 0.
- So settlement DOES mutate AccountState. Earlier D17 doc was wrong.

### cancel_match_by_consent (line 1578)

- Requires escrow status 0. Both players sign.
- reserved -= stake, available += stake, seq += 1 for both.
- Writes AccountState for both. Escrow status = 2.
- So mutual consent DOES mutate AccountState.
- Does NOT load or check `MatchCancellation`. It does not reference `disputed`. Therefore mutual consent cancellation remains available even after `disputed = 1`.

### request_cancel_match (line 1685)

- Creates MatchCancellation PDA with disputed = 0, challenge_deadline = now + 7 days.
- Requires no existing cancel_request PDA (`CancelRequestExists` if present).
- Does NOT mutate AccountState or escrow. Reserved stays locked during window.
- After a request exists, a new request cannot be created until the PDA is removed (no removal instruction exists).

### dispute_cancel_match (line 1766)

- Requires disputed == 0 and now < challenge_deadline.
- The other participant (not requester) signs as challenger.
- Sets disputed = 1. Writes cancel_request.
- Does NOT mutate AccountState or escrow. Reserved stays locked.

### finalize_cancel_match (line 1831)

- Requires disputed == 0 and now >= challenge_deadline.
- reserved -= stake, available += stake, seq += 1 for both.
- Writes AccountState for both. Escrow status = 2.
- Rejects disputed == 1 (`CancelDisputed`). So a challenged request can NEVER be finalized by this instruction.

## Resolution paths after disputed = 1

Source inspection shows that `disputed = 1` blocks only two operations. It does NOT block settlement or mutual consent:

| Instruction | Available after disputed=1? | Reason in source |
|---|---|---|
| settle_match | YES | checks `escrow.status == 0` only; does not load cancel_request |
| cancel_match_by_consent | YES | checks `escrow.status == 0` only; does not load cancel_request or disputed |
| finalize_cancel_match | NO | `require!(req.disputed == 0, CancelDisputed)` |
| dispute_cancel_match | NO | `require!(req.disputed == 0, CancelDisputed)` |
| request_cancel_match | NO | `cancel_request` PDA already exists (`CancelRequestExists`) |

Therefore a disputed match can still be resolved by:

1. A valid signed settlement receipt (settle_match), or
2. Mutual consent of both players (cancel_match_by_consent).

Only unilateral finalization by the requester is blocked. This is intentional protection for the challenger.

## State distinctions

- Cancellation request state: `MatchCancellation` PDA (requester, requested_at, challenge_deadline, disputed). Created by request_cancel_match. Not mutated by settle or consent cancel.
- Challenge state: `disputed` flag inside `MatchCancellation`. 0 = unchallenged, 1 = challenged. Set by dispute_cancel_match. Never reset.
- MatchEscrow terminal state: `status` (0 = open, 1 = settled, 2 = cancelled). Terminal once 1 or 2. No transition back to 0.
- AccountState reserved balances: `reserved` per wallet. Decremented only by settle, consent cancel, or unilateral finalize. Unchanged by request/dispute.

## Indefinite-lock scenarios

1. Challenged cancellation with no subsequent settlement and no mutual consent. Reserved funds stay locked. Intentional protection: the challenger blocked unilateral finalization. Accidental deadlock: if the challenger then refuses to settle or consent, there is no timeout or recovery path.
2. Any match where neither settlement nor cancellation completes (parties inactive). Reserved stays locked. This is not dispute-specific; it is the general "no progress" case.
3. Emergency exit preserves reserved (only available is paid). Reserved stays locked until the match resolves. Intentional: exit does not resolve matches.
4. Freeze blocks withdraw and exit but does not block settle or cancellation. Reserved unaffected by freeze.

## Intentional protection vs accidental deadlock

- Intentional: `disputed = 1` prevents the requester from finalizing unilaterally after the challenge window. This protects the challenger from a forced cancellation.
- Intentional: `finalize_cancel_match` requires `now >= challenge_deadline`, so the requester cannot finalize during the challenge window.
- Accidental: there is no timeout-based release for a disputed match. If neither party settles or consents, reserved funds are locked indefinitely. No instruction releases them.
- Accidental: `request_cancel_match` cannot be re-requested because the PDA persists, but this does not itself lock funds; the lock comes from the absence of a resolution path.

## Recovery alternatives (spec decision required before implementation)

Option A — Add `resolve_disputed_match` instruction:

- Authorization: both original signers OR 2-of-2 governance signers.
- Precondition: cancel_request.disputed == 1, escrow.status == 0.
- Action: settle-equivalent outcome defined by a signed receipt, OR mutual-consent cancellation outcome.
- Replay protection: escrow.status transitions to settled/cancelled; cancel_request marked resolved.
- Time boundary: none required (already past challenge window) or add a post-dispute grace period.
- Failure: if no receipt and no mutual consent, funds remain locked.

Option B — Allow `finalize_cancel_match` after a post-challenge grace period even if disputed:

- Risk: challenger's dispute becomes meaningless; violates approved challenge rule.
- Not recommended.

Option C — Timeout-based auto-finalization of disputed requests after a longer window unless re-disputed:

- Requires new spec decision on grace period and who may re-dispute.
- Not recommended without approval.

Recommendation: Option A, requiring a valid signed settlement receipt or explicit mutual consent. Note that mutual consent cancellation is already available without a new instruction, so Option A mainly adds a governed path for the case where one party is uncooperative. Do not implement before spec approval.

## Constraints preserved

- No release of reserved based solely on user assertion or incomplete Merkle proof.
- No silent change to cancellation/settlement rules.

## Cancellation request PDA lifecycle after consent cancellation

After `cancel_match_by_consent` succeeds on a disputed (or non-disputed) match, the `MatchCancellation` PDA remains on-chain with its last state (including `disputed`). Inspection of all instructions that reference it:

- `dispute_cancel_match` requires `disputed == 0`; a PDA with `disputed = 1` is permanently ineligible. No retry or re-dispute is possible.
- `finalize_cancel_match` requires `disputed == 0`; permanently ineligible.
- `request_cancel_match` requires the PDA to be absent (`CancelRequestExists` if present). Therefore a new request cannot be created for the same match while the PDA exists.
- `settle_match` and `cancel_match_by_consent` do not reference the PDA at all.

Consequence: the PDA becomes inert storage. It does not block settlement, consent cancellation, or any future operation on the match (the escrow is terminal at status 2). It only prevents a new unilateral cancellation request for a match that is already cancelled/settled. That is the desired behavior: a terminal match must not be re-opened for cancellation.

Storage cost: one PDA (8 + MatchCancellation::SIZE bytes, rent-exempt) per cancelled match. No cleanup instruction is added because (a) the PDA is needed to prove the dispute history and to enforce the "no re-request" rule, (b) removing it would allow re-requesting cancellation on a terminal match, and (c) the rent is paid by the original requester/payer and is small relative to the stake. Cleanup would require a new instruction and a spec decision; not warranted by this analysis.

## Exact test names supporting claims

- `challenge_lifecycle`:
  - `1. valid dispute_cancel_match by eligible original participant` (disputed becomes 1; reserved unchanged).
  - `7. finalization while challenge window still open rejection` (`CancelWindowActive`).
  - `8. finalization after valid challenge rejection` (`CancelDisputed`).
  - `9. challenged cancellation does not release reserved funds` (reserved/available unchanged).
  - `10. normal settle_match remains available while cancellation is challenged` (fails only for missing receipt, not `MatchStateInvalid`/`CancelDisputed`).
  - `11. settlement followed by finalize_cancel_match fails` (`MatchStateInvalid`).
  - `12. cancellation finalization cannot execute twice` (`MatchStateInvalid` on replay).
  - `6. challenge after 7-day deadline rejection` (`CancelWindowActive`).
- `unit5_reserved_funds`:
  - `mutual consent: both signers succeeds and refunds stakes`.
  - `mutual consent: no fee liability change after cancellation`.
  - `settlement exclusivity: cancellation then settlement fails`.
  - `request_cancel_match on fresh match fails (age)`.
- `pulsar_settlement`:
  - `Settle: valid winner settlement`.
  - `Settle: draw refund`.
  - `Settle: duplicate settlement rejected (already terminal)`.
- `d17_disputed_consent_recovery`:
  - `D17.1 request_cancel_match and dispute_cancel_match sets disputed=1 with reserved unchanged` (real request + challenge; disputed becomes 1; reserved/available unchanged).
  - `D17.2 cancel_match_by_consent on disputed match decreases reserved, increases available, increments seq` (consent cancel succeeds after disputed=1; reserved -stake, available +stake, seq +1 each, escrow status 2, fee liability unchanged).
  - `D17.3 replay of consent cancel fails` (`MatchStateInvalid`).
  - `D17.4 settlement fails after consent cancel (escrow not open)`.

Note: availability of `cancel_match_by_consent` after `disputed = 1` is now proven by the executable integration test above, in addition to the source-level reasoning (it does not reference `cancel_request` or `disputed`).
