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

| Transition | total_user_liabilities (L) | total_fee_liabilities (F) | vault balance (V) |
|---|---|---|---|
| deposit(amount a) | +a | unchanged | +a |
| withdraw(amount a) | -a | unchanged | -a |
| reserve match (per player, available->reserved) | unchanged (reclassification) | unchanged | unchanged |
| settle (win, fee f) | -f | +f | unchanged |
| settle (draw/refund) | unchanged | unchanged | unchanged |
| cancel by consent | unchanged | unchanged | unchanged |
| cancel unilateral finalize | unchanged | unchanged | unchanged |
| emergency exit (payout p) | -p | unchanged | -p |
| fee sweep (amount s) | unchanged | -s | -s |

Invariant: `vault_balance >= total_user_liabilities + total_fee_liabilities`, i.e. `V >= L + F`.

All updates use checked_add/checked_sub. On overflow, instruction fails (no partial write). Replay protection via seq/state transitions already present.

## Why not EpochHead snapshot

EpochHead.total_liabilities is captured at anchor_epoch and reflects a historical Merkle root. Between anchors, deposits/withdrawals/exits change liabilities. Using it as current proof would be stale and could mask insolvency. Hence the live aggregate above.

## Config.fee_liabilities

Stale duplicate. Recommend deprecating (keep field for layout compat, always 0) and documenting FeeLiability.total as the live source. Removing the field would break the Config layout (version bump + migration). Not done in this remediation.

## verify_solvency instruction

Do not implement until the live aggregate above is in place. Then an O(1) permissionless instruction can assert `vault_balance >= total_user_liabilities + total_fee_liabilities`.

## Mathematical proofs

Let `L = total_user_liabilities`, `F = total_fee_liabilities`, `V = vault balance`. Invariant `I: V >= L + F`.

### Winning settlement (fee f)

For a win result, the code in `settle_match` does:

- winner: `available += pool - f`, `reserved -= stake`
- loser: `available += 0`, `reserved -= stake`
- `FeeLiability.total += f`
- no token movement (vault unchanged)

where `pool = 2 * stake`.

Compute the change in `L = sum (available + reserved)`:

```
L_before = (A_w + R_w) + (A_l + R_l)
L_after  = (A_w + (pool - f) + (R_w - stake)) + (A_l + (R_l - stake))
         = L_before + pool - f - 2*stake
         = L_before + 2*stake - f - 2*stake
         = L_before - f
```

So:

```
L' = L - f
F' = F + f
V' = V
```

Then `L' + F' = (L - f) + (F + f) = L + F`. Therefore `V' = V >= L + F = L' + F'`. Invariant preserved exactly. The fee is not new money: it is a reclassification of value already inside the user pool (and already inside the vault from prior deposits) into protocol fee liabilities.

### Draw / refund

For a draw result, both players get `available += stake`, `reserved -= stake`, fee = 0:

```
L' = L,  F' = F,  V' = V
```

Invariant preserved trivially.

### Cancellation (mutual consent or unilateral finalize)

Both players get `available += stake`, `reserved -= stake`, fee = 0:

```
L' = L,  F' = F,  V' = V
```

Invariant preserved trivially.

### Emergency exit (payout p)

`available -= p`, vault transfers `p` out:

```
L' = L - p,  F' = F,  V' = V - p
```

Then `V' - L' - F' = (V - p) - (L - p) - F = V - L - F >= 0`. Invariant preserved. Requires `p <= available <= L`.

### Deposit (amount a)

```
L' = L + a,  F' = F,  V' = V + a
```

`V' - L' - F' = V - L - F >= 0`. Invariant preserved.

### Withdraw (amount a)

```
L' = L - a,  F' = F,  V' = V - a
```

Same as exit. Requires `a <= available <= L`.

### Reserve (available -> reserved)

Reclassification only:

```
L' = L,  F' = F,  V' = V
```

Invariant preserved.

### Fee sweep (amount s)

Protocol fee liabilities and vault decrease together:

```
L' = L,  F' = F - s,  V' = V - s
```

