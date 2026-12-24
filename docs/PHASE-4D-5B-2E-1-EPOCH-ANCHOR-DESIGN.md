# Phase 4D-5B-2E-1 — Epoch Anchoring Architecture & Implementation Plan

## 1. Executive summary

This document is a design-only artifact. It specifies the complete, implementation-ready
architecture for Epoch Anchoring: initial `EpochHead` creation during `initialize`,
immutable `EpochRecord` creation, the canonical `anchor_epoch` instruction, atomic
advancement of `EpochHead`, and the required adversarial test coverage.

No Rust source, TypeScript tests, configuration, account layouts, PDA seeds, economic
rules, signer thresholds or timing constants are changed by this document. The only
deliverable is this file.

Key locked facts carried forward from the authoritative specifications:

- Financial signer threshold: **2 of 3** distinct signers from one active 3-key set.
- Administrative threshold: **3 of 5** admins (separate domain, unchanged).
- `anchor_epoch` is **not** blocked by pause, exit mode, freeze or admin actions.
- Epoch numbers are strictly consecutive: `epoch == epoch_head.epoch + 1`.
- `EpochRecord` is append-only and never modified or closed.
- `EpochHead` is the sole pointer to the latest epoch and has no admin setter.
- The contract verifies authorization, sequence, linkage and structure only. It does
  not prove leaf-set completeness, correct Merkle construction, correct sum of leaf
  balances, solvency, or off-chain event-log reconstruction. Those remain public-verifier
  and operational obligations.

Verdict: **ACCEPT WITH EXPLICIT LIMITATIONS** (see Section 15).

Remediation (Phase 4D-5B-2E-1R): prefunded-PDA denial-of-service vulnerability
addressed in Section 8.1; `lamports == 0` gate removed in favor of a prefund-safe
creation routine; EpochHead `init` confirmed prefund-safe under the locked Anchor 0.31.3 (Cargo.toml constraint 0.31.1).

## 2. Verified branch and starting HEAD

- Repository: `starliTrade/PULSAR-DUEL`.
- Worktree: `verify-worktree`.
- Branch: `verify/phase-4d-4-audit` (verified; not switched).
- Original design phase starting HEAD: `efd78418fb68b58a73b5cc90bd8a07dd34083bfc` (verified).
- Prefunded-PDA remediation phase starting HEAD: `27d075212f81dcb5efc8401990a9a657ba72a52e` (verified).
- Current document revision HEAD before this task: `1c4df81bafb518deb1e6ad6aa5cc5bf24348081e` (verified).
- Working tree before this task: clean tracked tree; only untracked build artifacts
  (`.anchor/`, `target/`, `test-ledger/`). No tracked file changes.
- No source code, tests, configuration or generated files were modified by this task.

## 3. Source files and functions inspected

- `programs/pulsar_settlement/src/lib.rs`
  - `initialize` (bootstrap authority, Config creation, role checks, vault creation).
  - `withdraw` (detached Ed25519 authorization, `parse_ed25519`, active signer set check,
    message parsing, claim/state writes, token transfer).
  - `deposit`, `reserve_match`, `settle_match` (account creation, checked arithmetic,
    PDA validation, atomic effects).
  - `pause`, `unpause` (role-based admin authorization, remaining accounts).
  - Helper functions: `parse_ed25519`, `create_pda`, `write_account`, `parse_receipt`,
    `compute_payouts_hash`.
  - Account structs: `Config`, `AccountState`, `Claim`, `MatchSettlement`,
    `MatchEscrow`, `FeeLiability`, and all event structs.
  - Error enum `ErrorCode`.
- `tests/contract/pulsar_settlement.ts` (test patterns, PDA assertions, authorization
  matrix, atomicity rollback tests).
- `tests/contract/initialize_security.ts` (initialization security matrix).
- `.github/workflows/contract-integration.yml` (CI build/test flow, SBF build,
  validator startup, two test passes).
- `docs/SETTLEMENT-SPEC.md` (Sections 6, 7, 8, 8.6, 9, 10, 11).
- `docs/SOLANA-CONTRACT-SPEC.md` (Sections 2.4, 3, 4.2, 4.3, 4.8, 5, 6, 7.1, 7.2,
  7.4, 9, 10, 11, 13, 14).
- `docs/PHASE-4D-5B-2D-PRECHECK-REPORT.md`.
- `docs/PHASE-4D-5B-2B-R2-VERIFICATION-REPORT.md`.
- `docs/PHASE-4D-5B-2C-PAUSE-UNPAUSE-REPORT.md`.

Reusable helpers identified:

- `parse_ed25519` — parses one Ed25519 precompile instruction; rejects cross-instruction
  offsets (`sig_ix/pk_ix/msg_ix != 0xffff`), bounds-checks offsets, enforces one shared
  message, returns `(message, pubkeys)`. Reusable for `anchor_epoch` unchanged.
- `create_pda` — system `create_account` via `invoke_signed` with PDA seeds; pays rent
  from payer; reusable for the new epoch record and for `EpochHead` (via Anchor `init`).
- `write_account` — writes 8-byte discriminator + serialized struct into an account's
  data buffer; reusable for the new epoch record.
- Checked-arithmetic patterns and `require!`/`require_keys_eq!` validation patterns.
- Active-signer-set check pattern (current set OR previous set during overlap, mixed sets
  rejected) used in `withdraw` and `settle_match`.

Unsafe assumptions identified (must not be carried into implementation):

- There is **no** `EpochHead` or `EpochRecord` account, struct, event or instruction in
  the current source. Epoch anchoring is entirely unimplemented. Any design must add them.
