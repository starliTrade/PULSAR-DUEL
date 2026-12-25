# PULSAR-DUEL — Wallet, Shared Vault, Ledger, Merkle Proof & Settlement Security Specification

Status: design direction **approved for specification** (option B + C: periodic
Merkle root + signed, replay-protected receipt). This is **not** a final
contract design, **not** a security approval, and **not** permission to hold or
move user money. Real-money play stays blocked until the legal gate in
Section 13 is cleared and the acceptance criteria in Section 12 pass.

Revision 3 (architecture audit pass 1): closes transcript completeness and
action-log acknowledgement (7.5), the formal state model, exit rule and
transaction-order table (8.6), and the legal-hold exception and freeze renewal
cap (8.4).

Revision 3.1 (contract-spec consistency): clarifies that one signer or the
guardian can apply an R5 hold, and that an exit keeps `seq` at
`max(seq_leaf, state.seq)` (8.4, 8.6).

Revision 3.2 (historical, superseded by Revision 4): pause blocks new deposits
only. `credit` stays open so undisputed payouts are not blocked by pause (8.5, 8.6).

Revision 4 (Phase 4D-5B-0 policy lock): authoritative policy lock. Pause blocks
new deposits and new match reservations (Guardian or 3 of 5 Admins; unpause 3 of
5 Admins). Freeze blocks only outgoing payouts (normal withdrawal and emergency
exit) for the affected account. On-chain `settle_match` independently enforces
the Section 5.1 economics. Deposit atomically raises `available` and `seq`.
`reserve_match` enforces stake tiers. Signer threshold is 2 of 3. Timing
constants are locked. Legacy `withdraw(kind=0)` is not production-callable.

Design principle (locked): **Maximum Freedom × Maximum Security.**

> PULSAR-DUEL gives the user the most operational freedom possible without
> sacrificing asset safety, match fairness or the ability to exit the system.
> Every restriction must cite a technical, security or legal reason. A
> restriction based only on caution, habit or team convenience is rejected.

This specification does not add new options. It completes the approved
architecture until it can be audited.

## 1. Scope

This document specifies:

- the exact money flow between a player's wallet, the shared vault and the
  off-chain ledger;
- what the Merkle root proves, what it does not prove, and how inclusion,
  non-inclusion and solvency are checked;
- the signed receipt format and its replay protection;
- how withdrawals stay instant and unrestricted while the vault stays safe;
- attack scenarios, failure conditions and audit acceptance criteria.

Out of scope (and not implied by this document):

- **Trustless match results.** A valid signature is not unconditional proof
  of a correct result. Section 7.5 makes every result replayable from
  signed player moves,   so a mismatch between transcript and result is
  provable. A rule bug shared by both verifier implementations, a timeout
  forged by two colluding action logs, or a leaked player session key can
  still produce a signed wrong result; those cases go to dispute (Section 9).
  Independent adjudication
  is still an open item (Section 13).
- **Trustless custody.** The server, the signing keys and the multisig are
  trusted parties with limited powers. This system is *auditable and
  checkable*, not trustless.
- Deposit/withdrawal ramps, KYC, licensing, tax, and frontend flows.
- Multi-currency, multi-chain, tokens, and liquidity provision.

## 2. Locked decisions

| Topic | Decision |
|---|---|
| Design principle | Maximum Freedom × Maximum Security |
| Network (v1) | Solana |
| Currency | Native USDC (verify mint address before mainnet) |
| Vault | Shared vault on Solana |
| Match ledger | Off-chain (Fastify + TypeScript) |
| Periodic proof | Merkle root, anchored on Solana |
| Settlement receipt | Signed receipt + replay protection |
| Withdrawal | Full available balance, instant, no artificial cap or delay |
| Security trigger | Risk-based targeted freeze only, with evidence |
| Admin control | Multisig (vault, program, signer set) |
| Commission | 2% of the pool on a win, 0 on a draw |
| Stakes | 1 / 2 / 5 / 10 USDC |
| Signer threshold | 2 of 3 threshold signers |
| Pause | Blocks new deposits and new match reservations; Guardian or 3 of 5 Admins; unpause 3 of 5 Admins |
| Freeze | Blocks only outgoing payouts for the affected account |
| Locked timing | Exit timeout 3,600 s; admin timelock 7 days; signer overlap 24 h; receipt clock tolerance 60 s; R1–R4 hold max 72 h; rolling 30-day max 144 h |
| Fee sweep | Separate pre-mainnet requirement; no instruction in this phase |
| Game rules | Version A, locked; cap 10 rounds; energy tie-break |

## 3. Definitions

| Term | Meaning |
|---|---|
| Vault | One Solana USDC token account (or a small fixed set) that holds all user funds |
| Program | The on-chain Solana program that enforces payout rules |
| Ledger | Append-only, double-entry record of all balances and events |
| Epoch | A closing period of the ledger (proposed: 10 minutes) |
| Liability | What the operator owes a user: user balance + locked stake in an open match |
| Liability root | Merkle root over all user balances and sequence numbers at an epoch |
| Epoch record | On-chain, append-only record of one epoch (root, totals, event-log head) |
| Receipt | Payout order for one match or one balance withdrawal, signed by two independent threshold signers |
| Account state | On-chain record per wallet: sequence number `seq` and last applied balance |
| `seq` | Monotonic sequence number of a wallet's ledger balance; shared by normal and exit payouts |
| Transcript | Hash-chained record of a match: consents, acknowledged moves, timeouts with absence proofs, result |
| Action log | Independent append-only log of match entries held by one signer side (settlement log L1, risk log L2) |
| Acknowledgement (`ack`) | Signed reply from an action log that it accepted a move, with receive time and log index |
| Legal reviewer | Key role outside the signer set that confirms a legal-hold lift document |
| `match_id` | Random 32-byte unique match identifier |
| `nonce` | Random unique value per receipt; second replay guard |
| Risk signal | A concrete, recorded fact that indicates possible fraud, key compromise or a ledger defect |
| Targeted freeze | Temporary block of one claim, account or action because of a risk signal |
| Exit mode | Program state that lets users withdraw with a Merkle proof and no server |
| Guardian | Role that can pause new risk and open exit mode |

Amounts are stored and transmitted as unsigned 64-bit integers in micro-USDC
(1 USDC = 1,000,000 units).

## 4. Architecture

```
Player wallet ──deposit/withdraw──► Solana
                                     │
                          ┌──────────┴───────────┐
                          │ Shared Vault (USDC)  │
                          │ Program:             │
                          │  - epoch records     │
                          │  - claim dedupe      │
                          │  - account seq state │
                          │  - threshold receipts│
                          │  - targeted freeze   │
                          │  - pause / exit mode │
                          └──────────┬───────────┘
                                     │ anchors / pays
┌────────────────────────────────────┴───────────────────────────────────┐
│ Off-chain backend (Fastify + TS)                                       │
│  Match engine ─► immutable match event log (hash-chained)              │
│        │                                                               │
│        ▼                                                               │
│  Double-entry financial ledger ─► epoch close ─► Merkle root           │
│        │                              │                                │
│        ▼                              ▼                                │
│  Signed receipts (win / draw / withdrawal)     published leaf set      │
└────────────────────────────────────────────────────────────────────────┘
```

Five layers, as approved:

1. **Solana Shared Vault** — holds USDC, enforces payout rules.
2. **Off-chain Match & Financial Ledger** — runs matches, records events,
   does double-entry accounting.