`V' - L' - F' = (V - s) - L - (F - s) = V - L - F >= 0`. Requires `s <= F` and vault holds it.

### Conclusion

No transition increases `L` or `F` without a corresponding `V` increase first (deposit) or a reclassification within already-counted value (reserve, settle, cancel). The winning-settlement fee is the only transition that moves value from `L` to `F` while `V` stays constant, and it preserves `L + F` exactly.

## Distinguish settlement types

| Type | L change | F change | V change | Notes |
|---|---|---|---|---|
| Winning settlement | -f | +f | 0 | fee reclassified from user pool to protocol fee liability |
| Draw / refund | 0 | 0 | 0 | stakes returned to available |
| Mutual consent cancellation | 0 | 0 | 0 | stakes returned to available |
| Unilateral finalize cancellation | 0 | 0 | 0 | stakes returned to available |
| Emergency exit payout | -p | 0 | -p | only available is paid; reserved preserved |
| Fee sweep | 0 | -s | -s | future instruction; not implemented |

## Aggregate migration design

### Goal

Introduce `LiabilityAggregate` tracking `L` and `F` live, initialized from existing state without unbounded on-chain scans and without trusting the stale `EpochHead` snapshot.

### Proposed state

`LiabilityAggregate` PDA:

- `version: u8`
- `bump: u8`
- `active: bool`
- `migration_mode: bool`
- `total_user_liabilities: u64`
- `total_fee_liabilities: u64`
- `committed_slot: u64` (0 if none)
- `committed_ts: i64`
- `activated_slot: u64` (0 if inactive)
- `activated_ts: i64`

### Migration phases

- M0 Normal (`active=false`, `migration_mode=false`): current behavior; no solvency check.
- M1 Freeze (M-of-N admin): set `migration_mode=true`. All financial instructions (`deposit`, `withdraw`, `reserve_match`, `settle_match`, `cancel_match_by_consent`, `request_cancel_match`, `dispute_cancel_match`, `finalize_cancel_match`, `exit`, future fee sweep) reject with `MigrationInProgress`. Read-only and view instructions remain. Emergency exit is also blocked so that `L` and `V` stay constant.
- M2 Off-chain scan (off-chain tooling): enumerate all `AccountState` PDAs via RPC; sum `available + reserved = S`; read `FeeLiability.total = F`. No on-chain unbounded scan.
- M3 Commit (M-of-N admin): `commit_migration(S, F)`. Requires `migration_mode=true`, `active=false`. Sets `total_user_liabilities=S`, `total_fee_liabilities=F`, records commit slot/ts. Does not activate. A second commit is rejected (`MigrationAlreadyCommitted`) unless an abort+recommit occurs.
- M4 Challenge window (T days): `migration_mode` stays true; no financial instructions. Conflicts are handled by abort+recommit, which resets the window.
- M5 Activate (M-of-N admin, after window): `activate_migration`. Requires `migration_mode=true`, `active=false`, `now >= committed_ts + T`. Sets `active=true`, `migration_mode=false`, records activation. Financial instructions resume and now update the aggregate.

Rollback:

- `abort_migration` before activation (M-of-N admin): resets totals to 0, `active=false`, `migration_mode=false`. Safe because all financial instructions were blocked; vault and `AccountState` are unchanged.
- If the challenge window expires without activation, state stays frozen (fail-closed). Admin must activate or abort. No silent activation.

### Safety during migration

- Because `migration_mode` blocks every financial transition, `L`, `F`, and `V` remain constant between M1 and M5. The committed `S, F` therefore match the real (unchanged) sums if the off-chain scan ran after M1 confirmed.
- Pending matches: reserved balances are inside `AccountState` (`available + reserved`), so they are included in `S`. `MatchEscrow` holds no tokens. No separate liabilities exist.
- Concurrent operations: blocked by `migration_mode`. Transactions submitted before M1 but executed after M1 fail the check and do not mutate state. Transactions that executed before M1 are already reflected in the post-M1 state that the scan reads.
- New `AccountState` creation during migration: blocked because it only happens inside deposit/reserve, which are blocked.