- `EpochHead` is **not** created by the current `initialize`. The `Initialize` account
  struct has no `epoch_head` account. This is the primary gap.
- The Contract Spec Section 7.4 says `anchor_epoch` creates the epoch record and updates
  the head "in the same instruction", but the source has no such instruction.
- `EMPTY_ROOT` constant is not defined in source (only in spec/docs). Must be added as
  `pub const EMPTY_ROOT: [u8; 32] = ...` computed as `SHA-256("pulsar-empty-v1")`, or
  computed at compile time. Implementation must define it.
- `MAX_LEAVES = 2^24` is documented but not defined as a constant in source. Must be added.
- `EpochHead`/`EpochRecord` version must be 1 (per Contract Spec 2.5 and 4.2/4.3).
- `event_log_head` initial value is zero bytes `[0u8; 32]` per Contract Spec 7.2
  ("zero event head"). Do not use a hash of empty data.
- The source `AccountState::SIZE` is 282 in code but the doc says 312/320; the doc's
  numbers reflect a later revision. Do not reconcile here; epoch anchoring does not touch
  `AccountState`.
- `Config` has extra fields beyond the Contract Spec table (`previous_signer_set_version`,
  `governance_version`, `proposal_nonce`, `pending_admin_action_type`,
  `pending_admin_expiry_ts`, `fee_liabilities`, `r5_market` as u16). These are existing;
  do not change Config. `anchor_epoch` reads `config.domain`, `config.signers`,
  `config.previous_signers`, `config.previous_valid_until_ts` only.

## 4. Current implementation gaps

1. No `EpochHead` account struct, PDA, or creation in `initialize`.
2. No `EpochRecord` account struct or PDA handling.
3. No `anchor_epoch` instruction, account context, or signed-message parser.
4. No `EpochAnchored` event.
5. No `EMPTY_ROOT` or `MAX_LEAVES` constants in source.
6. No adversarial tests for epoch anchoring (none exist to claim as passing).

These gaps are the target of the future implementation phase. This document does not
close them.

## 5. Exact proposed account structures and sizes

### 5.1 EpochHead

PDA seeds: `[b"epoch_head"]` (single seed, no additional data). Owner: program.
Created by: `initialize`. Never closed.

| Field | Type | Bytes | Notes |
|---|---|---|---|
| `version` | u8 | 1 | 1 |
| `bump` | u8 | 1 | canonical bump |
| `epoch` | u64 | 8 | 0 only before first anchor |
| `liability_root` | [u8; 32] | 32 | latest valid root |
| `leaf_count` | u64 | 8 | leaves in that root |
| `total_liabilities` | u64 | 8 | sum of leaf balances, micro-USDC |
| `event_log_head` | [u8; 32] | 32 | ledger event-log head at that epoch |
| `closed_at` | i64 | 8 | Unix seconds of anchor (or init for epoch 0) |
| `slot` | u64 | 8 | Solana slot of anchor (or init) |

- Data size: `1 + 1 + 8 + 32 + 8 + 8 + 32 + 8 + 8 = 106` bytes.
- Discriminator-inclusive allocation: `8 + 106 = 114` bytes.
- `EpochHead::SIZE` constant to add: `106`.
- Rent: rent-exempt minimum via `Rent::get().minimum_balance(114)` at runtime
  (consistent with `create_pda`). No hardcoded lamport amount.
- Initialization constraints: created in `initialize` with Anchor `init`,
  `payer = payer`, `space = 8 + EpochHead::SIZE`, `seeds = [b"epoch_head"]`, `bump`.
  Reinitialization is rejected by Anchor's `init` (account already exists).
  `epoch_head` must be added to the `Initialize` accounts struct; all other
  initialize accounts and checks remain unchanged.

Initial state (set in `initialize` body):

- `version = 1`
- `bump = ctx.bumps.epoch_head`
- `epoch = 0`
- `liability_root = EMPTY_ROOT`
- `leaf_count = 0`
- `total_liabilities = 0`
- `event_log_head = [0u8; 32]` (zero event head, per Contract Spec 7.2)
- `closed_at = now_ts` (Clock::unix_timestamp at init)
- `slot = now_slot` (Clock::slot at init)

Config v2 fields and allocation are not modified.

### 5.2 EpochRecord

PDA seeds: `[b"epoch", epoch.to_le_bytes()]` (8 little-endian bytes for the u64).
Owner: program. Created only by `anchor_epoch`. Never modified or closed.

| Field | Type | Bytes | Notes |
|---|---|---|---|
| `version` | u8 | 1 | 1 |
| `bump` | u8 | 1 | canonical bump |
| `epoch` | u64 | 8 | starts at 1; must equal previous + 1 |
| `prev_epoch` | u64 | 8 | |
| `prev_root` | [u8; 32] | 32 | prior epoch root, or `EMPTY_ROOT` for epoch 1 |
| `liability_root` | [u8; 32] | 32 | |
| `leaf_count` | u64 | 8 | `<= 2^24` |
| `total_liabilities` | u64 | 8 | committed with the root |
| `event_log_head` | [u8; 32] | 32 | |
| `closed_at` | i64 | 8 | program clock at anchor |
| `slot` | u64 | 8 | program clock at anchor |

- Data size: `1 + 1 + 8 + 8 + 32 + 32 + 8 + 8 + 32 + 8 + 8 = 146` bytes.
- Discriminator-inclusive allocation: `8 + 146 = 154` bytes.
- `EpochRecord::SIZE` constant to add: `146`.
- Rent: rent-exempt minimum via `Rent::get().minimum_balance(154)` at runtime.
- Lifecycle: created once per epoch; no close instruction; rent stays locked.

