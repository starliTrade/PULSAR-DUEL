# PULSAR-DUEL — Solana Contract Implementation Specification

Status: **implementation specification draft for audit**. This document is
not a security approval. It is not permission to deploy, hold or move user
money. The legal gate in `docs/SETTLEMENT-SPEC.md` Section 13 still blocks a
public real-money launch.

Revision 1 (first contract extraction from Settlement Sections 6–8).

Revision 2 (Phase 4D-3 reconciliation, historical): documents the canonical
`settle_match` direct-credit settlement instruction, the Ed25519
signer-attested settlement receipt, the `MatchEscrow` terminal transition,
the `FeeLiability` PDA, and the winner/draw accounting. The earlier
match-payout `withdraw` path (Claim and `MatchSettlement` PDAs) is retained
only for regression coverage and is marked obsolete for canonical
settlement. The accepted economic and security model is unchanged.

Revision 3 (Phase 4D-5B-0 policy lock): authoritative policy lock. Signer
threshold is 2 of 3. Pause blocks `deposit` and `reserve_match` (Guardian or
3 of 5 Admins; unpause 3 of 5 Admins). Freeze blocks only outgoing payouts
(`withdraw` and `exit`) for the affected account. `settle_match`
independently enforces the Section 5.1 economics. Deposit atomically raises
`available` and `seq`. `reserve_match` enforces stake tiers. Timing
constants are locked. Legacy `withdraw(kind=0)` is not production-callable.
R5 uses a fixed-size market/order hash. The Legal Reviewer is a distinct role
with no single-signer fallback.

This document refines `docs/SETTLEMENT-SPEC.md` Sections 6, 7 and 8. It adds
no new game rule and no new product restriction. If this document conflicts
with the Settlement Specification, the conflict is a defect. Policy comes
from the Settlement Specification. Account layout, instruction checks and
error conditions come from this document.

Terms use the same meaning as Settlement Section 3: anchor, transcript,
session key, `seq`, `ack`, checkpoint, exit mode, receipt, claim, guardian.
Two extra terms are used here:

- **Active signer set**: the current signer set, or the previous signer set
  while its overlap window is still valid.
- **Authorization instruction**: an Ed25519 verification instruction that
  precedes a program instruction in the same transaction.

## 1. Scope

This document specifies:

- program-derived addresses (PDAs), seeds, ownership and lifecycle;
- exact account layouts for config, epoch, account state, claim and support
  records;
- every instruction, its accounts, checks and effect;
- who may authorize each action;
- error codes and the condition that raises each one;
- atomicity rules;
- on-chain invariants;
- the emergency exit path and the "latest valid root" rule;
- USDC token operations;
- admin powers and upgrade limits;
- the five critical tests required before mainnet.

Out of scope:

- the off-chain ledger, action logs, match engine and verifier implementation;
- the legal classification of the product;
- independent adjudication;
- frontend and wallet flows;
- the final choice of Anchor, native Rust or another framework.

## 2. Conventions

### 2.1 Amounts and integers

- USDC amounts are unsigned 64-bit integers in micro-USDC (1 USDC = 1,000,000).
- All integers in account data and signed messages are little-endian.
- All arithmetic is checked. Overflow or underflow fails the instruction.
- Public keys are 32 raw bytes. A wallet or signer key may be off-curve.

### 2.2 Time

The program uses two chain values:

- `now_ts = Clock::unix_timestamp` (i64, Unix seconds);
- `now_slot = Clock::slot` (u64).

Slots are used only for chain position (`applied_slot`, epoch `slot`).
Durations use Unix time: freeze bounds, the 30-day risk window, the 144-hour
cap, receipt expiry, and the exit-mode delay.

The Settlement Specification uses names such as `frozen_until_slot`,
`last_freeze_end` and `order_end_slot` for these time bounds. This document
uses `_ts` fields holding Unix seconds for the same rules. A court order or a
72-hour risk hold is a wall-clock limit. A Solana slot does not have a fixed
duration, so a slot-only limit would not be a 72-hour limit.

Locked values (Phase 4D-5B-0):

| Parameter | Locked value | Where |
|---|---|---|
| Exit-mode delay | 3,600 seconds (one hour) | Config |
| Admin timelock | 604,800 seconds (7 days) | Config |
| Signer rotation overlap | 86,400 seconds (24 hours) | Config |
| Receipt clock tolerance | 60 seconds | Constant |
| R1–R4 individual hold maximum | 259,200 seconds (72 hours) | Constant |
| R1–R4 rolling 30-day maximum | 518,400 seconds (144 hours) | Constant |

The "six missed 10-minute epochs" trigger in Settlement 8.5 is the same
one-hour clock. The program does not count missed epochs. It compares
`now_ts` with `epoch_head.closed_at`.

### 2.3 Byte and seed conventions

- A seed literal is UTF-8 with no null terminator.
- A `u64` seed is 8 little-endian bytes. A `u8` seed is 1 byte. A `u32` seed is
  4 little-endian bytes.
- Every PDA is derived from the program ID. The program re-derives every PDA
  and rejects a passed account that does not match.
- Only the canonical bump is used. The stored `bump` is checked.
- No account has a close instruction. Rent stays locked. This keeps claims,
  epochs and evidence records alive as proof.

### 2.4 Signature model

There are two authorization forms:

1. **Detached threshold authorization.** Two Ed25519 signatures over one
   canonical message, checked by the Solana Ed25519 precompile in an earlier
   instruction of the same transaction. The program reads that instruction
   from the Instructions sysvar. The payer can be any account. This lets a
   player or a relayer submit a signed payout without a signer service online.
   Used by `anchor_epoch`, `credit`, `withdraw`, and `settle_match`.
2. **Transaction signer account.** The account is a signer on the Solana
   transaction. Used by wallet instructions, guardian, legal reviewer, admin,
   and single-signer freeze/release instructions.

For detached authorization, the program checks:

- the referenced authorization instruction is earlier than the current
  instruction;
- its program ID is the Solana Ed25519 precompile program;
- it contains exactly two signatures over the same message;
- both public keys are distinct and belong to the same active signer set;
- the message starts with the expected prefix, the current program ID and
  `config.domain`, and parses with no trailing bytes.

An invalid Ed25519 signature fails the precompile and the whole transaction.
The program does not re-implement Ed25519 verification. The two signatures must
come from two distinct authorized signers; one signer cannot count twice.

The threshold signatures cover the receipt body **and** the state change in
one message. For `withdraw` this is the withdraw transition (plus a credit
prefix when present); for `settle_match` it is both players' previous
`(seq, available, reserved)` values under prefix `pulsar-settle-v1`.
Settlement 7.2 requires the same two signers for the receipt and the
transition. One signature set over both avoids a second signature check and
keeps the transaction inside Solana's size limit. A detached receipt-only
signature is an open variant; it is not assumed here.

### 2.5 Account versions

Every program-owned account has a `version: u8` field. Most accounts start at
version 1; `AccountState` uses version 2 (Section 4.4). A record with a
different version is rejected. Account layout changes need a new version and
an upgrade.

## 3. Program map and PDA table

```
program
├── config            protocol parameters and roles
├── vault_authority   PDA that signs USDC transfers out of the vault
├── vault             USDC token account (classic SPL Token)
├── epoch_head        sole pointer to the latest epoch record
├── epoch(n)          append-only epoch record
├── account(wallet)   one spent state per wallet
├── claim(kind,id,p)  one consumed claim per payable item (withdraw, exit; not settle_match)
├── match_escrow      open match reservation; terminal after settle_match
├── fee_liability     cumulative platform fee liability
├── match_settlement  legacy withdraw match-payout record (obsolete for settlement)
├── freeze_evidence   one used evidence hash per wallet
└── dispute           open/closed dispute marker for freeze renewal
```

| PDA | Seeds | Owner | Created by | Closed by |
|---|---|---|---|---|
| Config | `["config"]` | Program | `initialize` | Never |
| Vault authority | `["vault_authority"]` | Program | `initialize` | Never |
| Vault | `["vault"]` | SPL Token program | `initialize` | Never |
| Epoch head | `["epoch_head"]` | Program | `initialize` | Never |
| Epoch `n` | `["epoch", u64_le(n)]` | Program | `anchor_epoch` | Never |
| Account state `w` | `["account", w]` | Program | `deposit`, `credit`, `withdraw` with credit prefix, `exit`, `freeze` | Never |
| Claim | `["claim", kind_u8, id, payee]` | Program | `withdraw`, `exit` | Never |
| Match escrow | `["match_escrow", match_id]` | Program | `reserve_match` | Never (status becomes 1) |
| Fee liability | `["fee_liability"]` | Program | `settle_match` (lazy) | Never |
| Match settlement (legacy) | `["match_settlement", match_id]` | Program | legacy `withdraw` match payout only | Never |
| Freeze evidence | `["freeze_evidence", w, evidence_hash]` | Program | `freeze` | Never |
| Dispute | `["dispute", w, dispute_id]` | Program | `open_dispute` | Never (status becomes closed) |

`kind_u8`: `0 = match_payout`, `1 = withdrawal`, `2 = exit`. This is the one
unified kind enum used by the Claim PDA seed, the receipt `kind` field, the
`withdraw` instruction and every other reference in this document. No other
numbering is used.
`id`: `match_id` for match payouts, random 32-byte withdrawal ID for
withdrawals, leaf hash for exits.

`settle_match` creates no Claim and no `match_settlement` PDA. Its receipt
`kind` is `0`; the settlement identity is bound by `MatchEscrow` and its
replay guard is the `MatchEscrow.status` transition from 0 to 1.

`w` and `payee` are raw 32-byte wallet keys. For an exit claim, `payee == w`.

The vault token account uses the classic SPL Token program. Its token authority
is `vault_authority`. It has no close authority and no delegate. No human key
can sign for it. The program signs only with seeds `[b"vault_authority", bump]`.

## 4. Accounts and constants

### 4.1 Config

One account for the life of the program.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | Config PDA bump |
| `domain` | [32] | Random non-zero domain set at init; binds signed messages to this deployment |
| `mint` | Pubkey | USDC mint |
| `token_program` | Pubkey | Classic SPL Token program |
| `vault` | Pubkey | Vault token account |
| `vault_authority` | Pubkey | Vault authority PDA |
| `vault_authority_bump` | u8 | Bump for signing |
| `decimals` | u8 | USDC decimals (6) |
| `signer_set_version` | u32 | Starts at 1 |
| `signers` | [Pubkey; 3] | Current threshold signer set |
| `previous_signers` | [Pubkey; 3] | Zero when none |
| `previous_valid_until_ts` | i64 | 0 when none |
| `admin_keys` | [Pubkey; 5] | Admin multisig keys |
| `guardian` | Pubkey | Emergency pause and early exit-mode opener |
| `legal_reviewer` | Pubkey | Key outside the signer set for R5 lift documents |
| `paused` | bool | Blocks `deposit` and `reserve_match` only; never blocks settlement, credit, payouts, exit, freeze, release or admin |
| `exit_mode` | bool | One-way in v1 |
| `exit_opened_at` | i64 | 0 when never opened |
| `exit_opened_slot` | u64 | 0 when never opened |
| `exit_opened_by` | Pubkey | Caller that opened exit mode |
| `exit_delay_secs` | u64 | Time without an anchor that opens exit mode |
| `admin_timelock_secs` | i64 | Delay for admin actions |
| `signer_overlap_secs` | i64 | Old signer set validity after rotation |
| `pending_admin_hash` | [32] | Zero when none |
| `pending_admin_eta_ts` | i64 | 0 when none |

The program does not store thresholds in Config. They are constants:
`SIGNER_THRESHOLD = 2` and `ADMIN_THRESHOLD = 3`.

### 4.2 Epoch head

Sole pointer to the latest epoch. It starts at epoch 0 with the empty root.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | |
| `epoch` | u64 | 0 only before the first anchor |
| `liability_root` | [32] | Latest valid root |
| `leaf_count` | u64 | Leaves in that root |
| `total_liabilities` | u64 | Sum of leaf balances in micro-USDC |
| `event_log_head` | [32] | Ledger event-log head at that epoch |
| `closed_at` | i64 | Unix seconds of the anchor (or init for epoch 0) |
| `slot` | u64 | Solana slot of the anchor (or init) |