### Activation precondition for aggregate updates

After activation, every financial instruction must update the aggregate with checked arithmetic, per the transition table above. Optionally, `verify_solvency` can assert `vault >= L + F` at the end of each instruction (O(1)) once the aggregate is active.

### Blocker: verifiable initial sum

The initial sum `S` cannot be verified on-chain without enumerating all `AccountState` PDAs. That enumeration is unbounded and cannot be done in a single transaction. The design therefore relies on an M-of-N admin attestation of an off-chain scan. This is a trust assumption, not a cryptographic proof.

Additional risks:

- If an `AccountState` PDA is missed by the off-chain scan, `S` is understated. After activation, new deposits update the aggregate but the missed account's liabilities are never counted, so the solvency check is unsound.
- If the off-chain tool double-counts or races ahead of M1, `S` is wrong.
- There is no on-chain way to prove completeness of enumeration.

Therefore, the aggregate design is NOT implementation-ready as a verifiable solvency mechanism unless the specification accepts an admin-attested initial sum with a trust assumption. If strict verifiability is required, one of these alternatives is needed (spec decision):

- Keep the `EpochHead`-based snapshot and accept staleness (not recommended).
- Use a per-account migration flag with lazy counting and a known registry of wallets (no registry exists today).
- Require a one-time pause plus an on-chain Merkle root of all `AccountState` PDAs committed by an auditor, with lazy inclusion proofs (not O(1); not acceptable for `verify_solvency`).

Conclusion: not implementation-ready pending a spec decision on the trust model. No financial code changes are made in this remediation.

## Aggregate migration options comparison (A/B/C)

The current proposal (admin-attested off-chain scan) is one of three options. This section compares them against the Maximum Freedom x Maximum Security principle: no silent withdrawal or exit freezes, verifiable accounting, recoverable state.

### Option A — Fresh pre-production initialization

- Preconditions: No real user funds or AccountState accounts exist yet (pre-launch or after a full reset with no liabilities). Aggregate totals start at zero.
- Real funds / existing AccountState: None. Only possible before any user has deposited.
- Completeness: Trivially complete — there is nothing to enumerate. L = 0, F = 0, V = 0 at start.
- Concurrent operations: No concurrency risk because no operations are in flight before initialization. Deposits after activation update the aggregate atomically.
- Emergency Exit: Available at all times; no freeze needed.
- Rollback / recovery: Trivial — reinitialize or redeploy; no migration state to undo.
- Governance / signers: Bootstrap authority only (single deployer) for initialization; no M-of-N needed.
- Operational risks: None for accounting. Product risk: only viable before launch or after a verified zero-liability reset.
- Verdict: The only option that is cryptographically and operationally sound without trust assumptions. Recommended for any new deployment.

### Option B — Migration of existing liabilities via verifiable snapshot

- Preconditions: Existing AccountState accounts and possibly real funds exist. A defensible completeness mechanism must be proven.
- Real funds / existing AccountState: Yes, both exist. L and F must reflect them.
- Completeness: Requires a mechanism that proves every AccountState PDA is counted. Candidates: (1) a known registry of wallets (none exists today); (2) a per-account migration flag with lazy counting (O(N) total, not O(1) per instruction, unacceptable for verify_solvency); (3) an on-chain Merkle root of all AccountState PDAs committed by an auditor with lazy inclusion proofs (not O(1)). None is proven sound and O(1) today.
- Concurrent operations: Any in-flight deposit/withdraw/reserve/settle/cancel/exit during migration changes L, V, or both, creating gaps between snapshot and reality. Requires a freeze (blocks Emergency Exit) or a reconciliation pass.
- Emergency Exit: Blocked during migration if a freeze is used (violates Maximum Freedom x Maximum Security). If not blocked, concurrent exits create gaps.
- Rollback / recovery: Hard — partial migration state, partial aggregate, partial freeze. Requires careful abort logic and a known-good checkpoint.
- Governance / signers: M-of-N admin for freeze/commit/activate; auditor for Merkle root if used.
- Operational risks: High. Stale snapshot, missed accounts, double counting, concurrent gaps, freeze-induced deadlock.
- Verdict: Not proven safe today. Requires a spec decision on the completeness mechanism and on whether a freeze is acceptable (it is not, per product principle).