### 5.3 New constants to add (source currently lacks them)

- `pub const EMPTY_ROOT: [u8; 32]` = SHA-256 of `b"pulsar-empty-v1"` (computed at
  compile time or via a build-time check; must equal `SHA-256("pulsar-empty-v1")`).
- `pub const MAX_LEAVES: u64 = 1 << 24;` (16,777,216).
- `pub const EPOCH_HEAD_SEED: &[u8] = b"epoch_head";` (optional, for clarity).
- `pub const EPOCH_SEED: &[u8] = b"epoch";` (optional).

Existing constants `SIGNER_THRESHOLD = 2` and `RECEIPT_CLOCK_TOLERANCE_SECS = 60`
are reused; no new threshold is introduced.

## 6. Exact instruction architecture

### 6.1 `anchor_epoch`

Accounts (in order):

1. `payer: Signer` (mutable) — pays rent for the new epoch record; any account.
2. `config: Account<Config>` (seeds `[b"config"]`, bump) — read-only; provides
   `domain`, `signers`, `previous_signers`, `previous_valid_until_ts`.
3. `epoch_head: Account<EpochHead>` (mutable, seeds `[b"epoch_head"]`, bump) — read/write.
4. `new_epoch: UncheckedAccount` (mutable) — the new epoch PDA; validated and created
   in the instruction.
5. `system_program: Program<System>`.
6. `rent: Sysvar<Rent>`.
7. `instructions: UncheckedAccount` — Instructions sysvar.

Data: `auth_ix_index: u8` only (one byte). The signed message is read from the
Ed25519 precompile instruction via the Instructions sysvar. No message duplication
(consistent with `withdraw`/`settle_match`).

No pause check. No exit-mode check. No freeze check. No admin check.

### 6.2 Initialize modification

Add to the `Initialize` accounts struct:

```
#[account(init, payer = payer, space = 8 + EpochHead::SIZE,
          seeds = [b"epoch_head"], bump)]
pub epoch_head: Account<'info, EpochHead>,
```

In the `initialize` body, after setting Config fields, set the EpochHead initial
state listed in Section 5.1. All existing initialize checks (bootstrap authority,
roles, domain, timing) remain unchanged. No Config field changes.

## 7. Authorization and parsing algorithm

### 7.1 Ed25519 precompile relationship

The authorization instruction is an Ed25519 precompile instruction that must appear
**earlier** in the same transaction than `anchor_epoch`. The program does not
re-implement Ed25519 verification; an invalid signature fails the precompile and
aborts the whole transaction.

Steps (mirror `withdraw`/`settle_match`):

1. `current_index = instructions_sysvar::load_current_index_checked(ix_sysvar)`.
2. `require!(auth_ix_index as usize < current_index as usize, BadAuthIndex)`.
3. `auth_ix = load_instruction_at_checked(auth_ix_index, ix_sysvar)`.
4. `require_keys_eq!(auth_ix.program_id, ed25519_program::ID, BadAuthProgram)`.
5. `(message, pubkeys) = parse_ed25519(&auth_ix.data)` (reuses helper).
6. `require!(pubkeys.len() == SIGNER_THRESHOLD (2), BadSigCount)`.
7. `require!(pubkeys[0] != pubkeys[1], BadSigners)`.

### 7.2 Active signer set check

```
let current_ok = config.signers.contains(&pubkeys[0])
              && config.signers.contains(&pubkeys[1]);
let previous_ok = config.previous_valid_until_ts > 0
               && now_ts < config.previous_valid_until_ts
               && config.previous_signers.contains(&pubkeys[0])
               && config.previous_signers.contains(&pubkeys[1]);
require!(current_ok || previous_ok, SignerNotActive);
```

- Both keys must come from the **same** set. A mix of current and previous signers
  is rejected (covered by the above: neither `current_ok` nor `previous_ok` is true
  for a mixed pair).
- Duplicate public keys never count: `pubkeys[0] != pubkeys[1]` enforced.
- Previous set is valid only while `now_ts < previous_valid_until_ts`.
- Financial threshold is 2 of 3; admin threshold is separate and not involved.

### 7.3 Signed message parsing

The message returned by `parse_ed25519` must be parsed with **no trailing bytes**.
Exact layout (all integers little-endian):

| Offset | Field | Size (bytes) |
|---|---|---|
| 0 | prefix `"pulsar-anchor-v1"` | 16 |
| 16 | program_id | 32 |
| 48 | domain (config.domain) | 32 |
| 80 | epoch | 8 |
| 88 | prev_epoch | 8 |
| 96 | prev_root | 32 |
| 128 | liability_root | 32 |
| 160 | leaf_count | 8 |
| 168 | total_liabilities | 8 |
| 176 | event_log_head | 32 |

- Total message length: **208 bytes**. Any other length fails `BadMessage`/`BadAuthData`.
- Checks:
  - `message.len() == 208` (exact; trailing bytes rejected).
  - `message[0..16] == b"pulsar-anchor-v1"`.
  - `Pubkey::from(message[16..48]) == crate::ID`.
  - `message[48..80] == config.domain`.
  - Read fields at their offsets with little-endian decoding.
- The prefix, program ID and domain binding ensure the message cannot be replayed
  against a different deployment or program.

## 8. Anchor checks (exact)

