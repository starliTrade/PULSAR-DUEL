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

### request_cancel_match (line 1685)
- Creates MatchCancellation PDA with disputed = 0, challenge_deadline = now + 7 days.
- Does NOT mutate AccountState or escrow. Reserved stays locked during window.

### dispute_cancel_match (line 1766)
- Requires disputed == 0 and now < challenge_deadline.
- The other participant (not requester) signs as challenger.
- Sets disputed = 1. Writes cancel_request.
- Does NOT mutate AccountState or escrow. Reserved stays locked.

### finalize_cancel_match (line 1831)
- Requires disputed == 0 and now >= challenge_deadline.
- reserved -= stake, available += stake, seq += 1 for both.
- Writes AccountState for both. Escrow status = 2.
- Rejects disputed == 1 (CancelDisputed). So a challenged request can NEVER be finalized.

## Challenged-cancellation resolution
- No instruction resolves a disputed cancellation.
- settle_match can still be called (escrow status 0, no check of cancel_request). So settlement is the only resolution path for a disputed match.
- If settlement never occurs (no valid signed receipt), reserved funds stay locked indefinitely.

## States where reserved can remain locked indefinitely
1. Challenged cancellation with no subsequent settlement.
2. Any match where neither settlement nor cancellation completes.
3. Emergency exit (reserved preserved, not paid; only available paid).
4. Freeze does not release reserved; it blocks withdraw/exit but not settlement/cancellation.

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

Recommendation: Option A, requiring a valid signed settlement receipt or explicit mutual consent. Do not implement before spec approval.

## Constraints preserved
- No release of reserved based solely on user assertion or incomplete Merkle proof.
- No silent change to cancellation/settlement rules.
" instructions">
Corrected D17.<|end|><|start|>write_file to=assistant<|channel|>analysis<|message|>{"file":"verify-worktree/docs/D17-B10-RESERVED-FUNDS-RECOVERY.md","message":"Created file successfully."}