### 4.3 Epoch record

One PDA per epoch. Never changed after creation.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | |
| `epoch` | u64 | Starts at 1; must equal previous + 1 |
| `prev_epoch` | u64 | |
| `prev_root` | [32] | Equal to previous epoch root, or `EMPTY_ROOT` for epoch 1 |
| `liability_root` | [32] | |
| `leaf_count` | u64 | `≤ 2^24` |
| `total_liabilities` | u64 | Committed with the root; never recomputed on-chain |
| `event_log_head` | [32] | |
| `closed_at` | i64 | Program clock at anchor |
| `slot` | u64 | Program clock at anchor |

### 4.4 Account state

One PDA per wallet (`["account", wallet]`). It is the shared state for
deposits, match reservations, settlement, normal payments and exit. An absent
account is treated as `(seq = 0, available = 0, reserved = 0)` for `deposit`
and `credit`. `reserve_match` and `settle_match` require both accounts to
exist. The ledger must never produce a leaf with total liability > 0 and
`seq = 0`: any transition that raises a liability has `new_seq > 0`.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 2 |
| `bump` | u8 | |
| `wallet` | Pubkey | Must equal PDA seed |
| `seq` | u64 | Ledger sequence number shared with leaves |
| `available` | u64 | Unreserved balance; spendable, withdrawable and credited by settlement payouts |
| `reserved` | u64 | Funds locked in open match escrow; unavailable until settlement |
| `freeze_kind` | u8 | 0 none, 1 risk R1–R4, 2 legal R5 |
| `reason_code` | u8 | 1–5 when frozen, else 0 |
| `frozen_by` | Pubkey | Applicant of the active freeze |
| `evidence_hash` | [32] | Evidence of the active or last freeze |
| `applied_slot` | u64 | Slot of the active freeze |
| `applied_at` | i64 | Unix seconds of the active freeze |
| `frozen_until` | i64 | Risk freeze end; 0 for R5 and none |
| `order_end` | i64 | R5 order end; 0 means no stated end |
| `basis_doc_hash` | [32] | R5 basis document |
| `r5_market_hash` | [32] | Fixed-size hash of the R5 market/order identifier; zero for risk freezes |
| `dispute_id` | [32] | Open dispute used for the last risk renewal; 0 for a first risk freeze |
| `last_freeze_end` | i64 | End of the last risk freeze |
| `last_risk_freeze_by` | Pubkey | Applicant of the last risk freeze |
| `risk_window_start` | i64 | Start of the current 30-day window |
| `risk_total_secs` | u64 | Applied R1–R4 time in the current window |
| `risk_freeze_count` | u32 | Number of R1–R4 freezes ever |

The freeze fields are one active hold. R5 replaces an active R1–R4 hold.
R1–R4 is rejected while an R5 hold is active. R5 time never enters
`risk_total_secs`.

A freeze is active when:

- `freeze_kind == 1` and `now_ts < frozen_until`; or
- `freeze_kind == 2` and (`order_end == 0` or `now_ts < order_end`).

An expired hold does not block payouts even if its fields are still present.
A later freeze overwrites the fields.

**Freeze scope.** An active freeze blocks only outgoing payouts for the affected
account: `withdraw` and `exit`. It does not block deposit, `reserve_match`,
`settle_match`, `credit`, `anchor_epoch`, other accounts or administrative
recovery. Settlement and internal accounting continue even if one participant
is frozen. A freeze never changes `seq` or `balance`.

Total player liability for a wallet is `available + reserved`. `deposit`
atomically transfers USDC into the vault, increases `available` by the exact
deposited amount, increments `seq` exactly once, and leaves `reserved`
unchanged. `reserve_match` moves `stake` from
`available` to `reserved` for both players and increments `seq` for both.
`settle_match` decreases `reserved` by `stake` for both players, credits the
winner or draw refund to `available`, and increments `seq` for both (Section
7.6.1). No other instruction changes `reserved`. Account data is 320 bytes including the 8-byte discriminator
(`AccountState::SIZE = 312`), after the R5 market/order identifier became a
32-byte fixed-size hash.

### 4.5 Claim

One PDA per `(kind, id, payee)`. Its existence means "used". It is created
before the token transfer and is never closed.

`settle_match` does not create a Claim PDA. Claims remain for balance
withdrawals (`kind = 1`), exits, and the legacy `withdraw` match-payout path
retained for regression only.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | |
| `kind` | u8 | 0 match payout, 1 withdrawal, 2 exit |
| `id` | [32] | Match ID, withdrawal ID, or leaf hash |
| `payee` | Pubkey | Paid wallet |
| `amount` | u64 | Amount paid |
| `new_seq` | u64 | State sequence after the payout |
| `new_balance` | u64 | State balance after the payout (0 for exit) |
| `source_epoch` | u64 | Latest epoch for exit; 0 for other kinds |
| `slot` | u64 | Slot of creation |

### 4.5.1 Match settlement (legacy `withdraw` path — obsolete for canonical settlement)

> **OBSOLETE for canonical settlement (Phase 4D-3).** The canonical
> settlement path is `settle_match` (Section 7.6.1). It credits both
> `AccountState` accounts directly and uses `MatchEscrow` (Section 4.5.2)
> and `FeeLiability` (Section 4.5.3). It creates no Claim and no
> `MatchSettlement` PDA. The record described below exists only in the
> legacy `withdraw` match-payout branch retained for regression coverage.
> It is not used by `settle_match` and must not be treated as the
> settlement record for new matches.

One PDA per `match_id`. It is the single, immutable settlement record for one
match. It is created by the first valid match-payout `withdraw` for that
`match_id` and is never closed or changed in its economic identity. It binds
the match identity on-chain, so that a second receipt with changed players,
result, stake, fee, ruleset, transcript or payout list is rejected.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | Match settlement PDA bump |
| `match_id` | [32] | Must equal PDA seed; non-zero |
| `player_a` | Pubkey | Non-zero |
| `player_b` | Pubkey | Non-zero and distinct from `player_a` |
| `stake` | u64 | Per-player stake; `> 0` |
| `result` | u8 | 0 win_a, 1 win_b, 2 draw |
| `fee` | u64 | Match fee (0 on draw) |
| `ruleset_hash` | [32] | Non-zero |
| `transcript_hash` | [32] | Non-zero |
| `payouts_hash` | [32] | SHA-256 of the canonical payout list in the receipt; non-zero |
| `paid_bitmap` | u8 | Bit 0 = player A paid, bit 1 = player B paid (only the beneficiaries that the result requires are ever set) |
| `status` | u8 | 0 open/partial, 1 complete |

`payouts_hash` is computed as
`SHA-256("pulsar-payouts-v1" || payout_count_u8 || for each payout: payee[32] || amount_u64_le || reason_u8)`.

Canonical order: the payouts are hashed in the order they appear in the
receipt payout list, and that order is fixed by result. Win has exactly one
payout (the winner). Draw has exactly two payouts, `player_a` first and
`player_b` second. A list with the same economic content in a different
order hashes differently; the canonical order is enforced structurally
before the settlement hash check, so a reordered Draw list is rejected with
`BadPayee` (E27), not E70. Serialization, the receipt builder and the tests
must all use this order.

Lifecycle:

1. The record does not exist before the first valid match payout.
2. The first valid `withdraw` with `kind = match_payout` (0) creates it and
   writes the identity fields from the receipt. `paid_bitmap = 0`,
   `status = 0`.
3. The same `withdraw` then creates the claim PDA, applies the state transition,
   sets the beneficiary's bit in `paid_bitmap`, and transfers USDC.
4. A later `withdraw` for the same `match_id` must load the record and verify
   every identity field equals the receipt. A mismatch fails.
5. A later `withdraw` for a beneficiary whose bit is already set fails with
   `ClaimExists` (E30): the claim PDA check runs before the `paid_bitmap`
   bit check. The bitmap is a defense-in-depth layer.
6. Win completes after the single winner is paid: set that bit and
   `status = 1`.
7. Draw completes only after both players are paid: set both bits and
   `status = 1`. A draw with only one payout leaves `status = 0`.
8. The record stores no `nonce`, `expiry`, `issued_at` or epoch. A reissued
   receipt (new nonce, expiry, issued_at, epoch) is accepted when its identity
   matches. The claim PDA still blocks a second payout to the same payee.

Concurrency: two transactions that both try to create the `match_settlement`
for the same `match_id` cannot both succeed in creating it. Solana serialises
access to the PDA; the first transaction creates it, the second loads the
existing record and verifies identity and the `paid_bitmap` bit. If the two
receipts carry the same identity, both payouts can proceed (different bits).
If a beneficiary's bit is already set, the second fails earlier, with
`ClaimExists` (E30), at the claim PDA check; the `paid_bitmap` bit check is
a defense-in-depth layer and is not reached for a public call. Tests must
cover the simultaneous-first-payout case.

Cost: the record is never closed. It is approximately 221 bytes including the
8-byte Anchor discriminator. It is rent-exempt, so each match permanently
locks a small amount of SOL for rent. This is a per-match cost, not a
per-user cap.

The record depends on no receipt timing. It depends only on the economic
identity of the match.

### 4.5.2 Match escrow (canonical settlement)

One PDA per `match_id`, seeds `["match_escrow", match_id]`. It is created by
`reserve_match` when both players lock their stakes and is never closed. It
is the canonical match identity and replay guard for `settle_match`.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | Match escrow PDA bump |
| `match_id` | [32] | Must equal PDA seed; non-zero |
| `player_a` | Pubkey | Non-zero |
| `player_b` | Pubkey | Non-zero and distinct from `player_a` |
| `stake` | u64 | Per-player stake; `> 0` |
| `status` | u8 | 0 open, 1 terminal (settled) |
| `reserved_a` | u64 | Stake held for player A while open; 0 after settlement |
| `reserved_b` | u64 | Stake held for player B while open; 0 after settlement |
| `created_at` | i64 | Unix seconds of `reserve_match` |
| `closed_at` | i64 | 0 while open; Unix seconds of `settle_match` when terminal |

Record size is 139 bytes of data, 147 bytes including the 8-byte Anchor
discriminator. `reserve_match` requires both `AccountState` accounts to
exist, requires `stake` in {1, 2, 5, 10} USDC, requires not paused and exit
mode false, requires both players' signatures, checks `available >= stake` for
both, and does not check freeze. It then moves `stake` from `available` to
`reserved` on both accounts (checked arithmetic, `seq += 1` each) and creates
the escrow with `status = 0`, `reserved_a = reserved_b = stake`,
`created_at = now_ts`, `closed_at = 0`.

`settle_match` requires `status == 0` and receipt identity equal to
`match_id`, `player_a`, `player_b` and `stake`. It then sets `status = 1`,
`reserved_a = 0`, `reserved_b = 0`, and `closed_at = now_ts` in the same
atomic instruction. A terminal escrow is never reopened: any second
`settle_match` for the same match fails with `MatchStateInvalid` (E72), even
with a reissued receipt. The escrow is never closed; rent stays locked.

### 4.5.3 Fee liability (canonical settlement)

One PDA, seeds `["fee_liability"]`, created lazily by the first
`settle_match`. It records the cumulative platform fee liability that stays
in the vault.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | Fee liability PDA bump |
| `total` | u64 | Cumulative platform fee liability in micro-USDC |

Record size is 10 bytes of data, 18 bytes including the 8-byte Anchor
discriminator. On settlement, `total = total + computed_fee` with checked
arithmetic, where `computed_fee = floor(pool * 2 / 100)` and `pool = 2 *
receipt.stake`. A winner settlement adds the match fee; a draw adds 0. The
receipt's fee field must equal the computed fee or the instruction fails
E74. The program makes no token transfer from
this account: the fee stays in the vault as an accounted liability. No
fee-sweep instruction exists in v1 (Section 8).

### 4.6 Freeze evidence