Performed in this order (fail-fast; any failure aborts the transaction):

1. Authorization checks (Section 7.1–7.3).
2. Clock acquisition: `now_ts = Clock::get()?.unix_timestamp`,
   `now_slot = Clock::get()?.slot`.
3. `epoch_head` account: verify seeds/bump (Anchor), version == 1, owner == program.
4. `config` account: verify seeds/bump, version == 2, owner == program.
5. `epoch == epoch_head.epoch + 1` with checked addition; overflow fails `MathOverflow`
   (E22) / `EpochNotNext` (E32). `epoch` of 0 from a stale head is impossible
   because head starts at 0 and first anchor is epoch 1; `epoch == 0` fails E32.
6. `prev_epoch == epoch_head.epoch` (E33 on mismatch).
7. `prev_root == epoch_head.liability_root` (E33 on mismatch).
8. New epoch PDA (prefund-safe; see Section 8.1):
   - Derive expected: `Pubkey::find_program_address(&[b"epoch", &epoch.to_le_bytes()], &crate::ID)`.
   - `require_keys_eq!(new_epoch.key(), expected, InvalidPda)`.
   - Owner validation:
       * owner == program  -> reject `AlreadyInitialized` (E13) (epoch already exists).
       * owner != system program and owner != program -> reject `InvalidOwner` (E02) (unexpected owner).
       * owner == system program -> continue; the account may be prefunded.
   - Data validation: require data length == 0; otherwise reject `AlreadyInitialized` (E13) (non-empty data).
   - No `lamports == 0` requirement. Prefunded lamports are handled by the prefund-safe creation routine (Section 8.1.2).
   - Rent-exempt minimum is computed at runtime via `Rent::get().minimum_balance(8 + EpochRecord::SIZE)` (154 bytes). A prefunded balance below that minimum is topped up by the payer; a balance above it is retained.
9. `leaf_count <= MAX_LEAVES (2^24)` (E36 on exceed).
10. Empty-tree rule:
    - If `leaf_count == 0`: `liability_root == EMPTY_ROOT` and `total_liabilities == 0`.
    - Violation fails `EpochEmptyInvalid` (E35).
11. Non-empty-tree rule:
    - If `leaf_count > 0`: `liability_root != EMPTY_ROOT` and `total_liabilities > 0`.
    - Violation fails `EpochEmptyInvalid` (E35).
    - (Note: `leaf_count > 0` with `total_liabilities == 0` is rejected; `leaf_count > 0`
      with `liability_root == EMPTY_ROOT` is rejected.)

No check of `total_liabilities <= vault balance` (not an on-chain invariant; public
verifier obligation per Settlement 6.5 and Contract Spec 6.3).

## 8.1 Prefunded PDA security remediation (Phase 4D-5B-2E-1R)

### 8.1.1 Finding

The original check `new_epoch.lamports() == 0` combined with the system program
`create_account` instruction lets a third party permanently block an epoch: they
transfer lamports to the publicly derivable future Epoch PDA before the legitimate
anchor transaction. System `create_account` fails when the target already has
lamports, and the original design had no recovery path. This is a security blocker.

### 8.1.2 Safe creation strategy (prefund-safe routine)

Replace the `lamports == 0` gate with a prefund-safe creation routine. Use it for
EpochRecord creation; recommended for all PDAs created via `create_pda`. Steps, in order:

1. PDA identity: re-derive the expected address with the canonical bump; `require_keys_eq!(target, expected, InvalidPda)`.
2. Owner validation:
   - owner == program -> reject `AlreadyInitialized` (E13) (account already belongs to this program).
   - owner != system program and owner != program -> reject `InvalidOwner` (E02) (unexpected owner).
   - owner == system program -> continue; the account may be prefunded.
3. Data validation: require data length == 0; otherwise reject `AlreadyInitialized` (E13) (non-empty data). Externally funded system accounts always have data length 0; any non-zero length means the account is already allocated.
4. Rent calculation: `required = Rent::get()?.minimum_balance(space)` with `space = 8 + EpochRecord::SIZE` (154). Use checked arithmetic; overflow fails `MathOverflow` (E22).
5. Payer validation: if current lamports > 0, require `payer != target` (guards against payer-as-account griefing), matching Anchor's guard.
6. Funding:
   - current lamports == 0: system `create_account` (payer -> target, required lamports, space, program owner), signed by the PDA seeds.
   - current lamports > 0:
       a. `required_topup = required.saturating_sub(current_lamports)` (checked; 0 if current >= required).
       b. if required_topup > 0: system `transfer` (payer -> target, required_topup). The payer must have sufficient funds; otherwise the transfer fails and the transaction aborts.
       c. system `allocate` (target, space), signed by the PDA seeds. Fails if data length != 0 or owner != system program.
       d. system `assign` (target, program), signed by the PDA seeds.
7. After creation, `write_account` writes the discriminator and the struct. If the write fails, the transaction aborts and creation reverts (atomicity).

All CPI calls use `invoke_signed` with the canonical PDA seeds. No unchecked owner or data is accepted. No permissive path is introduced.

### 8.1.3 Why this handles prefunded PDAs

- A third party can only add lamports to a system-owned, zero-data account. They cannot allocate data or change the owner: `allocate` and `assign` require the account to sign, and a PDA signs only for this program.
- The routine detects system ownership plus zero data and treats the account as creatable, topping up rent and allocating/assigning it to the program. Prefunding no longer blocks creation.
- Prefunding above the rent minimum is harmless: the top-up is 0 and the extra lamports stay with the account (locked, not a denial of service).
- Prefunding cannot inject data or an alternate owner, so there is no account-substitution or code-injection risk.
- If the account already belongs to this program or has data, creation is rejected (`AlreadyInitialized`), preserving append-only and immutable behavior.

