
---

## 16. Concrete alternatives (expanded per review)

The following alternatives satisfy all eight conditions in the review request.
No governance actor assigns ownership or invents a result in any of them.

### Alternative A — Mutual-consent cancellation (cryptographic)

Mechanism: a new instruction `cancel_match_by_consent(match_id)` requires
BOTH original participant wallets to be transaction Signers. The program
verifies that each Signer public key exactly matches the corresponding
`player_a`/`player_b` stored in the canonical MatchEscrow PDA for the
exact `match_id`. Authorization is therefore bound to the Solana
transaction signature set and the canonical escrow identity; no separate
detached Ed25519 message verification is performed.
On success: both `reserved -= stake`, both `available += stake`, `seq += 1`
each, escrow `status = 2` (cancelled), `FeeLiability` unchanged, no USDC
movement. Replay-protected by escrow terminal status (0 → 2).

- Evidence: both participant wallets are transaction Signers whose keys match the canonical MatchEscrow participants; authorization is bound to the exact match_id and escrow PDA.
- Deterministic/bounded: refunds exactly the original stakes; no new credit.
- Mutually exclusive with settlement: escrow terminal status blocks
  `settle_match` and vice versa.
- Per-participant independence: each receives own stake; neither touches
  the other's.
- Disputed/unprovable: if either player refuses, funds stay reserved;
  normal settlement remains available via receipt.
- Accounting: `T(w)` unchanged (reserved→available), I2 preserved, fee 0.
- Governance: none required for release; only signer-set governance for
  program upgrade (existing).
- Failure modes: (i) one player offline/refuses → no cancellation, but
  settlement path still open; (ii) a player signs cancellation to avoid a
  loss they would have suffered — but cancellation refunds stakes only, no
  win payout, so a likely winner has incentive to seek settlement instead;
  (iii) both collude to cancel a match to avoid a loss — but cancellation
  yields no profit, only stake return, so no gain vs. settlement; the only
  risk is denying the winner their win, which the winner can prevent by
  not signing and pursuing settlement.
- Limitation: requires both players online and willing; does not resolve
  cases where one participant is permanently unavailable or disputes.

### Alternative B — Time-locked unilateral cancellation with dispute window

Mechanism: a player submits `request_cancel_match(match_id)` (signed by that
player). A timer starts (e.g., 30 days). During the window the other player
may submit `dispute_cancel(match_id)` (signed by them) which aborts the
request. If no dispute arrives, after the timer any party may call
`finalize_cancel_match(match_id)`, refunding both stakes (reserved→available,
seq += 1 each, escrow status 2). If disputed, funds stay reserved and the
dispute process (Section 9) applies.

- Evidence: requesting player's signature + elapsed time + absence of a
  counter-signature (negative evidence, time-bound).
- Deterministic/bounded: refunds original stakes only.
- Mutually exclusive: terminal escrow status.
- Per-participant: requesting player cannot claim the other's funds.
- Disputed/unprovable: disputed requests abort; funds remain reserved.
- Accounting: same as A.
- Governance: none for release; dispute adjudicator (existing open item)
  handles contested cases.
- Failure modes: (i) a player requests cancellation of a match they lost to
  deny the winner — but the winner can dispute within the window; (ii) the
  winner is offline and misses the window — funds refund both, winner loses
  their win; mitigation: generous window + notification; this is the
  accepted trade-off for recoverability; (iii) spam requests — rate-limited
  by match age and one request per match.
- Limitation: requires a long delay and notification infrastructure; a
  genuinely offline winner may lose their win if they do not dispute.

### Alternative C — Hybrid (A + B + preserved settlement)

Implement both A and B alongside the existing permissionless `settle_match`.
Order of precedence: settlement (status 0→1) and cancellation (status 0→2)
are mutually exclusive via terminal status. Whichever lands first wins.
A match can be settled normally at any time before cancellation finalizes.