3. **Merkle Root** — proves the ledger state at each epoch.
4. **Signed Receipt** — authorises one payout, once.
5. **Risk-based Controls + Dispute + Exit** — targeted freeze, multisig,
   pause with exit, dispute intake.

## 5. Exact money flow

### 5.1 Amounts (integer micro-USDC)

For stake `s` (micro-USDC): pool = `2s`. On a win:
`fee = floor(pool * 2 / 100)`, `payout = pool - fee`.
On a draw: `fee = 0`, each player is refunded `s`.

| Stake (USDC) | Pool | Fee (2%) | Winner payout | Net win |
|---|---|---|---|---|
| 1 | 2.000000 | 0.040000 | 1.960000 | +0.960000 |
| 2 | 4.000000 | 0.080000 | 3.920000 | +1.920000 |
| 5 | 10.000000 | 0.200000 | 9.800000 | +4.800000 |
| 10 | 20.000000 | 0.400000 | 19.600000 | +9.600000 |

All four tiers divide exactly. The floor rule is still normative for any
future tier.

**On-chain enforcement.** `settle_match` independently enforces `pool = 2 * stake`,
`fee = floor(pool * 2 / 100)`, `winner_payout = pool - fee`, exactly one winner
payout on a win, exactly `stake` to each player and zero fee on a draw, and
checked arithmetic. No signed receipt may override these economic rules. The
contract also rejects any stake that is not 1, 2, 5 or 10 USDC at reservation
time.

**Name the 19.60 USDC bound correctly.** It is the *maximum winner payout
for one match*: stake 10 + stake 10 = 20 pool, fee 2% = 0.40, payout 19.60.
It is a rule of the game. It is not a withdrawal limit, not an account
limit and not a balance cap. A user's own balance can be larger than 19.60
after several wins, and the full balance is withdrawable in one request
(8.2).

### 5.2 Sequence

1. **Deposit.** The player sends USDC to the vault. The instruction is
   atomic: it transfers USDC into the vault, increases the player's
   `AccountState.available` by the exact deposited amount, increments
   `AccountState.seq` exactly once, and leaves `reserved` unchanged. The
   program emits a deposit event (tx signature, sender, amount). The ledger
   credits `user:{wallet}` by the deposit amount. A ledger credit without a
   matching on-chain deposit event is a defect. No artificial deposit cap;
   only legal requirements of a target market can add one, and each is
   recorded per market.
2. **Match consent.** Both players enter the match. Each signs a consent
   message binding `match_id`, `stake`, `ruleset_hash`, opponent wallet and
   a per-match session key. No match starts without both consents.
   Real-money matches are player versus player only (7.5). The ledger locks
   `s` from each player to the match escrow. The number of matches a user
   may play has no artificial limit.
3. **Match play.** Off-chain, Version A rules, server clock. Each player
   signs every move and sends it directly to both independent action logs
   (7.5). Each log returns a signed acknowledgement. Every event (consent,
   acknowledged move, timeout with its absence proof, result, finish) is
   appended to the hash-chained match event log.
4. **Settlement.** The ledger posts the result: escrow is debited; the
   winner (or both players on a draw) is credited; the fee goes to
   `revenue:fee`. `settle_match` is the sole canonical Match settlement
   instruction and independently enforces the Section 5.1 economics. A receipt
   is signed for each payee.
