# D17 / B10 — Reserved Funds Recovery Design

## Problem
Reserved balances (`AccountState.reserved`) can remain locked after a match is cancelled or settled. Identify every state and propose a secure recovery design.

## States in which reserved funds can remain locked
1. **Mutual cancellation (R6)** — both players sign; escrow released; reserved returned to both. No lock.
2. **Unilateral cancellation (R7)** — one player cancels; the other may challenge within the challenge window. Reserved stays locked during the window.
3. **Challenge (R8)** — a challenge is filed against a unilateral cancellation; funds remain locked until resolution.
4. **Timeout (R9)** — if no challenge arrives within the window, the unilateral cancellation finalizes and reserved returns.
5. **Freeze (R1–R5)** — a frozen wallet cannot withdraw; reserved is not released by freeze itself, but freeze blocks exit/withdrawal.
6. **Pause (config paused)** — deposits/withdrawals gated; reserved unchanged.
7. **Emergency exit** — pays `available` only; `reserved` is preserved (not paid) and remains locked in vault until a future recovery path.
8. **Settlement (R2/R3)** — reserved converts to available for the winner/loser per payout; escrow consumed.

## Evaluation
- Settlement, mutual cancellation, timeout, and challenge resolution all return reserved to `available` deterministically on-chain.
- Freeze blocks movement but does not destroy reserved; release of freeze re-enables withdrawal of available (reserved stays reserved until match resolves).
- Emergency exit intentionally does **not** pay reserved (spec D6: reserved is preserved; exit is a liquidity backstop for available only).
- The only state where reserved can remain permanently locked is **emergency exit**: the wallet's reserved balance is preserved in `AccountState` but the corresponding vault USDC is not transferred, and no automatic path converts it to available.

## Recovery design (proposed, requires spec decision)
Option A (recommended): Add a **post-exit reserved-claim** instruction that:
- Requires the match to be settled or cancelled (escrow consumed) so reserved is no longer owed to a counterparty.
- Requires a valid Merkle proof against a **post-exit epoch root** that lists the wallet's reserved as 0 (or the match outcome that releases it).
- Transfers the released reserved from vault to the wallet's ATA.
- Sets `state.reserved = 0` and increments `seq`.

Option B: Treat reserved as automatically released when the corresponding match escrow is consumed by settlement/cancellation, by having settlement write the wallet's `AccountState.reserved -= match_stake` atomically. This is the preferred long-term fix but requires settlement to mutate both players' account states, which today it does not (settlement only consumes escrow).

## Constraint
- Do **not** release reserved based solely on a user assertion or an incomplete Merkle proof.
- Do **not** silently change approved cancellation/settlement rules.

## Decision required
Choose between Option A (new instruction, additive) and Option B (settlement mutates account states). Option A is lower risk and additive; Option B is more coherent but touches settlement invariants (I-settle). Recommend Option A for v1, Option B for v2.

## Status
Unresolved — requires specification decision before implementation.
" instructions">
D17 design doc.