### 8.1.4 Existing `create_pda` helper

The existing `create_pda` helper uses only system `create_account` and therefore cannot handle prefunded accounts. Recommendation: extend `create_pda` (or add a new `create_pda_prefunded` helper) with the steps in 8.1.2. Extending the shared helper is safe for the other callers (`match_settlement`, `claim`, `account_state`, `match_escrow`, `fee_liability`) because each caller already guards creation with a data-is-empty check and PDA re-derivation; the helper only runs on empty accounts. It also removes a latent denial-of-service vector from those paths. If the implementation prefers the minimal change, only `anchor_epoch` needs the new routine. The final choice belongs to the implementation task and must preserve every check in 8.1.2.

### 8.1.5 Atomicity

- All validation, funding, allocation, assignment, serialization and EpochHead advancement occur in one instruction and one transaction. Any failure reverts all account creations, rent transfers and writes. No orphaned EpochRecord and no partially advanced EpochHead.
- Rent top-up from the payer reverts on failure; the payer loses only the transaction fee.

### 8.1.6 Checked arithmetic and failure behavior

- Rent minimum and top-up use checked subtraction (saturating where specified); overflow fails `MathOverflow`.
- System program errors (insufficient payer funds, allocate on a non-empty account, assign on a non-system-owned account) propagate and abort the transaction.
- No silent fallback and no permissive branch.

### 8.1.7 EpochHead initialization (Anchor `init`) audit

Anchor version in this repository: `programs/pulsar_settlement/Cargo.toml` declares
`anchor-lang = "0.31.1"` as a compatible dependency constraint; `Cargo.lock`
resolves `anchor-lang` to exactly `0.31.3`. The inspected codegen behavior is
therefore attributed to the locked 0.31.3 version. Anchor's generated `init`
constraint code (`generate_create_account`) handles a prefunded PDA as follows:

- It reads `__current_lamports = field.lamports()`.
- If 0: system `create_account` (payer -> target, rent minimum, space, owner), signed by the PDA seeds.
- If > 0: requires `payer != target`; computes `required_lamports = rent.minimum_balance(space).max(1).saturating_sub(current_lamports)`; if > 0 transfers that amount from payer to target; then system `allocate` (space) signed by the PDA seeds; then system `assign` (owner) signed by the PDA seeds.

Thus a prefunded EpochHead PDA (system-owned, zero data) is initialized successfully: rent is topped up, space is allocated, and the owner is assigned to the program. Prefunding above the rent minimum is retained. This is the exact mechanism Anchor uses for every `init` account, including `EpochHead`.

Safety conditions relied upon:

- The prefunded account must be owned by the system program and have data length 0. System program `allocate` rejects accounts that are not system-owned or already have data; `assign` rejects non-system-owned accounts. External parties cannot allocate data into a PDA (`allocate` requires the account to sign, which only this program can provide) or change its owner.
- If the account already belongs to this program (a reinitialization attempt), the create path still runs `allocate` on an already-allocated account, which the system program rejects; the transaction fails. Reinitialization is therefore rejected, not silently accepted.
- If the account has an unexpected owner, `allocate`/`assign` fail. No permissive path exists.
- Anchor `init` (not `init_if_needed`) does not skip creation when the account is already program-owned; it still attempts `allocate`, which fails. Hence reinitialization is rejected.

Required test (added to Section 17): prefund the EpochHead PDA before `initialize` and confirm initialization succeeds and yields the exact initial state (scenario 12).

Caveat: this conclusion rests on inspection of Anchor 0.31.3 codegen and Solana system program semantics; runtime verification in CI is still required. If CI shows different behavior, the implementation task must stop and document it.

## 9. Atomic effects

Exact execution order inside `anchor_epoch`:

1. All authorization and anchor checks (Section 8) pass.
2. Prefund-safe creation of `new_epoch` (Section 8.1.2), with `space = 8 + EpochRecord::SIZE` (154) and the canonical bump from `find_program_address`:
   validates owner/data, tops up rent from the payer when prefunded below the minimum,
   then `allocate` + `assign` to the program (or `create_account` when not prefunded).
   Owner set to program.
3. Build the `EpochRecord` value:
   - `version = 1`
   - `bump = canonical bump`
   - `epoch`, `prev_epoch`, `prev_root`, `liability_root`, `leaf_count`,
     `total_liabilities`, `event_log_head` from the signed message
   - `closed_at = now_ts`
   - `slot = now_slot`
4. `write_account(new_epoch, &EpochRecord::discriminator(), &record)` — writes
   discriminator + serialized struct.
5. Update `epoch_head`:
   - `epoch_head.epoch = epoch`
   - `epoch_head.liability_root = liability_root`
   - `epoch_head.leaf_count = leaf_count`
   - `epoch_head.total_liabilities = total_liabilities`
   - `epoch_head.event_log_head = event_log_head`
   - `epoch_head.closed_at = now_ts`
   - `epoch_head.slot = now_slot`
   - (bump unchanged)
6. Emit `EpochAnchored` event.

Atomicity guarantees:

- Solana executes the transaction atomically. If any step (authorization, check,
  account creation, rent transfer, serialization, head write, event) fails, all
  writes, account creations, rent transfers and events in the transaction revert.
- The new epoch record and the head advancement happen in one instruction. Either
  both persist or neither.
