# Vault Solvency Analysis

## Aggregate liabilities representation
- `EpochRecord.total_liabilities` (u64) = sum of (available + reserved) across all wallets in that epoch's Merkle tree.
- `FeeLiability` PDA accumulates fees owed to the protocol (separate from user liabilities).
- `AccountState.available` + `AccountState.reserved` = per-wallet claim.
- Vault USDC balance >= sum of all (available + reserved) + FeeLiability.amount (solvency invariant).

## Updates
- Deposit: `available += amount`; `total_liabilities` increases by `amount` on next anchor. Vault receives `amount`.
- Reserve (match): moves `available -> reserved` for both players; `total_liabilities` unchanged (sum preserved). Escrow created.
- Settle: escrow consumed; payouts move reserved -> available per outcome; `total_liabilities` unchanged until next anchor.
- Cancel (mutual): reserved -> available for both; `total_liabilities` unchanged.
- Cancel (unilateral/timeout): reserved -> available for cancelling player per rules; `total_liabilities` unchanged.
- Withdraw: `available -= amount`; vault pays `amount`; `total_liabilities` decreases on next anchor.
- Emergency exit: pays `available` from vault; sets `available = 0`; `reserved` preserved. `total_liabilities` decreases by paid amount on next anchor.
- Claim: prevents double-pay via Claim PDA (E30).

## Solvency proof sketch
- Invariant: `vault_balance >= sum_wallet(available+reserved) + fee_liability`.
- Each transition preserves or increases the LHS relative to RHS:
  - Deposit: LHS +amount, RHS +amount (after anchor). OK.
  - Reserve: LHS unchanged, RHS unchanged (reclassification). OK.
  - Settle/cancel: LHS unchanged, RHS unchanged (reclassification). OK.
  - Withdraw: LHS -amount, RHS -amount (after anchor). OK, requires sufficient available (checked).
  - Exit: LHS -payout, RHS -payout (available zeroed). OK, requires payout <= available.
  - Fees: collected into FeeLiability; vault retains them; RHS includes fee_liability. OK.
- No transition increases RHS without increasing LHS first (deposit) or reclassifying (reserve/settle/cancel).

## Scalability
- No unbounded account scans: solvency is checked per-wallet at exit/withdraw (available <= vault would require vault balance read, which is O(1) via token account).
- Aggregate check is O(1): read `vault.amount` and compare to `total_liabilities` + `fee_liability` (both O(1) reads). A global solvency instruction can be added for auditors without scanning wallets.
- Per-epoch `total_liabilities` is bounded by u64; overflow checked via checked_add.

## Proposed on-chain invariant (optional, additive)
Add a `verify_solvency` permissionless instruction that:
- Reads vault token balance.
- Reads current epoch's `total_liabilities` + `FeeLiability.amount`.
- Asserts `vault.amount >= total_liabilities + fee_liability`.
- Emits `SolvencyChecked { vault, liabilities, fees, slot }`.

This is O(1) and does not require account scans.

## Status
Analysis complete. Optional `verify_solvency` instruction not yet implemented; recommend adding as a follow-up audit tool.
" instructions">
Vault solvency analysis.