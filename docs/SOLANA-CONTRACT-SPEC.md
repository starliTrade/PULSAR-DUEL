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
constants are locked. Legacy `withdraw(kind=0)` is disabled/removed from production v1;
`settle_match` is the only canonical match settlement path. Historical
records are preserved. It is not claimed test-only here.
R5 uses a u16 market code (not a fixed-size hash). The Legal Reviewer is a distinct role
with no single-signer fallback.

Revision 3.3 (R13, historical; superseded): closes withdrawal signed-message
versioning audit (then open), kind 0 consistency, stale credit semantics, and
accounting proof scope.

Revision 4 (Architecture Baseline Normalization v1): removes remaining
specification contradictions. Option B is decided: `pulsar-withdraw-v1`
layout kept including `credit_flag` byte; `credit_flag` must be 0; non-zero
rejected with E24; no credit-prefix fields parsed; no new version. Kind 0 is
disabled in production v1 and rejected E24. Exit Claim id is the head epoch.
Freeze writes a separate FreezeState PDA and never creates AccountState.
All freeze/order/risk time fields are Unix seconds (`_ts`); durations are
separate `_secs` values. A pre-authorized backup Legal Reviewer key has the
same required authorization. Exit is sponsored and permissionless (D16).
Withdrawal-ID global uniqueness and reserved-match Exit are explicit OPEN
items.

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

**Canonical time basis (both specs):** all dated rules use Unix timestamps
in seconds. Freeze/order/risk timestamp fields end in `_ts` (`i64`):
`applied_at_ts`, `frozen_until_ts`, `order_end_ts`, `last_freeze_end_ts`,
`risk_window_start_ts`. Other timestamp fields (`previous_valid_until_ts`,
`pending_admin_eta_ts`, `closed_at`, `exit_opened_at`, receipt
`issued_at`/`expiry`) are also Unix seconds. Duration fields end in `_secs`
(`u64`): `duration_secs`, `risk_total_secs`, `exit_delay_secs`,
`admin_timelock_secs`, `signer_overlap_secs`, and the `RISK_*_SECS`
constants. Slots are chain positions only (`applied_slot`, epoch `slot`,
`exit_opened_slot`) and must not define a time window.

Maximum-duration and rolling-window rules use checked arithmetic: individual
risk hold at most `259,200` seconds; rolling window `2,592,000` seconds;
total at most `518,400` seconds; a window reset uses `now_ts >=
risk_window_start_ts + RISK_WINDOW_SECS`; end times use checked `now_ts +
duration_secs`. A court order or 72-hour risk hold is a wall-clock limit,
not a slot count.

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

### 2.2.1 Timestamp, duration and field-name mapping

Canonical convention for this specification: a timestamp is an `i64` number of
Unix seconds and its normative name ends in `_ts`; a duration is a `u64`
number of seconds and its normative name ends in `_secs`; a slot is a `u64`
chain position and its name ends in `_slot` or is `slot`. The source code
keeps older identifiers for several fields. Those identifiers are not renamed
in v1 and must be translated through this table when reading or writing the
IDL, clients or tests.

| Source identifier | Source location | Type / units | Target logical / normative name | Target location | Status |
|---|---|---|---|---|---|
| `AccountState.applied_at` | lib.rs 2113 | i64 Unix seconds | `applied_at_ts` | FreezeState (4.6.1) | Source identifier retained; layout unchanged |
| `AccountState.frozen_until` | lib.rs 2114 | i64 Unix seconds | `frozen_until_ts` | FreezeState (4.6.1) | Source identifier retained; layout unchanged |
| `AccountState.order_end` | lib.rs 2115 | i64 Unix seconds | `order_end_ts` | FreezeState (4.6.1) | Source identifier retained; layout unchanged |
| `AccountState.last_freeze_end` | lib.rs 2119 | i64 Unix seconds | `last_freeze_end_ts` | FreezeState (4.6.1) | Source identifier retained; layout unchanged |
| `AccountState.risk_window_start` | lib.rs 2121 | i64 Unix seconds | `risk_window_start_ts` | FreezeState (4.6.1) | Source identifier retained; layout unchanged |
| `Config.exit_opened_at` | lib.rs 2082 | i64 Unix seconds | `exit_opened_at` (retained) | Config (4.1) | Source identifier is canonical for this field |
| `EpochHead.closed_at` | lib.rs 192 | i64 Unix seconds | `closed_at` (retained) | EpochHead (4.2) | Source identifier is canonical for this field |
| `EpochRecord.closed_at` | lib.rs 927 | i64 Unix seconds | `closed_at` (retained) | EpochRecord (4.3) | Source identifier is canonical for this field |
| `MatchEscrow.created_at` | lib.rs 1136 | i64 Unix seconds | `created_at` (retained) | MatchEscrow (4.5.2) | Source identifier is canonical for this field |
| `MatchEscrow.closed_at` | lib.rs 1527 | i64 Unix seconds | `closed_at` (retained) | MatchEscrow (4.5.2) | Source identifier is canonical for this field |
| `Config.previous_valid_until_ts` | lib.rs 2076 | i64 Unix seconds | same | Config (4.1) | Already uses `_ts` |
| `Config.pending_admin_eta_ts` | lib.rs 2092 | i64 Unix seconds | same | Config (4.1) | Already uses `_ts` |
| `Config.pending_admin_expiry_ts` | lib.rs 2093 | i64 Unix seconds | same | Config (4.1) | Already uses `_ts` |
| `FreezeState` fields | new account | i64 Unix seconds | `_ts` names | FreezeState (4.6.1) | New account; no source rename needed |
| `risk_total_secs` | lib.rs 2122 | u64 seconds | same | Config/AccountState/FreezeState | Already uses `_secs` |
| `exit_delay_secs` | lib.rs 2085 | u64 seconds | same | Config (4.1) | Already uses `_secs` |
| `admin_timelock_secs` | lib.rs 2086 | i64 seconds | same | Config (4.1) | Already uses `_secs` |
| `signer_overlap_secs` | lib.rs 2087 | i64 seconds | same | Config (4.1) | Already uses `_secs` |
| receipt `issued_at` | receipt parser | i64 Unix seconds | `issued_at` (retained) | receipt body (7.6) | Audit timestamp; not renamed in v1 |
| receipt `expiry` | receipt parser | i64 Unix seconds | `expiry` (retained) | receipt body (7.6) | Expiry timestamp; not renamed in v1 |

No source field has been renamed. A rename of any retained source identifier
requires an approved layout, IDL and client change.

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
   Used by `anchor_epoch`, `withdraw`, and `settle_match`. (No `credit` instruction exists in v1; the credit prefix is removed from `withdraw`.)
2. **Transaction signer account.** The account is a signer on the Solana
   transaction. Used by wallet instructions, guardian, legal reviewer, admin,
   and single-signer freeze/release instructions.

Threshold summary: the configured signer set has exactly 3 keys; the required
detached threshold is 2 distinct keys from one active set; verification
requires exactly two distinct Ed25519 signatures over one message, with both
public keys in the same active set. A single signer cannot count twice.
Separate authorization paths use transaction signer accounts, not the detached
threshold: wallet instructions require the wallet signer; guardian and
single-signer freeze/release require the named signer; pause/unpause and admin
governance require 3 distinct configured admin signers; legal-hold lift
requires two signers plus the configured legal reviewer or backup key.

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
one message. For `withdraw` this is the withdraw transition only (no credit
prefix in v1); for `settle_match` it is both players' previous
`(seq, available, reserved)` values under prefix `pulsar-settle-v1`.
Settlement 7.2 requires the same two signers for the receipt and the
transition. One signature set over both avoids a second signature check and
keeps the transaction inside Solana's size limit. A detached receipt-only
signature is an open variant; it is not assumed here.

### 2.5 Account and protocol versions

There is no single global `version` constant in the current source. Version
fields have different owners and meanings. E01 (`BadVersion`) rejects a
loaded account whose `version` does not equal the version required for that
account type; it is not a comparison against one global value.

| Version field | Kind | Current source value | Where | Meaning |
|---|---|---|---|---|
| `Config.version` | Account layout version | `2` (lib.rs 148, 766, etc.) | Config (4.1) | Config layout version. Target remains 2. |
| `AccountState.version` | Account layout version | `2` (lib.rs 514, 1059–1060, 1418–1419, 1616, 1673) | AccountState (4.4) | AccountState layout version. Target remains 2. |
| `EpochHead.version` | Account layout version | `1` (lib.rs 185) | EpochHead (4.2) | Epoch head layout version. |
| `EpochRecord.version` | Account layout version | `1` (lib.rs 918) | EpochRecord (4.3) | Epoch record layout version. |
| `Claim.version` | Account layout version | `1` (lib.rs 649) | Claim (4.5) | Claim layout version. |
| `MatchEscrow.version` | Account layout version | `1` (lib.rs 1127) | MatchEscrow (4.5.2) | Match escrow layout version. |
| `FeeLiability.version` | Account layout version | `1` (lib.rs 1355) | FeeLiability (4.5.3) | Fee liability layout version. |
| `MatchSettlement.version` | Account layout version | `1` (lib.rs 427) | MatchSettlement (4.5.1) | Legacy match settlement layout version. |
| `FreezeState.version` | Account layout version | `1` (implemented) | FreezeState (4.6.1) | Account layout version 1. |
| `FreezeEvidence.version` | Account layout version | `1` (implemented) | FreezeEvidence (4.6) | Account layout version 1. |
| `Dispute.version` | Account layout version | `1` (implemented) | Dispute (4.7) | Account layout version 1. |
| receipt `receipt_version` | Wire format version | `1` (lib.rs 2326+; `require!(receipt_version == 1)`) | Receipt body (7.6) | Receipt wire format version; E23 (`BadReceiptVersion`). |
| withdraw message prefix | Wire format version | `"pulsar-withdraw-v1"` (lib.rs 2326+) | Withdraw message (7.6) | Message prefix carries the format version; there is no numeric field. Option B keeps this prefix. |
| `Config.signer_set_version` | Signer-set generation | `1` at init (lib.rs 158) | Config (4.1) | Current signer set generation. Not a layout version. |
| `Config.previous_signer_set_version` | Signer-set generation | `0` at init (lib.rs 159) | Config (4.1) | Previous signer set generation. Not a layout version. |
| `Config.governance_version` | Governance counter | `1` at init (lib.rs 174) | Config (4.1) | Admin/governance counter. Not a layout version. |