- A failed anchor cannot leave an orphaned `EpochRecord`: account creation reverts.
- A failed anchor cannot leave a partially advanced `EpochHead`: the head write
  occurs only after all checks and creation succeed; a later failure reverts it.
- Rent paid by the payer returns on failure.

Replay and concurrency:

- Two transactions anchoring the same epoch: the first creates the epoch PDA and
  advances the head. The second fails because `epoch != head.epoch + 1` (E32) and
  because the epoch PDA is no longer empty (E13). At most one succeeds.
- Replaying the same signed message: `epoch` is no longer `head.epoch + 1`, so E32.
- Concurrent transactions are serialized on the `epoch_head` and new-epoch PDAs by
  the runtime. They run one after the other; each checks stored state before writing.
- A second anchor attempt for epoch N after a successful anchor of epoch N fails
  with E32 (not E30), because the epoch-number check precedes PDA creation.

## 10. Event

```
#[event]
pub struct EpochAnchored {
    pub epoch: u64,
    pub prev_epoch: u64,
    pub liability_root: [u8; 32],
    pub leaf_count: u64,
    pub total_liabilities: u64,
    pub event_log_head: [u8; 32],
    pub slot: u64,
    pub ts: i64,
}
```

Emitted only after all checks and writes succeed. Event content is not asserted by
existing tests (pre-existing limitation; future tests may assert).

## 11. Security threat model

Threats and mitigations:

- **Forged anchor (unauthorized root):** requires 2 distinct Ed25519 signatures from
  one active signer set; precompile verifies signatures; program checks signer set
  membership and active window. Mitigation: SIGNER_THRESHOLD=2, active set check.
- **Mixed signer sets:** rejected by `current_ok || previous_ok` logic.
- **Duplicate signer counting:** `pubkeys[0] != pubkeys[1]` enforced.
- **Expired previous set:** `now_ts < previous_valid_until_ts` required.
- **Malformed Ed25519 instruction:** `parse_ed25519` rejects wrong offsets, index
  references to other instructions, wrong counts, missing message.
- **Wrong program ID / domain in message:** checked against `crate::ID` and
  `config.domain`.
- **Trailing message bytes:** exact length check (208 bytes).
- **Epoch number manipulation (skip/repeat/decrease/overflow):** `epoch == head.epoch + 1`
  with checked addition.
- **Stale prev_root linkage:** `prev_root == head.liability_root` and
  `prev_epoch == head.epoch`.
- **Wrong PDA / account substitution:** re-derive and `require_keys_eq!`.
- **Reinitialization or prefunded Epoch PDA:** canonical PDA derivation and identity check; system program ownership for a prefunded, not-yet-created PDA; zero data length; runtime rent calculation and payer top-up when needed; PDA-signed allocate and assign; program-owned or non-empty accounts rejected; no `lamports == 0` requirement (Section 8.1).
- **Orphaned account on failure:** Solana atomicity.
- **Concurrent double anchor:** serialized + epoch-number check.
- **Replay of signed message:** epoch no longer next.
- **Pause/exit bypass:** `anchor_epoch` has no pause or exit check by design
  (locked policy); this is intentional and must not be "fixed".
- **Admin setting a root:** no admin instruction can set epoch/root (I15); `anchor_epoch`
  requires 2 threshold signers, not admins.

- **Prefunded PDA denial of service:** a third party transfers lamports to a future
  Epoch (or other) PDA to block creation. Mitigation: prefund-safe creation routine
  (Section 8.1) treats a system-owned, zero-data account as creatable, topping up
  rent and allocating/assigning it to the program; prefunding above the rent minimum
  is retained, not blocking. Unexpected owners and non-empty data are rejected.
- **Prefunded EpochHead before initialize:** handled by Anchor's `init` codegen
  (Section 8.1.7); initialization succeeds and yields the exact initial state.

What the contract does **not** prove (trust boundary, see Section 12):

- Leaf-set completeness.
- Correct Merkle construction.
- Correct sum of leaf balances.
- Total user liabilities <= vault assets.
- Correct off-chain event-log reconstruction.

An authorized root is not a proven solvent or complete root. It is an authorized
commitment that the off-chain system attests to; the public verifier checks the rest
under Settlement 6.5.

## 12. Trust boundary

Program verifies:

- Authorization (2 of 3 distinct signers from one active set).
- Epoch sequence (`epoch == head.epoch + 1`, no overflow).
- Previous-root linkage (`prev_epoch`, `prev_root`).
- Account identity (PDA seeds, bump, owner, version).
- Structural constraints (leaf_count limit, empty/non-empty tree rules).
- Message exactness (prefix, program ID, domain, length, no trailing bytes).

Public verifier / operational obligations (not verified on-chain):

- Leaf-set completeness (all depositing wallets present).
- Correct Merkle construction (sorted leaves, node hashing, odd-node promotion).
- Correct sum of leaf balances equals `total_liabilities`.
- Total user liabilities <= vault assets at anchor slot.
- Correct off-chain event-log reconstruction (`event_log_head`).
- Correctness of the off-chain ledger that produced the root.

The contract does not enforce `total_liabilities <= vault.amount`. A root can be
anchored while insolvent; payouts then fail at the token transfer (Contract Spec 6.3).

## 13. Compatibility

- Config v2: unchanged. `anchor_epoch` reads `config.domain`, `config.signers`,
  `config.previous_signers`, `config.previous_valid_until_ts`. No write to Config.