- Provides maximum recoverability: mutual agreement (fast) or time-locked
  unilateral (slow) or normal settlement (anytime).
- Governance: none for release.
- Risk: more code paths; must prove mutual exclusion and accounting.

### Comparison

| Property | A (mutual) | B (time-locked) | C (hybrid) |
|---|---|---|---|
| Speed | Fast (both online) | Slow (30-day window) | Fast or slow |
| Requires both players | Yes | No (after window) | Either |
| Trust in governance | None | None | None |
| Risk to winner's win | Low (winner won't sign) | Medium (if offline) | Medium |
| Code complexity | Low | Medium | Medium |
| Resolves permanent lock | Only if both cooperate | Yes (eventually) | Yes |

### Why governance-authorized release (Option Y) remains rejected

It violates condition 1: a governance set (even 3-of-5) could release
reserved funds without cryptographic evidence of entitlement. Even bounded
to refunds, it creates a privileged recovery function and a compromised
governance set could unlock funds strategically. It is not independently
verifiable per match.

### If no safe mechanism can satisfy all requirements

Both A and B satisfy conditions 1–8 with the noted limitations. The
remaining limitation is not safety but **liveness/recoverability of a
winner's payout when the opposing player is permanently unavailable and
normal settlement is impossible**: in that case, B refunds both stakes,
denying the winner their net win. This is an inherent economic consequence
of not inventing entitlement: if the only evidence of a win is a signed
receipt from signers that are permanently unavailable, and the loser
disputes or is silent past the window, the system cannot distinguish a
legitimate win from a fabricated one without the signers. The winner's
recourse is off-chain (dispute process / operator reserve / legal), not
on-chain. This limitation must be accepted or the adjudicator open item
(Section 13 item 1) must be resolved to provide a trusted resolution path.

## 17. Decision required

Select: A only, B only, or C (hybrid). Also specify:
- Cancellation window length for B (recommended 30 days / 2,592,000 s).
- Whether a match must be older than a minimum age before B can start
  (recommended: match created_at + 7 days).
- Dispute window handling: whether the existing dispute process (Section 9)
  is the appeal path for a disputed cancellation.
- Whether to also keep the existing permissionless `settle_match` (recommended
  yes — it is the preferred path whenever a receipt exists).

No implementation will be made until this decision is recorded.

## 18. Dispute dependency verdict

The existing dispute mechanism (`open_dispute` / `close_dispute`) is per-wallet
and keyed by `[dispute, wallet, dispute_id]`. It has no match ID binding and no
match-scoped challenge concept. Therefore it cannot safely serve as the
challenge path for a specific match cancellation without additional
specification and implementation.

Unit 5's unilateral cancellation uses a self-contained per-match challenge
flag on `MatchCancellation` (`disputed`), set by the other participant via
`dispute_cancel_match` within the 7-day window. This does not invent
adjudication powers and does not grant Admin/Governance authority over funds.

Consequence: a challenged cancellation keeps the funds reserved (no
finalization). The disputed cancellation is not resolved on-chain by the
existing dispute framework. Resolution of disputed cancellations requires
either:
- a match-scoped dispute mechanism (minimum additional spec: bind
  `Dispute` to a `match_id` and define challenge evidence and adjudication),
  or
- the independent adjudicator open item (SETTLEMENT-SPEC §13 item 1).

Until then, disputed cancellations remain reserved. This is documented as a
limitation, not a complete recovery claim.

## Settlement/cancellation concurrency policy (Unit 5)

- A pending unilateral cancellation request does not block settle_match.
- A challenged cancellation request does not block settle_match.
- A valid settle_match may complete while cancellation is pending or challenged.
- If settlement reaches terminal state first, cancellation finalization fails.
- If cancellation reaches terminal state first, settlement fails.
- Both terminal paths use the same canonical MatchEscrow state and prevent duplicate liability release.
- A cancellation request or challenge never itself releases funds.
- Challenged cancellation funds remain reserved unless a valid normal settlement completes first.