One PDA per `(wallet, evidence_hash)`. It makes an evidence hash single-use
for that wallet.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | |
| `wallet` | Pubkey | |
| `evidence_hash` | [32] | |
| `reason_code` | u8 | |
| `applied_at` | i64 | |

### 4.7 Dispute marker

A minimal on-chain record used only by the R1–R4 renewal rule. Opening a
dispute does not freeze an account and adds no payout power.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | |
| `wallet` | Pubkey | |
| `dispute_id` | [32] | Random non-zero ID |
| `status` | u8 | 1 open, 2 closed |
| `opened_at` | i64 | |
| `closed_at` | i64 | 0 while open |

The independent adjudicator is still open. In v1 the wallet can open and
close its own dispute marker. No program fee is charged. A closed marker
cannot be reopened; a new dispute needs a new ID.

### 4.8 Constants

| Constant | Value | Meaning |
|---|---|---|
| `VERSION` | 1 | Account layout version |
| `SIGNER_THRESHOLD` | 2 | Signatures per threshold operation (2 of 3) |
| `ADMIN_THRESHOLD` | 3 | Admin signers per admin operation |
| `RISK_MAX_HOLD_SECS` | 259,200 | 72 hours |
| `RISK_WINDOW_SECS` | 2,592,000 | 30 days |
| `RISK_MAX_TOTAL_SECS` | 518,400 | 144 hours |
| `MAX_MATCH_PAYOUT` | 19,600,000 | 19.60 USDC per match payout; a per-match bound, not a user balance or withdrawal cap |
| `ALLOWED_STAKES` | {1, 2, 5, 10} USDC | Accepted stakes; enforced by `reserve_match` on-chain |
| `MAX_PROOF_DEPTH` | 24 | Exit proof siblings maximum |
| `MAX_LEAVES` | 16,777,216 | `2^24` leaves per epoch |
| `RECEIPT_CLOCK_TOLERANCE_SECS` | 60 | On-chain expiry tolerance |
| `EMPTY_ROOT` | `SHA-256("pulsar-empty-v1")` | Empty tree |
| `LEAF_PREFIX` | `"pulsar-liability-v2"` | Leaf hash prefix |
| `NODE_PREFIX` | `"pulsar-node-v1"` | Node hash prefix |

Leaf and node hashing follow Settlement 6.1 exactly:

```
leaf = SHA-256("pulsar-liability-v2" || pubkey || balance_u64_le || seq_u64_le)
node = SHA-256("pulsar-node-v1" || left || right)
```

Leaves are sorted by pubkey bytes ascending. An odd node is promoted
unchanged, never duplicated. An epoch with more than `2^24` leaves needs a new
tree version. This is a transaction-size bound, not a user limit.

## 5. Authorization

### 5.1 Roles

| Role | Power | Limits |
|---|---|---|
| Player wallet | `deposit`; `exit`; open/close own dispute; sign a `withdrawal`-kind payout transaction | Cannot move another wallet's funds |
| Threshold signers (2 of 3) | `anchor_epoch`, `credit`, `withdraw` (legacy test-only match payout), `settle_match` | Must use two distinct keys from one active set |
| One signer | First R1–R4 freeze; release R1–R4; apply R5; one of two signers for R1–R4 renewal and R5 document lift | Cannot move funds; cannot lift R5 alone |
| Guardian | `pause`; open exit mode early; apply R5 | Cannot unpause; cannot close exit mode; cannot move funds |
| Legal reviewer | Sign an R5 lift document | Key is outside signer set, admin set and guardian |
| Admin (3 of 5) | `unpause`; open exit mode early; schedule/execute admin actions | Cannot set a root, balance, seq or claim; cannot freeze or sweep |
| Program upgrade authority | Replace program code | External multisig plus timelock; not a program instruction |

`signers`, `admin_keys`, `guardian` and `legal_reviewer` are pairwise disjoint.
Each set has distinct, non-zero keys. A role conflict fails initialization and
every rotation.

### 5.2 Active signer sets

- A threshold (2-of-3) routine requires exactly two distinct detached signatures
  from one active 3-key signer set. The active set is the current set, or the
  previous set while `now_ts < previous_valid_until_ts`.
- Both signatures must come from the same set. A mix of current and previous
  signers is rejected. Duplicate signer keys never count toward the two.
- A one-signature routine accepts any single key in an active set.
- After the overlap ends, the previous set is invalid for all instructions.
- Signer rotation is an admin action with the admin timelock. It blocks a
  second rotation while the previous overlap is still live.

### 5.3 Permissionless submission

`anchor_epoch`, `credit`, `withdraw` and `settle_match` carry detached
signatures. The fee payer may be the player, the service or any relayer. No
signer key is needed at submission time. For `withdraw` with
`kind = withdrawal`, the wallet must also sign the transaction, so a third
party cannot force a balance withdrawal. A production `withdraw` accepts `kind = 1` only. The legacy `kind = 0`
match-payout branch is test-only regression coverage and is not callable in
the production program.
`settle_match` needs no wallet transaction signature: it credits only the two
`AccountState` PDAs bound to the receipt players and moves no USDC out of the
vault.

`exit` needs no receipt and no threshold signer. The wallet signs its own
transaction. `open_exit_mode` mode 0 (timeout) needs no role.

## 6. Latest valid root and epoch anchoring

"Latest root" is an on-chain fact. It is not chosen by the server.

- `epoch_head` is the only pointer. It has no admin setter.
- `epoch_head` starts at epoch 0 with `EMPTY_ROOT`, `closed_at = init time`.
- `anchor_epoch` creates epoch `head.epoch + 1`, requires two detached
  signatures from one active set, and updates `epoch_head` in the same
  instruction. Either both happen or neither.
- An epoch record is valid when its PDA exists, its owner is the program, its
  `epoch`, `liability_root`, `leaf_count`, `total_liabilities` and
  `event_log_head` equal the head, and its `prev_root` equals the prior epoch
  root (or `EMPTY_ROOT` for epoch 1).
- **Latest valid root** = `epoch_head.liability_root`, cross-checked against
  the epoch record at `epoch_head.epoch`.
- An older epoch account is a valid historical record, but it is not accepted
  by `exit`. `exit` requires `epoch == head.epoch`.
- Anchor numbers cannot repeat, skip or go back. The epoch PDA is unique and
  never closed. The head moves only forward.
- Pause, freeze, exit mode and admin actions do not block `anchor_epoch`.
  Anchors do not block exit mode.

Who can record a root: only two threshold signers. The guardian, admin,
legal reviewer and wallet cannot record or replace a root.

### 6.1 If anchors stop

`epoch_head.closed_at` is the last anchor time (init time before epoch 1).
When `now_ts >= epoch_head.closed_at + exit_delay_secs`, any wallet can call
`open_exit_mode` with mode 0. No server, signer or guardian is needed. The
guardian or three admins can open exit mode earlier.

After exit mode opens, the latest root still changes if new epochs arrive.
Exit always uses the head at execution time. Exit mode has no close
instruction in v1. A later upgrade may add a guarded close; it is not assumed.

### 6.2 If action-log checkpoints stop

The program cannot see an off-chain action log. If checkpoints stop:

- signers must refuse to sign new transcripts under Settlement 7.5;
- if that stops anchors too, the timeout in 6.1 opens exit mode;
- if signers keep anchoring without usable checkpoints, the program has no
  shortcut. The missing checkpoints are public evidence, and the guardian can
  pause new deposits and open exit mode. This is a signer fault, not an
  on-chain trigger.

### 6.3 What "valid" does not mean

A valid root is accepted by the program under the threshold. It does not prove
that the leaf set is complete, that the sum is correct, or that the vault is
solvent. Those are checked from public data under Settlement 6.5. The program
does not enforce `total_liabilities <= vault.amount` at anchor. A root can be
anchored while insolvent; payouts then fail at the token transfer. The public
check and the operating stop rule remain necessary.

## 7. Instructions

### 7.1 Common rules

- Re-derive every PDA from seeds and the program ID.
- Check account owner and `version`.
- Check `config`, mint, vault and token program on every token instruction.
- Use checked arithmetic.
- Reject any account with a wrong seed, wrong wallet or wrong role.
- Emit the listed event only after all checks and transfers succeed.
- Do not catch a CPI error. A failed CPI aborts the instruction.
- Do not close accounts.

Detached authorization instructions (`anchor_epoch`, `credit`, `withdraw`,
`settle_match`) take only one byte of instruction data: `auth_ix_index`, the index of the
Ed25519 precompile instruction in the same transaction. The signed message is
read from that precompile instruction through the Instructions sysvar. The
message is not duplicated in the program instruction data. This keeps
`withdraw` inside the transaction size limit.

### 7.2 `initialize`

Creates the program state once.

Accounts: upgrade authority signer, ProgramData account, payer signer, three
initial admin signer accounts, config PDA, epoch head PDA, vault authority
PDA, vault PDA, mint, SPL Token program, system program, rent sysvar.

Data: `domain [32]`, `signers [3]`, `admin_keys [5]`, `guardian`,
`legal_reviewer`, `exit_delay_secs`, `admin_timelock_secs`,
`signer_overlap_secs`.

Checks:

- config PDA is empty.
- The upgrade authority signer equals the upgrade authority in the
  ProgramData account. This blocks front-running. Deploy upgradeable,
  initialize, then move the upgrade authority to the multisig.
- Three distinct initial admin keys sign; all five admin keys are unique.
- Three signer keys are unique and non-zero. The three signers, five admins,
  guardian and legal reviewer are pairwise disjoint.
- `domain` is non-zero. `exit_delay_secs`, `admin_timelock_secs` and
  `signer_overlap_secs` are positive.
- Mint belongs to the token program; decimals are 6.

Effects:

- Create Config, `epoch_head` (epoch 0, `EMPTY_ROOT`, counts 0, zero event
  head, `closed_at = now_ts`, `slot = now_slot`), vault authority and vault
  token account.
- Vault token authority = vault authority. No close authority, no delegate.
- Signer set version = 1. Previous signers zero. Paused = false. Exit mode =
  false. Pending admin = none.

Errors: E13, E14, E06, E07, E08, E09, E10, E11.

### 7.3 `deposit`

Accounts: wallet signer, config, vault, source token account, mint, SPL Token
program, Account state (created if absent), system program, rent sysvar.

Data: `amount u64`.

Checks:

- not paused;
- `amount > 0`;
- source token account owner is `wallet`, source mint is `config.mint`;
- vault matches config, vault mint and authority are correct;
- token program matches config.

Effect: atomic. `transfer_checked` from source to vault; create the Account state
with zeros if absent; `available += amount` with checked arithmetic; `seq += 1`
with checked arithmetic exactly once; `reserved` unchanged. Emits
`DepositEvent { wallet, amount, slot, ts }`. No freeze check.

Errors: E15, E16, E09, E10, E11, E12, E22, E66, E67.

A direct USDC transfer to the vault without this instruction emits no event,
creates no liability and gives no claim. Users must use `deposit`.

### 7.4 `anchor_epoch`

Accounts: payer signer, config, `epoch_head` mutable, new epoch PDA (created),
system program, rent sysvar, Instructions sysvar.

Data: `auth_ix_index u8`.

Signed message (`AUTH(prefix)` means prefix, current program ID, config
domain, all little-endian):

```
AUTH("pulsar-anchor-v1")
epoch u64
prev_epoch u64
prev_root [32]
liability_root [32]
leaf_count u64
total_liabilities u64
event_log_head [32]
```

Checks:

- two signatures from one active set (detached);
- `epoch == epoch_head.epoch + 1`, no overflow;
- `prev_epoch == epoch_head.epoch`;
- `prev_root == epoch_head.liability_root`;
- `epoch` PDA is empty and matches `["epoch", u64_le(epoch)]`;
- `leaf_count <= 2^24`;
- if `leaf_count == 0`, then `liability_root == EMPTY_ROOT` and
  `total_liabilities == 0`;
- if `leaf_count > 0`, then `total_liabilities > 0` and
  `liability_root != EMPTY_ROOT`;
- message has no trailing bytes.

No pause check. No exit-mode check.