- All existing instructions (`deposit`, `reserve_match`, `settle_match`, `credit`,
  `withdraw`, `exit`, `freeze`/`release`, `pause`/`unpause`, admin actions) are
  unaffected. `anchor_epoch` is additive.
- `EpochHead` creation in `initialize` adds one account creation and one rent
  payment; initialize's existing checks and Config creation are unchanged.
- Pause: `anchor_epoch` not blocked (locked policy).
- Exit mode: `anchor_epoch` not blocked; anchors can continue after exit mode opens;
  exit uses the head at execution time.
- Freeze: `anchor_epoch` not blocked by any account freeze.

## 14. Compute-unit and transaction-size considerations

- `anchor_epoch` does no CPI except system `create_account` and no token transfer.
  CU usage is low (hashing not performed on-chain; the root is supplied).
- Transaction size: instruction data is 1 byte (`auth_ix_index`); the Ed25519
  precompile instruction carries the signatures and the 208-byte message. Total
  message + 2 signatures (64 bytes each) + 2 pubkeys (32 bytes each) + precompile
  header (~2 + 2*14 bytes) is well within the 1232-byte transaction limit.
- `MAX_PROOF_DEPTH = 24` and `MAX_LEAVES = 2^24` are not exercised by
  `anchor_epoch` (no Merkle proof on-chain for anchors). They apply to `exit`.
- Account creation via `create_pda` uses `invoke_signed` with the PDA seeds; bump
  must be canonical.

## 15. Pause and exit semantics (locked policy preserved)

- `anchor_epoch` is not blocked by pause.
- `anchor_epoch` is not blocked by exit mode.
- Pause does not prevent settlement, credit, withdrawals, exit or recovery.
- Exit mode is one-way in v1.
- The latest root can continue advancing after exit mode opens.
- Exit uses the `EpochHead` at execution time (latest root).
- These behaviors are specified; runtime verification is pending (emergency exit
  and freeze/release are not yet implemented in source).

## 16. Failure recovery and operational implications

- A failed anchor reverts entirely: no orphaned epoch record, no head change,
  no rent loss beyond the transaction fee.
- Prefunding an Epoch PDA cannot block anchoring: the prefund-safe routine creates
  the account and advances the head in the same transaction (Section 8.1).
- If anchors stop (no successful anchor for `exit_delay_secs`), any wallet can
  open exit mode (mode 0). This is the safety net and does not require signers.
- After exit mode opens, anchors can still arrive and the head advances; exit
  uses the latest head.
- Operational monitoring: anchor lag alarm, epoch continuity checks, and the 6.5
  solvency check remain necessary. The contract does not enforce them.
- No fee sweep, governance execution, migration or upgrade-authority change is
  included.

## 17. Test architecture and CI requirements

CI flow (existing, unchanged): SBF build with `--features test-instructions`,
TypeScript typecheck, local validator with fixtures, two test passes. New tests
should be added to `tests/contract/pulsar_settlement.ts` (or a new file) following
the existing PDA/assertion patterns. Event content assertions remain out of scope
until a test harness supports them (pre-existing limitation).

Required test groups (design-level; not claimed as passing):

Initialization:
- Correct initial `EpochHead` (epoch 0, EMPTY_ROOT, counts 0, zero event head,
  closed_at/slot = init).
- Incorrect PDA (E03).
- Incorrect owner (E02).
- Existing `EpochHead` (reinit rejected).
- Prefunded `EpochHead` before initialize (must succeed; exact initial state).
- Incorrect allocation (space mismatch).
- Initialization failure must not leave partial accounts.
- Existing Config v2 size remains unchanged (size test passes).

Authorization:
- Two valid current signers.
- Two valid previous signers during overlap.
- One signer only (E05/BadSigCount).
- Duplicate signer keys (E05/BadSigners).
- Mixed current and previous signers (E05/SignerNotActive).
- Unauthorized signers (E05/SignerNotActive).
- Expired previous signer set (E05/SignerNotActive).
- Wrong program ID (E69/BadDomain or precompile failure).
- Wrong Config domain (E69/BadDomain).
- Wrong prefix (E69/BadMessage/BadAuthData).
- Invalid Instructions sysvar index (E69/BadAuthIndex).
- Wrong Ed25519 program (E69/BadAuthProgram).
- Malformed instruction data (E69/BadAuthData).
- Different messages signed by the two signers (E69/BadAuthData).
- Extra signatures or malformed signature count (E69/BadSigCount).

Epoch sequence and integrity:
- First epoch from epoch 0 (epoch 1).
- Correct consecutive epoch.
- Skipped epoch (E32).
- Repeated epoch (E32).
- Decreasing epoch (E32).
- Overflow (E22/E32).
- Incorrect prev_epoch (E33).
- Incorrect prev_root (E33).
- Incorrect PDA seed (E03).
- Existing EpochRecord (E13).
- Wrong owner (E02).
- Wrong version (E01/BadVersion).
- Empty-tree valid case.
- Empty-tree invalid root (E35).
- Empty-tree nonzero liabilities (E35).
- Non-empty tree with zero liabilities (E35).
- Non-empty tree with EMPTY_ROOT (E35).
- leaf_count above maximum (E36).
- Trailing message bytes (E69/BadAuthData or BadMessage).

Atomicity and concurrency:
- Failure during account creation.
- Insufficient rent.
- Failure during EpochRecord serialization.
- Failure during EpochHead update.
- Duplicate concurrent anchor attempts.
- Replay of the same signed message.
- Failed anchor leaves both accounts unchanged.
- No orphaned EpochRecord.