A record with a different required version is rejected (`BadVersion`, E01).
Account layout changes need a new version and an upgrade. The constants table
row `VERSION` is not a source constant; per-account versions are listed above.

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
├── freeze_state      authoritative hold record per wallet (never creates AccountState)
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
| Account state `w` | `["account", w]` | Program | `deposit` only | Never |
| Claim | `["claim", kind_u8, id, payee]` | Program | `withdraw`, `exit` | Never |
| Match escrow | `["match_escrow", match_id]` | Program | `reserve_match` | Never (status becomes 1) |
| Fee liability | `["fee_liability"]` | Program | `settle_match` (lazy) | Never |
| Match settlement (legacy) | `["match_settlement", match_id]` | Program | legacy `withdraw` match payout only | Never |
| Freeze state | `["freeze", w]` | Program | `freeze` (first hold; updated later) | Never |
| Freeze evidence | `["freeze_evidence", w, evidence_hash]` | Program | `freeze` | Never |
| Dispute | `["dispute", w, dispute_id]` | Program | `open_dispute` | Never (status becomes closed) |

`kind_u8`: `0 = match_payout`, `1 = withdrawal`, `2 = exit`. This is the one
unified kind enum used by the Claim PDA seed, the receipt `kind` field, the
`withdraw` instruction and every other reference in this document. No other
numbering is used.
`id`: `match_id` for match payouts, random 32-byte withdrawal ID for
withdrawals, and the **head epoch number (`u64` little-endian)** for exits.
The exit Claim seed is `["claim", 2, epoch_u64_le, wallet]`; the exit Claim
identifier is `epoch`, not a leaf hash.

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

#### 4.1.1 Current source Config (implemented)

The table below is reconstructed field-for-field from the current Rust source
(`programs/pulsar_settlement/src/lib.rs`, struct `Config`, `impl Config {
SIZE = 775 }`). It is the implemented schema. Offsets are byte offsets inside
the borsh payload, after the 8-byte Anchor discriminator. Sizes are individual
field sizes.

| # | Field | Type | Offset | Size | Notes |
|---:|---|---|---:|---:|---|
| 1 | `version` | u8 | 0 | 1 | `2` in source (`config.version = 2`, lib.rs 148) |
| 2 | `bump` | u8 | 1 | 1 | Config PDA bump |
| 3 | `domain` | [u8; 32] | 2 | 32 | Random non-zero domain set at init |
| 4 | `mint` | Pubkey | 34 | 32 | USDC mint |
| 5 | `token_program` | Pubkey | 66 | 32 | Classic SPL Token program |
| 6 | `vault` | Pubkey | 98 | 32 | Vault token account |
| 7 | `vault_authority` | Pubkey | 130 | 32 | Vault authority PDA |
| 8 | `vault_authority_bump` | u8 | 162 | 1 | Bump for signing |
| 9 | `decimals` | u8 | 163 | 1 | USDC decimals (6) |
| 10 | `signer_set_version` | u32 | 164 | 4 | Starts at 1 |
| 11 | `previous_signer_set_version` | u32 | 168 | 4 | `0` when no previous set |
| 12 | `signers` | [Pubkey; 3] | 172 | 96 | Current threshold signer set (3 configured keys) |
| 13 | `previous_signers` | [Pubkey; 3] | 268 | 96 | Zero when none |
| 14 | `previous_valid_until_ts` | i64 | 364 | 8 | `0` when none; Unix seconds |
| 15 | `admin_keys` | [Pubkey; 5] | 372 | 160 | Admin multisig keys (5 configured keys) |
| 16 | `guardian` | Pubkey | 532 | 32 | Emergency pause and early exit-mode opener |
| 17 | `legal_reviewer` | Pubkey | 564 | 32 | Primary key outside the signer set for R5 lift documents |
| 18 | `paused` | bool | 596 | 1 | Blocks `deposit` and `reserve_match` only; never blocks `settle_match`, payouts, `exit`, `anchor_epoch`, freeze, release or admin |
| 19 | `exit_mode` | bool | 597 | 1 | One-way in v1 |
| 20 | `exit_opened_at` | i64 | 598 | 8 | `0` when never opened; Unix seconds |
| 21 | `exit_opened_slot` | u64 | 606 | 8 | `0` when never opened; Solana slot |
| 22 | `exit_opened_by` | Pubkey | 614 | 32 | Caller that opened exit mode |
| 23 | `exit_delay_secs` | u64 | 646 | 8 | Time without an anchor that opens exit mode; seconds |
| 24 | `admin_timelock_secs` | i64 | 654 | 8 | Delay for admin actions; seconds |
| 25 | `signer_overlap_secs` | i64 | 662 | 8 | Old signer set validity after rotation; seconds |
| 26 | `governance_version` | u64 | 670 | 8 | Governance counter, not a layout version |
| 27 | `proposal_nonce` | u64 | 678 | 8 | Admin proposal counter |
| 28 | `pending_admin_hash` | [u8; 32] | 686 | 32 | Zero when none |
| 29 | `pending_admin_action_type` | u8 | 718 | 1 | `0` when none |
| 30 | `pending_admin_eta_ts` | i64 | 719 | 8 | `0` when none; Unix seconds |
| 31 | `pending_admin_expiry_ts` | i64 | 727 | 8 | `0` when none; Unix seconds |
| 32 | `fee_liabilities` | u64 | 735 | 8 | Cumulative platform fee liability in micro-USDC |
| 33 | `legal_reviewer_backup` | Pubkey | 743 | 32 | Pre-authorized backup legal reviewer with the same R5 lift power as `legal_reviewer` |

Payload size: `775` bytes (`Config::SIZE = 775`; Rust unit test
`config_v2_size_is_775`).
Allocation size: `8 + 775 = 783` bytes (`space = 8 + Config::SIZE`).
Anchor account space is allocated as `8 + Config::SIZE`; the 8 bytes are the
Anchor discriminator, which is not part of `Config::SIZE`.

Initialization values in the current source (`initialize`, lib.rs 43–190):

| Field | Initial value | Source line(s) |
|---|---|---|
| `version` | `2` | 148 |
| `bump` | `ctx.bumps.config` | 149 |
| `domain` | argument `domain` | 150 |
| `mint` | `ctx.accounts.mint.key()` | 151 |
| `token_program` | `ctx.accounts.token_program.key()` | 152 |
| `vault` | `ctx.accounts.vault.key()` | 153 |
| `vault_authority` | `ctx.accounts.vault_authority.key()` | 154 |
| `vault_authority_bump` | `ctx.bumps.vault_authority` | 155 |
| `decimals` | `ctx.accounts.mint.decimals` (must be 6) | 156–157 |
| `signer_set_version` | `1` | 158 |
| `previous_signer_set_version` | `0` | 159 |
| `signers` | argument `signers` | 160 |
| `previous_signers` | `[Pubkey::default(); 3]` | 161 |
| `previous_valid_until_ts` | `0` | 162 |
| `admin_keys` | argument `admin_keys` | 163 |
| `guardian` | argument `guardian` | 164 |
| `legal_reviewer` | argument `legal_reviewer` | 165 |
| `legal_reviewer_backup` | argument `legal_reviewer_backup` (stored at the end of `Config`; offset 743) | initialize argument |
| `paused` | `false` | 166 |
| `exit_mode` | `false` | 167 |
| `exit_opened_at` | `0` | 168 |
| `exit_opened_slot` | `0` | 169 |
| `exit_opened_by` | `Pubkey::default()` | 170 |
| `exit_delay_secs` | argument `exit_delay_secs` | 171 |
| `admin_timelock_secs` | argument `admin_timelock_secs` | 172 |
| `signer_overlap_secs` | `86_400` (hard-coded) | 173 |
| `governance_version` | `1` | 174 |
| `proposal_nonce` | `0` | 175 |
| `pending_admin_hash` | `[0u8; 32]` | 176 |
| `pending_admin_action_type` | `0` | 177 |
| `pending_admin_eta_ts` | `0` | 178 |
| `pending_admin_expiry_ts` | `0` | 179 |
| `fee_liabilities` | `0` | 180 |

#### 4.1.2 Target v1 Config delta (implemented)

`legal_reviewer_backup` is implemented. It is appended as the last field of
`Config` (payload offset 743, 32 bytes), giving `Config::SIZE = 775` and an
allocation of `8 + 775 = 783` bytes. `initialize` accepts it after
`legal_reviewer` and requires it to be non-zero and disjoint from all other
role keys (signature: `domain`, `signers`, `admin_keys`, `guardian`,
`legal_reviewer`, `legal_reviewer_backup`, `exit_delay_secs`,
`admin_timelock_secs`). The primary and backup keys have the same R5 lift
power (Section 7.10). `signer_overlap_secs` stays hard-coded to `86_400` at
initialization and is not an `initialize` argument.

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
only, which is the only instruction that creates it. `credit` is not a v1
instruction and `withdraw` requires an existing account. `reserve_match`,
`settle_match` and `exit` require an existing account. `freeze` never creates
or writes an `AccountState`. The ledger must never produce a leaf with total liability > 0 and
`seq = 0`: any transition that raises a liability has `new_seq > 0`.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 2 |
| `bump` | u8 | |
| `wallet` | Pubkey | Must equal PDA seed |
| `seq` | u64 | Ledger sequence number shared with leaves |
| `available` | u64 | Unreserved balance; spendable, withdrawable and credited by settlement payouts |
| `reserved` | u64 | Funds locked in open match escrow; unavailable until settlement |
| `freeze_kind` | u8 | Reserved (must be 0 in v1; authoritative hold is FreezeState 4.6.1) |
| `reason_code` | u8 | Reserved (must be 0 in v1) |
| `frozen_by` | Pubkey | Reserved (must be zero in v1) |
| `evidence_hash` | [32] | Reserved (must be zero in v1) |
| `applied_slot` | u64 | Reserved (must be 0 in v1) |
| `applied_at` | i64 | Source field name (reserved, must be 0 in v1). Target logical name: `applied_at_ts`. |
| `frozen_until` | i64 | Source field name (reserved, must be 0 in v1). Target logical name: `frozen_until_ts`. |
| `order_end` | i64 | Source field name (reserved, must be 0 in v1). Target logical name: `order_end_ts`. |
| `basis_doc_hash` | [32] | Reserved (must be zero in v1) |
| `r5_market` | u16 | R5 market code layout field; authoritative value is in FreezeState; reserved (must be 0) in AccountState v1 |
| `dispute_id` | [32] | Reserved (must be zero in v1) |
| `last_freeze_end` | i64 | Source field name (reserved, must be 0 in v1). Target logical name: `last_freeze_end_ts`. |
| `last_risk_freeze_by` | Pubkey | Reserved (must be zero in v1) |
| `risk_window_start` | i64 | Source field name (reserved, must be 0 in v1). Target logical name: `risk_window_start_ts`. |
| `risk_total_secs` | u64 | Reserved (must be 0 in v1) |
| `risk_freeze_count` | u32 | Reserved (must be 0 in v1) |