Effect: create the epoch record with `prev_epoch`, `prev_root`, `closed_at =
now_ts`, `slot = now_slot`; then overwrite `epoch_head` with the same root,
count, total, event head, `closed_at` and `slot`. Emits `EpochAnchored`.

Errors: E69, E05, E32, E33, E35, E36, E08, E22, E66 (system create/rent).

### 7.5 `credit`

Accounts: payer signer, config, account state (created if absent), system
program, rent sysvar, Instructions sysvar.

Data: `auth_ix_index u8`.

Signed message:

```
AUTH("pulsar-credit-v1")
wallet [32]
prev_seq u64
prev_balance u64
new_seq u64
new_balance u64
```

Checks:

- two signatures from one active set;
- `prev_seq` and `prev_balance` equal the stored state, or `(0, 0)` when the
  account is absent;
- `new_seq > prev_seq`;
- `new_balance >= prev_balance`;
- no overflow;
- if the account exists, its wallet field equals `wallet` and its owner is the
  program.

Effect: create the account with zeros if absent; write `(new_seq,
new_balance)`. No token transfer and no claim. Emits `CreditEvent`.

A freeze or pause does not block `credit`.

Errors: E69, E05, E17, E18, E19, E22, E02, E67, E66.

### 7.6 `withdraw`

> **Legacy note (Phase 4D-3).** This section remains normative for balance
> withdrawals (`kind = 1`). The `kind = 0` match-payout branch, the staged
> per-payee `Claim` PDA and the `match_settlement` PDA it writes are retained
> only as the legacy path for regression coverage. Canonical match settlement
> is the single-instruction `settle_match` path in Section 7.6.1, which
> credits both players directly and creates no Claim or MatchSettlement PDA.

Pays one payable item from a receipt and applies the matching state
transition. A receipt may list one or two payouts. Each call pays the payout
whose payee is the wallet account.

Accounts: payer signer, config, wallet account (read-only; must be signer for
`kind = withdrawal`), account state (mutable; created only when the credit
prefix is present), claim PDA (created), vault, vault authority, destination
USDC associated token account, SPL Token program, system program, rent
sysvar, Instructions sysvar.

Data: `auth_ix_index u8`.

Signed message:

```
"pulsar-withdraw-v1" (prefix, 18 bytes)
program_id [32]
domain [32]
wallet [32]
receipt_len u16
receipt_body [receipt_len]
credit_flag u8
if credit_flag == 1:
    c_prev_seq u64
    c_prev_balance u64
    c_new_seq u64
    c_new_balance u64
w_prev_seq u64
w_prev_balance u64
w_new_seq u64
w_new_balance u64
```

`credit_flag = 1` applies a credit and then the withdrawal in one atomic
instruction. It realizes the "one transaction carries credit then withdraw"
rule of Settlement 8.6 without duplicating the receipt in two instructions.
Neither the credit prefix nor the withdrawal is blocked by pause.

**Receipt body v1** (canonical, little-endian):

| Field | Type | Notes |
|---|---|---|
| prefix | ASCII | `"pulsar-receipt-v1"` (17 bytes, no NUL) |
| `receipt_version` | u8 | 1 |
| `kind` | u8 | 0 match payout, 1 withdrawal |
| `mint` | [32] | Must equal config mint |
| `id` | [32] | Match ID or withdrawal ID; non-zero |
| `player_a` | [32] | Player A; zero for withdrawal |
| `player_b` | [32] | Player B; zero for withdrawal |
| `stake` | u64 | Zero for withdrawal |
| `result` | u8 | 0 win_a, 1 win_b, 2 draw, 255 none (withdrawal only) |
| `fee` | u64 | Zero for withdrawal |
| `epoch` | u64 | Ledger epoch of posting; audit only |
| `issued_at` | i64 | Audit only |
| `expiry` | i64 | Last valid second |
| `nonce` | [16] | Replay guard |
| `ruleset_hash` | [32] | Non-zero for match; zero for withdrawal |
| `transcript_hash` | [32] | Non-zero for match; zero for withdrawal |
| `payout_count` | u8 | 1 or 2 |
| `payouts[n]` | list | `payee [32]`, `amount u64`, `reason u8` |

Reason values: `1 = winner_payout`, `2 = draw_refund`, `3 = withdrawal`.

Checks:

- two signatures from one active set;
- signed `wallet` equals the wallet account and a receipt payee;
- `receipt_version == 1`; `receipt_len` equals the parsed receipt length; no
  trailing bytes;
- `mint == config.mint`;
- `now_ts <= expiry + RECEIPT_CLOCK_TOLERANCE_SECS`;
- `kind == 1` in production. `kind == 0` is the legacy match-payout branch
  retained only for test-only regression coverage and is not callable in the
  production program;
- **match payout (test-only regression):** `result` is 0, 1 or 2; players are non-zero and distinct;
  `ruleset_hash` and `transcript_hash` are non-zero; `id` is non-zero. Win:
  exactly one payout, reason 1, payee is the winner (`player_a` or
  `player_b`). Draw: exactly two payouts, `player_a` first and `player_b`
  second, reason 2. No duplicate payee. The amount is `> 0` and
  `<= MAX_MATCH_PAYOUT`.
- **match settlement:** when `kind == 0` (match payout), load or create the
  `match_settlement` PDA `["match_settlement", id]`:
  - if absent, create it from the receipt identity (players, stake, result,
    fee, ruleset hash, transcript hash, payouts hash); set `paid_bitmap = 0`,
    `status = 0`;
  - if present, every identity field must equal the receipt and the computed
    `payouts_hash`; otherwise fail;
  - if the beneficiary's bit in `paid_bitmap` is already set, fail (duplicate
    payout; in practice the claim PDA check fails first with E30);
  - after a successful payout, set that beneficiary's bit; set `status = 1`
    when all required payouts are done (win: one; draw: both).
  - the record stores no nonce, expiry, issued_at or epoch, so a reissued
    receipt with the same identity is accepted.
- **withdrawal:** result is 255; players, stake, fee, ruleset hash and
  transcript hash are zero; one payout, reason 3, amount `> 0`, no maximum;
  payee is the wallet; `id` is non-zero.
- exactly one payout in the receipt has `payee == wallet`; `wallet` is the
  account PDA seed;
- for `kind = withdrawal`, `wallet` is a transaction signer;
- `claim` PDA matches `["claim", kind, id, payee]` and is empty;
- state:
  - if `credit_flag == 1`: credit checks of 7.5 run first against the state
    or `(0, 0)`, then `w_prev_*` must equal the credit's new values;
  - if `credit_flag == 0`: account must exist and `w_prev_*` must equal it;
  - `w_new_seq > w_prev_seq`;
  - `amount == w_prev_balance - w_new_balance` with no underflow;
  - amount from the receipt is the same `amount`;
- account is not frozen (active hold check in 4.4);
- no pause check on the credit prefix or the withdrawal;
- destination token account is the USDC associated token account of `wallet`;
  vault and token program are correct.

Order: when `kind == 0` (match payout), create or load and verify
`match_settlement`; create claim; write state; update `paid_bitmap` and
`status` on `match_settlement`; transfer USDC to the destination; emit
`WithdrawEvent`. All steps are one instruction and one transaction. A token
failure, or any check failure, rolls all of them back, including the
`match_settlement` creation and the bitmap update.

For a draw receipt with two payouts, the same receipt body is used once for
each payee. Each call has its own signed transition (different wallet state)
and its own claim PDA. The `match_settlement` record is created by the first
of the two and verified by the second. A second call for the same payee fails on the claim PDA first (E30), and
then on the `paid_bitmap` bit. A draw with only one payout
leaves `match_settlement.status = 0` until the second payout succeeds.

Limits: a production `withdraw` checks the structural rules above for a
balance withdrawal. It does not check match economics because match
settlement is performed only by `settle_match`. `settle_match` independently
enforces the Section 5.1 economics and `reserve_match` enforces the stake
tiers on-chain. The program still does not check transcript replay, the leaf
set or solvency; those are checked by the public verifier against published
data.

Errors: E69, E05, E16, E23, E24, E25, E26, E27, E28, E29, E17, E18,
E19, E20, E21, E22, E30, E31, E45, E46 (only without credit prefix), E09, E10,
E11, E12, E66, E02, E67.

### 7.6.1 `settle_match` (canonical match settlement)

Single canonical settlement instruction for one match. One instruction
settles the whole match atomically for both players. There is no per-player
claim, no staged payout and no token transfer.

Accounts: payer signer, config, `account_state_a` mutable,
`account_state_b` mutable, `match_escrow` mutable, `fee_liability` mutable
(lazily created), Instructions sysvar, system program.

Data: `auth_ix_index u8`.

Signed message (detached 2-of-3 Ed25519 authorization):

```
"pulsar-settle-v1" (prefix, 17 bytes)
program_id [32]
domain [32]
receipt_len u16
receipt_body [receipt_len]
a_prev_seq u64
a_prev_available u64
a_prev_reserved u64
b_prev_seq u64
b_prev_available u64
b_prev_reserved u64
```

All integers are little-endian. The message has no trailing bytes. The
receipt body is the canonical receipt of Section 7.6 with `kind = 0` (match
receipt). Reason values are `1 = winner_payout` and `2 = draw_refund`.

Checks:

- **authorization:** the referenced Ed25519 precompile instruction is earlier
  than the current instruction; it contains exactly two signatures over the
  same message with distinct public keys; both keys belong to one active
  signer set (current set, or previous set while
  `now_ts < previous_valid_until_ts`; mixed sets fail); the prefix, program ID
  and `config.domain` match.
- **receipt:** `receipt_version == 1`; `mint == config.mint`;
  `now_ts <= expiry + RECEIPT_CLOCK_TOLERANCE_SECS`; `kind == 0`; `result` is
  0, 1 or 2; players are non-zero and distinct; `ruleset_hash`,
  `transcript_hash` and `id` are non-zero; `stake` is in {1, 2, 5, 10} USDC.
  Win: exactly one payout, reason 1, payee is the winner, payout amount
  equals `pool - fee` where `pool = 2 * stake` and `fee = floor(pool * 2 / 100)`,
  and `receipt.fee` equals that fee. Draw: exactly two payouts, `player_a`
  first and `player_b` second, reason 2, distinct payees, each amount equals
  `stake`, and `receipt.fee == 0`. Every payout amount is `> 0` and
  `<= MAX_MATCH_PAYOUT`. A receipt whose amounts or fee disagree with these
  formulas fails `EconomicsMismatch` (E74).
- **MatchEscrow:** PDA `["match_escrow", match_id]`; account exists, is
  owned by the program, `version == 1`, and `match_id`, `player_a`,
  `player_b`, `stake` equal the receipt; `status == 0`. A non-open escrow
  fails `MatchStateInvalid` (E72).
- **FeeLiability:** PDA `["fee_liability"]`; if absent, create it lazily with
  `version = 1`, `bump`, `total = 0`; if present, check program owner and
  `version == 1`. New total is `total + computed_fee` with checked arithmetic,
  where `computed_fee` is the fee derived from `stake` by the Section 5.1
  formula.
- **AccountState A and B:** PDAs derived from the receipt players; both
  accounts must exist, be owned by the program, have `version == 2`, and have
  `wallet` equal to the player. A freeze does not block settlement. The signed
  previous `(seq, available, reserved)` values must equal the stored values for
  both players (`StatePrevMismatch`, E17).
- **reserved sufficiency:** `reserved >= stake` for both players
  (`StateBalanceUnderflow`, E21). This check uses each player's actual
  `AccountState.reserved`, not `MatchEscrow.reserved_a`/`reserved_b`.
- **arithmetic:** every addition and subtraction is checked
  (`MathOverflow`, E22).

Effects (single atomic instruction, no token CPI):