Prefunded PDA (new, Section 8.1):
- Epoch PDA does not exist and has zero lamports -> creates normally; head advances.
- Epoch PDA prefunded with one lamport (below rent minimum) -> top-up, allocate, assign; anchor succeeds.
- Epoch PDA prefunded below the rent-exempt minimum -> top-up to minimum; anchor succeeds.
- Epoch PDA prefunded above the rent-exempt minimum -> no top-up; extra lamports retained; anchor succeeds.
- Payer has insufficient funds to top up rent -> transfer fails; transaction aborts; head unchanged; no partial account.
- Epoch PDA has unexpected owner -> `InvalidOwner`; transaction aborts; head unchanged.
- Epoch PDA has non-empty data -> `AlreadyInitialized`; transaction aborts; head unchanged.
- Epoch PDA already program-owned and initialized -> `AlreadyInitialized`; transaction aborts; head unchanged.
- Failed account creation leaves EpochHead unchanged (atomicity).
- Failed account creation leaves no partially initialized EpochRecord (atomicity).
- Prefunding Epoch N does not permanently prevent anchoring Epoch N (anchor succeeds).
- Prefunding EpochHead before initialize does not permanently prevent legitimate initialization (init succeeds with exact initial state).

Operational interactions:
- Anchor while paused (must succeed).
- Anchor while exit mode is active (must succeed).
- Anchor after signer rotation during overlap.
- Anchor after overlap expires (previous set rejected).
- Anchor after previous epoch timeout (epoch number still consecutive).

## 18. Dependencies and unresolved decisions

Unresolved (carried forward, not resolved by this design):

1. `EMPTY_ROOT` and `MAX_LEAVES` constants must be added to source; their values are
   locked by spec.
2. Event content (`EpochAnchored`) assertion is not covered by tests (pre-existing).
3. Local SBF toolchain and gVisor validator unavailable in this environment; contract
   tests run in CI only.
4. Multisig PDA bootstrap unsupported (bootstrap authority is a `Signer`).
5. Upgradeable Loader runtime validation remains open.
6. Emergency exit, freeze/release and epoch anchoring runtime availability during
   pause/exit not yet validated (not implemented).
7. Choice of framework/discriminators is already Anchor (existing); no change.
8. Whether `EpochHead` should be an Anchor `Account` or `UncheckedAccount` in the
   context: recommended `Account<EpochHead>` for automatic discriminator/owner
   validation, with explicit `version == 1` check in the instruction. Final call
   belongs to the implementation task but must preserve checks.
9. Exact event field set is proposed (Section 10) and not locked by spec; the
   implementation task may adjust names but must keep the listed fields.
10. Prefund-safe PDA creation routine (Section 8.1) must be implemented before
   `anchor_epoch`; whether to extend `create_pda` or add a new helper is an
   implementation decision, but all checks in 8.1.2 are mandatory.

No specification conflict was discovered. No policy was invented. If the
implementation task finds a conflict, it must stop and document it.

## 19. Explicit non-goals

- No Rust implementation.
- No TypeScript test implementation.
- No Config v2 modification.
- No account layout changes beyond adding `EpochHead`/`EpochRecord` as specified.
- No PDA seed changes.
- No emergency exit implementation.
- No freeze/release implementation.
- No fee sweep implementation.
- No governance execution implementation.
- No migration or upgrade-authority changes.
- No unrelated refactoring.
- No claim that these tests pass.

## 20. Implementation acceptance criteria

The future implementation is acceptable when all of the following hold:

1. `initialize` creates `EpochHead` with the exact initial state in Section 5.1.
2. Config v2 size test still passes (743 bytes; allocation 751).
3. `EpochHead::SIZE == 106`, allocation 114; `EpochRecord::SIZE == 146`, allocation 154.
4. `anchor_epoch` exists with the account context and 1-byte data in Section 6.1.
5. Detached Ed25519 authorization with 2 signatures from one active set is enforced.
6. All anchor checks in Section 8 are implemented and return the specified errors.
7. Atomic creation + head advancement; no orphaned record on failure.
8. Replay/concurrent attempts fail.
9. `anchor_epoch` succeeds while paused and while exit mode is active.
10. `EpochAnchored` event emitted on success.
11. All adversarial tests in Section 17 are implemented and pass in CI.
12. Prefund-safe creation routine implemented per Section 8.1.2 (owner/data validation, rent top-up, allocate, assign, checked arithmetic); no `lamports == 0` gate.
13. `EpochHead` initialization succeeds when the PDA is prefunded (Anchor `init` behavior, Section 8.1.7).
14. No source change outside the additive epoch-anchoring scope.
15. Full diff inspection confirms only intended files changed.

## 21. Final verdict

**ACCEPT WITH EXPLICIT LIMITATIONS**

The design is complete and implementation-ready against the locked specifications,
including the prefunded-PDA denial-of-service remediation (Section 8.1). The
remediation removes the `lamports == 0` gate and specifies a prefund-safe creation
routine with owner/data validation, rent top-up, allocate and assign, checked
arithmetic, and full atomicity. EpochHead initialization via Anchor `init` is
confirmed prefund-safe by inspection of the locked Anchor 0.31.3 codegen.

Limitations: runtime verification is pending (no implementation yet, local SBF
toolchain unavailable, event content not asserted, emergency exit/freeze not
implemented, multisig PDA bootstrap unsupported, Anchor init behavior not yet
exercised in CI). These are pre-existing or environment-related and do not block
the design. Epoch Anchoring implementation may proceed only after independent review
of this document and the spec wording.