The AccountState v1 layout is unchanged at 282 bytes (`AccountState::SIZE =
282`, 290 with the 8-byte discriminator) to satisfy D13 and keeps the
`r5_market: u16` layout field. In v1 the fields from `freeze_kind` through
`risk_freeze_count` are reserved and must be zero: the authoritative hold is
the separate FreezeState PDA `["freeze", wallet]` (4.6.1). Freeze never
creates or writes AccountState. R5 replaces an active R1–R4 hold in
FreezeState. R1–R4 is rejected while an R5 hold is active. R5 time never
enters `risk_total_secs`.

An active hold is determined only from FreezeState `["freeze", wallet]`
(4.6.1):

- `freeze_kind == 1` and `now_ts < frozen_until_ts`; or
- `freeze_kind == 2` and (`order_end_ts == 0` or `now_ts < order_end_ts`).

An absent FreezeState means no hold. An expired hold does not block payouts
even if its fields are still present. A later freeze updates the same
FreezeState PDA.

**Freeze scope.** An active freeze blocks only outgoing payouts for the affected
account: `withdraw` and `exit`. It does not block deposit, `reserve_match`,
`settle_match`, `anchor_epoch`, other accounts or administrative
recovery. There is no v1 `credit` instruction. Settlement and internal accounting continue even if one participant
is frozen. A freeze never changes `seq` or `balance` and never creates or
writes `AccountState`.

Total player liability for a wallet is `available + reserved`. `deposit`
atomically transfers USDC into the vault, increases `available` by the exact
deposited amount, increments `seq` exactly once, and leaves `reserved`
unchanged. `reserve_match` moves `stake` from
`available` to `reserved` for both players and increments `seq` for both.
`settle_match` decreases `reserved` by `stake` for both players, credits the
winner or draw refund to `available`, and increments `seq` for both (Section
7.6.1). No other instruction changes `reserved`. Account data is 290 bytes including the 8-byte discriminator
(`AccountState::SIZE = 282`).

### 4.5 Claim

One PDA per `(kind, id, payee)`. Its existence means "used". It is created
before the token transfer and is never closed.

`settle_match` does not create a Claim PDA. Claims remain for balance
withdrawals (`kind = 1`) and exits (`kind = 2`). The legacy `withdraw`
match-payout path (`kind = 0`) is disabled in production v1 and exists only
as isolated historical regression coverage.

**Withdrawal-ID uniqueness (N12 — OPEN).** Existing withdrawal Claim seeds
are `["claim", 1, withdrawal_id, wallet]`. Because `wallet` (the payee) is a
seed, the PDA does not provide global uniqueness of a withdrawal ID
independent of payee: the same ID with a different payee derives a different
Claim PDA. The signed withdrawal message binds `wallet` to the payee and the
wallet must sign. Current evidence does not support a safe seed change or
migration without breaking historical claims. The residual assumption is
off-chain: the ledger must issue at most one receipt per withdrawal ID
across all payees, with independent reconciliation, duplicate-ID monitoring
and dispute handling. A future global registry PDA (e.g. `["withdraw_id",
id]`) needs a versioned seed/migration design and remains OPEN.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | |
| `kind` | u8 | 0 match payout, 1 withdrawal, 2 exit |
| `id` | [32] | Match ID, withdrawal ID, or the exit epoch (`u64` LE seed; not a leaf hash) |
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
| `stake` | u64 | Per-player stake; {1, 2, 5, 10} USDC in production; historical legacy record only |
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
| `stake` | u64 | Per-player stake; exactly one of {1, 2, 5, 10} USDC (6 decimals), enforced by `reserve_match` (E75) |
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
| `applied_at_ts` | i64 | Unix seconds |

An evidence PDA that is a system-owned account with no data is an
uninitialized prefunded PDA and is initialized. Any existing account at the
evidence PDA fails E48.

### 4.6.1 Freeze state

Authoritative hold record per wallet. Seeds `["freeze", wallet]`; owner
Program; created by the first `freeze` for the wallet; never closed;
canonical bump; `version = 1`. A freeze never creates or writes
`AccountState`. The record exists independently of `AccountState`, so an R5
hold can cover a wallet before its first deposit. An absent record means no
hold.

| Field | Type | Notes |
|---|---|---|
| `version` | u8 | 1 |
| `bump` | u8 | Canonical bump |
| `wallet` | Pubkey | Must equal PDA seed |
| `freeze_kind` | u8 | 0 none, 1 risk R1–R4, 2 legal R5 |
| `reason_code` | u8 | 1–5 when frozen, else 0 |
| `frozen_by` | Pubkey | Applicant of the active freeze |
| `evidence_hash` | [32] | Evidence of the active or last freeze |
| `applied_slot` | u64 | Chain slot of the active freeze |
| `applied_at_ts` | i64 | Unix seconds of the active freeze |
| `frozen_until_ts` | i64 | Risk freeze end (Unix seconds); 0 for R5 and none |
| `order_end_ts` | i64 | R5 order end (Unix seconds); 0 means no stated end |
| `basis_doc_hash` | [32] | R5 basis document |
| `r5_market` | u16 | R5 market code; 0 for risk freezes |
| `dispute_id` | [32] | Open dispute for the last risk renewal; zero for a first risk freeze |
| `last_freeze_end_ts` | i64 | End of the last risk freeze (Unix seconds) |
| `last_risk_freeze_by` | Pubkey | Applicant of the last risk freeze |
| `risk_window_start_ts` | i64 | Start of the current 30-day window (Unix seconds) |
| `risk_total_secs` | u64 | Applied R1–R4 seconds in the current window |
| `risk_freeze_count` | u32 | Number of R1–R4 freezes ever |

Replay protection: each `(wallet, evidence_hash)` pair has a single-use Freeze
evidence PDA (4.6); a reused hash fails E48. Re-creation of the FreezeState
PDA fails; later holds update the existing record. R5 replaces an active
R1–R4 hold. R1–R4 is rejected while an R5 hold is active. R5 time never
enters `risk_total_secs`.

A FreezeState PDA that is a system-owned account with no data is an
uninitialized prefunded PDA and is initialized by the first successful
freeze. A FreezeState account owned by another program fails E02. Malformed
program-owned FreezeState data fails with the native Anchor deserialization
error. A wrong stored version fails E01, a wrong wallet field fails E67, and a
non-canonical stored bump fails E03.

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
| `VERSION` | not a source constant | Per-account layout versions are listed in Section 2.5; do not treat this row as a single source constant |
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
| `LEAF_PREFIX` | `"pulsar-liability-v3"` | Leaf hash prefix (19 bytes) |
| `LEAF_PREIMAGE_LEN` | 155 | Bytes in a v3 leaf preimage |
| `NODE_PREFIX` | `"pulsar-node-v1"` | Node hash prefix |

Leaf and node hashing follow Settlement 6.1 exactly (liability leaf v3):

```
leaf_hash = SHA-256(preimage)   # 155-byte preimage, all integers little-endian
preimage =
  "pulsar-liability-v3" (19 bytes) ||
  program_id (32 bytes) ||
  domain (32 bytes) ||
  wallet (32 bytes) ||
  available_u64_le (8 bytes) ||
  reserved_u64_le (8 bytes) ||
  total_liability_u64_le (8 bytes) ||   # must equal checked available + reserved
  seq_u64_le (8 bytes) ||
  epoch_u64_le (8 bytes)
node = SHA-256("pulsar-node-v1" || left || right)
```

`program_id` is the current program ID raw bytes; `domain` is `config.domain`;
`wallet` is the wallet public key raw bytes (AccountState PDA seed);
`available`, `reserved`, `seq` are the AccountState snapshot values;
`total_liability` is the checked sum `available + reserved`; `epoch` is the
epoch number of the snapshot. Construction fails if `available + reserved`
overflows u64 or if `epoch == 0`. A leaf with `total_liability > 0` must
have `seq > 0`. A leaf with `total_liability == 0` is not published (the
locked "balance > 0" rule); the verifier checks absent wallets separately.

Leaves are sorted by wallet bytes ascending, strictly ascending (no duplicate
wallet). An odd node is promoted unchanged, never duplicated. An epoch with
more than `2^24` leaves needs a new tree version. This is a
transaction-size bound, not a user limit. Legacy v2 leaves
(`"pulsar-liability-v2"`) are never accepted by the current exit
instruction.

## 5. Authorization

### 5.1 Roles

| Role | Power | Limits |
|---|---|---|
| Player wallet | `deposit`; open/close own dispute; sign a `withdrawal`-kind payout transaction; may submit `exit` (not required) | Cannot move another wallet's funds |
| Threshold signers (2 of 3) | `anchor_epoch`, `withdraw` (balance withdrawal, kind = 1), `settle_match` | Must use two distinct keys from one active set |
| One signer | First R1–R4 freeze; release R1–R4; apply R5; one of two signers for R1–R4 renewal and R5 document lift | Cannot move funds; cannot lift R5 alone |
| Guardian | `pause`; open exit mode early; apply R5 | Cannot unpause; cannot close exit mode; cannot move funds |
| Legal reviewer | Sign an R5 lift document (primary or pre-authorized backup key) | Keys are outside signer set, admin set and guardian; same required authorization for both keys |
| Admin (3 of 5) | `unpause`; open exit mode early; schedule/execute admin actions | Cannot set a root, balance, seq or claim; cannot freeze or sweep |
| Program upgrade authority | Replace program code | External multisig plus timelock; not a program instruction |

`signers`, `admin_keys`, `guardian`, `legal_reviewer` and
`legal_reviewer_backup` are pairwise disjoint.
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

`anchor_epoch`, `withdraw` and `settle_match` carry detached
signatures. The fee payer may be the player, the service or any relayer. No
signer key is needed at submission time. For `withdraw` with
`kind = withdrawal`, the wallet must also sign the transaction, so a third
party cannot force a balance withdrawal. `withdraw` requires an already-existing
`AccountState` and never creates one. `kind = 0` (legacy match payout) is
disabled/removed from production v1; `settle_match` is the only canonical
match settlement path. The source compiles it in all builds; production builds
reject it. Historical records are preserved.
`settle_match` needs no wallet transaction signature: it credits only the two
`AccountState` PDAs bound to the receipt players and moves no USDC out of the
vault.