1. Both AccountStates: `seq += 1` and `reserved -= stake`.
2. **Winner settlement** (`result = 0` player A wins, `result = 1` player B
   wins): compute `pool = 2 * stake`, `fee = floor(pool * 2 / 100)` and
   `winner_payout = pool - fee` with checked arithmetic. The winner's
   `available += winner_payout`; the loser's `available` is unchanged. The
   winner receives `winner_payout` in `available`, the loser's reserved `S`
   is consumed, and `FeeLiability.total += fee`. Player liabilities change by
   `-2S + winner_payout = -fee`; fee liability changes by `+fee`; total
   liabilities are conserved and the vault balance is unchanged.
3. **Draw** (`result = 2`): both players' `available += stake`. `reserved -=
   stake` for each, fee 0. Player liabilities are unchanged (`reserved -S`,
   `available +S` each); `FeeLiability.total += 0`; total liabilities are
   conserved and the vault balance is unchanged.
4. `MatchEscrow`: `status = 1`, `reserved_a = 0`, `reserved_b = 0`,
   `closed_at = now_ts`.
5. `FeeLiability` is written with the new total.
6. Emit `MatchSettled { match_id, result, fee, slot, ts }` after all writes.

Atomicity and replay protection:

- All checks and writes run in one instruction. If any check fails
  (insufficient reserved balance, invalid PDA, missing account,
  stale prev state, wrong receipt identity, expired receipt, overflow), the
  whole transaction reverts. Both AccountStates, `MatchEscrow`, `FeeLiability`
  and any lazy `FeeLiability` creation or rent change remain unchanged. There
  is no partial settlement and no half-paid draw.
- The replay guard is the `MatchEscrow` terminal transition: `status 0 -> 1`
  is written in the same instruction. A second `settle_match` for the same
  match fails `MatchStateInvalid` (E72), even if the signers reissue the
  receipt with a new nonce, expiry, issued_at or epoch.
- The signed message binds the receipt and both players' previous state.
  Once a state changes, replaying an old message fails `StatePrevMismatch`
  (E17). Receipt expiry also fails `ExpiredReceipt` (E26).
- Concurrent settlement transactions for the same match are serialized on the
  `MatchEscrow` and `AccountState` PDAs. At most one succeeds; the other fails
  E72 or a prev-state check. No double settlement is possible.
- Receipt identity must match `MatchEscrow` (match_id, players, stake); a
  mismatch fails `InvalidPda` or `MatchSettlementMismatch` (E70).

On-chain economic enforcement: the contract independently computes and
enforces the Section 5.1 formulas from `stake`. It does not accept a receipt
whose amounts or fee disagree with them, even if both signers signed it.
It does not parse the gameplay transcript or verify that `result` matches
gameplay; result correctness remains a signer and public-verifier attestation.
The contract checks receipt structure, receipt-to-escrow identity, account
state, signer authorization and checked arithmetic.

Pause and exit mode do not block `settle_match`.

Errors: E69/E05 (`BadAuthIndex`, `BadAuthProgram`, `BadSigCount`,
`BadSigners`, `SignerNotActive`, `BadMessage`, `BadDomain`, `BadAuthData`),
E23–E29 receipt checks (`BadReceiptVersion`, `BadMint`, `ExpiredReceipt`,
`BadKind`, `BadResult`, `BadPlayers`, `BadRuleset`, `BadTranscript`, `BadId`,
`BadPayoutCount`, `BadPayee`, `BadReason`, `DuplicatePayee`,
`AmountTooHigh`), E72 (`MatchStateInvalid`), E70
(`MatchSettlementMismatch`), E03 (`InvalidPda`), E46 (`AccountMissing`), E01
(`BadVersion`), E67 (`WalletMismatch`), E17
(`StatePrevMismatch`), E21 (`StateBalanceUnderflow`), E22 (`MathOverflow`), E74
(`EconomicsMismatch`).

### 7.7 `exit`

Pays from the latest anchored root with a Merkle inclusion proof and no
receipt.

Accounts: payer signer, wallet signer, config, `epoch_head`, epoch record
(latest), account state (created if absent), claim PDA (created), vault, vault
authority, destination USDC associated token account, SPL Token program,
system program, rent sysvar.

Data: `leaf_balance u64`, `leaf_seq u64`, `proof_len u8`,
`siblings [32; proof_len]`, `side_bits u32`.

Checks:

- `config.exit_mode == true`;
- wallet is a transaction signer;
- head/epoch cross-check: `epoch.epoch == epoch_head.epoch`,
  `epoch.epoch > 0`, and epoch fields equal the head;
- compute `leaf = leaf(wallet, leaf_balance, leaf_seq)` and verify the proof
  against `epoch.liability_root` with the sorted-leaf tree rules of
  Settlement 6.1; `proof_len <= 24`; proof encoding: siblings are in
  bottom-up order; bit `i` of `side_bits` is `0` when the current node is
  left and `1` when it is right; start with `current = leaf`, then for each
  sibling compute `node(current, sibling)` or `node(sibling, current)`; the
  final value must equal the epoch root; bits at or above `proof_len` must be
  zero; an odd promoted node adds no step;
- `leaf_count > 0`;
- account is not frozen;
- load state `S = (state.seq, state.available, state.reserved)` or
  `(0, 0, 0)` if absent;
- compute payout and new sequence by Settlement 8.6 (Option C — Fresh Branch
  removed):
  - `leaf_seq > S.seq`: reject (`LeafStateMismatch` / E40). No payout, no
    state write, no transfer.
  - `leaf_seq == S.seq`: require `leaf_balance == S.available` AND
    `leaf_reserved == S.reserved` (else E40); payout = `leaf_balance`;
    new = `(S.seq, 0, S.reserved)`.
  - `leaf_seq < S.seq`: payout = `S.available`; new = `(S.seq, 0,
    S.reserved)`.
- reject `payout == 0` (E41); reject an equal-seq mismatch in available or
  reserved (E40);
- `claim` PDA matches `["claim", 2, leaf, wallet]` and is empty;
- destination is the USDC associated token account of wallet.

Order: create claim; create/write account state to `(S.seq, 0,
S.reserved)` (reserved preserved); transfer payout; emit `ExitEvent { wallet,
epoch, leaf, payout, ... }`.

The exit claim remains valid only for the latest epoch. A later epoch makes
the old proof fail `epoch == head.epoch` even if its leaf was never spent. If
the account state is newer than the leaf, the stale leaf pays only the state
balance. The claim PDA still prevents a second claim for the same leaf.

`seq` does not increase on exit in either remaining branch. This is the one
exception to "seq increases on every applied change". Settlement 8.6's
explicit exit rule is followed. See Section 14.

No pause check. No receipt. No signer threshold. No server.

Errors: E42, E04, E34, E33, E38, E37, E39, E40, E41, E30, E31, E45, E02,
E09, E10, E11, E12, E66, E22.

### 7.8 `open_exit_mode`

Accounts: caller signer, config, `epoch_head`; for mode 2, three admin signer
accounts.

Data: `mode u8` (`0` timeout, `1` guardian, `2` admin).

Checks:

- exit mode is not already open;
- mode 0: `now_ts >= epoch_head.closed_at + config.exit_delay_secs`; no role;
- mode 1: caller == `config.guardian`;
- mode 2: three distinct current admin signers.

Effect: set `exit_mode = true`, `exit_opened_at = now_ts`,
`exit_opened_slot = now_slot`, `exit_opened_by` to the role signer (or caller
for mode 0). Emits `ExitModeOpened`. There is no close instruction.

Errors: E44, E43, E04, E06, E08.

### 7.9 `freeze`

Writes or replaces a hold on one account. It moves no money.

Accounts: applicant signer(s), guardian (R5 route only), config, account state
(created if absent), freeze evidence PDA (created), system program, rent
sysvar.

Data: `reason_code u8`, `evidence_hash [32]`, `duration_secs u64`,
`dispute_id [32]`, `r5_market_hash [32]`, `basis_doc_hash [32]`, `order_end_ts i64`.

Common checks:

- `evidence_hash` is non-zero and its PDA for `(wallet, evidence_hash)` is
  empty. Reuse fails. Create the evidence PDA.
- An absent account may be created with zeros so an R5 hold can cover a
  deposit before the first credit.
- Applicant role: an active signer for R1–R4; an active signer or the guardian
  for R5.

**R1–R4 (`reason_code` 1–4):**

- `duration_secs` is 1..259,200 (72 hours).
- R5 fields are zero: `r5_market_hash` all zero, `basis_doc_hash` zero,
  `order_end_ts == 0`.
- Reject if an R5 hold is active.
- Reject if a risk hold is active.
- First risk freeze (`risk_freeze_count == 0`):
  - exactly one active signer;
  - `dispute_id` is zero.
- Renewal (`risk_freeze_count > 0`):
  - the previous risk hold has expired (`now_ts >= last_freeze_end`);
  - `dispute_id` is non-zero and its Dispute PDA exists for this wallet with
    `status = open`;
  - exactly two signers from one active set, and at least one is not
    `last_risk_freeze_by`;
  - the dispute's wallet is this wallet.
- Normalize the window: if `risk_window_start == 0` or
  `now_ts >= risk_window_start + 30 days`, set window start to `now_ts` and
  total to 0.
- Require `risk_total_secs + duration_secs <= 144 hours`.
- Set:
  - `risk_total_secs += duration_secs`, `risk_freeze_count += 1`;
  - `last_risk_freeze_by = first applicant`, `last_freeze_end = now_ts +
    duration_secs`;
  - `freeze_kind = 1`, `reason_code`, `evidence_hash`, `frozen_by = first
    applicant`, `applied_slot`, `applied_at = now_ts`, `frozen_until =
    now_ts + duration_secs`;
  - `dispute_id` (zero for first, the open dispute for renewal);
  - R5 fields zero.

**R5 (`reason_code == 5`):**

- one applicant: an active signer or the guardian;
- `duration_secs == 0`, `dispute_id` zero;
- `r5_market_hash` is non-zero, `basis_doc_hash` non-zero;
- `order_end_ts == 0` or `order_end_ts > now_ts`;
- if an R5 hold is active:
  - the new end cannot shorten it: if old end is 0, new end must be 0; if old
    end is finite, new end is 0 or `>= old end`;
  - new evidence is required (already enforced by the evidence PDA);
- if a risk hold is active, it ends now:
  - normalize the risk window;
  - if `now_ts < frozen_until`, subtract
    `min(frozen_until - now_ts, risk_total_secs)` from `risk_total_secs`;
  - set `last_freeze_end = now_ts`; keep `last_risk_freeze_by` and count;
- set:
  - `freeze_kind = 2`, `reason_code = 5`, `evidence_hash`,
    `frozen_by = applicant`, `applied_slot`, `applied_at = now_ts`;
  - `frozen_until = 0`, `order_end = order_end_ts`,
    `basis_doc_hash`, `r5_market_hash`;
  - risk counters unchanged except the early-end deduction above.

R5 time is excluded from the 30-day window and the 144-hour cap.

Emits `FreezeEvent`.

Errors: E47, E48, E49, E50, E51, E52, E53, E54, E55, E04, E05, E08, E60,
E61, E22, E66.

### 7.10 Release instructions

**`release_risk`**

Accounts: signer, config, account state. Data: `reason_hash [32]`.

- Account must have `freeze_kind == 1`.
- Signer must be an active signer.
- If the hold is still active and signer == `frozen_by`, `reason_hash` must
  be non-zero. Any other active signer may release with a zero hash.
- If the hold is active (`now_ts < frozen_until`): normalize window; subtract
  `min(frozen_until - now_ts, risk_total_secs)` from `risk_total_secs`; set
  `last_freeze_end = now_ts`.
- If the hold already expired, no time change.
- Clear the active freeze fields; keep risk counters, `risk_freeze_count`,
  `last_risk_freeze_by` and `dispute_id`.
- Emits `ReleaseEvent`.

Errors: E58, E59, E04.

**`release_r5_auto`**

Accounts: payer signer, config, account state. No data.

- `freeze_kind == 2`, `order_end != 0`, `now_ts >= order_end`.
- Permissionless. Clears R5 freeze fields. Does not change risk counters or
  `dispute_id`.
- Emits `ReleaseEvent`.
- Payouts already treat an expired R5 hold as inactive without this call.

Errors: E58.

**`release_r5_document`**

Accounts: first signer, second signer, legal reviewer signer, payer signer,
config, account state. Data: `lift_doc_hash [32]`.

- `freeze_kind == 2` and the R5 hold is active.
- Two signers from one active set; at least one is not `frozen_by`.
- Legal reviewer signer equals `config.legal_reviewer`. The Legal Reviewer is a
  distinct role outside the signer set, admin set and guardian. There is no
  single-signer fallback when the Legal Reviewer is unavailable; changes to
  the key use the admin timelock (action type 4).
- `lift_doc_hash` is non-zero and not equal to `basis_doc_hash`.
- Clear R5 freeze fields; do not change risk counters or `dispute_id`. Emits
  `ReleaseEvent` with `lift_doc_hash`.

Errors: E58, E56, E57, E05, E04.

### 7.11 Dispute instructions

**`open_dispute`**

Accounts: wallet signer, payer signer, dispute PDA (created), system program,
rent sysvar. Data: `dispute_id [32]`.

- `dispute_id` is non-zero; its PDA for `(wallet, dispute_id)` is empty.
- Creates `status = open`, `opened_at = now_ts`, `closed_at = 0`.
- No program fee. No freeze. Emits `DisputeOpened`.

Errors: E60, E22, E66.

**`close_dispute`**

Accounts: wallet signer, dispute PDA mutable. No data.

- Wallet must equal the dispute wallet; status must be open.
- Sets `status = closed`, `closed_at = now_ts`. Cannot reopen the same ID.
- Emits `DisputeClosed`.

Errors: E60, E61, E04.

### 7.12 Pause, unpause and admin

**`pause`**

Accounts: caller/role signer(s), config. No data.

- Guardian, or three current admin signers.
- Sets `paused = true`. Idempotent.
- Blocks `deposit` and `reserve_match` only. Does not block `settle_match`,
  `credit`, `withdraw`, `exit`, `anchor_epoch`, `open_exit_mode`, freeze,
  release or admin.
- Emits `Paused`.

**`unpause`**

Accounts: three current admin signers, config. No data.

- Sets `paused = false`. Emits `Unpaused`.

**`schedule_admin`**

Accounts: three current admin signers, payer signer, config. Data:
`action_type u8`, `action_data [u16 length + bytes]`.

- Compute `action_hash = SHA-256("pulsar-admin-v1" || action_type ||
  action_data)`.
- Require `pending_admin_eta_ts == 0` (only one pending action).
- Set `pending_admin_hash = action_hash`, `pending_admin_eta_ts = now_ts +
  admin_timelock_secs`.
- Emits `AdminScheduled`.

Errors: E06, E64, E08, E22, E68.

**`execute_admin`**

Accounts: three current admin signers, payer signer, config, plus accounts
needed by the action. Data: same `action_type`, `action_data`.

- Require a pending action; recompute hash and compare; require
  `now_ts >= pending_admin_eta_ts`.
- Apply the action; clear pending; emit `AdminExecuted`.
- Admin signers are the current keys before the action. A key rotation uses
  the old keys to authorize its own replacement.

Action types:

| Type | Data | Effect and checks |
|---|---|---|
| 1 Rotate signers | new `[Pubkey; 3]` | Keys unique and disjoint from roles; previous overlap has ended; `previous_signers = old`, `previous_valid_until_ts = now_ts + signer_overlap_secs`, `signers = new`, version += 1 |
| 2 Rotate admin | new `[Pubkey; 5]` | Keys unique and disjoint from roles; `admin_keys = new` |
| 3 Set guardian | new Pubkey | Non-zero; disjoint from roles |
| 4 Set legal reviewer | new Pubkey | Non-zero; disjoint from roles; distinct Legal Reviewer role; uses the admin timelock; no single-signer fallback |
| 5 Set exit delay | `u64` | Positive |
| 6 Set admin timelock | `i64` | Positive; applies to later actions |
| 7 Set signer overlap | `i64` | Positive |

Errors: E06, E63, E62, E65, E08, E07, E68, E04.

**`cancel_admin`**

Accounts: three current admin signers, config. No data. Clears pending.
Emits `AdminCancelled`. Errors: E06, E63.

`execute_admin` cannot change an epoch, root, account state, claim, freeze or
exit-mode flag. No action type exists for those.

## 8. Token operations

- The only token is native USDC on Solana. Verify the mint address before
  mainnet. The program uses the classic SPL Token program and
  `transfer_checked`.
- The vault is a program PDA. No human key is its authority. No admin
  instruction moves funds out of it except a future documented operation;
  none is enabled in v1.
- `deposit` moves USDC from a token account owned by the wallet to the vault.
  The source may be any token account owned by the wallet with the correct
  mint. The wallet must sign.
- `withdraw` and `exit` pay to the canonical USDC associated token account of
  the wallet. A different token account is rejected. If the associated token
  account does not exist, a prior instruction can create it; otherwise the
  token transfer fails.
- Source and destination mints, owners and the token program are checked. A
  wrong mint or a token account owned by another wallet fails.
- Token program errors propagate. The program does not catch them. The whole
  transaction reverts, so no claim or state change remains.
- USDC issuer freeze or blacklist is outside program control. A frozen vault
  or destination makes transfers fail with E66. This is a business halt and a
  legal/ops incident.
- `settle_match` moves no USDC. Match fees stay in the vault and accrue as an
  on-chain platform liability in the `FeeLiability` PDA (Section 4.5.3). The
  program still has no fee-sweep instruction. Settlement 5.2 step 7 and 8.3
  allow a multisig sweep; a safe sweep must consume the committed
  `FeeLiability` total and needs a separate accounting audit. This is an open
  gap, not a silent omission.
- Direct USDC transfers to the vault are possible at the token level. They
  emit no program event and create no liability or claim. They are surplus
  and are not recoverable through this program in v1.

## 9. Atomicity

Solana executes a transaction atomically. If any instruction or CPI fails,
all account writes, account creations, token transfers and program events in
that transaction revert. The program relies on this and also uses
checks-effects-interactions.

`settle_match` (canonical settlement) has no CPI and no token transfer:

1. check detached Ed25519 authorization, receipt structure and expiry;
2. verify the `MatchEscrow` PDA, identity and `status == 0`;
3. verify or lazily create the `FeeLiability` PDA and its version;
4. verify both `AccountState` PDAs, ownership, version, wallet, freeze state,
   signed previous state and `reserved >= stake`;
5. compute all new values with checked arithmetic;
6. write both `AccountState` accounts, `FeeLiability` and `MatchEscrow`
   (terminal), then emit `MatchSettled`.

If any step fails, no write or lazy account creation remains. A failed
settlement leaves both `AccountState` accounts, `MatchEscrow`, `FeeLiability`,
vault balance and rent unchanged. There is no "half-settled" match and no
per-player partial settlement. `MatchEscrow.status` moves from 0 to 1 in the
same instruction, so a replay fails E72. Two transactions that settle the
same match are serialized on the `MatchEscrow` and `AccountState` PDAs; at
most one succeeds.

`withdraw` (balance withdrawal and the legacy match-payout path) uses:

1. check signatures, roles, state, freeze, claim, receipt and, for legacy
   match payouts, `match_settlement`;
2. create or verify `match_settlement`, create claim and write state;
3. call the token transfer;
4. emit the event.

If step 3 fails, steps 2 and 4 roll back. Claim and account PDAs do not
remain. Rent paid by the payer returns. An implementation must not catch a CPI
error and continue.

Multiple instructions in one transaction are all-or-nothing. A transaction
that carries `credit` then `withdraw` as separate instructions reverts both if
the second fails. The combined credit prefix in `withdraw` has the same
semantics.

Two transactions that write the same account state PDA are serialized by the
runtime's account lock. They run one after the other, never together. Each
checks the stored state before it writes. The same applies to a claim PDA.

The only non-atomic unit is a pair of separate transactions. Each one is
complete on its own. There is no "half-paid" state. A receipt already consumed
in a committed transaction cannot be consumed again. A receipt whose
transaction failed is not consumed.

An account creation can fail for rent or system-program reasons. It rolls
back the whole instruction.

## 10. Invariants

These are the rules the program must preserve after every successful
instruction. "Paid(w)" and "C(w)" are as defined in Settlement 8.6.

| # | Invariant |
|---|---|
| I1 | USDC leaves the vault only through `withdraw` or `exit`. No admin, depositor, signer or freeze instruction transfers USDC out. |
| I2 | In one successful `deposit`, `withdraw` or `exit`, `vault_after = vault_before + deposit - payout`. Arithmetic is checked. |
| I3 | No balance, amount or sequence underflows or overflows. |
| I4 | `seq` never decreases. Every non-exit transition that applies a change has `new_seq > prev_seq`. `deposit` increments `seq` exactly once. Exit writes `max(seq_leaf, state.seq)` and `available = 0`. |
| I5 | A claim PDA is created once and never closed. A second payout for the same `(kind, id, payee)` fails. |
| I6 | `exit` accepts only the root at `epoch_head.epoch`. An older epoch root is rejected. |
| I7 | Exit follows the 8.6 payout rule: fresh leaf pays leaf balance; equal seq requires equal balance; stale leaf pays state balance. Payout 0 fails. |
| I8 | `Paid(w) + state.balance(w) = C(w)` holds after every transition, where `C(w)` is the highest amount committed by an applied credit or the latest anchored leaf. No transition decreases it. |
| I9 | Epoch records are append-only. `epoch = prev_epoch + 1`; `prev_root` chains to the prior root. The head moves only with a new epoch. |
| I10 | Two distinct signers from one active 2-of-3 set authorize anchor, credit, withdraw and settle_match. Three distinct current admins authorize admin actions. No role key appears in another role. |
| I11 | Only R1–R5 freezes exist. R1–R4 time is bounded to 72 hours per hold and 144 hours per 30-day window. R5 is bounded by its order end or a lift document. Freeze moves no money. |
| I12 | A freeze or release never changes `seq` or `balance`. A freeze blocks only outgoing payouts (`withdraw` and `exit`) from one account. It does not block deposit, `reserve_match`, `settle_match`, `credit`, `anchor_epoch` or admin recovery; settlement continues if a participant is frozen. |
| I13 | Pause blocks `deposit` and `reserve_match` only. It never blocks `settle_match`, `credit`, `withdraw`, `exit`, anchor, freeze, release or admin. |
| I14 | Exit mode is one-way. No instruction clears it. |
| I15 | No admin instruction sets an epoch, root, account state, claim or freeze. |
| I16 | For a given `match_id`, `settle_match` succeeds at most once. `MatchEscrow` moves from `status = 0` to `status = 1` with `reserved_a = reserved_b = 0` and `closed_at` set in the same atomic instruction. A second settlement fails E72. The escrow identity (players, stake) equals the receipt and the escrow is never reopened or closed. The legacy `match_settlement` record (Section 4.5.1) applies only to the legacy `withdraw` match-payout path. |
| I17 | A win settlement credits only the winner and a draw settlement credits both players exactly once each; there is no per-player staged payout. The legacy claim rule (I5) applies only to `withdraw` and `exit`; `settle_match` creates no Claim PDA. |
| I18 | Settlement conserves total liabilities. Before settlement both players' `reserved` hold `2S` and the fee liability is unchanged. Winner: both `reserved -= S`, winner `available += 1.96S`, `FeeLiability.total += 0.04S`; player liability `-0.04S`, fee liability `+0.04S`. Draw: both `reserved -= S`, both `available += S`, `FeeLiability.total += 0`; player liability 0, fee liability 0. In both cases `sum(available + reserved) + FeeLiability.total` is unchanged and the vault balance is unchanged. |
| I19 | `FeeLiability.total` increases only by the fee computed from `stake` through `settle_match` with checked arithmetic. It is never decreased in v1 because no fee-sweep instruction exists. |
| I20 | `reserve_match` accepts only stakes in {1, 2, 5, 10} USDC. `settle_match` independently enforces `pool = 2 * stake`, `fee = floor(pool * 2 / 100)`, `winner_payout = pool - fee`, one winner payout on a win, and `stake` to each player with zero fee on a draw. |
| I21 | `deposit` atomically transfers USDC into the vault, increases `available` by the exact deposited amount, increments `seq` exactly once, and leaves `reserved` unchanged. |

I2 covers the vault token flow. I8 is the per-account payment invariant. It is
checked by a state-machine test that instruments total paid per wallet; the
program does not store a separate `Paid` counter. For canonical settlement,
`available + reserved` is the player's total on-chain liability.

Solvency (`total_liabilities <= vault balance`) is not an on-chain invariant
of this program. It is checked from public data at each anchor under
Settlement 6.5. The program does not sum account states and does not hold the
off-chain ledger.

## 11. Errors

The program maps the names below in order to custom error values starting at
6000. The symbolic name is the audit identifier.

| Code | Name | Condition |
|---|---|---|
| E01 | INVALID_VERSION | Account `version != 1` |
| E02 | INVALID_OWNER | Account owner is not the program or the expected token/system owner |
| E03 | INVALID_PDA | Passed account does not match its seeds or stored bump |
| E04 | UNAUTHORIZED | Required signer is absent, not a signer, or not in the required role |
| E05 | SIGNER_THRESHOLD | Fewer than two valid signers, duplicate signer keys, mixed active sets, or signers from an expired set |
| E06 | ADMIN_THRESHOLD | Fewer than three distinct current admin signers |
| E07 | ROLE_CONFLICT | Duplicate/zero key, or a key appears in two roles |
| E08 | INVALID_PARAMETER | Zero or out-of-range parameter not covered by a more specific error |
| E09 | INVALID_MINT | Mint account or receipt mint does not equal config mint |
| E10 | INVALID_TOKEN_PROGRAM | Token program does not equal config token program |
| E11 | INVALID_VAULT | Vault key, mint, owner or authority mismatch |
| E12 | INVALID_TOKEN_ACCOUNT | Source/destination token account owner, mint or ATA mismatch |
| E13 | ALREADY_INITIALIZED | Config or epoch head already exists |
| E14 | INIT_AUTHORITY | Initializer is not the ProgramData upgrade authority |
| E15 | PAUSED | `deposit` or `reserve_match` while paused |
| E16 | AMOUNT_ZERO | Deposit, payout or receipt amount is zero |
| E17 | STATE_PREV_MISMATCH | Passed `prev_seq`/`prev_balance` do not equal stored state or implicit `(0, 0)` |
| E18 | SEQ_NOT_INCREASING | `new_seq <= prev_seq` on a non-exit transition |
| E19 | BALANCE_DECREASE | `credit` has `new_balance < prev_balance` |
| E20 | WITHDRAW_AMOUNT_MISMATCH | `new_balance != prev_balance - amount` |
| E21 | INSUFFICIENT_BALANCE | Withdrawal amount is greater than `prev_balance` |
| E22 | MATH_OVERFLOW | Checked addition, subtraction or conversion overflows |
| E23 | RECEIPT_VERSION | Receipt version is not 1 |
| E24 | RECEIPT_KIND | Receipt kind is not 0 or 1, does not match the instruction, or `kind = 0` is used in a production `withdraw` |
| E25 | RECEIPT_MINT | Receipt mint is not config mint |
| E26 | RECEIPT_EXPIRED | `now_ts > expiry + tolerance` |
| E27 | RECEIPT_STRUCTURE | Wrong result/reason/payout count/payee set, zero transcript or ruleset hash, zero players or equal players, trailing bytes, or bad length |
| E28 | RECEIPT_PAYOUT_NOT_FOUND | No payout in the receipt has `payee == wallet`, or more than one matches |
| E29 | RECEIPT_PAYOUT_BOUND | Match payout amount is greater than `MAX_MATCH_PAYOUT` |
| E30 | CLAIM_ALREADY_USED | Claim PDA already exists |
| E31 | CLAIM_MISMATCH | Claim PDA seeds or stored fields do not match the computed claim |
| E32 | EPOCH_NOT_NEXT | Anchor `epoch` is not `head.epoch + 1`, or is zero |
| E33 | EPOCH_HEAD_MISMATCH | Head and epoch record fields disagree, or `prev_root` does not match the prior root |
| E34 | EPOCH_NOT_LATEST | Exit epoch is not the head epoch, or the head has epoch 0 |
| E35 | EPOCH_EMPTY_INVALID | Empty tree with non-empty root or non-zero total, or non-empty tree with empty root or zero total |
| E36 | EPOCH_TOO_MANY_LEAVES | `leaf_count > 2^24` |
| E37 | PROOF_INVALID | Computed proof root does not equal the epoch root |
| E38 | PROOF_TOO_DEEP | `proof_len > 24` |
| E39 | LEAF_PUBKEY_MISMATCH | Leaf public key is not the wallet |
| E40 | LEAF_STATE_MISMATCH | `leaf_seq == state.seq` but `leaf_balance != state.balance` |
| E41 | PAYOUT_ZERO | Computed exit payout is zero |
| E42 | EXIT_MODE_INACTIVE | `exit` requires exit mode and it is not active |
| E43 | EXIT_DELAY_NOT_MET | Mode 0 open before `closed_at + exit_delay_secs` |
| E44 | EXIT_ALREADY_OPEN | `open_exit_mode` when already open |
| E45 | ACCOUNT_FROZEN | Active freeze on the account for a payout |
| E46 | ACCOUNT_NOT_FOUND | `withdraw` without credit prefix on an absent account |
| E47 | FREEZE_CODE_INVALID | Reason code is not 1–5, or kind/code mismatch |
| E48 | EVIDENCE_INVALID | Evidence hash is zero, or its PDA already exists |
| E49 | FREEZE_ACTIVE | R1–R4 freeze while a risk hold is active, or active hold blocks a new risk hold |
| E50 | FREEZE_DURATION_INVALID | R1–R4 duration is zero or over 72 hours |
| E51 | RISK_RENEWAL_BLOCKED | Prior risk freeze exists but the dispute is missing/closed/not this wallet, or renewal signer rule fails |
| E52 | RISK_CAP_EXCEEDED | `risk_total_secs + duration_secs > 144 hours` |
| E53 | LEGAL_HOLD_ACTIVE | R1–R4 freeze attempted while an R5 hold is active |
| E54 | R5_ORDER_INVALID | Market zero, basis document zero, or `order_end_ts` in the past |
| E55 | R5_CANNOT_SHORTEN | New R5 order end shortens an active R5 hold |
| E56 | R5_LIFT_SIGNERS | Fewer than two valid signers, mixed sets, or both signers are the R5 applicant |
| E57 | R5_LIFT_DOC_INVALID | Lift document zero/equal to basis document, or legal reviewer is not the configured key |
| E58 | NO_MATCHING_HOLD | Release instruction has no hold of the expected kind, or the hold state does not meet that release rule |
| E59 | RELEASE_REASON_REQUIRED | The freezing signer releases an active hold without a non-zero reason hash |
| E60 | DISPUTE_INVALID | Dispute ID zero, dispute PDA already exists, or wallet mismatch |
| E61 | DISPUTE_NOT_OPEN | Close or renewal uses a closed dispute |
| E62 | ADMIN_TIMELOCK | `execute_admin` before `pending_admin_eta_ts` |
| E63 | ADMIN_ACTION_MISMATCH | No pending action, hash mismatch, or action data mismatch |
| E64 | ADMIN_ACTION_PENDING | `schedule_admin` while another action is pending |
| E65 | ROTATION_OVERLAP | Signer rotation while the previous overlap is still live |
| E66 | TOKEN_TRANSFER_FAILED | SPL Token transfer or account creation fails |
| E67 | ACCOUNT_WALLET_MISMATCH | Account state wallet field is not the passed wallet |
| E68 | INVALID_ACTION_TYPE | Unknown admin action type |
| E69 | ED25519_AUTH_INVALID | Missing/earlier Ed25519 instruction, wrong signature count, invalid message layout, domain/program mismatch, or signature keys not from one active set |
| E70 | MATCH_SETTLEMENT_MISMATCH | (Legacy `withdraw` match payout) the `match_settlement` record exists and an identity field differs from the receipt, or the beneficiary's `paid_bitmap` bit is already set. In `settle_match`, receipt identity (match_id, players, stake) differs from `MatchEscrow` |
| E72 | MATCH_STATE_INVALID | `settle_match` on a terminal `MatchEscrow` (`status != 0`), or `reserve_match` on an existing escrow |
| E73 | EXIT_MODE_ACTIVE | `reserve_match` while exit mode is active |
| E74 | ECONOMICS_MISMATCH | `settle_match` receipt amounts or fee disagree with the Section 5.1 formulas |
| E75 | STAKE_TIER_INVALID | `reserve_match` stake is not 1, 2, 5 or 10 USDC |

Implementation error identifiers in the Anchor program for the settlement
path (tests assert these exact names): `ExpiredReceipt` (E26),
`StatePrevMismatch` (E17), `StateBalanceUnderflow` (E21),
`MatchStateInvalid` (E72), `MatchSettlementMismatch` (E70), `InvalidPda`
(E03), `AccountMissing` (E46), `Frozen` (E45), `WalletMismatch` (E67),
`BadVersion` (E01), `MathOverflow` (E22), and the E69/E05 authorization
errors `BadAuthIndex`, `BadAuthProgram`, `BadSigCount`, `BadSigners`,
`SignerNotActive`, `BadMessage`, `BadDomain`, `BadAuthData`.

## 12. Admin, upgrade and abuse limits

| Power | Who | Delay | Limit |
|---|---|---|---|
| Pause | Guardian or 3 admins | None | Blocks deposit and reserve_match only |
| Unpause | 3 admins | None | Never blocks exit |
| Open exit mode early | Guardian or 3 admins | None | One-way |
| Rotate signers | 3 admins | Timelock | Overlap required; disjoint roles |
| Rotate admin keys | 3 admins | Timelock | Disjoint roles |
| Set guardian/legal reviewer | 3 admins | Timelock | Disjoint roles |
| Set exit delay/timelock/overlap | 3 admins | Timelock | Positive values |
| Program upgrade | External upgrade multisig | External timelock | Target is immutable after audit |

The program upgrade authority is not controlled by a program instruction. The
program cannot enforce its own upgrade timelock. The upgrade authority must be
an on-chain multisig with a timelock (for example a standard multisig
program), and the 3-of-5 membership policy is an open item. A compromised
upgrade authority can replace all logic. The target is an immutable program
after audit.

Admin abuse limits:

- No admin instruction moves USDC.
- No admin instruction changes a root, epoch, balance, seq, claim or freeze.
- Pause stops new deposits and new match reservations. It does not stop
  settlement, payouts, credit, exit, freeze, release or admin recovery.
- Admin changes are public, timelocked and single-pending.
- A compromised admin set cannot prevent users from using the exit path if
  anchors are stale; it can open exit mode but not close it.
- A compromised guardian can pause deposits and new reservations and open
  exit mode, but cannot unpause, move funds, or lift R5.
- A compromised legal reviewer alone cannot lift R5; two signers, one not the
  applicant, are also needed.

## 13. Five critical tests

These five tests are mandatory. They extend Settlement AC-22 and AC-08. A test
must assert the exact post-state, vault balance, claim existence and error.

### T1. Normal withdrawal and emergency exit for one account

Setup: state `(s, b)`, latest root leaf `(s, b)`, exit mode active, withdrawal
receipt for `W <= b`.

Case A (withdraw first):
1. `withdraw` succeeds. State `(s+1, b-W)`. Withdrawal claim exists.
2. `exit` succeeds. If the latest leaf is still `(s, b)`, it is older and pays
   `state.balance = b-W`. If the root advanced before exit to `(s+1, b-W)`, the
   equal branch pays `b-W`. State `(s+1, 0)`. Exit claim exists.
3. Total paid = `b` in both cases.

Case B (exit first):
1. `exit` pays `b`. State `(s, 0)`. Exit claim exists.
2. `withdraw` with `prev = (s, b)` fails E17. Total paid = `b`.
3. If `W = b` in Case A, after the full withdrawal the old-leaf exit computes
   payout 0 and fails E41. No exit claim is created.

A parallel submission is serialized on the account PDA. The result is one of
Case A or Case B, never both payouts.

### T2. Partial withdrawal, then exit with an old root

Setup: latest root leaf `(s, b)`, state `(s, b)`.

1. Withdraw `W`, `0 < W < b`. State `(s+1, b-W)`.
2. Submit `exit`. If the root is still `(s, b)`, the stale leaf pays
   `state.balance = b-W`. If the root advanced before exit to `(s+1, b-W)`, the
   equal branch pays `b-W`.
3. Expect state `(s+1, 0)` and total paid `b` in both cases.
4. Repeat the old leaf exit. Expect E30 (claim exists). A later leaf with
   `seq = s+1` and old balance `b-W` fails E40 against state balance 0; an
   older leaf with state balance 0 fails E41.

### T3. Canonical settlement, duplicate settlement and reserved balance

Setup: both players funded with at least stake `S`; `reserve_match` for match
`M` with stake `S`; win receipt for `M`, winner `A`, accepted economics
`1.96S` payout and `0.04S` fee; valid 2-of-3 Ed25519 detached authorization
with `pulsar-settle-v1`.

1. First `settle_match` succeeds. AccountState A: `available += 1.96S`,
   `reserved -= S`, `seq += 1`. AccountState B: `available` unchanged,
   `reserved -= S`, `seq += 1`. `MatchEscrow` `status = 1`,
   `reserved_a = reserved_b = 0`, `closed_at` set. `FeeLiability.total`
   increases by `0.04S`. No Claim PDA and no `match_settlement` PDA exist.
   Vault balance is unchanged. `MatchSettled` is emitted.
2. Replay the same signed message, or submit a reissued receipt for `M` with a
   new nonce/expiry/issued_at/epoch but the same identity. Expect
   `MatchStateInvalid` (E72). Both AccountStates, `MatchEscrow` and
   `FeeLiability` are unchanged. No transfer.
3. Mutating a receipt field, a state transition value or a signer invalidates
   the Ed25519 message. Expect E69 or a precompile failure. No state change.
4. Receipt expiry: valid receipt and valid signatures with
   `now_ts > expiry + tolerance` fail `ExpiredReceipt` (E26). AccountStates,
   `MatchEscrow` and `FeeLiability` are unchanged.
5. Insufficient reserved: make one player's actual `AccountState.reserved`
   below `S` while the open MatchEscrow still records the stake, with all
   receipt fields, expiry, prev-state transition values and signer
   authorization valid. Expect `StateBalanceUnderflow` (E21). Both
   AccountStates, `MatchEscrow` and `FeeLiability` are unchanged.
6. Invalid signer fails with a signer-authorization error (E69/E05). Invalid
   PDA fails `InvalidPda` (E03). Both leave state unchanged.
7. Draw: both players' `available += S`, `reserved -= S`, `seq += 1`;
   `FeeLiability.total` is unchanged; `MatchEscrow` becomes terminal; vault
   unchanged. A second `settle_match` for the draw fails E72.
9. Wrong economics: a structurally valid receipt whose amounts or fee disagree
   with the Section 5.1 formulas fails `EconomicsMismatch` (E74), even with
   valid 2-of-3 signatures. AccountStates, `MatchEscrow` and `FeeLiability`
   are unchanged.
8. Legacy regression coverage: the `withdraw` match-payout path (kind 0)
   still creates the legacy `match_settlement` record and per-payee Claim PDA
   and finishes with `paid_bitmap`/`status`. It is regression coverage only
   and is not the canonical settlement path.

The explicit on-chain economic enforcement applies: the contract checks
receipt structure, signer authorization and the Section 5.1 formulas; the two
threshold signers and the public verifier attest transcript and result
correctness.

### T4. One account frozen while other accounts withdraw

Setup: accounts A and B, both with balances and latest leaves.

1. Freeze A with a valid R1–R4 hold.
2. A's `withdraw` and `exit` fail E45.
3. B's `withdraw` and `exit` succeed. B's state and claim are unaffected.
4. A's `deposit`, `reserve_match`, `settle_match`, `credit`, `anchor_epoch`
   and `freeze` for other accounts are not blocked by A's hold.
5. Let the hold pass its end. A's payout succeeds without a release
   instruction, because the hold is inactive. Then `release_risk` clears the
   fields.
6. R5: A payout fails while R5 is active; pause neither adds nor removes that
   hold. At the order end the payout succeeds automatically. A single signer
   cannot release it; two signers plus the legal reviewer can, under 7.10.

### T5. Failure after part of an operation

Canonical settlement has no token CPI. Force any settlement check to fail
(for example insufficient reserved balance, invalid PDA, stale prev state,
wrong economics or overflow). The transaction fails and both AccountStates,
`MatchEscrow`, `FeeLiability` (including a lazy creation) and vault balance
are unchanged. No `MatchSettled` event is emitted.

Legacy `withdraw`/`exit` token-failure rollback: use a test token program or a
frozen destination token account to make the CPI fail after checks.

1. `withdraw` passes claim creation and state write, then the token transfer
   fails.
2. The transaction fails. Assert: claim PDA absent, account state unchanged,
   vault balance unchanged, no success event, payer rent unchanged.
3. Credit prefix case: credit and withdrawal in one `withdraw`; force the
   transfer to fail. Assert the credit also rolled back: state `prev`, not
   `credit_new`.
4. `exit`: force the transfer to fail. Assert account state and claim are
   unchanged.
5. Separate transactions: a failed second instruction does not change a
   committed first instruction. A failed second attempt at a used claim fails
   E30; it does not undo the first payout.

Additional state-machine coverage required by AC-22: O1–O10 of Settlement
8.6, all orderings of `withdraw`, `exit`, `credit`, `anchor_epoch`, `freeze`
and `deposit` on one wallet, plus the latest-root rejection (old epoch) and
R5 lift rules.

## 14. Open items and consistency notes

### 14.1 Consistency notes

1. **Time fields.** Settlement 8.4 uses `_slot` names for freeze bounds. This
   document uses Unix seconds (`_ts`) for the same rules. A legal order and a
   72-hour limit must map to wall time, not a variable-length slot. The
   settlement rule is unchanged.
2. **Exit and `seq`.** Settlement 8.6's exit table keeps `seq` at
   `max(seq_leaf, state.seq)` when it sets balance to 0. The earlier sentence
   "seq increases on every applied change" was clarified in Revision 3.1 to
   name exit as the one exception.
3. **R5 applicant.** Settlement 8.4 allowed one signer or the guardian to
   apply R5, but one sentence said no single signer can apply. Revision 3.1
   fixed the sentence: one signer or guardian applies; two signers plus the
   legal reviewer lift.
4. **Receipt signatures.** The signed message contains the receipt body and
   the state change. For `withdraw` it binds the withdraw transition (plus
   any credit prefix); for `settle_match` it binds both players' previous
   `(seq, available, reserved)` values under prefix `pulsar-settle-v1`. This
   satisfies the same two signers for both the receipt and the transition. A
   receipt-only detached signature is an open variant.
5. **Pause scope.** Pause blocks `deposit` and `reserve_match` only. It never
   blocks `settle_match`, `credit`, `withdraw`, `exit`, anchor, freeze, release
   or admin recovery. Revision 3.2 (historical) removed pause from `credit`.
   Revision 3 locks the wider scope.
6. **Fee sweep.** Settlement 5.2 step 7 and 8.3 describe a multisig fee sweep.
   This v1 program has none. `FeeLiability` (Section 4.5.3) commits the
   accrued platform fee total on-chain through `settle_match`, but no sweep
   instruction consumes it. A safe sweep needs that committed total and a
   separate accounting audit. This is a gap before mainnet revenue operations.
7. **Receipt identity across one ID.** For canonical match settlement,
   `MatchEscrow` binds `match_id`, `player_a`, `player_b` and `stake`
   on-chain, and its terminal `status = 1` blocks any second `settle_match`
   (E72). The legacy `withdraw` match-payout path still uses the per-payee
   Claim tuple `(kind, id, payee)` and the legacy `match_settlement` record
   (Section 4.5.1), which is obsolete for canonical settlement. For balance
   withdrawals (`kind = 1`) the ID is random and there is no match record; a
   second valid receipt with the same ID and a different payee still uses a
   different claim PDA. The ledger must issue one receipt per ID.
8. **First result is not validated by the chain.** `MatchEscrow` terminal
   status blocks a second, contradictory settlement for the same `match_id`
   (E72), but it does not prove that the first result was correct. The
   contract checks receipt structure, signer authorization and the Section 5.1
   economics, but it does not verify the transcript or result correctness
   (Section 7.6.1 on-chain economic enforcement). If signers attest a wrong
   result and that receipt lands first, it becomes final for the match. This
   is an independent signer/trust risk; mitigations are the published
   checkpoints, dispute process, operator reserve and the independent
   adjudicator (open item). It must not be read as "result correctness is
   solved on-chain".
9. **Legacy match-payout withdraw (not production-callable).** The
   `withdraw` instruction must not accept `kind = 0` in the production
   program. The branch may remain in test-only regression coverage. It is not
   the canonical settlement path and is not used by the new settlement flow.

### 14.2 Open design and implementation items

1. Choose the framework (Anchor, native Rust or another) and instruction
   discriminators. Account fields, seeds and checks are normative; the
   discriminator encoding is not fixed here.
2. Portable receipt-only Ed25519 signatures and delayed relayer submission.
3. A safe fee-sweep instruction that consumes the committed `FeeLiability`
   total.
4. Independent adjudicator interface for disputes; v1 only lets the wallet
   close its own dispute marker.
5. Upgrade multisig program, membership and timelock enforcement.
6. Exit-delay, admin-timelock, overlap and clock-tolerance values are now
   locked (Phase 4D-5B-0). Any change needs an explicit new policy decision.
7. Risk parameter changes: a program upgrade is required to change the
   hard-coded 72-hour, 144-hour and 30-day constants.
8. `MAX_PROOF_DEPTH = 24` and `MAX_LEAVES = 2^24` must be measured against
   real transaction size with lookup tables before mainnet.
9. R5 market/order identifier uses a fixed-size cryptographic hash. The legal
   reviewer key holder, backup and lift-document checking are unresolved; there
   is no single-signer fallback for reviewer unavailability. The backup/recovery
   mechanism is recorded for Phase 4D-5D review.
10. Insolvency handling and operator reserve.
11. Legal classification and licensing.

## 15. Traceability

| Settlement section | Contract sections |
|---|---|
| 6.1 leaf and tree | 4.8, 7.4, 7.7 |
| 6.2 epoch record | 4.2, 4.3, 6, 7.4 |
| 6.3 inclusion proof | 7.7 |
| 6.5 solvency check | 6.3, 10 |
| 6.6 data availability | 7.3, 8, 13 |
| 5.1 amounts and fee | 4.8, 4.5.2, 4.5.3, 7.6.1 |
| 7.1 receipt fields | 2.4, 7.6, 7.6.1 |
| 7.2 on-chain acceptance | 3, 4.5, 4.5.2, 4.5.3, 7.4, 7.6, 7.6.1 |
| 7.3 program checks | 4.8, 7.6, 7.6.1 |
| 7.5 transcript / action logs | 6.2, 14 |
| 7.6 signer independence | 5, 12 |
| 8.1–8.3 freedom and vault | 3, 5, 6.1, 7.3, 7.6, 8 |
| 8.4 risk and freeze | 4.4, 4.6, 4.7, 7.9, 7.10, 7.11 |
| 8.5 pause and exit | 6.1, 7.8, 12 |
| 8.6 one spent state | 4.4, 4.5, 7.6, 7.7, 10, 13 |

## 14. BadVault verification status

BadVault is currently **NOT VERIFIED**.

Reason: Config and vault accounts are single-version and are not corruptible through the
public instruction set; there is no public instruction that can rewrite them to an
invalid state. Constructing a BadVault scenario would require a dedicated validator with
pre-loaded tampered accounts, which is out of scope for Phase 1. No separate validator
was created for this check.