### Option C — Admin-attested off-chain migration (current proposal)

- Preconditions: Existing AccountState accounts and real funds exist. M-of-N admin freeze, off-chain RPC scan, M-of-N commit and activate.
- Real funds / existing AccountState: Yes.
- Completeness: NOT cryptographically proven. Depends on off-chain enumeration of all AccountState PDAs. Missed accounts understate L; double counts or races overstate L. No on-chain proof of completeness.
- Concurrent operations: Blocked by migration_mode (freeze). All financial instructions reject with MigrationInProgress. This makes Emergency Exit unavailable during migration.
- Emergency Exit: Blocked during migration. This violates the Maximum Freedom x Maximum Security principle (no silent withdrawal or exit freezes). Classified as a product-level blocker, not just an implementation detail.
- Rollback / recovery: abort_migration before activation resets totals to 0 and unfreezes. Safe only if no financial instruction ran during migration (guaranteed by freeze).
- Governance / signers: M-of-N admin for freeze, commit, activate, abort. Off-chain tool operator trusted for scan correctness.
- Operational risks: Trust assumption on admin attestation; missed/double-counted accounts; freeze-induced deadlock; no cryptographic proof.
- Verdict: Explicitly a trust assumption, not a cryptographic proof. Not implementation-ready unless the spec accepts (a) an admin-attested initial sum and (b) a temporary Emergency Exit freeze. Both are spec decisions. The current code makes no changes.

### Recommendation

- For any new deployment with no real liabilities: use Option A (fresh initialization at zero). No trust assumption, no freeze, no migration.
- For an existing deployment with real liabilities: neither Option B nor Option C is proven safe today. Option C is the only one with a concrete design, but it requires two spec decisions: (1) accept admin-attested initial sum as a trust assumption, and (2) accept a temporary Emergency Exit freeze during migration. If either is rejected, the protocol must either stay on the EpochHead snapshot (stale, not recommended) or design a new completeness mechanism (Option B candidate) before any aggregate-based solvency check is enforced.
- Until a spec decision is made, `verify_solvency` is not implemented and the aggregate is not activated. No financial code changes are made in this remediation.

## Test coverage (exact names)

- Winning settlement fee: `Win: payout succeeds, state/claim/settlement written, replay fails E30` (checks `FeeLiability.total == FEE`).
- Draw refund: `Settle: draw refund`, `Audit E2E 2: deposit -> reserve -> draw settle -> both players withdraw`.
- Cancellation: `mutual consent: both signers succeeds and refunds stakes`, `mutual consent: no fee liability change after cancellation`.
- Exit payout: `Phase2: relayer-only exit pays available and preserves reserved`.
- Prefunded PDA paths: `Deposit: prefunded AccountState PDA is initialized safely (A5)`, `Reserve: prefunded MatchEscrow PDA is initialized safely (A5)`, `Withdrawal kind=1: prefunded claim PDA succeeds (A5)`, `Phase2: prefunded claim PDA succeeds`, `opens a prefunded dispute PDA and marks it open`, `initializes a prefunded FreezeState PDA and a prefunded FreezeEvidence PDA`.
- Stale leaf / exact current available: `Phase2: stale leaf pays current available`, `Phase2: stale leaf exit pays current available and preserves reserved (E40 branches)`.
- Reserved preservation under challenge: `challenged cancellation does not release reserved funds`.
- Rollback / replay: `Atomic rollback: failed token transfer leaves no settlement/claim/state/rent change`, `Atomic rollback: early invalid input rejection leaves no account behind`, `Win: payout succeeds, state/claim/settlement written, replay fails E30`.

## Status

Analysis and design only. `verify_solvency` not implemented. Aggregate not implementation-ready pending spec decision (see blocker above).