5. **Payout.** The receipt is submitted to the program (by the player or by
   the server on the player's behalf — permissionless), together with the
   account state transition of 8.6. The program checks signatures, expiry,
   dedupe, payee binding and `prev_seq`, then pays immediately to the
   payee's wallet. On payment the ledger posts the withdrawal.
6. **Balance withdrawal.** Any ledger balance is withdrawn with the same
   receipt type (`kind = withdrawal`), in any amount up to the balance, in
   one request, paid immediately with the state transition of 8.6. No
   amount-based delay, no daily cap, no manual approval step.
7. **Fee sweep.** `revenue:fee` is moved from the vault to the operator
   treasury by the multisig, never automatically. Each sweep has its own
   ledger entry.

### 5.3 Double-entry ledger

Accounts: `vault:usdc` (asset), `escrow:match:{id}` (liability),
`user:{wallet}` (liability), `revenue:fee`, `revenue:rounding` (must stay 0).
Liability accounts are credited to increase, debited to decrease.

| Event | Debit | Credit |
|---|---|---|
| Deposit D | vault:usdc D | user:{w} D |
| Lock stake s | user:{w} s | escrow:match s |
| Win settlement | escrow 2s | user:{winner} 2s−fee; revenue:fee fee |
| Draw settlement | escrow 2s | user:A s; user:B s |
| Payout paid W | user:{w} W | vault:usdc W (on-chain) |
| Fee sweep F | revenue:fee F | vault:usdc F |

Invariants (must hold after every event):

- **I1 Conservation:** Σ debits = Σ credits in every transaction.
- **I2 Balance:** `vault:usdc balance = Σ user + Σ escrow + revenue:fee + revenue:rounding`
  when fees stay in the vault; if swept, the entry must reduce both sides
  equally.
- **I3 No negative balances:** no user account or escrow below 0.
- **I4 Escrow backing:** every `escrow:match` equals `2 × stake` of an open match.
- **I5 Obligation coverage:** every open escrow and every unclaimed receipt
  is covered by a liability account.

`Total User Liabilities = Σ user + Σ escrow`.

Corrections are new compensating entries only. The ledger never updates or
deletes a posted entry.

## 6. Merkle root — what it proves (condition 1)

### 6.1 Leaf and tree

- Leaf: `leaf = SHA-256("pulsar-liability-v2" || pubkey(32 bytes) || balance_u64_le || seq_u64_le)`.
  One leaf per wallet with balance > 0, **sorted by pubkey bytes ascending**.
  `seq` is the account sequence number that also controls payouts (8.6):
  the leaf states how much was owed at that sequence, so an exit claim can
  prove the balance was not paid after the anchor.
- Node: `node = SHA-256("pulsar-node-v1" || left || right)`.
- Odd node is promoted unchanged (never duplicated).
- Empty tree root: `SHA-256("pulsar-empty-v1")`.

### 6.2 Epoch record (on-chain, append-only)

A PDA per epoch, seeds `["epoch", epoch_u64]`. The program enforces
`epoch = prev_epoch + 1` and `prev_root = previous record's root`. A record
holds: `epoch`, `prev_root`, `liability_root`, `leaf_count`,
`total_liabilities`, `event_log_head`, `closed_at`, `slot`.

Rules that the on-chain record makes permanent:

- An epoch cannot be overwritten or erased.
- The chain cannot be reordered or rolled back.
- A gap in epoch numbers is visible to anyone.
- `total_liabilities` is committed **with** the root, so the sum cannot be
  changed after the fact.
- The exit path accepts only the latest epoch record's root (8.6), so an
  older root cannot be used to revive a spent balance.

### 6.3 Inclusion and non-inclusion proofs

- **Inclusion:** `(pubkey, balance, index, sibling list with side bits)`.
  A player verifies that `leaf(pubkey, balance)` reaches the anchored root
  and that `balance` matches their records. Every player gets this proof
  for every epoch, free, from the app and from a public endpoint.
- **Non-inclusion:** because leaves are sorted by pubkey, absence is proven
  by showing the two adjacent leaves that bracket the pubkey, with Merkle
  paths for both, or the boundary rule at each end. This proves *"this
  wallet is not in epoch E's tree"*.
- **Deletion evidence:** if a player has an inclusion proof for epoch E
  and a non-inclusion proof for epoch E+1 (with zero balance owed), that
  pair is valid evidence of an omitted liability. It is recorded as a
  dispute (Section 9). The same check exists for a balance drop that
  disagrees with the player's receipts.

### 6.4 What the root does and does not guarantee

| Question | Answer |
|---|---|
| Is my balance in this ledger version? | Yes, proven by inclusion. |
| Was my record silently removed? | Detectable: non-inclusion proof vs. an earlier inclusion proof, or vs. an on-chain deposit. |
| Is the total liability number correct? | Only if the published leaf set hashes to the root and sums to `total_liabilities` — anyone can recompute both. |
| Are all users present? | **Not from the root alone.** Completeness is anchored by on-chain deposit events: the set of wallets that ever deposited is public, and each can be tested for non-inclusion. |
| Are liabilities ≤ vault assets? | **Not from the root alone.** It needs the committed total, the on-chain vault balance at the anchor slot, and the completeness anchor. See 6.5. |
| Is the result of my match correct? | **No.** The root says what the server recorded, not what happened in the match. See Section 9. |

### 6.5 Solvency check: `Total User Liabilities ≤ Vault Assets`

What the verifier does with public data only:

1. Read epoch E's record: `liability_root`, `leaf_count`, `total_liabilities`.
2. Download the published leaf set for E. Check: sorted, count matches,
   recompute the root, recompute the sum, both match the record.
3. Read the vault USDC token account balance at E's anchor slot.
4. Check `total_liabilities ≤ vault_balance`.
5. For a specific wallet: test inclusion (or non-inclusion) against the root;
   if it deposited, non-inclusion is a finding.
6. Check the deposit registry: every vault deposit event belongs to a wallet
   with a leaf, and every leaf traces to deposits, stakes and receipts.

If step 4 fails, new matches stop (Section 11). A root without steps 2–6
proves nothing about solvency. This specification therefore makes the
leaf-set publication, the deposit events, and the committed sum mandatory
parts of the root design, not optional extras.

### 6.6 Data availability

Per epoch, published: the full leaf set (content-addressed file), the root,
count and total, and a verifier that is open source. Per player: their own
inclusion proof and receipts. Publication lag: before the next epoch closes.

## 7. Signed receipt (condition 2)

### 7.1 Fields

Base fields (as agreed):

| Field | Type | Purpose |
|---|---|---|
| Match ID | 32 bytes | Unique match identifier |
| Player A / B | 32 bytes each | The two players |
| Stake | u64 | Each player's input |
| Result | enum | `win_a`, `win_b`, `draw` |
| Payout | list of (payee, amount, reason) | Who gets what |
| Nonce | 16 bytes | Replay guard |
| Epoch | u64 | Ledger epoch of posting |
| Expiry | i64 (unix seconds) | Last valid submission time |
| Signer signatures | three Ed25519 signatures, 64 bytes each | Threshold result authority (7.6) |

Added fields required by this specification:

| Field | Type | Reason |
|---|---|---|
| `receipt_version` | u8 | Format upgrades |
| `kind` | enum | `match_payout` or `withdrawal`; gives withdrawals the same protection |
| `mint` | 32 bytes | USDC mint; wrong-currency receipts fail |
| `ruleset_hash` | 32 bytes | Which locked rules ran (Version A, cap 10) |
| `fee` | u64 | Fee is explicit, not hidden in the payout |
| `issued_at` | i64 | Audit timing |
| `payee` (per payout) | 32 bytes | Payout goes only to the stated wallet |
| `transcript_hash` | 32 bytes | Binds the receipt to the signed moves it was replayed from (7.5); required for `match_payout` |

Canonical bytes: deterministic fixed layout, prefix `"pulsar-receipt-v1"`,
fields in the table order, little-endian integers. Signatures cover all
bytes except the signature fields. Change of any field, or any
re-serialisation, invalidates the signatures.

### 7.2 On-chain acceptance (replay protection)

- Claim PDA: seeds `["claim", kind, id, payee]`. It is created on first
  acceptance; a second claim for the same tuple fails. `id` is `match_id`
  for match payouts and a random withdrawal ID for withdrawals. A draw
  therefore yields two payable claims (A's refund, B's refund) but never
  two for one payee.
- Match settlement: for match payouts, a `match_settlement` PDA with seeds
  `["match_settlement", match_id]` is created by the first valid payout and
  binds the players, stake, result, fee, ruleset hash, transcript hash and
  payout list. Later payouts for the same `match_id` must match it; a
  changed identity is rejected. The record stores no nonce, expiry or
  timing, so a reissued receipt (new nonce, new expiry) is accepted when
  its identity matches. Draw requires exactly two payouts, one per player,
  in canonical order: `player_a` then `player_b`.
- The program checks: threshold signatures (2 of 3) against the stored signer set,
  `mint`, expiry (`now ≤ expiry` with a small clock tolerance), payee bound
  to claim seeds, per-receipt bound (7.3), targeted-freeze state of the
  claim/account, pause state, and claim PDA unused.
- **Expiry never cancels a debt.** A receipt that expires unpaid stays in
  the ledger as a matured obligation. It can be paid only by a reissued
  receipt (new nonce, new expiry, new epoch) or by a dispute decision. An
  expired receipt can never pay.
- The server ledger also dedupes by `(kind, id, payee)`. The on-chain PDA
  is the final authority; a ledger bug cannot pay twice.
- A payout runs together with one account state transition (8.6), signed
  by the same two signers. The receipt fixes `(kind, id, nonce, payee,
  amount, transcript_hash)`; the transition fixes `(prev_seq, seq,
  prev_balance, new_balance)`. One receipt cannot be applied to a
  different balance state.

### 7.3 Program checks, not product limits

The program enforces only rules that come from the game or from safety:

- **Per-receipt bound:** payout ≤ 19.6 USDC for a match payout (the largest
  legal match payout under the locked stakes and fee, 5.1). This bounds one
  match receipt only; it is not a cap on a user's balance or withdrawal.
- **Payee binding:** funds go only to the wallet named in the receipt.
- **Threshold signatures:** each receipt carries two signatures from two
  independent signers (settlement service and risk service, 2-of-3 scheme
  proposed). Each signer first applies the attestation rule in 7.5 and
  7.6. The signer set is set by the multisig. A receipt is valid only when
  two distinct signatures verify against one active signer set.
- **No other caps:** no per-user daily limit, no per-epoch outflow cap, no
  amount-based delay, no manual approval.

### 7.4 What the signature does not prove

The signatures authenticate a decision that the signers checked against the
signed transcript (7.5). They do not make the decision infallible. Four
cases can still produce a signed wrong result: both verifier
implementations share a rule bug; the `ruleset_hash` names the wrong rule
set; both action logs collude to forge a timeout; a player's session key
leaked. The controls for those cases are the published action-log
checkpoints, the dispute process (Section 9), the operator reserve, and the
independent adjudicator. Do not describe this
system as trustless.

### 7.5 Independent result verification

A result is settled only from evidence that the signers can replay without
trusting the settlement server.

- **Money matches are player versus player only.** The practice bot uses a
  random number generator and never touches money. A real-money match has
  exactly two player wallets, so every move has a player signature.
- **The rules are deterministic.** `resolveDuelRound` and
  `duelMatchOutcome` are pure functions of the moves: 4 moves, energy 3,
  cap 10 rounds, energy tie-break, equal energy = Draw. Given the ruleset
  hash and the moves, the result is unique.
- **Consent.** At match start each wallet signs a consent that binds
  `match_id`, stake, `ruleset_hash`, both wallets and a per-match session
  key. The session key signs that player's moves for this match only, so
  playing does not need a wallet prompt every round.
- **Signed moves.** For each round a player signs
  `("pulsar-move-v1", match_id, round, player, move_id, client_ts)` with
  the session key. A move counts only through a log `ack` with
  `receive_ts ≤ deadline` (below).
- **Move delivery.** The player client sends each signed move directly to
  two independent action logs, the settlement log (L1) and the risk log
  (L2), in parallel. It does not send through the settlement server.
- **Acknowledgement.** Each log that accepts a move returns
  `ack = Sign_log("pulsar-move-ack-v1", match_id, round, player, move_hash,
  log_index, receive_ts)` to the client. `receive_ts` is the log's own
  NTP-synchronised clock. `log_index` is the entry's position in the log's
  append-only hash chain.
- **One move per key.** Key = `(match_id, round, player)`. The first
  accepted move for a key is final. A later entry for the same key with a
  different `move_hash` is recorded as a conflict and blocks settlement; an
  identical repeat is ignored. The client signs exactly one move per round.
  The session key is used for one match and is dropped when the match ends.
- **Checkpoints.** Each log publishes a signed checkpoint at least every
  10 seconds: `(log_id, checkpoint_seq, chain_head, window_start,
  window_end, root)`. `root` is a Merkle root over the entries in the
  window, sorted by key, so non-inclusion proves an absent entry (6.3). A
  log cannot delete or move an acknowledged entry without contradicting its
  own signed `ack` and checkpoint; that contradiction is public evidence.
- **A move is valid** if at least one log returned a valid `ack` with
  `receive_ts ≤ deadline`. The deadline is fixed in the match header at
  match start and given to both logs. `client_ts` is never used for the
  deadline.
- **Timeout proof.** A timeout for `(match, round, player)` is valid only
  if: (a) the match header shows the deadline; (b) both logs publish a
  checkpoint covering the deadline window; (c) each checkpoint holds a
  valid non-inclusion proof for the key; and (d) no valid `ack` for the key
  with `receive_ts ≤ deadline` exists in any published checkpoint. A player
  who holds such an `ack` defeats the timeout with it.
- **Clock disagreement.** Log clocks are compared every epoch. If the two
  logs' `receive_ts` for one move differ by more than 250 ms, or a log clock
  drifts from the published time source by more than 250 ms, the log is
  flagged and matches open in that window go to dispute, not settlement.
- **Transcript.** The match transcript `T` is the frozen, hash-chained
  record: match header (deadline, ruleset hash, stakes), both consents,
  every acknowledged move with both logs' entries and receive times, every
  timeout with its non-inclusion evidence, and the final result.
  `transcript_hash` is the head of the chain. Both logs must hold the same
  entry set; a mismatch blocks settlement.
- **Replay.** The published, open-source verifier takes `T` and returns the
  result and the payout list under the 5.1 fee table. Both players and any
  third party can run it. Replaying `T` checks whether a result is correct
  *for the recorded moves*.
- **Limit, stated openly.** A log that receives a move and returns no `ack`
  leaves no proof that the move arrived. So validity needs one `ack` from
  either of two independent logs, not both. The client retries until it has
  an `ack` and shows the status to the player. The signed move stays on the
  player's device and can be filed as dispute evidence. A player with no
  `ack` before the deadline has no valid move recorded.

**What each signature attests.** A signer signs a receipt only when its own
run of the verifier on transcript `T` confirms all of:

1. both consents are signed by the two wallets named in the receipt;
2. every move signature is valid for its round, player and session key;
3. the two action logs hold the same entries;
4. replay of `T` gives result `R`;
5. the payout list equals the 5.1 formula applied to `R`, including fee 0
   on a draw (the program also enforces this on-chain in `settle_match`);
6. each payee is the wallet bound to that player account;
7. `(kind, id, payee)` is not already paid, and the account state
   transition (8.6) matches the program's current state.

A signature means: *"I checked this signed transcript and it replays to
this result and this payout."* It does not mean *"the server was honest"*
and it does not mean *"the match was fair"*.

### 7.6 Signer independence

Two signatures protect funds only if the two signers fail independently.
The two signatures must come from two distinct authorized signers; one signer
cannot count twice.
Required properties of the signer set:

- **Separate keys and custody:** each of the three signer keys lives in its
  own KMS/HSM, in a separate cloud account with a separate administrator.
  No credential, backup or recovery path is shared between any two signers.
- **Separate operations:** no single person can make two signers sign. Key
  ceremonies use dual control. Signer-set changes need the 3-of-5 multisig
  and the upgrade timelock.
- **Separate implementations:** at least two verifier implementations,
  written and maintained independently (for example TypeScript and Rust),
  sit behind different signers. A common-mode rule bug then needs two
  independent mistakes. Agreement on `(result, payout, transcript_hash)` is
  a precondition for a receipt.
- **No manual override:** a signer has no "sign anyway" button. A failed
  check opens a dispute, not a bypass.
- **Backup signer:** the third signer runs the same checks and acts when
  one signer is unavailable. Any two of three can pay.
- **Public trail:** every signature, refusal and freeze is logged with the
  transcript hash. Signer-rate anomalies alert the other signers.

Limit, stated openly: if two of the three signers are compromised at the same
time, or one operator runs all three with shared administration, the
threshold gives no protection against that operator. Whether the signers
are separate legal entities is part of the open signer-set item (Section
13). The vault balance and the 6.5 solvency check bound the loss and make
it visible.

## 8. Withdrawal freedom and vault security

### 8.1 What is not allowed

These restrictions are rejected because they have no technical, security or
legal basis:

- a daily or monthly withdrawal limit;
- a deposit limit as a product choice;
- waiting longer because an amount is large;
- a manual approval step for a normal withdrawal;
- a limit on the number of matches;
- holding user funds for operator convenience.

### 8.2 Free withdrawal

- A user can withdraw any part of the available balance, up to the full
  balance, at any time, in one request.
- Match payouts and balance withdrawals are paid as soon as Solana confirms
  the transaction. There is no added waiting period.
- Normal availability is continuous. Only a targeted freeze (8.4) or exit
  mode (8.5) can interrupt a payment, and each has a recorded reason.

### 8.3 Vault protection without user limits

- **Program-owned vault:** no human key can move user funds. USDC leaves the
  vault only through a valid receipt, or through the exit path.
- **Threshold receipts (2-of-3):** two independent signers, with separate
  keys in separate KMS/HSM instances, must sign every receipt. Each signer
  first replays the signed transcript (7.5, 7.6). One key or one service
  is not enough to pay.
- **Multisig for admin:** program upgrade, signer-set changes and fee
  sweeps need the 3-of-5 multisig. Normal payouts need none of these.
- **Monitoring on real signals:** alerts on duplicate claim attempts,
  signer-rate anomalies, reconciliation breaks, solvency gaps, deposit
  anomalies, and repeated disputes on one account.
- **Operator reserve:** a published reserve covers dispute corrections and
  result errors (Section 9).

### 8.4 Risk signal policy and targeted freeze

A freeze is the only power that can stop a user's own money. The program
limits it, not a policy promise.

**Mechanism.** A freeze is an on-chain instruction that writes on the
account state PDA: `frozen_until_slot`, `reason_code`, `evidence_hash`,
`frozen_by`, `applied_slot`, and for R1–R4 `dispute_id` and
`last_freeze_end`, plus per-account counters `frozen_total` (R1–R4 time in
the current 30-day window) and `r5_market`. For R5 it also holds
`basis_doc_hash`, a fixed-size `r5_market_hash` covering the market/order
identifier, and `order_end_slot` (0 = no stated end). While a freeze is active the program rejects only the affected account's
actual outgoing payouts: normal withdrawal and emergency exit. Nothing else is
blocked: other accounts, deposits, new match reservations, existing match
settlement, internal credits, epoch anchoring and administrative recovery are
unaffected. Settlement and internal accounting continue even if one
participant is frozen.

**Allowed reasons.** The program accepts only these codes. Any other code
fails.

| Code | Signal | Max hold |
|---|---|---|
| R1 | `ACCOUNT_TAKEOVER`: credible session or wallet takeover signal | 72 h |
| R2 | `LEDGER_MISMATCH`: a transition for the account fails reconciliation or re-verification | 72 h |
| R3 | `DEPOSIT_DISPUTE`: the deposit that funds the balance is reported stolen or fraudulent, with evidence | 72 h |
| R4 | `DUPLICATE_CLAIM`: a payout attempt for the account used a stale or mismatched sequence | 72 h |
| R5 | `LEGAL_HOLD`: court order, sanctions match or issuer (Circle) freeze notice | length of the order; never shorter |

R1–R4 are product-side risk codes: the program hard-codes the 72-hour
bound. R5 is a legal limit, recorded per market and kept separate from
product choices.

**Rules for R1–R4 (product risk codes).**

- **Who freezes:** any one signer of the threshold set. A freeze moves no
  money and is time-bounded.
- **What it needs:** a reason code and a new `evidence_hash`, the SHA-256 of
  an evidence packet stored before the instruction. A missing or reused
  hash fails the instruction.
- **Duration:** hard maximum 72 hours. The hold ends by itself when the slot
  passes; no instruction is needed. A longer value fails.
- **No circular renewal.** The program stores per account `last_freeze_end`
  and `frozen_total`. A new R1–R4 freeze for the same account needs all of:
  the previous freeze has expired; a new evidence hash; a `dispute_id` of
  an open dispute (Section 9); two signer signatures, at least one from a
  signer who did not sign the previous freeze; and
  `frozen_total + new_duration ≤ 144 h`. When the cap is reached, the only
  paths are the independent adjudicator or an R5 legal hold. A free
  repetition of the same signal is not possible.
- **Who lifts it:** any *other* signer, with one signature, or the signer
  who froze it with a written reason. One signer cannot both freeze and
  block release. Freeze and release events are public on-chain.
- **Notice and appeal:** the app shows the reason code, end time, evidence
  hash and dispute link. An appeal is free; the decision is logged. A wrong
  R1–R4 signal costs the user at most time until expiry; the freeze moves
  no money.
- **When the signal is cleared:** immediate release.

**Rules for R5 (legal hold).**

- **Who freezes:** any one signer, or the guardian, without delay.
- **What it needs:** `evidence_hash` of the order or notice,
  `basis_doc_hash`, a market code and `order_end_slot` (0 = no stated end).
- **Release:** only after the legal basis is gone, by one of two routes:
  1. the order's own end passes (`order_end_slot` non-zero and the slot
     passes); the program releases automatically; or
  2. a written lift document (court withdrawal, sanctions delisting, issuer
     unfreeze notice) is filed. Its hash goes on-chain. Lifting then needs
     two signer signatures, at least one from a signer who did not apply
     the freeze, plus a signature from the `legal_reviewer` key that the
     lift document is genuine. The `legal_reviewer` key is held outside the
     signer set and is set or changed only by the 3-of-5 multisig using the
     admin timelock. The Legal Reviewer is a distinct role. There is no
     single-signer fallback when the Legal Reviewer is unavailable; the
     backup/recovery mechanism is an unresolved item for Phase 4D-5D review.