`exit` is permissionless and sponsored (D16): it needs no receipt, no
threshold signer and no wallet transaction signature. A service relayer may
sponsor the SOL fee; any third party may submit a valid Exit and pay its own
SOL fee. Destination is fixed to the wallet's canonical USDC associated
token account; the relayer has no discretionary authority and cannot redirect
funds. The user never needs SOL to recover USDC. Replay protection is the
exit Claim PDA; abuse is bounded by exit-mode gating, leaf/epoch checks and
relayer rate/SOL budgets. Exact relayer protocol and budget parameters are
implementation details requiring tests. `open_exit_mode` mode 0 (timeout)
needs no role.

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

Detached authorization instructions (`anchor_epoch`, `withdraw`,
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

Target data (intended v1 initialize arguments): `domain [32]`, `signers [3]`,
`admin_keys [5]`, `guardian`, `legal_reviewer`, `legal_reviewer_backup`,
`exit_delay_secs`, `admin_timelock_secs`, `signer_overlap_secs`.

Current source data (`initialize`, lib.rs 43–52): `domain [32]`, `signers [3]`,
`admin_keys [5]`, `guardian`, `legal_reviewer`, `exit_delay_secs`,
`admin_timelock_secs`. The source does not accept `legal_reviewer_backup` or
`signer_overlap_secs`; it hard-codes `signer_overlap_secs = 86_400`.

Checks:

- config PDA is empty.
- The upgrade authority signer equals the upgrade authority in the
  ProgramData account. This blocks front-running. Deploy upgradeable,
  initialize, then move the upgrade authority to the multisig.
- Three distinct initial admin keys sign; all five admin keys are unique.
- Three signer keys are unique and non-zero. In the target, the three signers,
  five admins, guardian, legal reviewer and backup legal reviewer are pairwise
  disjoint. The current source checks disjointness for the three signers, five
  admins, guardian and legal reviewer only.
- `domain` is non-zero. Target: `exit_delay_secs`, `admin_timelock_secs` and
  `signer_overlap_secs` are positive. Current source validates
  `exit_delay_secs` in `1..=2_592_000` and `admin_timelock_secs >= 604_800`.
- Mint belongs to the token program; decimals are 6.

Effects:

- Create Config, `epoch_head` (epoch 0, `EMPTY_ROOT`, counts 0, zero event
  head, `closed_at = now_ts`, `slot = now_slot`), vault authority and vault
  token account.
- Vault token authority = vault authority. No close authority, no delegate.
- Signer set version = 1. Previous signers zero. Paused = false. Exit mode =
  false. Pending admin = none. `signer_overlap_secs` is hard-coded to 86,400
  in the current source.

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

### 7.5 `credit` (removed from v1)

**Current source behavior.** The current source has no standalone `credit`
instruction, but `withdraw` still parses a `credit_flag` byte and, when
`credit_flag == 1`, a credit prefix of four `u64` values before the
withdrawal fields. That path creates an `AccountState` if absent, applies
credit checks, and links the credit state to the withdrawal state. It is
compiled into all builds.

**Target v1 behavior.** No `credit` transition is part of the v1 withdrawal
protocol. The credit prefix inside `withdraw` (`credit_flag == 1`) is
excluded from v1 (R12). Match-result balance changes occur only through
canonical `settle_match` (Section 7.6.1), which credits
`AccountState.available` directly.

A future credit mechanism requires a separately approved funding model,
authorization, replay protection, and accounting proof before it can be added.
See open item 14.2.12. It is not specified here.

### 7.6 `withdraw`

> **Legacy note (Phase 4D-3 / normalized).** Production `withdraw` is
> normative only for balance withdrawals (`kind = 1`). Production builds
> reject `kind = 0` with E24 before any claim, state write, `match_settlement`
> load or USDC transfer. The staged per-payee Claim PDA and `match_settlement`
> PDA are historical records only; historical regression coverage is
> isolated from production execution and is not a supported production path.
> Canonical match settlement is `settle_match` (Section 7.6.1), which credits
> both players directly and creates no Claim or MatchSettlement PDA.

Pays one payable item from a receipt and applies the matching state
transition. A receipt may list one or two payouts. Each call pays the payout
whose payee is the wallet account.

Accounts: payer signer, config, wallet account (read-only; must be signer for
`kind = withdrawal`), account state (mutable; must already exist), freeze
state PDA `["freeze", wallet]` (read-only; the caller always supplies it, and
an absent/empty account means no hold), claim PDA (created), vault, vault
authority, destination USDC associated token account, SPL Token program,
system program, rent sysvar, Instructions sysvar.

Data: `auth_ix_index u8`.

Signed message (authoritative byte layout, `pulsar-withdraw-v1`, Option B):

| Offset | Field | Width (bytes) | Rule |
|---|---|---|---|
| 0 | prefix | 18 | ASCII `"pulsar-withdraw-v1"` |
| 18 | `program_id` | 32 | Current program ID raw bytes |
| 50 | `domain` | 32 | `config.domain` raw bytes |
| 82 | `wallet` | 32 | Wallet public key raw bytes; equals AccountState PDA seed and receipt payee |
| 114 | `receipt_len` | 2 | u16 LE; byte length of `receipt_body` |
| 116 | `receipt_body` | `receipt_len` | Canonical receipt v1; 310 bytes for a withdrawal receipt |
| `116 + receipt_len` | `credit_flag` | 1 | u8; MUST equal 0; non-zero rejected with E24 |
| `117 + receipt_len` | `prev_seq` | 8 | u64 LE |
| `125 + receipt_len` | `prev_balance` | 8 | u64 LE |
| `133 + receipt_len` | `new_seq` | 8 | u64 LE |
| `141 + receipt_len` | `new_balance` | 8 | u64 LE |

All integers are little-endian. Total message length is `149 + receipt_len`
bytes (459 bytes for a withdrawal receipt). No trailing bytes are allowed.
Only `credit_flag == 0` is accepted; `credit_flag == 1` (or any non-zero
value) is rejected deterministically with E24 (`RECEIPT_KIND`). The four
legacy credit-prefix `u64` fields are not part of the v1 message and are
never parsed. The same table appears in `docs/SETTLEMENT-SPEC.md` Section 8.6.

**Withdrawal signed-message versioning (R13, DECIDED: Option B).** The v1
message preserves the `pulsar-withdraw-v1` wire layout and the `credit_flag`
byte. Option B is selected; Option A (a new `pulsar-withdraw-v2` version) is
not adopted. The byte-level layout is compatible with the source's layout
for `credit_flag == 0`: both parse the same prefix, IDs, wallet, length,
receipt, flag byte and four `w_*` fields at the same offsets. The target and
source differ only in behavior for `credit_flag == 1`: the source parses
four legacy credit-prefix fields and can create an account; the target
rejects the message with E24 and parses no further fields. No independently
verified byte-level incompatibility exists for `credit_flag == 0`.

**Current source status (implemented).** `withdraw` accepts only
`credit_flag == 0`; any non-zero value fails E24. It never parses credit-prefix
fields, accepts only receipt `kind == 1` (E24 otherwise), requires an existing
`AccountState`, and checks active holds from the canonical `FreezeState` PDA.
Historical regression coverage for kind 0 is not reachable in production.

**Target v1 behavior.** `pulsar-withdraw-v1` is preserved, including
`credit_flag`; only `credit_flag == 0` is accepted; non-zero values are
rejected deterministically with E24; no credit-prefix fields are parsed;
`withdraw` only decreases an existing `AccountState.available`; production
accepts only receipt `kind = 1` and rejects `kind = 0` with E24.

**Implementation requirements (Option B selected).** The implementation must:
(1) update the signed-message parser to require `credit_flag == 0` and reject
any non-zero value with E24; (2) never parse credit-prefix fields; (3) update
signers and any relayer to sign `credit_flag == 0` with no credit-prefix
fields; (4) reject `kind = 0` with E24 in production builds; (5) keep replay
protection (`Claim` PDA, `prev_seq`/`new_seq`) and authorization (2-of-3
detached Ed25519) unchanged.

**Signer, parser and relayer compatibility; deployment cutover.** Update
signers, receipt builders, parsers and relayers together before production
cutover. During the cutover window, no production parser may accept
`credit_flag == 1` and no production signer may produce it. Messages with
`credit_flag == 0` use identical byte offsets in the source and the target,
so an in-flight `credit_flag == 0` message remains parseable after the parser
upgrade. Messages with `credit_flag == 1`, and any `kind = 0` receipt, are
rejected deterministically with E24 after cutover. Rehearse the cutover with
test vectors from the byte table above, confirm no active signer or relayer
emits a non-zero flag, and record the cutover evidence before enabling
production. No silent acceptance of a mixed layout is permitted.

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
- production `withdraw` accepts only `kind == 1` (balance withdrawal).
  `kind == 0` (legacy match payout) is rejected with E24 in production
  builds before any claim, state write, `match_settlement` load or transfer.
  Historical regression coverage for kind 0 is isolated from production
  execution and does not make kind 0 a supported production path;
- **Historical reference only — match payout (legacy kind = 0; rejected E24 in production):** `result` is 0, 1 or 2; players are non-zero and distinct;
  `ruleset_hash` and `transcript_hash` are non-zero; `id` is non-zero. Win:
  exactly one payout, reason 1, payee is the winner (`player_a` or
  `player_b`). Draw: exactly two payouts, `player_a` first and `player_b`
  second, reason 2. No duplicate payee. The amount is `> 0` and
  `<= MAX_MATCH_PAYOUT`.
- **Historical reference only — legacy match settlement:** when
  `kind == 0` (rejected E24 in production), load or create the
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
  - account must exist and `prev_*` must equal the stored state (else E46/E17);
  - `new_seq > prev_seq`;
  - `amount == prev_balance - new_balance` with no underflow;
  - amount from the receipt is the same `amount`;
- account is not frozen (active hold check in 4.4);
- no pause check on the withdrawal;
- destination token account is the USDC associated token account of `wallet`;
  vault and token program are correct.

Order: production `withdraw` (`kind == 1`) creates the claim; writes state;
transfers USDC to the destination; emits `WithdrawEvent`. All steps are one
instruction and one transaction. A token failure, or any check failure, rolls
all of them back. Historical reference only (not reachable in production):
when `kind == 0`, the legacy path also creates or loads and verifies
`match_settlement` and updates `paid_bitmap`/`status`; those writes roll back
together with the claim and state on failure.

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
E19, E20, E21, E22, E30, E31, E45, E46 (account missing), E09, E10,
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

Accounts: payer/relayer signer (pays SOL rent/fees; any account), wallet
(not required to be a transaction signer), config, `epoch_head`, epoch
record (latest), account state (existing; required), claim PDA (read-only
existence check in steps D-E; created only in step I), freeze state PDA
`["freeze", wallet]` (read-only; optional), vault, vault authority,
destination USDC associated token account, SPL Token program, system program,
rent sysvar.

Data: `leaf_available u64`, `leaf_reserved u64`, `leaf_seq u64`,
`proof_len u8`, `siblings [32; proof_len]`, `side_bits u32`.

Checks (canonical order):

A. Validate epoch head and epoch record:
   - `config.exit_mode == true`;
   - the payer signs; the wallet does not need to sign (permissionless,
     sponsored Exit, D16); the destination is fixed to the wallet's
     canonical USDC associated token account;
   - head/epoch cross-check: `epoch.epoch == epoch_head.epoch`,
     `epoch.epoch > 0`, and epoch fields equal the head;
   - `leaf_count > 0`.
B. Verify the complete v3 Merkle proof:
   - compute `leaf = leaf_v3(wallet, leaf_available, leaf_reserved, leaf_seq,
     epoch.epoch, program_id, config.domain)` and verify the proof against
     `epoch.liability_root` with the sorted-leaf tree rules of Settlement 6.1;
     `proof_len <= 24`; proof encoding: siblings are in bottom-up order; bit `i`
     of `side_bits` is `0` when the current node is left and `1` when it is
     right; start with `current = leaf`, then for each sibling compute
     `node(current, sibling)` or `node(sibling, current)`; the final value must
     equal the epoch root; bits at or above `proof_len` must be zero; an odd
     promoted node adds no step;
   - checked: `leaf_available + leaf_reserved` does not overflow u64 and
     `total_liability = leaf_available + leaf_reserved` (E22 on overflow);
   - if `total_liability > 0` then `leaf_seq > 0` (else E08).
C. Require an existing AccountState; otherwise E46:
   - account exists (else E46);
   - account is owned by the program, `version == 2`, and `wallet == w`
     (else E01/E02/E03/E67);
   - no active hold in the FreezeState PDA `["freeze", wallet]` (else
     E45); an absent FreezeState means no hold; exit never creates or
     writes FreezeState or AccountState.
D. Derive the Claim PDA `["claim", 2, epoch, wallet]` using the head epoch.
   For Emergency Exit the Claim mapping is: kind = 2, id = epoch,
   payee = wallet.
E. Check Claim existence before payout computation:
   - if the Claim PDA already exists, return E30 (`ClaimAlreadyUsed`)
     deterministically before any payout computation. Only after confirming
     it is unused may payout computation continue.
   - Claim creation and the USDC payout are atomic; a failed payout leaves
     no permanently consumed Claim PDA. A wallet has at most one successful
     Emergency Exit claim per epoch; two different liability leaves for the
     same wallet in the same epoch resolve to the same Claim PDA.
F. Load AccountState:
   - load state `S = (state.seq, state.available, state.reserved)`.
G. Compute payout using Option C:
   - `leaf_seq > S.seq`: reject (`LeafStateMismatch` / E40). No payout, no
     state write, no transfer.
   - `leaf_seq == S.seq`: require `leaf_available == S.available` AND
     `leaf_reserved == S.reserved` (else E40); payout = `leaf_available`;
     new = `(S.seq, 0, S.reserved)`.
   - `leaf_seq < S.seq`: payout = `S.available`; new = `(S.seq, 0,
     S.reserved)`.
H. Validate payout > 0; otherwise E41:
   - reject `payout == 0` (E41); reject an equal-seq mismatch in available or
     reserved (E40).
I. Create Claim, update AccountState and transfer USDC atomically:
   - create the Claim PDA `["claim", 2, epoch, wallet]`; write AccountState
     to `(S.seq, 0, S.reserved)`; transfer the payout; emit `ExitEvent`.
   - destination is the USDC associated token account of wallet.

Anchor account constraints or initialization semantics must not preempt the
explicitly specified E30 behavior; the Claim existence check in step E runs
before any payout computation.

Account validation and creation timing (normative for the implementation):

- `AccountState` is received as an existing account, not as an `init` or
  `init_if_needed` account. A missing account must surface as E46 before any
  check that could create it; an Anchor constraint that auto-creates the
  account is forbidden for this instruction.
- Before step C, the implementation must verify the `AccountState` PDA seeds,
  program ownership, `version == 2`, and `wallet == w`. Deserialization
  failure or a version mismatch is E01/E02/E03/E67 as applicable, not a
  silent default.
- The `Claim` PDA is not created until step I. Steps D and E must treat it as
  a read-only existence check: if it already exists, return E30; if it does
  not exist, no account is created yet. An `init` on the Claim before step I
  is forbidden, because it would consume the claim on a later failure.
- `vault`, `vault_authority`, `epoch_head`, the epoch record and the
  destination token account are validated (owner, mint, PDA) before any
  transfer; a token or PDA failure aborts the whole instruction.
- All of steps A–H are checks only; no account is written and no claim is
  created until step I. If any check in A–H fails, the transaction reverts
  with no state, claim or transfer.
- Framework note (D14 normalized): the logical order above is normative.
  Anchor remains the recommended framework, but its default constraint
  ordering must not be relied on for error precedence. Manual account
  validation with `UncheckedAccount` is required where needed to guarantee
  E46 before E30 and atomicity in step I; ownership, PDA seeds, signer,
  account data/version and token accounts are validated explicitly. A
  framework that cannot express this order is not acceptable for `exit`.
  Transaction-size and proof-depth measurement remains an explicit verification
  requirement (14.2.8).

Claim account lifecycle (normative):

- Missing Claim (PDA does not exist): step E passes; no account is created
  in steps A-H. Creation happens only in step I, together with the
  AccountState write and the USDC transfer. A later failure in I reverts
  the creation.
- Existing valid Claim (PDA exists with matching seeds and stored fields
  kind=2, id=head epoch, payee=wallet): step E returns E30
  (`ClaimAlreadyUsed`) before any payout computation. No second payout.
- Wrong-owner Claim (PDA derived from the correct seeds but owned by another
  program, or `payee` != wallet, or `kind`/`id` mismatch): treated as
  invalid; the instruction fails (E31 / ownership error) rather than as a
  usable or missing claim. It is not silently overwritten.
- Invalid discriminator or malformed Claim data: deserialization or
  discriminator failure fails the instruction (E01/E31) before payout
  computation; it is not treated as a missing claim and does not trigger
  creation.
- The Claim PDA is never auto-initialized before step I. Anchor `init` or
  `init_if_needed` on the Claim before step I is forbidden, because it would
  consume the claim on a later failure. Steps D-E are read-only existence
  checks only.
- Atomicity: Claim creation, AccountState write and USDC transfer occur in
  step I in one transaction. If any part fails, all revert; no partially
  consumed Claim remains.

Order (step I only, after steps A-H): create the Claim PDA; write
AccountState to `(S.seq, 0, S.reserved)` (reserved preserved); transfer the
payout; emit `ExitEvent { wallet, epoch, leaf, payout, ... }`.

The exit claim remains valid only for the latest epoch. A later epoch makes
the old proof fail `epoch == head.epoch` even if its leaf was never spent. If
the account state is newer than the leaf, the stale leaf pays only the state
available. The claim PDA still prevents a second claim for the same leaf.

`seq` does not increase on exit in either remaining branch. This is the one
exception to "seq increases on every applied change". Settlement 8.6's
explicit exit rule is followed. See Section 14.

**Permissionless and sponsored (D16).** Any payer signer may submit `exit`;
the wallet does not sign and does not need SOL. A service relayer may sponsor
the SOL fee, or any third party may pay its own. The payer cannot redirect
funds or change the destination, which is fixed to the wallet's canonical
USDC associated token account. Replay protection is the exit Claim PDA;
abuse is bounded by exit-mode gating, leaf/epoch checks and relayer rate/SOL
budgets. Exact relayer protocol and budget parameters are implementation
details requiring tests.

**D17/B10 reserved funds.** Exit preserves `state.reserved`. If an open
Match cannot be settled because the settlement service is unavailable, those
reserved funds stay reserved. Resolution follows Settlement 8.6 (D17/B10:
OPEN, Mainnet blocker): permissionless `settle_match` with a valid receipt,
or a separately proven cancellation path; no automatic refund; no second
payout. This does not block Exit for `available` funds.

No pause check. No receipt. No signer threshold. No wallet signature. No SOL
requirement for the user. No server.

Errors: E42, E04, E34, E33, E38, E37, E39, E40, E41, E30, E31, E45, E46,
E02, E09, E10, E11, E12, E66, E22, E08.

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

Accounts: applicant signer(s), guardian (R5 route only), config, wallet
(read-only pubkey), freeze state PDA `["freeze", wallet]` (created on first
hold; updated later), freeze evidence PDA `["freeze_evidence", wallet,
evidence_hash]` (created), payer signer, system program, rent sysvar. No
AccountState account is created or written by `freeze`.

Data: `reason_code u8`, `evidence_hash [32]`, `duration_secs u64`,
`dispute_id [32]`, `r5_market u16`, `basis_doc_hash [32]`, `order_end_ts i64`.

Common checks:

- `evidence_hash` is non-zero and its PDA for `(wallet, evidence_hash)` is
  empty. Reuse fails. Create the evidence PDA.
- The FreezeState PDA `["freeze", wallet]` is created if absent and updated if
  present. `freeze` never creates or writes `AccountState`; a hold can cover
  a wallet before its first deposit. The wallet is a raw 32-byte key and needs
  no existing AccountState.
- Applicant role: an active signer for R1–R4; an active signer or the guardian
  for R5.

**R1–R4 (`reason_code` 1–4):**

- `duration_secs` is 1..259,200 (72 hours).
- R5 fields are zero: `r5_market == 0`, `basis_doc_hash` zero,
  `order_end_ts == 0`.
- Reject if an R5 hold is active.
- Reject if a risk hold is active.
- First risk freeze (`risk_freeze_count == 0`):
  - exactly one active signer;
  - `dispute_id` is zero.
- Renewal (`risk_freeze_count > 0`):
  - the previous risk hold has expired (`now_ts >= last_freeze_end_ts`);
  - `dispute_id` is non-zero and its Dispute PDA exists for this wallet with
    `status = open`;
  - exactly two signers from one active set, and at least one is not
    `last_risk_freeze_by`;
  - the dispute's wallet is this wallet.

  The previous-applicant clause is literal: with two distinct signers from
  one active set, at least one key always differs from any single
  `last_risk_freeze_by` value. The clause therefore adds no restriction
  beyond distinctness. It is kept as written so the approved rule is not
  strengthened or weakened.
- Normalize the window: if `risk_window_start_ts == 0` or
  `now_ts >= risk_window_start_ts + RISK_WINDOW_SECS` (2,592,000 seconds),
  set window start to `now_ts` and total to 0.
- Require `risk_total_secs + duration_secs <= RISK_MAX_TOTAL_SECS` (518,400
  seconds) with checked arithmetic (E22/E52).
- Set in FreezeState:
  - `risk_total_secs += duration_secs`, `risk_freeze_count += 1`;
  - `last_risk_freeze_by = first applicant`, `last_freeze_end_ts = now_ts +
    duration_secs` (checked);
  - `freeze_kind = 1`, `reason_code`, `evidence_hash`, `frozen_by = first
    applicant`, `applied_slot`, `applied_at_ts = now_ts`, `frozen_until_ts =
    now_ts + duration_secs` (checked);
  - `dispute_id` (zero for first, the open dispute for renewal);
  - R5 fields zero.

**R5 (`reason_code == 5`):**

- one applicant: an active signer or the guardian;
- `duration_secs == 0`, `dispute_id` zero;
- `r5_market` is non-zero, `basis_doc_hash` non-zero;
- `order_end_ts == 0` or `order_end_ts > now_ts`;
- if an R5 hold is active:
  - the new end cannot shorten it: if old end is 0, new end must be 0; if old
    end is finite, new end is 0 or `>= old end`;
  - new evidence is required (already enforced by the evidence PDA);
- if a risk hold is active, it ends now:
  - normalize the risk window;
  - if `now_ts < frozen_until_ts`, subtract
    `min(frozen_until_ts - now_ts, risk_total_secs)` from `risk_total_secs`;
  - set `last_freeze_end_ts = now_ts`; keep `last_risk_freeze_by` and count;
- set in FreezeState:
  - `freeze_kind = 2`, `reason_code = 5`, `evidence_hash`,
    `frozen_by = applicant`, `applied_slot`, `applied_at_ts = now_ts`;
  - `frozen_until_ts = 0`, `order_end_ts = order_end_ts`,
    `basis_doc_hash`, `r5_market`;
  - risk counters unchanged except the early-end deduction above.

R5 time is excluded from the 30-day window and the 144-hour cap.

Emits `FreezeEvent`.

Errors: E01, E02, E03, E47, E48, E49, E50, E51, E52, E53, E54, E55, E04,
E05, E08, E60, E61, E22, E66.

**Freeze renewal error precedence**

For R1–R4 renewal, validation occurs in this order. Where multiple
invalid conditions overlap, the first applicable condition in this order
determines the returned error:

A. Common instruction and account validation.
B. Common reason, evidence, and duration validation.
C. R-specific parameter validation.
D. Renewal:
   1. Validate the previous freeze state and expiry (`RiskRenewalBlocked`, E51).
   2. Validate dispute account identity and wallet binding. A missing account,
      wrong owner, invalid discriminator, wrong PDA or bump, wrong wallet or
      dispute-ID binding, or a status outside {1, 2} returns `DisputeInvalid`
      (E60). An unsupported dispute layout version returns `BadVersion` (E01).
   3. Validate that the dispute is OPEN (`DisputeNotOpen`, E61).
   4. Validate renewal signer-set policy (`RiskRenewalBlocked`, E51).
   5. Validate the renewal applicant rule (`RiskRenewalBlocked`, E51).
   6. Validate rolling-window and cumulative risk limits (`RiskCapExceeded`, E52).
   7. Perform checked state calculations and writes (`MathOverflow`, E22).

E51 is renewal-policy specific. It must not replace E60 for a structurally
invalid dispute account, and it must not replace E61 for a structurally valid
dispute that is not OPEN. E01 `BadVersion` is used for an unsupported dispute
layout version in both `freeze` renewal and `close_dispute`.

### 7.10 Release instructions

**`release_risk`**

Accounts: signer, config, freeze state PDA `["freeze", wallet]`. Data:
`reason_hash [32]`.

- FreezeState must have `freeze_kind == 1`.
- Signer must be an active signer.
- If the hold is still active and signer == `frozen_by`, `reason_hash` must
  be non-zero. Any other active signer may release with a zero hash.
- If the hold is active (`now_ts < frozen_until_ts`): normalize window;
  subtract `min(frozen_until_ts - now_ts, risk_total_secs)` from
  `risk_total_secs`; set `last_freeze_end_ts = now_ts`.
- If the hold already expired, no time change.
- Clear the active freeze fields; keep risk counters, `risk_freeze_count`,
  `last_risk_freeze_by` and `dispute_id`.
- Emits `ReleaseEvent`.

Errors: E58, E59, E04.

**`release_r5_auto`**

Accounts: payer signer, config, freeze state PDA `["freeze", wallet]`. No data.

- `freeze_kind == 2`, `order_end_ts != 0`, `now_ts >= order_end_ts`.
- Permissionless. Clears R5 freeze fields. Does not change risk counters or
  `dispute_id`.
- Emits `ReleaseEvent`.
- Payouts already treat an expired R5 hold as inactive without this call.

Errors: E58.

**`release_r5_document`**

Accounts: first signer, second signer, legal reviewer signer, payer signer,
config, freeze state PDA `["freeze", wallet]`. Data: `lift_doc_hash [32]`.

- `freeze_kind == 2` and the R5 hold is active.
- Two signers from one active set; at least one is not `frozen_by`.
- Legal reviewer signer equals `config.legal_reviewer` OR
  `config.legal_reviewer_backup`. Both keys are distinct roles outside the
  signer set, admin set and guardian and have the same required authorization:
  two signers (one non-applicant) plus the reviewer key. The backup key is a
  pre-authorized replacement, not a single-signer bypass. There is no
  single-signer fallback; changes to either key use the admin timelock (action
  type 4). Holder, organizational separation, custody and availability of both
  keys remain a pre-Mainnet dependency (OPEN).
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

Errors: E03, E60, E22, E66.

**`close_dispute`**

Accounts: wallet signer, dispute PDA mutable. No data.

- Wallet must equal the dispute wallet; status must be open.
- Sets `status = closed`, `closed_at = now_ts`. Cannot reopen the same ID.
- Emits `DisputeClosed`.

Errors: E01, E60, E61, E04.

### 7.12 Pause, unpause and admin

**`pause`**

Accounts: caller/role signer(s), config. No data.

- Guardian, or three current admin signers.
- Sets `paused = true`. Idempotent.
- Blocks `deposit` and `reserve_match` only. Does not block `settle_match`,
  `withdraw`, `exit`, `anchor_epoch`, `open_exit_mode`, freeze,
  release or admin. There is no v1 `credit` instruction.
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
| 4 Set legal reviewer | new Pubkey, role bit (0 primary, 1 backup) | Non-zero; disjoint from roles and from the other reviewer key; both keys have the same R5 lift power; uses the admin timelock; no single-signer fallback |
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
  token transfer fails. For `exit`, any payer may submit and pay SOL; the
  destination stays the wallet's canonical ATA, so a relayer cannot redirect
  funds (D16).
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
4. verify both `AccountState` PDAs, ownership, version, wallet, signed
   previous state and `reserved >= stake` (freeze does not block settlement);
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

`withdraw` (balance withdrawal; production rejects legacy kind 0 with E24)
uses:

1. check signatures, roles, state, FreezeState, claim, receipt and, for
   historical regression only (kind 0, not reachable in production),
   `match_settlement`;
2. create claim and write state; historical regression only also creates or
   verifies `match_settlement`;
3. call the token transfer;
4. emit the event.

If step 3 fails, steps 2 and 4 roll back. Claim and account PDAs do not
remain. Rent paid by the payer returns. An implementation must not catch a CPI
error and continue.

Multiple instructions in one transaction are all-or-nothing. A transaction
that carries two `withdraw` instructions reverts both if the second fails.
There is no credit prefix in v1.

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
| I4 | `seq` never decreases. Every non-exit transition that applies a change has `new_seq > prev_seq`. `deposit` increments `seq` exactly once. Exit writes `state.seq` (unchanged) and `available = 0`. |
| I5 | A claim PDA is created once and never closed. A second payout for the same `(kind, id, payee)` fails. |
| I6 | `exit` accepts only the root at `epoch_head.epoch`. An older epoch root is rejected. |
| I7 | Exit follows the 8.6 payout rule: `leaf_seq > state.seq` rejects (E40); `leaf_seq == state.seq` requires equal available and reserved (else E40) and pays leaf available; `leaf_seq < state.seq` pays current state available and preserves current state reserved. Absent AccountState is rejected (no Emergency Exit in v1). Payout 0 fails (E41). |
| I8 | `Paid(w) + state.available(w) + state.reserved(w) = C(w)` holds after every transition, where `C(w)` is the net committed liability for `w` (deposits plus net match results: a win credits the net win, a loss debits the stake, a draw nets to zero). `C(w)` is computed from the append-only ledger event history (on-chain deposit events and canonical `settle_match` match-result events); `T(w) = state.available(w) + state.reserved(w)` is the on-chain held liability. `C(w)` is the current committed liability, not a maximum historical balance: it rises on deposit and on a net win, falls on a net loss, and is unchanged by `reserve_match`, `withdraw` and `exit`. `credit` is not a v1 transition and does not appear in this invariant. Global equations: (1) `VaultBalance = sum_w (available(w)+reserved(w)) + FeeLiability` (I2); (2) `VaultBalance + sum_w Paid(w) = sum_w C(w) + FeeLiability`. External inflows (`deposit`), external outflows (`withdraw`, `exit`), internal transfers (`settle_match`, `reserve_match`) and fee accrual are distinguished in Settlement 8.6. No payout transition decreases `Paid(w) + state.available(w) + state.reserved(w)` for `w`, and no transition increases `Paid(w)` without a matching decrease in held liability. These equations are target v1 proof obligations, not claims already proven on-chain; they require adversarial state-machine testing. |
| I9 | Epoch records are append-only. `epoch = prev_epoch + 1`; `prev_root` chains to the prior root. The head moves only with a new epoch. |
| I10 | Two distinct signers from one active 2-of-3 set authorize anchor, withdraw and settle_match. Three distinct current admins authorize admin actions. No role key appears in another role. There is no v1 `credit` instruction. |
| I11 | Only R1–R5 freezes exist. R1–R4 time is bounded to 72 hours per hold and 144 hours per 30-day window. R5 is bounded by its order end or a lift document. Freeze moves no money. |
| I12 | A freeze or release never changes `seq` or `balance` and never creates or writes `AccountState`; the hold is in FreezeState `["freeze", wallet]`. A freeze blocks only outgoing payouts (`withdraw` and `exit`) from one account. It does not block deposit, `reserve_match`, `settle_match`, `anchor_epoch` or admin recovery; settlement continues if a participant is frozen. There is no v1 `credit` instruction. |
| I13 | Pause blocks `deposit` and `reserve_match` only. It never blocks `settle_match`, `withdraw`, `exit`, anchor, freeze, release or admin. There is no v1 `credit` instruction. |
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

**Scope of the accounting proof (R13).** Invariant I8 (and the global
equations it restates) is proven for the **target v1 transition model** only:
`deposit`, `reserve_match`, `settle_match`, `withdraw`, `exit`, and
`freeze`/`release`. It does not cover the source's legacy paths: the credit
prefix inside `withdraw` (`credit_flag == 1`) and legacy
`withdraw(kind = 0)` match payouts. Both are disabled/removed from
production v1 (`credit_flag == 1` rejected with E24; kind 0 rejected with
E24; Option B selected; Solana 14.2.13). Historical regression coverage is
isolated from production execution. Neither legacy path is part of the v1
accounting proof; if a historical path were ever re-enabled, it would need
its own proof and a new policy decision. The future credit funding source
(open item 14.2.12) is undefined and is not part of v1. `C(w)` is the
current committed liability, not a maximum historical balance.

Solvency (`total_liabilities <= vault balance`) is not an on-chain invariant
of this program. It is checked from public data at each anchor under
Settlement 6.5. The program does not sum account states and does not hold the
off-chain ledger.

## 11. Errors

The program maps the names below in order to custom error values starting at
6000. The symbolic name is the audit identifier.

| Code | Name | Condition |
|---|---|---|
| E01 | INVALID_VERSION | A loaded account's `version` does not equal the version required for that account type (`Config` 2, `AccountState` 2, `EpochHead`/`EpochRecord`/`Claim`/`MatchEscrow`/`FeeLiability`/legacy `MatchSettlement` 1; target 1 for `FreezeState`/`FreezeEvidence`/`Dispute`). It is not a comparison against one global value. |
| E02 | INVALID_OWNER | Account owner is not the program or the expected token/system owner |
| E03 | INVALID_PDA | Passed account does not match its seeds or stored bump |
| E04 | UNAUTHORIZED | Required signer is absent, not a signer, or not in the required role |
| E05 | SIGNER_THRESHOLD | Fewer than the required valid signers, duplicate signer keys, mixed active sets, or signers from an expired set. For `freeze` renewal, signer-policy failures use E51 as defined below |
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
| E19 | BALANCE_DECREASE | Legacy credit prefix (removed in v1): `new_balance < prev_balance`. Applies only to the removed credit prefix; not a v1 transition. |
| E20 | WITHDRAW_AMOUNT_MISMATCH | `new_balance != prev_balance - amount` |
| E21 | INSUFFICIENT_BALANCE | Withdrawal amount is greater than `prev_balance` |
| E22 | MATH_OVERFLOW | Checked addition, subtraction or conversion overflows |
| E23 | RECEIPT_VERSION | Receipt version is not 1 |
| E24 | RECEIPT_KIND | Receipt kind does not match the instruction; production `withdraw` accepts only kind 1 and rejects kind 0 (legacy match payout) with E24; `withdraw` signed-message `credit_flag != 0` is also rejected with E24 (no credit-prefix fields parsed); `settle_match` is the only canonical match settlement path and requires kind 0 |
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
| E40 | LEAF_STATE_MISMATCH | `leaf_seq > state.seq`; or `leaf_seq == state.seq` but `leaf_available != state.available` or `leaf_reserved != state.reserved` |
| E41 | PAYOUT_ZERO | Computed exit payout is zero |
| E42 | EXIT_MODE_INACTIVE | `exit` requires exit mode and it is not active |
| E43 | EXIT_DELAY_NOT_MET | Mode 0 open before `closed_at + exit_delay_secs` |
| E44 | EXIT_ALREADY_OPEN | `open_exit_mode` when already open |
| E45 | ACCOUNT_FROZEN | Active hold in FreezeState for the wallet on a payout |
| E46 | ACCOUNT_NOT_FOUND | AccountState required but absent (exit, or `withdraw`) |
| E47 | FREEZE_CODE_INVALID | Reason code is not 1–5, or kind/code mismatch |
| E48 | EVIDENCE_INVALID | Evidence hash is zero, or its PDA already exists |
| E49 | FREEZE_ACTIVE | R1–R4 freeze while a risk hold is active, or active hold blocks a new risk hold |
| E50 | FREEZE_DURATION_INVALID | R1–R4 duration is zero or over 72 hours |
| E51 | RISK_RENEWAL_BLOCKED | Renewal-specific policy failure: the previous risk freeze has not expired; the renewal applicant rule fails; the renewal signer-set policy fails; or another explicitly defined renewal policy restriction. E51 must not replace E60 or E61 for a structurally invalid or closed dispute |
| E52 | RISK_CAP_EXCEEDED | `risk_total_secs + duration_secs > 144 hours` |
| E53 | LEGAL_HOLD_ACTIVE | R1–R4 freeze attempted while an R5 hold is active |
| E54 | R5_ORDER_INVALID | Market zero, basis document zero, or `order_end_ts` in the past |
| E55 | R5_CANNOT_SHORTEN | New R5 order end shortens an active R5 hold |
| E56 | R5_LIFT_SIGNERS | Fewer than two valid signers, mixed sets, or both signers are the R5 applicant |
| E57 | R5_LIFT_DOC_INVALID | Lift document zero/equal to basis document, or legal reviewer is not the configured primary or backup key |
| E58 | NO_MATCHING_HOLD | Release instruction has no hold of the expected kind, or the hold state does not meet that release rule |
| E59 | RELEASE_REASON_REQUIRED | The freezing signer releases an active hold without a non-zero reason hash |
| E60 | DISPUTE_INVALID | Dispute ID zero; dispute PDA already exists; wallet mismatch; missing dispute account; invalid dispute account identity; wrong owner; invalid discriminator; invalid status value; dispute PDA or wallet binding mismatch; or any structurally invalid dispute account. An unsupported dispute layout version uses E01 |
| E61 | DISPUTE_NOT_OPEN | Close, or renewal, uses a structurally valid dispute belonging to the correct wallet that is not OPEN when an OPEN dispute is required |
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
  settlement, payouts, exit, freeze, release or admin recovery.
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

## 12.1 Authority threat model and deployment controls

This subsection extends the Section 5.1 role list and the Section 12 control list.
It records the external and privileged authorities that can affect financial
execution, and the decisions that must be settled before any real-money
deployment. No production code or authority configuration is changed here.

### Solana program upgrade authority

- Power: replace the entire program code and account layout assumptions.
- On-chain enforcement: `initialize` requires the bootstrap authority to equal
  the current ProgramData upgrade authority. After initialization the program
  has no instruction that changes or checks the upgrade authority.
- Threat: a compromised upgrade authority can replace all logic, including
  accounting and payout rules, and can bypass every invariant in this spec.
- Control: the upgrade authority must be an on-chain multisig with a timelock
  (for example a standard multisig program). Membership, threshold and
  timelock duration are open items. The target program is intended to be
  immutable after audit.

### Token mint freeze authority

- Power: freeze any token account for the configured mint, including the
  program vault and every user destination account.
- Effect on vault availability: a frozen vault blocks `withdraw` and `exit`
  token transfers even though the program logic succeeds up to the CPI. A
  frozen destination blocks the same transfers. Deposits from a frozen source
  also fail.
- On-chain enforcement: none. The program does not check or record mint
  freeze authority.
- Control: before real money, either use a mint with no freeze authority, or
  place the freeze authority under the same governance that controls the
  program upgrade, with a documented freeze/unfreeze policy and monitoring.
  The mint must remain the configured mint; changing it requires reinitialization.

### Bootstrap authority

- Power: at initialization only, sets the domain, signer set, admin set,
  guardian, legal reviewers, timing parameters, vault and epoch head.
- On-chain enforcement: must equal the ProgramData upgrade authority at init;
  is added to the role set and must be pairwise disjoint from every other role.
- After init: no on-chain power. The bootstrap authority is not stored as a
  separate field; its only lasting effect is the initial role set.
- Threat: if initialization is front-run or performed with weak keys, the
  initial role set is compromised. Initialization must be performed by the
  intended upgrade authority before any other transaction.

### All privileged authorities that can affect financial execution

| Authority | Can affect funds? | Scope |
|---|---|---|
| Threshold signers (2 of 3) | Indirectly, via signed receipts and anchors | `anchor_epoch`, `settle_match`, `withdraw` kind 1; cannot move USDC without a valid receipt and state transition |
| Admins (3 of 5) | No direct fund movement | Pause/unpause, open exit mode, role rotation, timing changes; all timelocked |
| Guardian | No direct fund movement | Pause, open exit mode early, apply R5 freeze |
| Legal reviewer (primary or backup) | No direct fund movement | Sign R5 lift documents only |
| Program upgrade authority | Yes, by replacing program code | External multisig + timelock; not a program instruction |
| Token mint freeze authority | Yes, by freezing vault or destination accounts | External to the program; no on-chain record |
| Bootstrap authority | Yes, only at init, by choosing the initial role set | Equals upgrade authority at init; no later power |
| Relayer / fee payer | No | Pays SOL only; cannot redirect funds; destination is fixed |
| Player wallet | Yes, for its own funds | Deposit, own dispute open/close, own withdrawal signature, exit claim |

### Existing deployment and migration assumptions

- The program is initialized once by the bootstrap authority; reinitialization
  is rejected by the account existence checks.
- Roles are pairwise disjoint and distinct at init and at every rotation.
- The mint has 6 decimals and matches `config.mint` for the life of the
  deployment.
- The vault authority PDA is the only signer for vault transfers.
- `EpochHead` starts at epoch 0 with `EMPTY_ROOT`; the first anchor creates
  epoch 1.
- Exit mode is one-way in v1; no instruction closes it.
- The live liability aggregate is not activated; `verify_solvency` is not
  implemented. Option A (fresh zero initialization) is the only sound path
  for a new deployment. Options B and C require spec decisions and are not
  approved.
- `Config.fee_liabilities` is retained for layout compatibility and is not
  the live fee source; `FeeLiability.total` is live.
- Emergency Exit must remain available in any migration or upgrade path.

### Controls that must be decided before a real-money deployment

1. Upgrade authority multisig membership, threshold and timelock duration.
2. Token mint choice and freeze-authority policy (revoked or governed).
3. Bootstrap performer and the initial signer, admin, guardian and legal
   reviewer key set, with custody and recovery procedures.
4. Signer key custody, rotation schedule and overlap handling.
5. Whether the live aggregate is activated, and if so under which migration
   option (Option A recommended; B/C require spec decisions).
6. Independent adjudicator body, selection, funding and interface for
   disputed matches.
7. Operator reserve and insolvency handling policy.
8. R5 legal-hold runbook for the exit-mode case.
9. Monitoring and alerting for anchor freshness, solvency and admin actions.
10. Legal classification and licensing gate (SETTLEMENT-SPEC Section 13).

### T1. Normal withdrawal and emergency exit for one account

Setup: state `(s, b)`, latest root leaf `(s, b)`, exit mode active, withdrawal
receipt for `W <= b`.

Case A (withdraw first):
1. `withdraw` succeeds. State `(s+1, b-W)`. Withdrawal claim exists.
2. `exit` succeeds. If the latest leaf is still `(s, b)`, it is older and pays
   `state.available = b-W`. If the root advanced before exit to `(s+1, b-W)`, the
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
   `state.available = b-W`. If the root advanced before exit to `(s+1, b-W)`, the
   equal branch pays `b-W`.
3. Expect state `(s+1, 0)` and total paid `b` in both cases.
4. Repeat the old leaf exit. Expect E30 (claim exists). A later leaf with
   `seq = s+1` and old balance `b-W` fails E40 against state available 0; an
   older leaf with state available 0 fails E41.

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
8. Historical regression coverage (isolated, non-production builds only;
   production rejects kind 0 with E24): the historical `withdraw`
   match-payout path creates the legacy `match_settlement` record and
   per-payee Claim PDA and finishes with `paid_bitmap`/`status`. It is not
   the canonical settlement path and must not run in production builds.

The explicit on-chain economic enforcement applies: the contract checks
receipt structure, signer authorization and the Section 5.1 formulas; the two
threshold signers and the public verifier attest transcript and result
correctness.

### T4. One account frozen while other accounts withdraw

Setup: accounts A and B, both with balances and latest leaves. Also wallet C
with no AccountState.

1. Freeze A with a valid R1–R4 hold; assert AccountState A is unchanged
   (`seq` and balances) and the FreezeState PDA holds the hold. Freeze C
   (R5) succeeds, creates FreezeState C and does not create AccountState C.
2. A's `withdraw` and `exit` fail E45.
3. B's `withdraw` and `exit` succeed. B's state and claim are unaffected.
4. A's `deposit`, `reserve_match`, `settle_match`, `anchor_epoch`
   and `freeze` for other accounts are not blocked by A's hold. There is no v1
   `credit` transition.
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

`withdraw`/`exit` token-failure rollback: use a test token program or a
frozen destination token account to make the CPI fail after checks.

1. `withdraw` passes claim creation and state write, then the token transfer
   fails.
2. The transaction fails. Assert: claim PDA absent, account state unchanged,
   vault balance unchanged, no success event, payer rent unchanged.
3. (Historical) Credit prefix case is removed in v1: there is no credit prefix
   in `withdraw`; a failed transfer rolls back only the withdrawal state and
   claim.
4. `exit`: force the transfer to fail. Assert account state and claim are
   unchanged.
5. Separate transactions: a failed second instruction does not change a
   committed first instruction. A failed second attempt at a used claim fails
   E30; it does not undo the first payout.

Additional state-machine coverage required by AC-22: O1–O10 of Settlement
8.6, all orderings of `withdraw`, `exit`, `anchor_epoch`, `freeze`
and `deposit` on one wallet, plus the latest-root rejection (old epoch) and
R5 lift rules. (The historical `credit` + `withdraw` ordering is removed.)

Additional required coverage:

- Withdraw byte table (7.6): `credit_flag == 0` accepted; any non-zero
  flag rejected E24 with no credit-prefix parsing; message length
  `149 + receipt_len`; no trailing bytes; `kind = 0` rejected E24 in
  production builds.
- Exit permissionless submission (D16): any payer submits, wallet does not
  sign and needs no SOL, relayer cannot redirect the destination; D17/B10
  reserved funds remain reserved.
- Freeze record (4.6.1): pre-deposit R5 hold exists in FreezeState only;
  evidence hash single-use; Unix-seconds units and checked bounds;
  primary/backup reviewer lift both require two signers (one non-applicant)
  plus the reviewer key.
- Withdrawal-ID uniqueness (N12): duplicate-ID and cross-payee attempts fail
  under the ledger residual rule; the OPEN status of an on-chain registry is
  recorded.

## 14. Open items and consistency notes

### 14.1 Consistency notes

1. **Time fields (normalized).** Both specs use Unix seconds for all dated
   rules: freeze/order/risk timestamp fields end in `_ts` (`i64`) and
   durations end in `_secs` (`u64`). Slots are chain positions only. A legal
   order and a 72-hour limit map to wall time, not a variable-length slot.
2. **Exit and `seq`.** Settlement 8.6's exit table keeps `seq` at
   `state.seq` when it sets balance to 0. The earlier sentence
   "seq increases on every applied change" was clarified in Revision 3.1 to
   name exit as the one exception.
3. **R5 applicant.** Settlement 8.4 allowed one signer or the guardian to
   apply R5, but one sentence said no single signer can apply. Revision 3.1
   fixed the sentence: one signer or guardian applies; two signers plus the
   legal reviewer lift.
4. **Receipt signatures.** The signed message contains the receipt body and
   the state change. For `withdraw` it binds the withdraw transition only (no
   credit prefix in v1); for `settle_match` it binds both players' previous
   `(seq, available, reserved)` values under prefix `pulsar-settle-v1`. This
   satisfies the same two signers for both the receipt and the transition. A
   receipt-only detached signature is an open variant.
5. **Pause scope.** Pause blocks `deposit` and `reserve_match` only. It never blocks
  `settle_match`, `withdraw`, `exit`, anchor, freeze, release or
  admin recovery. Revision 3.2 (historical) removed pause from the credit prefix.
  Revision 3 locks the wider scope. The credit prefix is removed from v1
  (R12), so `credit` is no longer a v1 transition.
6. **Fee sweep.** Settlement 5.2 step 7 and 8.3 describe a multisig fee sweep.
   This v1 program has none. `FeeLiability` (Section 4.5.3) commits the
   accrued platform fee total on-chain through `settle_match`, but no sweep
   instruction consumes it. A safe sweep needs that committed total and a
   separate accounting audit. This is a gap before mainnet revenue operations.
7. **Receipt identity across one ID (N12).** For canonical match settlement,
   `MatchEscrow` binds `match_id`, `player_a`, `player_b` and `stake`
   on-chain, and its terminal `status = 1` blocks any second `settle_match`
   (E72). The legacy `withdraw` match-payout path is disabled in production
   v1 (E24) and its historical record (Section 4.5.1) is not used by
   canonical settlement. For balance withdrawals (`kind = 1`) the ID is
   random and there is no match record; Claim seeds are
   `["claim", 1, withdrawal_id, wallet]`, so a second valid receipt with the
   same ID and a different payee uses a different claim PDA. The PDA does not
   give global uniqueness independent of payee. The residual off-chain rule
   is that the ledger must issue at most one receipt per withdrawal ID across
   all payees, with independent reconciliation, duplicate-ID monitoring and
   dispute handling; an on-chain global registry remains OPEN (14.2.14).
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
9. **Legacy match-payout withdraw (disabled in production v1).** The source
   compiles the `kind = 0` branch in all builds. Production v1 disables/removes
   it; `settle_match` is the only canonical match settlement path. Historical
   records are preserved. The branch    is not the canonical settlement path and is
   not used by the new settlement flow.

10. **Reserved funds during Exit (D17/B10).** Exit preserves `state.reserved`.
    Settling an unresolved Match when the settlement service is unavailable
    remains OPEN and blocks Mainnet. Permissionless settlement with a valid
    receipt is preferred; cancellation needs independently verifiable proof;
    no automatic refund and no second payout. Exit for `available` funds is
    not blocked.

### 14.2 Open design and implementation items

1. **Framework (D14).** Anchor remains the recommended framework. Account
   fields, seeds and checks are normative. Manual account validation
   (`UncheckedAccount`) is required where needed to guarantee E46/E30
   precedence and atomicity in `exit`; do not rely on default Anchor
   constraint ordering for error precedence. Validate ownership, PDA seeds,
   signer, account data/version and token accounts explicitly (Section 7.7).
   Keep transaction-size and proof-depth measurement (item 8) as an explicit
   verification requirement. Instruction discriminators are not fixed here.
   Exact framework/relayer protocol details are implementation tests, not a
   reason to delay the core `exit` design.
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
9. R5 identifiers: v1 uses `r5_market: u16` and `order_end_ts` (Unix
   seconds). A 32-byte cryptographic order hash is future hardening requiring
   a version bump and migration (B19). The Legal Reviewer has a pre-authorized
   backup key with the same required authorization (two signers, one
   non-applicant, plus the reviewer key). Holder, organizational separation,
   custody and availability of both keys remain a pre-Mainnet dependency
   (OPEN). There is no single-signer fallback.
10. Insolvency handling and operator reserve.
11. Legal classification and licensing.
12. Credit funding source (future mechanism only): the v1 withdrawal protocol
    has no credit transition and `withdraw` never increases a balance. Any
    future credit mechanism requires a separately approved funding model,
    authorization, replay protection, and accounting proof before it can be
    added. Define the economic event that authorizes a credit, whether it
    introduces new external funds, allocates previously funded but unassigned
    funds, or transfers liability from another bucket, and the rule preventing
    duplication of an amount already credited by `settle_match` or by a prior
    credit. Whether a future credit mechanism changes `VaultBalance` or
    `FeeLiability` is part of the unresolved funding model; its effect on
    `C(w)` is conditional until this is settled.
13. Legacy `withdraw(kind=0)` production gating: **decided (R12 correction).**
    Disabled/removed from production v1. `settle_match` is the only canonical
    match settlement path. Historical records are preserved. The source compiles
    the legacy branch in all builds; production builds reject it with E24.
14. Withdrawal-ID global uniqueness (N12): the Claim seed
    `["claim", 1, withdrawal_id, wallet]` is payee-bound. The residual
    off-chain rule and controls are in 4.5; a versioned on-chain global
    registry is OPEN before implementation and Mainnet.
15. Reserved funds for an unresolved Match during Emergency Exit (D17/B10):
    OPEN Mainnet blocker. Exit preserves `state.reserved`; use permissionless
    `settle_match` with a valid receipt or a separately proven cancellation
    path; no auto-refund; no second payout. This does not block Exit for
    `available` funds.
16. Sponsored permissionless Exit relayer protocol, rate/SOL budgets and
    availability parameters (D16): implementation details requiring tests
    (Section 7.7); not a blocker to the core Exit design.
17. IDL and client consistency: the generated IDL must match the account
    layouts, instruction set, seeds and error codes in this document and
    Settlement 8.6. The existing untracked `target/idl/pulsar_settlement.json`
    is stale (only Config and EpochHead, no AccountState/Claim/exit, old
    errors) and must be regenerated as implementation work, not in this
    documentation phase.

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
