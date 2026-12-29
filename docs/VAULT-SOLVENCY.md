# Vault Solvency Design (Live Aggregate)

## Current state (code)
- `EpochHead.total_liabilities`: snapshot at anchor time (admin). NOT live. Do not use as current solvency proof.
- `Config.fee_liabilities`: initialized to 0, never updated. Stale duplicate field (compatibility only). Live fee aggregate is `FeeLiability.total` (PDA), updated in settle_match.
- `AccountState.available` + `reserved`: per-wallet, live.
- Vault token balance: live (SPL token account).

## Live aggregate design
Add a `LiabilityAggregate` PDA (or a live field in an existing aggregate PDA) tracking:
- `total_user_liabilities: u64` = sum over all wallets of (available + reserved).
- `total_fee_liabilities: u64` = mirror of FeeLiability.total (or reuse FeeLiability).

Update atomically on every financial transition:

| Transition | total_user_liabilities | total_fee_liabilities | vault balance |
|---|---|---|---|
| deposit(amount) | +amount | unchanged | +amount |
| withdraw(amount) | -amount | unchanged | -amount |
| reserve match (per player, available->reserved) | unchanged (reclassification) | unchanged | unchanged |
| settle (win) | unchanged (reserved->available, net 0) | +fee | unchanged (no token move) |
| settle (draw/refund) | unchanged | unchanged | unchanged |
| cancel consent | unchanged | unchanged | unchanged |
| cancel unilateral finalize | unchanged | unchanged | unchanged |
| emergency exit (payout) | -payout | unchanged | -payout |
| fee sweep (future) | unchanged | -F | -F |

Invariant: vault_balance >= total_user_liabilities + total_fee_liabilities.

All updates use checked_add/checked_sub. On overflow, instruction fails (no partial write). Replay protection via seq/state transitions already present.

## Why not EpochHead snapshot
EpochHead.total_liabilities is captured at anchor_epoch and reflects a historical Merkle root. Between anchors, deposits/withdrawals/exits change liabilities. Using it as current proof would be stale and could mask insolvency. Hence the live aggregate above.

## Config.fee_liabilities
Stale duplicate. Recommend deprecating (keep field for layout compat, always 0) and documenting FeeLiability.total as the live source. Removing the field would break the Config layout (version bump + migration). Not done in this remediation.

## verify_solvency instruction
Do not implement until the live aggregate above is in place. Then an O(1) permissionless instruction can assert vault_balance >= total_user_liabilities + total_fee_liabilities.

## Mathematical proof sketch
Let L = total_user_liabilities, F = total_fee_liabilities, V = vault balance.
Invariant I: V >= L + F.
Each transition updates (V, L, F) per the table with checked arithmetic, preserving I:
- deposit: V'=V+a, L'=L+a => V'-L'-F' = V-L-F >= 0. OK.
- withdraw: V'=V-a, L'=L-a (requires a <= available <= L) => same. OK.
- exit: V'=V-p, L'=L-p (requires p <= available <= L) => same. OK.
- settle win: V'=V, L'=L, F'=F+fee, but fee is taken from pool (reserved->available net 0 for users; fee moves from user pool to fee). Net L unchanged, F +fee. V unchanged. Since fee <= pool and pool was part of L already reserved, V covers. OK (requires pool already in V from prior deposits).
- cancel: L unchanged (reserved->available), V unchanged. OK.
- fee sweep: V'=V-F, F'=0? Actually F'=F-f, V'=V-f => V'-L'-F' = V-L-F. OK (requires f <= F and vault has it).

No transition increases L or F without a corresponding V increase first (deposit) or reclassification (reserve/settle/cancel).
" instructions">
Live aggregate solvency design.