- No single signer can shorten or lift an R5 hold. One signer or the
  guardian can apply it (above). The program enforces the signatures; the
  authenticity of the document is a legal review, recorded on-chain and open
  to challenge.
- **Markets:** R5 is tracked per market, separate from R1–R4. R5 time is
  not counted in the 144-hour cap.

**Common rules.** A freeze is never a blanket cap, never a condition for a
normal withdrawal, and never a substitute for architecture. It is a last
resort for one concrete, recorded signal. Freeze and release events are
public on-chain; mass freezes are visible to everyone.

### 8.5 Emergency stop and exit

- **Pause:** new deposits and new match reservations stop on a real incident.
  Pause is authorized by the Guardian or at least 3 of 5 configured Admins.
  Unpause requires at least 3 of 5 configured Admins. Pause does not block
  existing match settlement, normal withdrawals, standalone credits,
  emergency exit, freeze/release, or administrative recovery. The exit path
  stays open unless an active target freeze blocks it.
- **Exit mode:** if epoch anchors stop (locked trigger: no anchor for 3,600
  seconds, equivalent to more than six missed 10-minute epochs) or the
  guardian or 3 of 5 Admins opens it, the program lets a user withdraw from
  the latest anchored root with a Merkle inclusion proof and no server or
  receipt (8.6). This is the guarantee that funds are not trapped if the
  service stops.
