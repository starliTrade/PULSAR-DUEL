# D16 — Emergency Exit Fee Payer Resolution

## Question
Who pays SOL transaction fees for Emergency Exit? How is permissionless execution preserved while the canonical wallet destination stays fixed?

## Resolution
- The **relayer/payer** (the account signing the transaction) pays all SOL fees. The wallet owner is **not** required to sign or fund the transaction.
- The **wallet's token assets** (USDC available balance) are always paid to the wallet's canonical ATA (`ataOf(wallet)`), never to the payer.
- The payer receives no tokens. The payer cannot redirect the destination: `destination` is validated against `ataOf(wallet)` (PDA-derived, mint-checked).
- Permissionless execution is preserved: any funded account may submit the exit transaction; only the payer signs (A3: `numRequiredSignatures == 1`).

## Rationale
- The wallet may be unable to sign (lost keys) — exit exists precisely for that case. Requiring the wallet to sign would defeat the purpose.
- The payer is a relayer motivated by fee reimbursement from the exit proceeds or off-chain agreement; on-chain, the payer is not compensated from vault funds (no fee skim).
- Destination ATA is derived from `wallet` + `mint`, so a payer choosing a different `destination` fails PDA validation (E09/E10).

## Invariants
- I-D16-1: `destination == ataOf(wallet)` for the configured mint.
- I-D16-2: `payer` never appears as a token recipient.
- I-D16-3: Wallet SOL balance is untouched except via rent-exempt minimums already held.

## Test coverage
- `Phase2: relayer-only exit pays available and preserves reserved` (numRequiredSignatures == 1).
- `Phase2: invalid destination / mint rejected` (E09/E10).
- `Phase2: payer is not added as signer beyond relayer` (A3).

## Rent sponsorship (Exit)
- Transaction fee (SOL): paid by the payer/relayer.
- Claim PDA rent: funded by the payer/relayer via `create_pda_prefund_safe` (permanent; no reimbursement instruction exists).
- No other account creation in Exit (AccountState and FreezeState must already exist; missing AccountState returns E46).
- The payer is not reimbursed in tokens. No fee skim is added. Permanent Claim PDA rent is intentionally borne by the relayer.

## Status
Resolved — no code change required beyond existing destination validation and documented rent sponsorship.
" instructions">
D16 resolution doc.