- **Double-payment rule:** exit mode and normal withdrawal share one
  on-chain spent state (8.6). Exit mode proves the anchored leaf was not
  paid after the anchor, not only that it existed.
- **Admin safety:** program upgrade needs the multisig plus a timelock
  (locked at 7 days). The target is an immutable program after audit.

### 8.6 One spent state for normal withdrawal and exit

Normal withdrawal, exit claim and credit share one on-chain record and one
sequence number. On Solana each instruction locks the accounts it writes,
so two transitions for one wallet run one after the other, never together.
Each transition checks the stored state before it writes.

**State.**

- Account PDA `["account", wallet]`: `{ seq: u64, available: u64, reserved: u64 }`,
  plus the freeze fields of 8.4. The free balance used by withdrawals is
  `available`; `reserved` is stake locked in an open match. `seq` increases on
  every applied non-exit change to the wallet's ledger balance. An exit writes
  `seq = state.seq` (unchanged) and `available = 0`, preserving `reserved`
  (see Exit payout rule below); this is the one transition that keeps `seq`
  unchanged. The ledger tracks the same `seq`; each leaf carries `(balance,
  seq)` (6.1).
- Claim PDA `["claim", kind, id, payee]`: its existence means "used".
  `kind` is `match_payout`, `withdrawal` or `exit`; `id` is `match_id`, the
  withdrawal ID, or the leaf hash for an exit.
- Epoch PDA `["epoch", n]`: `{ liability_root, leaf_count, total_liabilities,
  event_log_head, slot }`, with `prev_root` chained to `n − 1` (6.2).
- Exit mode flag, vault token account, vault total.

**Transitions.** One instruction each. A failed check changes nothing.

| Transition | Preconditions | Effect |
|---|---|---|
| `deposit(w, d)` | `d > 0`, not paused | transfer USDC into the vault; `available += d` (exact amount); `seq += 1` exactly once; `reserved` unchanged; deposit event |
| `credit(w, p_seq, p_bal, s, b)` | state = `(p_seq, p_bal)`; `s > p_seq`; `b ≥ p_bal` | state := `(s, b)` |
| `withdraw(w, p_seq, p_bal, s, b, amount, receipt)` | state = `(p_seq, p_bal)`; receipt valid (7.1–7.3) with `kind` = `match_payout` or `withdrawal`; `amount > 0`; `s > p_seq`; `b = p_bal − amount`; claim unused; account not frozen | claim marked used; `amount` paid to `w`; state := `(s, b)` |
| `exit(w, E, leaf, proof)` | `E` is the latest epoch record; leaf valid for `E.liability_root`; exit mode active; account not frozen; claim unused; `payout > 0` per the rule below | claim marked used; `payout` paid to `w`; state := `(seq', 0, state.reserved)` (reserved preserved) |
| `reserve_match(match, s)` | not paused, exit mode false, both players sign, `s` in {1, 2, 5, 10} USDC, both `available >= s`; no freeze check | each `available -= s`, `reserved += s`, `seq += 1`; create `MatchEscrow` |
| `settle_match(match)` | `MatchEscrow` open, receipt identity matches, both states match, `reserved >= stake` for both; no pause, exit-mode or freeze check; on-chain economics enforced | both `reserved -= stake`, winner/draw credits `available`, `seq += 1` each; `MatchEscrow` terminal; `FeeLiability` += computed fee |
| `freeze` / `release` | 8.4 | writes or clears the freeze fields; freezes only outgoing payouts |

**Normal path.** A payout is a state transition signed by the two-of-three threshold
signers. `credit` raises the balance with no transfer. `withdraw` pays
`amount = prev_balance − balance` to the wallet and writes the new state;
`amount` can be any value up to the whole `prev_balance`. A receipt (7.1)
is attached to every payout and its claim PDA is consumed.

**Withdrawal above the on-chain balance.** Winnings are credited in the
ledger before they are applied on-chain. When a user withdraws a balance
that is larger than the stored on-chain balance, one transaction carries
`credit` (for the unapplied winnings) then `withdraw`. The transaction is
atomic: either the balance is raised and paid in full, or nothing happens.
The user signs once; the service can pay the Solana fee so the user needs
no SOL.

**Authorized root.** The exit path accepts only the root of the **latest**
epoch record on-chain. Earlier roots are rejected. So a wallet has exactly
one usable exit leaf at any time, and no old leaf can revive a spent
balance.

**Exit payout rule (Option C — Fresh Branch removed).** Let
`L = (seq_leaf, balance_leaf, reserved_leaf)` be the leaf from the latest
epoch record and `S = (state.seq, state.balance, state.reserved)` the stored
state. `AccountState` is mandatory for Emergency Exit in v1; an absent
account is treated as `S = (0, 0, 0)` and cannot exit (see below).

- If `seq_leaf > state.seq`: reject (`LeafStateMismatch` / E40). No payout,
  no state write, no transfer. The Fresh Branch is removed: an anchor never
captures a seq greater than the on-chain state for an existing account, so
  this case is reachable only for absent accounts or a malformed root.
- If `seq_leaf = state.seq`: require `balance_leaf = state.balance` AND
  `reserved_leaf = state.reserved` (else E40); payout = `balance_leaf`;
  new state = `(state.seq, 0, state.reserved)`. Reserved is preserved from
  `state.reserved` and is never overwritten by the leaf.
- If `seq_leaf < state.seq`: payout = `state.balance`; new state =
  `(state.seq, 0, state.reserved)`. Leaf amounts are ignored for payout;
  reserved is preserved from `state.reserved`.
- Reject when payout = 0 (E41).

**Absent accounts.** An account with no on-chain `AccountState` has
`S = (0, 0, 0)`. A leaf with `seq_leaf = 0` and `balance_leaf > 0` fails
the equal branch (balance mismatch, E40); a leaf with `seq_leaf > 0` is
rejected (no Fresh Branch, E40). So an absent account never exits. This is
correct: an absent account has no on-chain liability in v1 (no close or
migration path).

**Reserved.** `state.reserved` is always preserved on exit; it is never
overwritten by `leaf_reserved`. The leaf's reserved is a commitment check
(equal branch only), not a write source. The R1 guard
`leaf_reserved >= state.reserved` is removed (it lived only in the removed
Fresh Branch).

Why the remaining branches are safe: the leaf can be older than the state
only because a transition happened after the anchor. That transition either
paid the user (a withdrawal already sent) or raised the balance (a credit
not yet anchored). `state.balance` is what the program itself already holds
as owed to this wallet. So a stale leaf never lowers the payout, and there
is no branch that can top the state up from a leaf. The earlier rule
"withdraw the full balance while anchors are stale" is removed. `seq` does
not increase on exit in either remaining branch (`new_seq = state.seq`);
this is the one exception to "seq increases on every applied change".

**Ledger rule.** The ledger reads the account state before it builds any
transition. If `prev_*` does not match, the transition fails and the
account goes to R2 review. Reconciliation never assumes its own record is
newer.

**Every order of transactions.** These cases are the AC-22 test set; the
total paid must be the same in each case.

| # | Order | Outcome |
|---|---|---|
| O1 | `withdraw` then `exit`, anchor older than the withdrawal | State `(s+1, b−W)`; leaf `(s, b)` is older; exit pays `state.balance = b−W`. Total paid = `b`. |
| O2 | `withdraw` then `exit`, anchor newer than the withdrawal | Leaf is `(s+1, b−W)` = state; exit pays `b−W`. Total paid = `b`. |
| O3 | `exit` then `withdraw` | Exit writes `(s', 0)`; a withdrawal receipt built on the old balance fails `prev_*`. A later credit can be withdrawn only from the new state. |
| O4 | `exit` then `exit` | First pays and sets balance 0. Second pays 0 and fails; the claim PDA is also used. |
| O5 | `withdraw` then `withdraw` on the same prev state | Second fails `prev_*`. Built on the new state, the amounts add up to at most the balance. |
| O6 | `credit` + `withdraw` in one transaction | Atomic: both preconditions check against the intermediate state; all or nothing. |
| O7 | `deposit` beside any payout | Deposit transfers USDC into the vault, raises the depositor's `available` by the exact amount and increments `seq` once. A payout built on an older state pays nothing for it; a payout built after it uses the raised balance. No double pay. |
| O8 | `freeze` beside `withdraw` | Serialized on the same PDA. If freeze lands first, payout fails. If payout lands first, the freeze covers the remaining balance. |
| O9 | Anchor beside a state change | The anchor records `(seq, balance)` and moves no money. An anchor never captures a seq greater than the on-chain state for an existing account. If the state change lands after the anchor, the state is newer and the stale branch applies. If the state change lands before the anchor, the anchor captures it and the equal branch applies. |
| O10 | Old anchor leaf after many transitions | Rejected: only the latest epoch root is accepted; the `seq` rule would still hold for it. |

**Invariant to prove (AC-22).** Let `Paid(w)` be total USDC sent to `w` by
the program and `C(w)` the highest amount ever committed to `w` by an
applied credit or by the latest anchored leaf. Then
`Paid(w) + state.balance(w) = C(w)` after every transition, and no
transition decreases `Paid(w) + state.balance(w)`. A state-machine fuzzer
must try every interleaving of O1–O10 and random instruction orders before
mainnet.

**Exit fee.** An exit claim is a Solana transaction and needs a small SOL
fee. The service normally pays it. If the service is gone, the user pays
it, or a published relayer does. The app tells users to keep a small SOL
balance if they want a serverless exit.

## 9. Dispute and result protection (condition 3)

- **Intake:** a player opens a dispute in the app with a typed claim and
  attachments (receipt, inclusion/non-inclusion proof, deposit tx, match log).
- **Types:** D1 missing liability, D2 wrong balance, D3 wrong result,
  D4 unpaid or duplicated payout, D5 unauthorised withdrawal.
- **Freeze:** a dispute adds no new freeze power. Payouts from the account can be held only under the 8.4 rules (R1–R5, evidence hash, time bound, appeal).
- **No bond, no fee:** a dispute has no charge. Only technical rate limits
  apply against spam.
- **Evidence package:** match consent signatures, the signed move
  transcript from both action logs, timeout entries, the verifier replay
  output, receipt, account state transitions, ledger entries. Evidence is
  copied out of the live system at intake and is not editable afterwards.
- **Window:** a result dispute can be opened for 7 days after anchoring.
  Financial errors can be disputed at any time against an anchored epoch.
- **Outcomes:** upheld → corrective entry, new epoch, reissued receipt or
  program-level corrective payout; rejected → written reason. Both are
  appended to the immutable dispute log.
- **Adjudicator:** the independent body/process is **still open**
  (Section 13). This spec fixes only its interface and required properties:
  it must not be the same person who signs receipts, it must publish
  reasoned decisions, and it must be able to order a correction.
- **Wrong result residual risk:** because every move is signed (7.5), a
  result that does not match the replay is detectable, and a timeout
  claimed without a move in both logs is detectable. If the signed
  transcript itself is wrong (leaked session key, shared rule bug, wrong
  ruleset), the payout stands unless evidence contradicts it. Because
  payouts are instant, money already withdrawn cannot always be recovered
  from the player. Corrections come from the operator reserve, or by legal
  recourse.

## 10. Immutability and audit trail

- **Ledger tables:** the application database role has INSERT and SELECT
  only on ledger, epoch and receipt tables. A separate cryptographic
  account owns UPDATE/DELETE and does not run in production.
- **Event log hash chain:** each entry commits to the previous entry hash.
  Each epoch record anchors `event_log_head` on-chain.
- **Match log:** the same chain per match; its head is referenced by the
  receipt and the settlement entry.
- **Receipts archive:** every issued, expired, paid and reissued receipt
  is kept; the state is a new record, never an overwrite.
- **Keys:** signer keys in KMS/HSM with audit logging; rotation procedure
  published; old public keys stay valid for their expiry windows and are
  listed in the program.

## 11. Attack scenarios and failure conditions

| # | Scenario | Control | Residual risk |
|---|---|---|---|
| A1 | Duplicate or re-serialised receipt | Claim PDA + nonce + ledger dedupe | None inside the program |
| A2 | Forged receipt | Signature verify, stored signer set only | None without signer keys |
| A3 | One signer key stolen | Threshold receipts (2-of-3), separate KMS/HSM, signer-rate alerts, targeted freeze | Needs two keys; loss bounded by time to detection |
| A4 | Omitted user in root | On-chain deposit registry; non-inclusion + earlier inclusion proof | Needs the user or an auditor to check |
| A5 | Inflated balance | Conservation I1–I2 and solvency check fail; ledger entries give evidence | Detection depends on publication checks |
| A6 | Fake depositor used to hide funds | Fake liability raises `total_liabilities` without raising the vault | Fails solvency check |
| A7 | Wrong result signed | Signed-move replay (7.5) detects a mismatch; a timeout needs checkpoint non-inclusion from both action logs; dispute freeze; operator reserve | A shared rule bug, a leaked session key or two colluding logs can still sign a wrong result; paid funds may be gone |
| A8 | Database tampering or deletion | Append-only tables, hash chain, anchored heads | None undetected; anchor lag alarm |
| A9 | Withheld or skipped epoch | Program enforces epoch continuity; anchor lag alarm; exit mode | None silent |
| A10 | Rollback to an old root | PDA per epoch; chain enforces `prev_root` | None |
| A11 | Vault or multisig key compromise | Program-owned vault, no human withdrawal key, 3-of-5, timelock on upgrade | Low, not zero |
| A12 | Malicious program upgrade | Upgrade multisig + timelock; immutable target | Low |
| A13 | Payout race before a fraud is found | Instant payout, then dispute; operator reserve | Operator absorbs the loss |
| A14 | USDC freeze or blacklist | Not controllable; legal and ops monitoring | Business halt |
| A15 | Insolvency | Solvency check each epoch; stop new stakes on gap; reserve | Existing shortfall stays |
| A16 | Dispute spam | Technical rate limit, evidence screening | Operational cost |
| A17 | Multi-accounting / collusion | Out of settlement scope; rate limits | Not solved here |
| A18 | Compromised player wallet | Withdrawal to bound wallet, address-change cooldown, alerts | User-side |
| A19 | Disconnected or stalled player | Rules fix forfeit policy; settlement handles a no-result match | Rules gap tracked separately |
| A20 | Same balance paid by normal withdrawal and by exit claim | One account state, `seq` and claim set shared by both paths (8.6); exit uses only the latest root; a stale leaf pays `state.balance` and sets balance 0 | None inside the program |
| A21 | Server invents a timeout to take a round | A timeout needs non-inclusion proofs in both logs' checkpoints for the deadline window; any earlier `ack` defeats it (7.5) | Both logs would have to collude or lie in a public checkpoint |
| A22 | Signer signs without checking | Each signer runs its own verifier; no override; a refusal is logged and alerts the other signers | Two signers must fail together (7.6) |
| A23 | Freeze abused to block a user | Only R1–R5 with an evidence hash; R1–R4 max 72 h, auto-expire; re-freeze needs new evidence, an open dispute, two signers and a 144 h cap; R5 needs a legal basis; public on-chain | Up to 144 h delay on repeated wrong R1–R4 signals; R5 lasts as long as the order |
| A24 | Move sent but not acknowledged by any log | Client retries both logs; one valid `ack` is enough; the signed move stays on the user's device as dispute evidence | If both logs refuse to acknowledge, the move is not recorded; dispute needed |
| A25 | One signer lifts a legal hold | R5 lifts only at the order's end slot or with two signers (one non-applicant) plus the distinct legal reviewer key; reviewer changes use the admin timelock | Compromised legal reviewer key plus two signers |

Failure conditions that must stop new matches or new deposits:
reconciliation mismatch (I1–I5), solvency gap, anchor lag over the exit
trigger, signature or program mismatch, duplicate claim attempts on one
account, key-compromise signal, or unfinalised chain congestion. Each
requires an incident log, a guardian notification, a public notice, and a
post-mortem before resuming. Existing user exits stay open throughout.

## 12. Audit acceptance criteria

Each criterion is testable and must have evidence before mainnet.

- **AC-01 Conservation.** Property tests show I1–I5 hold after every event
  sequence. No negative balance is reachable.
- **AC-02 Root repeatability.** A third party recomputes root, count and
  sum from the public leaf set and matches the epoch record.
- **AC-03 Inclusion soundness.** Every leaf verifies; one flipped bit
  breaks verification.
- **AC-04 Non-inclusion soundness.** Absence proofs verify for all
  boundary and interior cases; a present leaf cannot get a non-inclusion
  proof.
- **AC-05 Deletion evidence.** Removing one leaf changes the root, count
  and sum, and the old/new proof pair is accepted as evidence.
- **AC-06 Solvency check.** A third party checks
  `total_liabilities ≤ vault balance` from public data only, for every
  epoch in the test set. A seeded insolvency is flagged.
- **AC-07 Deposit completeness.** Every vault deposit event has one ledger
  credit; no credit lacks a deposit; reconciliation is exact.
- **AC-08 Replay protection.** The same receipt is accepted exactly once;
  duplicates, field mutations and cross-payee attempts fail on-chain.
- **AC-09 Receipt canonicalisation.** Test vectors prove one encoding per
  receipt; signature checks reject any changed field.
- **AC-10 Expiry semantics.** An expired receipt cannot pay; the debt
  stays visible and is payable only by reissue or dispute decision.
- **AC-11 No artificial limits.** Any amount up to the available balance,
  including a balance above 19.60, pays in one request with no amount-based
  delay, no daily counter and no manual approval. Match count per user has
  no cap.
- **AC-12 Key separation and threshold signatures.** The receipt signers
  cannot move funds alone; no single key can release a payout; the vault
  authority is a multisig and is not a receipt signer.
- **AC-13 Targeted freeze.** A freeze needs an R1–R5 code and an evidence
  hash, blocks only the affected account's outgoing payouts (normal
  withdrawal and emergency exit), does not block deposit, new match
  reservation, existing settlement, internal credit, epoch anchoring or admin
  recovery, notifies the user, expires by itself for R1–R4 or follows the
  legal basis for R5, and has an appeal path.
- **AC-14 Pause and exit.** Pause stops new deposits and new match
  reservations (Guardian or 3 of 5 Admins) but not existing settlement,
  normal withdrawals, standalone credits, freeze/release, administrative
  recovery or emergency exit. Emergency exit is not blocked by Pause but is
  blocked by an active target Freeze. Exit mode pays a valid inclusion proof
  with no server; exit mode cannot double-pay an amount already paid (shared
  state, 8.6).
- **AC-15 Immutability.** Production DB roles cannot UPDATE or DELETE;
  the hash chain verifies from genesis to the latest anchor.
- **AC-16 Fee correctness.** Every tier, win and draw pays exactly the
  Section 5.1 amounts; rounding account stays 0.
- **AC-17 Dispute trail.** Every dispute has evidence, decision,
  corrective entry IDs and a timestamp. A dispute has no charge.
- **AC-18 Monitoring.** One alert test per failure condition in Section 11
  reaches on-call within the agreed time.
- **AC-19 External review.** Independent audit of the Solana program,
  the ledger, and this threat model; findings closed or accepted in writing.
- **AC-20 Legal gate.** Written legal analysis of custody, licensing and
  consumer obligations is on file, and the launch decision records it.
- **AC-21 Transcript replay and completeness.** For every test match, an
  independent verifier recomputes the result and payout from the signed
  moves alone and agrees with the receipt. A mutated move, a missing
  signature or a mismatched action log blocks signing. A timeout is accepted
  only with non-inclusion proofs in both logs' checkpoints for the deadline
  window; a timeout with any valid `ack` before the deadline is rejected.
- **AC-22 Single spent state and orderings.** A state-machine test covers
  O1–O10 and random instruction orders: a normal withdrawal and an exit
  claim never both pay the same funds; the invariant
  `Paid(w) + state.balance(w) = C(w)` holds; a stale leaf never pays less
  than `state.balance` or more than `C(w)`; a withdrawal after an exit
  claim starts from balance 0; a replayed receipt fails.
- **AC-23 Signer independence.** The two signers of a receipt are shown to
  have separate keys, separate KMS/HSM administration domains and separate
  verifier implementations. No single credential or person can make two
  signers sign. A refusal is logged.
- **AC-24 Freeze bounds.** The program rejects a hold over 72 h for
  R1–R4, rejects a missing or reused evidence hash, rejects a code outside
  R1–R5, auto-releases at expiry, lets a different signer lift at once,
  blocks only outgoing payouts for the affected account, and rejects an
  R1–R4 re-freeze that lacks a new hash, an open dispute, two signers, or
  that passes the 144-hour cap.
- **AC-25 Action-log completeness.** Each log returns a signed `ack`, cannot
  remove an acknowledged move without a public contradiction with its
  checkpoints, and two logs' checkpoints expose a moved or missing entry.
  Both logs' entry sets must match before a transcript can settle.
- **AC-26 Legal hold.** An R5 hold cannot be lifted or shortened by one
  signer; it releases only at the order's end slot or with the lift-document
  rule (two signers, one non-applicant, legal reviewer key). The Legal
  Reviewer is a distinct role, changes use the admin timelock, market/order
  identifiers and legal evidence use fixed-size cryptographic hashes, and
  there is no single-signer fallback for reviewer unavailability. R5 time is
  excluded from the 144-hour R1–R4 cap.

## 13. Open items and the legal gate

**Legal gate (blocking):** no public real-money mode until a qualified
lawyer in the operating jurisdiction confirms whether the model is
gambling, a game of skill, or another regulated activity, and what
licences and safeguarding rules apply. Legal limits in a target market are
recorded per market; they are not product choices. This specification
grants no permission to hold or move user funds.

Open design items:

1. Independent adjudicator: body, selection, binding decisions, funding.
2. Signer set: 2 of 3 is locked; organizational independence (separate
   legal entities versus separate systems under one operator) and
   production key custody remain open.
3. Exit trigger parameters: locked at 3,600 seconds after the last valid
   epoch anchor (equivalent to six missed 10-minute epochs); no change
   without an explicit new policy decision.
4. Operator reserve size and use.
5. Handling of delisted jurisdictions, account recovery, and USDC freeze
   incidents.
6. Multisig membership policy, program versioning and upgrade policy.
7. Disputed-match policy while a match is unresolved.
8. Timeout fallback move and disconnect forfeit: the ruleset hash (7.5)
   needs these locked values from the gameplay specification.
9. Serverless exit fee: user-paid SOL or a published relayer.
10. Legal reviewer key: holder, backup, and how a lift document is checked
    (8.4). Changes use the admin timelock. Market/order identifiers and
    legal evidence references use fixed-size cryptographic hashes. There is
    no single-signer fallback for reviewer unavailability; the backup/recovery
    mechanism is unresolved and is recorded for Phase 4D-5D review.

Closed in this revision: transcript completeness and action-log
acknowledgements (7.5), the formal state model, exit rule and ordering
list (8.6), the legal-hold exception and the R1–R4 renewal cap (8.4), plus
the earlier closures: independent result verification (7.5), signer
independence and attestation (7.6), double-claim prevention (8.6), risk
signal list and freeze bounds (8.4), and the correct naming of the 19.60
bound (5.1).

## 14. Verifier checklist (one page)

For epoch E, with only public data:

1. In the app: verify my inclusion/non-inclusion proof against the
   anchored root.
2. Download leaf set, verify count, sort order, root and sum against the
   on-chain epoch record.
3. Read vault USDC balance at the anchor slot; check
   `total_liabilities ≤ balance`.
4. Confirm `prev_root` chains to the prior epoch; confirm no epoch gap.
5. Confirm my receipts' payouts are covered by ledger credits in the leaf
   set.
6. If a check fails: open a dispute with the evidence.

For one match:

7. Download the signed transcript, run the open verifier, and compare the
   result and payout with the receipt.
8. For each round, check that at least one log's `ack` has
   `receive_ts ≤ deadline`. For each timeout, check the non-inclusion proofs
   in both logs' checkpoints for the deadline window.
9. Check that the on-chain account state (`seq`, `balance`) matches the
   ledger and the next leaf. For an exit, check the leaf is from the latest
   epoch root and the payout follows the 8.6 rule.
